"""Read-only host interface telemetry. Rates are byte deltas over monotonic time."""
import ctypes
import os
import socket
import sys
import threading
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path


STATES = {"up", "down", "testing", "unknown", "dormant", "notpresent", "lowerlayerdown"}
MIN_INTERVAL = 1.0
MAX_RATE_INTERVAL = 60.0


@dataclass(frozen=True)
class Interface:
    key: str
    name: str
    state: str
    received: int | None
    sent: int | None
    kind: str | None = None


def _read_sysfs(path):
    try:
        return path.read_text(encoding="ascii").strip()
    except (OSError, UnicodeError):
        return ""


def linux_interfaces(proc=Path("/proc/net/dev"), net=Path("/sys/class/net")):
    try:
        lines = proc.read_bytes().splitlines()[2:]
    except OSError:
        # Keep the link status visible even if this service cannot read counters.
        return [_linux_interface(net, name, None, None) for _, name in socket.if_nameindex()]
    rows = []
    for line in lines:
        raw_name, sep, stats = line.rpartition(b":")
        if not sep:
            continue
        name = os.fsdecode(raw_name.strip())
        if not name or name in (".", "..") or "/" in name:
            continue
        fields = stats.split()
        received = int(fields[0]) if fields and fields[0].isdigit() else None
        sent = int(fields[8]) if len(fields) > 8 and fields[8].isdigit() else None
        rows.append(_linux_interface(net, name, received, sent))
    return rows


def _linux_interface(net, name, received, sent):
    directory = net / name
    state = _read_sysfs(directory / "operstate")
    index = _read_sysfs(directory / "ifindex")
    # A recreated interface can have the same name and a different ifindex.
    label = os.fsencode(name).decode("utf-8", "replace")
    kind = None
    if directory.exists():
        if name == "lo":
            kind = "loopback"
        elif (directory / "device").exists():
            kind = "physical_nic"
        elif "/virtual/net/" in directory.resolve().as_posix():
            kind = "virtual_nic"
    return Interface(index or name, label, state if state in STATES else "unknown", received, sent, kind)


# Windows SDK netioapi.h: MIB_IF_ROW2 followed by the aligned, variable-sized
# MIB_IF_TABLE2. No MAC, address, SSID or per-process details leave this module.
class _IfRow(ctypes.Structure):
    _fields_ = [
        ("luid", ctypes.c_uint64), ("index", ctypes.c_uint32), ("guid", ctypes.c_ubyte * 16),
        ("alias", ctypes.c_wchar * 257), ("description", ctypes.c_wchar * 257),
        ("address_length", ctypes.c_uint32), ("address", ctypes.c_ubyte * 32),
        ("permanent_address", ctypes.c_ubyte * 32),
        ("mtu", ctypes.c_uint32), ("type", ctypes.c_uint32), ("tunnel", ctypes.c_uint32),
        ("media", ctypes.c_uint32), ("physical_medium", ctypes.c_uint32),
        ("access", ctypes.c_uint32), ("direction", ctypes.c_uint32), ("flags", ctypes.c_ubyte),
        ("oper_status", ctypes.c_uint32), ("admin_status", ctypes.c_uint32),
        ("media_state", ctypes.c_uint32), ("network_guid", ctypes.c_ubyte * 16),
        ("connection_type", ctypes.c_uint32), ("tx_speed", ctypes.c_uint64),
        ("rx_speed", ctypes.c_uint64), ("in_octets", ctypes.c_uint64),
        ("in_packet_statistics", ctypes.c_uint64 * 8), ("out_octets", ctypes.c_uint64),
        ("out_packet_statistics", ctypes.c_uint64 * 8),
    ]


class _IfTable(ctypes.Structure):
    _fields_ = [("count", ctypes.c_uint32), ("rows", _IfRow * 1)]


def windows_interfaces():
    states = {1: "up", 2: "down", 3: "testing", 4: "unknown", 5: "dormant",
              6: "notpresent", 7: "lowerlayerdown"}
    api = ctypes.WinDLL("iphlpapi")
    table = ctypes.POINTER(_IfTable)()
    api.GetIfTable2.argtypes = [ctypes.POINTER(type(table))]
    api.GetIfTable2.restype = ctypes.c_uint32
    api.FreeMibTable.argtypes = [ctypes.c_void_p]
    api.FreeMibTable.restype = None
    status = api.GetIfTable2(ctypes.byref(table))
    if status:
        raise ctypes.WinError(status)
    try:
        rows = ctypes.cast(table.contents.rows, ctypes.POINTER(_IfRow))
        output = []
        for i in range(table.contents.count):
            row = rows[i]
            # NDIS filter rows stack on top of interfaces and duplicate their traffic.
            if row.flags & 0x02:
                continue
            output.append(Interface(str(row.luid), row.alias or row.description or str(row.index),
                                    states.get(row.oper_status, "unknown"), row.in_octets, row.out_octets))
        return output
    finally:
        api.FreeMibTable(table)


def host_interfaces():
    try:
        if sys.platform.startswith("linux"):
            return linux_interfaces()
        if os.name == "nt":
            return windows_interfaces()
    except OSError:
        pass
    try:
        return [Interface(str(index), name, "unknown", None, None) for index, name in socket.if_nameindex()]
    except OSError:
        return []


def _rate(before, after, elapsed):
    if before is None or after is None:
        return None
    return (after - before) / elapsed


class NetworkSampler:
    def __init__(self, reader=host_interfaces, clock=time.monotonic):
        self.reader = reader
        self.clock = clock
        self.lock = threading.Lock()
        self.previous = {}
        self.timestamp = None
        self.cached = None

    def sample(self):
        with self.lock:
            if self.timestamp is not None and self.clock() - self.timestamp < MIN_INTERVAL:
                return self.cached
            interfaces = self.reader()
            now = self.clock()
            elapsed = now - self.timestamp if self.timestamp is not None else None
            interval = elapsed if elapsed is not None and MIN_INTERVAL <= elapsed <= MAX_RATE_INTERVAL else None
            rows = []
            for interface in interfaces:
                previous = self.previous.get(interface.key)
                incoming = outgoing = None
                if interval is not None and previous and previous.state == interface.state:
                    counters = [(previous.received, interface.received), (previous.sent, interface.sent)]
                    reset = any(a is not None and b is not None and b < a for a, b in counters)
                    if not reset:
                        incoming = _rate(previous.received, interface.received, interval)
                        outgoing = _rate(previous.sent, interface.sent, interval)
                rows.append({"name": interface.name, "state": interface.state, "received_bytes": interface.received,
                             "sent_bytes": interface.sent, "receive_bytes_per_second": incoming,
                             "send_bytes_per_second": outgoing})
                if interface.kind:
                    rows[-1]["kind"] = interface.kind
            rows.sort(key=lambda row: (row["state"] != "up", row["name"].casefold()))
            self.previous = {item.key: item for item in interfaces}
            self.timestamp = now
            self.cached = {"network": rows, "sampled_at": datetime.now(timezone.utc).isoformat(),
                           "sample_interval_seconds": interval}
            return self.cached
