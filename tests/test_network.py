import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
from unittest.mock import Mock, patch

from labcompute.network import Interface, NetworkSampler, linux_interfaces


class NetworkTests(unittest.TestCase):
    def test_linux_counters_and_link_state_are_independent(self):
        with tempfile.TemporaryDirectory() as temp:
            net = Path(temp) / "net"
            device = net / "eth0"
            device.mkdir(parents=True)
            (device / "ifindex").write_text("7\n")
            (device / "operstate").write_text("lowerlayerdown\n")
            proc = Path(temp) / "dev"
            proc.write_text("head\nhead\n  eth0: 1001 0 0 0 0 0 0 0 502 0 0 0 0 0 0 0\n"
                            "  lo: 0 0 0 0 0 0 0 0 0\n  veth0: unknown\n")
            values = {row.name: row for row in linux_interfaces(proc, net)}
            self.assertEqual(values["eth0"], Interface("7", "eth0", "lowerlayerdown", 1001, 502))
            self.assertEqual(values["lo"], Interface("lo", "lo", "unknown", 0, 0))
            self.assertIsNone(values["veth0"].received)
            self.assertIsNone(values["veth0"].sent)
            with patch("labcompute.network.socket.if_nameindex", return_value=[(7, "eth0")]):
                fallback = linux_interfaces(Path(temp) / "missing", net)
            self.assertEqual(fallback, [Interface("7", "eth0", "lowerlayerdown", None, None)])

    def test_monotonic_samples_first_cache_concurrency_and_direction(self):
        reader = Mock(return_value=[Interface("7", "研究网", "up", 10, 20)])
        clock = Mock(return_value=10.0)
        sampler = NetworkSampler(reader, clock)
        first = sampler.sample()
        self.assertIsNotNone(datetime.fromisoformat(first["sampled_at"]).tzinfo)
        self.assertIsNone(first["sample_interval_seconds"])
        self.assertIsNone(first["network"][0]["receive_bytes_per_second"])
        clock.return_value = 10.75
        self.assertIs(sampler.sample(), first)
        reader.return_value = [Interface("7", "研究网", "up", 22, 20)]
        clock.return_value = 12.0
        with ThreadPoolExecutor(max_workers=6) as pool:
            samples = list(pool.map(lambda _: sampler.sample(), range(12)))
        self.assertEqual(reader.call_count, 2)
        self.assertTrue(all(sample is samples[0] for sample in samples))
        self.assertEqual(samples[0]["sample_interval_seconds"], 2.0)
        self.assertEqual(samples[0]["network"], [{"name": "研究网", "state": "up", "received_bytes": 22,
                         "sent_bytes": 20, "receive_bytes_per_second": 6.0, "send_bytes_per_second": 0.0}])

    def test_reset_replacement_missing_counter_and_stale_baselines(self):
        reader = Mock()
        clock = Mock()
        sampler = NetworkSampler(reader, clock)

        def observe(when, index, state, rx, tx):
            clock.return_value = when
            reader.return_value = [Interface(index, "eth0", state, rx, tx)]
            row = sampler.sample()["network"][0]
            return row["receive_bytes_per_second"], row["send_bytes_per_second"]

        self.assertEqual(observe(1, "7", "up", 100, 100), (None, None))
        self.assertEqual(observe(3, "7", "up", 5, 110), (None, None))
        self.assertEqual(observe(5, "7", "up", 15, 116), (5.0, 3.0))
        self.assertEqual(observe(7, "8", "up", 40, 60), (None, None))
        self.assertEqual(observe(9, "8", "up", None, 66), (None, 3.0))
        self.assertEqual(observe(11, "8", "up", 44, 68), (None, 1.0))
        self.assertEqual(observe(13, "8", "down", 44, 68), (None, None))
        self.assertEqual(observe(15, "8", "up", 48, 70), (None, None))
        self.assertEqual(observe(100, "8", "up", 100, 110), (None, None))
        self.assertEqual(observe(102, "8", "up", 104, 118), (2.0, 4.0))
