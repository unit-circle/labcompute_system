"""Use an existing SSH profile with a disposable linux_project_links fixture."""
import argparse
import base64
import contextlib
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import socket
import socketserver
import subprocess
import threading
import time
from websockets.sync.client import connect

def unused_port():
    with socket.socket() as sock:
        sock.bind(('127.0.0.1',0))
        return sock.getsockname()[1]

class ProxyProbe(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.end_headers()
        self.wfile.write(self.server.marker.encode())
    def log_message(self,*args):
        pass

class SocksProbe(socketserver.StreamRequestHandler):
    def handle(self):
        # Fixed test response for one hostname. No upstream connection.
        if self.rfile.read(1)!=b'\x05':
            return
        count=self.rfile.read(1)
        if not count:return
        self.rfile.read(count[0])
        self.wfile.write(b'\x05\x00')
        if self.rfile.read(4)!=b'\x05\x01\x00\x03':return
        domain=self.rfile.read(self.rfile.read(1)[0])
        if domain!=b'qa.invalid':return
        self.rfile.read(2)
        self.wfile.write(b'\x05\x00\x00\x01'+bytes(6))
        while self.rfile.readline().strip():pass
        self.wfile.write(b'HTTP/1.0 200 OK\r\nContent-Length: 9\r\n\r\nSOCKS-YES')


class Client:
    def __init__(self,exe,profile,data):
        self.data=data
        self.process=subprocess.Popen([exe,profile],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
        self.send(data)
        self.port=int(self.process.stdout.readline())
        self.browser=unused_port()
        self.proxy=ThreadingHTTPServer(('127.0.0.1',0),ProxyProbe)
        self.proxy.marker='proxy-'+str(self.browser)
        threading.Thread(target=self.proxy.serve_forever,daemon=True).start()
        self.headers={'Authorization':'token '+data['token']}
    def send(self,value):
        self.process.stdin.write(json.dumps(value)+'\n')
        self.process.stdin.flush()
    def mode(self,value,expect='READY',browser=None,protocol='http',proxy_port=None):
        self.send(dict(Mode=value,ProxyPort=proxy_port or self.proxy.server_port,ProjectPort=17890,
                       BrowserPort=browser or self.browser,ServicePort=18901,Protocol=protocol))
        result=self.process.stdout.readline().strip()
        assert result.startswith(expect),(value,result)
    def command(self,code):
        # Start a fresh terminal to pick up the current session environment.
        conn=http.client.HTTPConnection('127.0.0.1',self.port,timeout=10)
        conn.request('POST','/api/terminals',body='{}',headers=dict(self.headers,**{'Content-Type':'application/json'}))
        res=conn.getresponse();assert res.status==200,res.status
        name=json.load(res)['name'];conn.close()
        with connect(f'ws://127.0.0.1:{self.port}/terminals/websocket/{name}',additional_headers=self.headers,proxy=None,close_timeout=1) as ws:
            encoded=base64.b64encode(code.encode()).decode()
            ws.send(json.dumps(['stdin',"python -c \"import base64; exec(base64.b64decode('"+encoded+"'))\"\n"]))
            output=''
            while 'QA-DONE' not in output:
                event=json.loads(ws.recv(timeout=15))
                if event[0]=='stdout':
                    output+=event[1]
                if 'Traceback (most recent' in output:
                    raise AssertionError(output[-900:])
        return output
    def service(self):
        for _ in range(15):
            try:
                conn=http.client.HTTPConnection('127.0.0.1',self.browser,timeout=3)
                conn.request('GET','/identity.txt');res=conn.getresponse()
                result=res.read().decode();conn.close()
                if res.status==200:return result
            except OSError:
                pass
            time.sleep(.1)
        raise RuntimeError('Project service unavailable')
    def cleanup(self):
        self.process.stdin.write('END\n');self.process.stdin.flush()
        self.process.wait(timeout=10)
        self.proxy.shutdown();self.proxy.server_close()

def check(cli,mode):
    cli.mode(mode)
    if mode in ('reverse','both'):
        out=cli.command("import os,urllib.request;assert os.environ['PIP_INDEX_URL']=='https://pypi.org/simple/';print(urllib.request.urlopen('http://qa.invalid/probe',timeout=5).read().decode());print('QA-DONE')")
        assert cli.proxy.marker in out
    else:
        cli.command("import os;assert not os.getenv('http_proxy') and os.environ['PIP_INDEX_URL'].startswith('http://127.0.0.1:');print('QA-DONE')")
    if mode in ('local','both'):
        assert cli.service()==cli.proxy.marker
    else:
        with socket.socket() as sock:
            assert sock.connect_ex(('127.0.0.1',cli.browser))!=0

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--live-http-proxy',type=int)
    parser.add_argument('profile');parser.add_argument('command');parser.add_argument('--exe',default='.build/ProjectLinkWindowTest.exe')
    args=parser.parse_args()
    profile=json.loads(Path(args.profile).read_text(encoding='utf-8-sig'))
    ssh=['ssh','-F',profile['configFile'],'-i',profile['identityFile'],'-p',str(profile['port']),'-o','BatchMode=yes',
         '-o','StrictHostKeyChecking=yes','-o','ClearAllForwardings=yes',profile['user']+'@'+profile['host']]
    proc=subprocess.Popen(ssh+[args.command],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
    try:
        packet=next((line for line in proc.stdout if line.startswith('CONNECT ')),None)
        if not packet:raise RuntimeError('No managed fixture')
        sessions=json.loads(packet[8:])
        with contextlib.ExitStack() as cleanup:
            clients=[]
            for name in ('alice','bob'):
                cli=Client(args.exe,args.profile,sessions[name]);clients.append(cli);cleanup.callback(cli.cleanup)
                cli.command("from pathlib import Path;import subprocess;Path('identity.txt').write_text("+repr(cli.proxy.marker)+");subprocess.Popen(['python','-m','http.server','18901','--bind','127.0.0.1'],stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,start_new_session=True);print('QA-DONE')")
            a,b=clients
            for mode in ('direct','reverse','local','both'):
                check(a,mode);print('PASS',mode,flush=True)
            check(b,'both')
            assert a.service()!=b.service()
            with socket.socket() as busy:
                busy.bind(('127.0.0.1',0));busy.listen()
                a.mode('local',expect='FAILED',browser=busy.getsockname()[1])
            check(a,'direct')
            assert b.service()==b.proxy.marker
            a.mode('reverse',expect='FAILED',proxy_port=unused_port())
            with socketserver.ThreadingTCPServer(('127.0.0.1',0),SocksProbe) as socks:
                threading.Thread(target=socks.serve_forever,daemon=True).start()
                try:
                    a.mode('reverse',protocol='socks5h',proxy_port=socks.server_address[1])
                    out=a.command("import subprocess;print(subprocess.check_output(['curl','-fsS','--max-time','5','http://qa.invalid/probe']).decode());print('QA-DONE')")
                    assert 'SOCKS-YES' in out
                    print('PASS SOCKS5 remote name resolution and response',flush=True)
                finally:
                    a.mode('direct');socks.shutdown()
            if args.live_http_proxy:
                a.mode('reverse',proxy_port=args.live_http_proxy)
                result=a.command("import subprocess;code=subprocess.check_output(['curl','-sS','--max-time','8','-o','/dev/null','-w','%{http_code}','https://api.openai.com/v1/models']).decode();print('OpenAI status',code);print('QA-DONE')")
                assert 'OpenAI status 401' in result
                print('PASS authenticated TLS route to OpenAI through desktop proxy, HTTP 401 without API key',flush=True)
                a.mode('direct')
            print('PASS two accounts, port conflict, switch to direct, other session remains connected',flush=True)
    finally:
        if proc.poll() is None:
            proc.stdin.write('done\n');proc.stdin.flush()
        proc.wait(timeout=30)

if __name__=='__main__':
    main()
