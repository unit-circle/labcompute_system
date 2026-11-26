"""Loopback-only, static demo. Never serve arbitrary paths in the development checkout."""
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from .web_assets import DEMO

WEB=Path(__file__).resolve().parents[1]


class Demo(SimpleHTTPRequestHandler):
    def send_head(self):
        name=urlsplit(self.path).path
        if name=='/':
            self.path='/index.html'
        elif name[1:] not in DEMO or not name.startswith('/'):
            self.send_error(404)
            return None
        return super().send_head()

    def translate_path(self,path):
        return str(WEB/urlsplit(path).path.lstrip('/'))


if __name__=='__main__':
    with ThreadingHTTPServer(('127.0.0.1',18746),Demo) as server:
        server.serve_forever()
