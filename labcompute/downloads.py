"""Stream an HTTPS archive from its verified public address, including across redirects."""
import email.message
import http.client
import ipaddress
import os
import socket
import ssl
import time
from pathlib import Path
from urllib.parse import unquote, urljoin, urlsplit

from fastapi import HTTPException


def public_addresses(host):
    records = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    ips = [ipaddress.ip_address(record[4][0]) for record in records]
    if not ips or any(not ip.is_global or ip.is_multicast or
                      (ip.version == 6 and (ip.ipv4_mapped or ip.sixtofour or ip.teredo or
                        ip in ipaddress.ip_network('64:ff9b::/96') or ip in ipaddress.ip_network('64:ff9b:1::/48')))
                      for ip in ips):
        raise HTTPException(400, 'A package URL must resolve to publicly routable addresses.')
    return list(dict.fromkeys(str(ip) for ip in ips))


class VerifiedHTTPS(http.client.HTTPSConnection):
    def __init__(self, hostname, address, timeout):
        super().__init__(hostname, timeout=timeout, context=ssl.create_default_context())
        self.address = address

    def connect(self):
        raw = socket.create_connection((self.address, 443), timeout=self.timeout)
        try:
            self.sock = self._context.wrap_socket(raw, server_hostname=self.host)
        except BaseException:
            raw.close()
            raise


def fetch_archive(url: str, output: Path, limit: int, *, accept='*/*', progress=None, on_filename=None):
    deadline=time.monotonic()+1800
    def timeout():
        remaining=deadline-time.monotonic()
        if remaining<=0:
            raise HTTPException(504,'Archive download timed out.')
        return min(20,remaining)
    for _ in range(6):
        try:
            parts = urlsplit(url)
            if (parts.scheme != 'https' or not parts.hostname or parts.username is not None or
                    parts.password is not None or parts.port not in (None, 443) or '\\' in url or
                    any(ord(c) < 32 or ord(c) == 127 for c in url)):
                raise ValueError
            host = parts.hostname.encode('idna').decode('ascii')
        except (ValueError, UnicodeError):
            raise HTTPException(400, 'Use a direct HTTPS archive link without credentials.') from None
        allowed = [s.strip().lower() for s in os.getenv('LABCOMPUTE_DOWNLOAD_HOSTS', '').split(',') if s.strip()]
        if allowed and host.lower() not in allowed:
            raise HTTPException(400, 'This download host is outside the configured mirror list.')
        try:
            addresses = public_addresses(host)
            for address in addresses:
                conn=VerifiedHTTPS(host,address,timeout())
                try:
                    conn.connect()
                    break
                except ssl.SSLCertVerificationError:
                    conn.close()
                    raise
                except OSError:
                    conn.close()
            else:
                raise HTTPException(502,'No verified address of the archive host is reachable.')
            try:
                target = (parts.path or '/') + ('?' + parts.query if parts.query else '')
                conn.request('GET', target, headers={'User-Agent': 'LabCompute/1', 'Accept-Encoding': 'identity', 'Accept': accept})
                res = conn.getresponse()
                if res.status in (301, 302, 303, 307, 308) and res.getheader('Location'):
                    url = urljoin(url, res.getheader('Location'))
                    continue
                if res.status != 200:
                    raise HTTPException(502, 'Archive host returned HTTP ' + str(res.status))
                meta = email.message.Message()
                meta['Content-Disposition'] = res.getheader('Content-Disposition', '')
                name = meta.get_filename() or unquote(parts.path.rsplit('/', 1)[-1])
                if on_filename and name and len(name)<=240 and not any(c in '/\\' or ord(c)<32 for c in name):
                    on_filename(name)
                length = res.getheader('Content-Length')
                if length and (len(length)>20 or not length.isascii() or not length.isdecimal() or int(length) > limit):
                    raise HTTPException(413, 'Archive exceeds the size limit or has an invalid length.')
                total=0
                expected_size=int(length) if length else None
                if progress:
                    progress(0, expected_size)
                with output.open('wb') as dest:
                    while True:
                        read_timeout=timeout()
                        if conn.sock:
                            conn.sock.settimeout(read_timeout)
                        chunk=res.read1(1024 * 1024)
                        if not chunk:
                            break
                        total += len(chunk)
                        if total > limit:
                            raise HTTPException(413, 'Archive exceeds the size limit.')
                        timeout()
                        dest.write(chunk)
                        if progress:
                            progress(total, expected_size)
                if not total or length and total != int(length):
                    raise HTTPException(502, 'Archive download was incomplete.')
                return name
            finally:
                conn.close()
        except (OSError, http.client.HTTPException, UnicodeError):
            raise HTTPException(502, 'The archive host could not deliver the file.') from None
    raise HTTPException(400, 'Too many redirects from the archive host.')
