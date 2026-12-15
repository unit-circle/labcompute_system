"""Stream an HTTPS archive from its verified public address, including across redirects."""
import email.message
import http.client
import ipaddress
import os
import socket
import ssl
import time
from contextlib import contextmanager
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
    def __init__(self, hostname, address, timeout, *, proxy=None):
        super().__init__(hostname, timeout=timeout, context=ssl.create_default_context())
        self.address = address
        self.proxy = proxy

    def connect(self):
        endpoint = self.proxy or (self.address, 443)
        raw = socket.create_connection(endpoint, timeout=self.timeout)
        try:
            if self.proxy:
                authority = f'[{self.address}]:443' if ':' in self.address else f'{self.address}:443'
                raw.sendall(f'CONNECT {authority} HTTP/1.1\r\nHost: {authority}\r\n\r\n'.encode('ascii'))
                with http.client.HTTPResponse(raw, method='CONNECT') as response:
                    response.begin()
                    if response.status != 200:
                        raise OSError(f'Download proxy returned HTTP {response.status}')
            self.sock = self._context.wrap_socket(raw, server_hostname=self.host)
        except BaseException:
            raw.close()
            raise


class _InterruptedDownload(Exception):
    """A failed remote request, separate from local storage and callback errors."""


@contextmanager
def _network_io():
    try:
        yield
    except (OSError, http.client.HTTPException, UnicodeError) as error:
        reason = type(error).__name__
        if isinstance(error, OSError) and error.errno is not None:
            reason += f' (errno {error.errno})'
        raise _InterruptedDownload(reason) from error


def connect_package_host(host, timeout):
    """Open a TLS connection for a package request, through the configured proxy if present."""
    setting = os.environ.get('LABCOMPUTE_DOWNLOAD_PROXY', '')
    proxy = None
    if setting:
        try:
            url = urlsplit(setting)
            if (url.scheme != 'http' or not url.hostname or url.username is not None or url.password is not None
                    or url.path not in ('', '/') or url.query or url.fragment or not url.port):
                raise ValueError
            proxy = (url.hostname, url.port)
        except ValueError:
            raise HTTPException(503, 'Invalid LABCOMPUTE_DOWNLOAD_PROXY; expected http://host:port.') from None
    # The proxy can apply domain rules to these fixed registry endpoints. Pin addresses
    # for user-provided destinations so a redirect or another DNS lookup cannot change the target.
    if proxy and host in ('pypi.org', 'files.pythonhosted.org'):
        addresses = [host]
    else:
        addresses = public_addresses(host)
    for index, address in enumerate(addresses):
        conn = VerifiedHTTPS(host, address, timeout(), proxy=proxy)
        try:
            conn.connect()
            return conn
        except OSError as error:
            conn.close()
            if isinstance(error, ssl.SSLCertVerificationError) or index + 1 == len(addresses):
                raise


def fetch_archive(url: str, output: Path, limit: int, *, accept='*/*', progress=None, on_filename=None, retry=False):
    deadline = time.monotonic() + 1800
    max_attempts = 3 if retry else 1
    attempt = 1
    redirects = 0

    def timeout():
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise HTTPException(504, f'Archive download timed out at {host}; received {total} bytes.')
        return min(20, remaining)

    while redirects < 6:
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
        total = 0
        expected_size = None
        try:
            with _network_io():
                conn = connect_package_host(host, timeout)
            try:
                target = (parts.path or '/') + ('?' + parts.query if parts.query else '')
                with _network_io():
                    conn.request('GET', target, headers={'User-Agent': 'LabCompute/1', 'Accept-Encoding': 'identity', 'Accept': accept})
                    res = conn.getresponse()
                if res.status in (301, 302, 303, 307, 308) and res.getheader('Location'):
                    url = urljoin(url, res.getheader('Location'))
                    redirects += 1
                    continue
                if res.status in (408, 500, 502, 503, 504):
                    raise _InterruptedDownload('Archive host returned HTTP ' + str(res.status))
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
                expected_size=int(length) if length else None
                if progress:
                    progress(0, expected_size)
                with output.open('wb') as dest:
                    while True:
                        read_timeout=timeout()
                        with _network_io():
                            if conn.sock:
                                conn.sock.settimeout(read_timeout)
                            chunk = res.read1(1024 * 1024)
                        if not chunk:
                            break
                        total += len(chunk)
                        if total > limit:
                            raise HTTPException(413, 'Archive exceeds the size limit.')
                        timeout()
                        dest.write(chunk)
                        if progress:
                            progress(total, expected_size)
                if not total or expected_size is not None and total != expected_size:
                    raise _InterruptedDownload('Archive download was incomplete.')
                return name
            finally:
                conn.close()
        except _InterruptedDownload as error:
            cause = error.__cause__
            permanent = isinstance(cause, (ssl.SSLCertVerificationError, UnicodeError, http.client.InvalidURL))
            if attempt >= max_attempts or permanent:
                if isinstance(cause, http.client.IncompleteRead):
                    total += len(cause.partial)
                received = str(total) if expected_size is None else f'{total} of {expected_size}'
                detail = f'{host}: {error} (attempt {attempt}, received {received} bytes).'
                raise HTTPException(502, detail) from None
            time.sleep(min(0.5 * attempt, timeout()))
            attempt += 1
    raise HTTPException(400, 'Too many redirects from the archive host.')
