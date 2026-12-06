"""Loopback-only, static demo. Never serve arbitrary paths in the development checkout."""
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from .web_assets import DEMO

WEB=Path(__file__).resolve().parents[1]
BRANDS=WEB/'desktop'/'brands'


class Demo(SimpleHTTPRequestHandler):
    def send_head(self):
        name=urlsplit(self.path).path
        if name=='/':
            self.path='/index.html'
        elif name.startswith('/package-icons/') and name.rsplit('/',1)[-1] in {
            'pytorch.webp','numpy.svg','scipy.svg','pandas.svg','matplotlib.ico','opencv.png','python.png','jupyter.svg'
        } and name.count('/') == 2:
            pass
        elif name[1:] not in DEMO or not name.startswith('/'):
            self.send_error(404)
            return None
        return super().send_head()

    def translate_path(self,path):
        name=urlsplit(path).path
        if name.startswith('/package-icons/'):
            return str(BRANDS/name.rsplit('/',1)[-1])
        return str(WEB/name.lstrip('/'))


if __name__=='__main__':
    with ThreadingHTTPServer(('127.0.0.1',18746),Demo) as server:
        server.serve_forever()
