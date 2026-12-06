"""Read-only PyPI index for project sessions without a host network interface."""
import http.server
import json
import re
import socketserver
import threading
from urllib.parse import urlsplit

from .downloads import public_addresses, VerifiedHTTPS


class PackageIndex(http.server.BaseHTTPRequestHandler):
    timeout = 25

    def log_message(self, *args):
        pass

    def do_GET(self):
        index = re.fullmatch(r'/simple/[a-zA-Z0-9._-]{1,200}/?', self.path)
        if index:
            host, path = 'pypi.org', self.path.rstrip('/') + '/'
        elif re.fullmatch(r'/packages/[a-zA-Z0-9._/+%~-]+', self.path) and '..' not in self.path and len(self.path) < 2048:
            host, path = 'files.pythonhosted.org', self.path
        else:
            self.send_error(404)
            return
        conn = None
        sent = False
        try:
            self.connection.settimeout(30)
            for address in public_addresses(host):
                conn = VerifiedHTTPS(host, address, 15)
                try:
                    conn.connect()
                    break
                except OSError:
                    conn.close()
            else:
                raise OSError('Package registry unreachable')
            conn.request('GET', path, headers={'Accept': 'application/vnd.pypi.simple.v1+json' if index else '*/*'})
            response = conn.getresponse()
            if response.status != 200:
                self.send_error(response.status)
                return
            if index:
                data = json.loads(response.read(32 * 1024**2))
                files = []
                for item in data['files']:
                    link = urlsplit(item['url'])
                    if link.scheme == 'https' and link.netloc == 'files.pythonhosted.org' and link.path.startswith('/packages/'):
                        files.append(dict(item, url=link.path))
                body = json.dumps(dict(data, files=files)).encode()
                self.send_response(200)
                self.send_header('Content-Type', 'application/vnd.pypi.simple.v1+json')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                sent = True
                self.wfile.write(body)
            else:
                self.send_response(200)
                self.send_header('Content-Type', 'application/octet-stream')
                if response.getheader('Content-Length'):
                    self.send_header('Content-Length', response.getheader('Content-Length'))
                self.end_headers()
                sent = True
                while chunk := response.read(65536):
                    self.wfile.write(chunk)
        except Exception:
            if not sent and not self.wfile.closed:
                try:
                    self.send_error(502)
                except OSError:
                    pass
        finally:
            if conn:
                conn.close()


if hasattr(socketserver, 'UnixStreamServer'):
    class Registry(socketserver.ThreadingUnixStreamServer):
        daemon_threads = True
        def __init__(self, path):
            self.slots = threading.BoundedSemaphore(4)
            super().__init__(path, PackageIndex)

        def process_request(self, request, address):
            if not self.slots.acquire(blocking=False):
                self.close_request(request)
                return
            super().process_request(request, address)

        def process_request_thread(self, request, address):
            try:
                super().process_request_thread(request, address)
            finally:
                self.slots.release()
