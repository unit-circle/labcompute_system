"""Desktop forwarding endpoints loaded only inside a private project notebook."""
import asyncio
import hmac
import os
import secrets
import json
from pathlib import Path

from tornado import web, websocket


class Session:
    def __init__(self, token):
        self.token = token
        self.run = None
        self.starting = False
        self.run_task = None
        self.control = None
        self.listener = None
        self.pending = {}
        self.streams = set()
        self.service = 0
        self.lease = None
        self.previous_env = {}

    def release(self, owner):
        if self.control is not owner:
            return
        self.control = None
        self.lease = None
        if self.listener:
            self.listener.close()
            self.listener = None
        for _, writer in self.pending.values():
            writer.close()
        self.pending.clear()
        for stream in list(self.streams):
            stream.close()
        self.streams.clear()
        for key, value in self.previous_env.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        self.previous_env.clear()

    def proxy_env(self, endpoint):
        values = dict(http_proxy=endpoint, https_proxy=endpoint, all_proxy=endpoint,
                      no_proxy='localhost,127.0.0.1,::1')
        values.update({key.upper(): value for key,value in values.items()})
        values['PIP_INDEX_URL'] = 'https://pypi.org/simple/'
        for key, value in values.items():
            self.previous_env[key] = os.environ.get(key)
            os.environ[key] = value

    async def accepted(self, reader, writer):
        if self.control is None or len(self.pending)+len(self.streams)>=64:
            writer.close()
            return
        ident = secrets.token_hex(16)
        self.pending[ident] = reader, writer
        try:
            await self.control.write_message(ident)
            await asyncio.sleep(12)
        except websocket.WebSocketClosedError:
            pass
        finally:
            if self.pending.pop(ident,None):
                writer.close()


class Authenticated(websocket.WebSocketHandler):
    def initialize(self, state):
        self.state = state

    def prepare(self):
        supplied = self.request.headers.get('Authorization', '')
        if (self.request.headers.get('Origin') or
                not hmac.compare_digest(supplied.encode(), ('token '+self.state.token).encode())):
            raise web.HTTPError(403)

    def get_compression_options(self):
        return None


class Control(Authenticated):
    async def open(self):
        state = self.state
        if state.control is not None:
            self.close(1008, 'Session already connected')
            return
        state.control = self
        state.lease = secrets.token_hex(24)
        try:
            mode = self.get_argument('mode')
            if mode not in ('reverse','local','both'):
                raise ValueError()
            if mode in ('local','both'):
                state.service = self.port('service')
            else:
                state.service = 0
            if mode in ('reverse','both'):
                port = self.port('listen')
                protocol = self.get_argument('protocol')
                if protocol not in ('http','socks5h') or port == state.service:
                    raise ValueError()
                listener = await asyncio.start_server(state.accepted, '127.0.0.1', port)
                if state.control is not self:
                    listener.close()
                    return
                state.listener = listener
                state.proxy_env(f'{protocol}://127.0.0.1:{port}')
            await self.write_message(state.lease)
        except (ValueError, OSError, web.HTTPError):
            state.release(self)
            self.close(1008, 'Invalid configuration or project port busy')

    def port(self, name):
        value = int(self.get_argument(name))
        if not 1 <= value <= 65535:
            raise ValueError()
        return value

    def on_message(self, message):
        self.close(1003)

    def on_close(self):
        self.state.release(self)


class Stream(Authenticated):
    writer = None
    task = None

    async def open(self, kind):
        state = self.state
        lease = state.lease
        if (not lease or not hmac.compare_digest(self.request.headers.get('X-LabCompute-Link',''),lease)
                or len(state.streams)>=64):
            self.close(1008)
            return
        state.streams.add(self)
        try:
            if kind == 'service' and state.service:
                reader, self.writer = await asyncio.wait_for(asyncio.open_connection('127.0.0.1',state.service), 4)
            elif kind == 'proxy':
                reader, self.writer = state.pending.pop(self.get_argument('id'))
            else:
                raise ValueError()
            if state.lease != lease or not self.ws_connection:
                self.writer.close()
                return
            self.task = asyncio.create_task(self.pump(reader))
        except (OSError, ValueError, KeyError, asyncio.TimeoutError):
            self.close(1011, 'Project endpoint unavailable')

    async def pump(self, reader):
        try:
            while data := await reader.read(32768):
                await self.write_message(data,binary=True)
        except (OSError, websocket.WebSocketClosedError):
            pass
        finally:
            self.close()

    async def on_message(self, message):
        if not self.writer or not isinstance(message,bytes) or len(message)>65536:
            self.close(1003)
            return
        try:
            self.writer.write(message)
            await self.writer.drain()
        except OSError:
            self.close()

    def on_close(self):
        self.state.streams.discard(self)
        if self.task:
            self.task.cancel()
        if self.writer:
            self.writer.close()


class ScriptRun(web.RequestHandler):
    """One interactive script per project session. This handler lives inside bwrap."""
    def initialize(self, state):
        self.state = state

    def prepare(self):
        auth = self.request.headers.get('Authorization', '')
        if self.request.headers.get('Origin') or not hmac.compare_digest(
                auth.encode(), ('token ' + self.state.token).encode()):
            raise web.HTTPError(403)

    def check_xsrf_cookie(self):
        # The portal uses explicit per-session token authentication over its private socket.
        self.prepare()

    def get(self, ident):
        run = self.state.run
        if not run or run['id'] != ident:
            raise web.HTTPError(404)
        self.finish(self.snapshot(run))

    @staticmethod
    def snapshot(run):
        return dict(id=run['id'], output=run['output'].decode('utf-8', 'replace'),
                    truncated=run['truncated'], exit_code=run['code'], python=run['python'])

    async def collect(self, run, process):
        try:
            while chunk := await process.stdout.read(8192):
                run['output'].extend(chunk)
                if len(run['output']) > 65536:
                    del run['output'][:-65536]
                    run['truncated'] = True
        finally:
            run['code'] = await process.wait()

    async def post(self, ident):
        run = self.state.run
        if run and run['id'] == ident:
            self.finish(self.snapshot(run))
            return
        if self.state.starting or run and run['code'] is None:
            raise web.HTTPError(409)
        name = json.loads(self.request.body)['path']
        root = Path('/workspace')
        script = (root / name).resolve()
        if not script.is_relative_to(root) or script.suffix.lower() != '.py' or not script.is_file():
            raise web.HTTPError(422)
        python = os.path.join(os.environ['VIRTUAL_ENV'], 'bin', 'python')
        self.state.starting = True
        try:
            proc = await asyncio.create_subprocess_exec(
                python, '-u', str(script), cwd=root, stdin=asyncio.subprocess.DEVNULL,
                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT,
                env={k:v for k,v in os.environ.items() if k != 'JUPYTER_TOKEN'})
            run = dict(id=ident, python=python, output=bytearray(), code=None, truncated=False)
            self.state.run = run
            self.state.run_task = asyncio.create_task(self.collect(run, proc))
            self.finish(self.snapshot(run))
        finally:
            self.state.starting = False


def _jupyter_server_extension_points():
    return [{'module':'project_link'}]


def _load_jupyter_server_extension(serverapp):
    state = Session(os.environ['JUPYTER_TOKEN'])
    serverapp.web_app.add_handlers('.*$', [
        (r'/labcompute/run/([a-f0-9-]{36})', ScriptRun, dict(state=state)),
        (r'/labcompute/link/control', Control, dict(state=state)),
        (r'/labcompute/link/(service|proxy)', Stream, dict(state=state))
    ])
