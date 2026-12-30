"""Run with python -B tests/windows_chassis_tls.py <DesktopChassisTlsTest.exe>.

Build the test and desktop/windows/ChassisPower.cs together with .NET Framework
csc /r:System.Net.Http.dll /r:System.Web.Extensions.dll. Requires cryptography.
"""
import _winapi
import base64
import ctypes
from datetime import datetime, timedelta, timezone
from http.client import parse_headers
from ipaddress import ip_address
from pathlib import Path
import socket
import ssl
import subprocess
import sys
import threading
import uuid

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa


def pem_pipe(data):
    # SSLContext needs paths. Supply one-shot Windows pipes so keys never reach disk.
    path = r'\\.\pipe\labcompute-tls-' + uuid.uuid4().hex
    handle = _winapi.CreateNamedPipe(path, _winapi.PIPE_ACCESS_DUPLEX, 0, 1, 8192, 8192, 0, 0)

    def write():
        try:
            _winapi.ConnectNamedPipe(handle, False)
            _winapi.WriteFile(handle, data)
            ctypes.windll.kernel32.FlushFileBuffers(ctypes.c_void_p(handle))
        finally:
            _winapi.CloseHandle(handle)

    threading.Thread(target=write, daemon=True).start()
    return path


def identity(expired=False):
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, 'fixture')])
    now = datetime.now(timezone.utc) - timedelta(hours=1 if expired else 0)
    cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name)
            .public_key(key.public_key()).serial_number(x509.random_serial_number())
            .not_valid_before(now - timedelta(minutes=1)).not_valid_after(now + timedelta(minutes=10))
            .add_extension(x509.SubjectAlternativeName([x509.IPAddress(ip_address('127.0.0.1'))]), False)
            .sign(key, hashes.SHA256()))
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(
        pem_pipe(cert.public_bytes(serialization.Encoding.PEM)),
        pem_pipe(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                   serialization.NoEncryption())))
    return context, cert.fingerprint(hashes.SHA256()).hex()


def serve(listener, context, allowed, probe):
    sock, _ = listener.accept()
    with sock:
        sock.settimeout(5)
        try:
            with context.wrap_socket(sock, server_side=True) as tls:
                # Schannel may finish TLS before the .NET validation callback runs.
                # Even one byte of HTTP on a rejected connection is a failure.
                if not allowed:
                    if tls.recv(1):
                        raise AssertionError('HTTP data reached an untrusted peer')
                    return
                with tls.makefile('rb') as stream:
                    path = b'/redfish/v1/' if probe else b'/redfish/v1/Systems/node'
                    if stream.readline() != b'GET ' + path + b' HTTP/1.1\r\n':
                        raise AssertionError('unexpected Redfish request')
                    headers = parse_headers(stream)
                    if probe:
                        if 'Authorization' in headers or 'Cookie' in headers:
                            raise AssertionError('certificate probe sent credentials')
                    elif headers.get('Authorization') != 'Basic ' + base64.b64encode(b'fixture:fake').decode('ascii'):
                        raise AssertionError('missing fixture credentials')
                if probe == 'forbidden':
                    tls.sendall(b'HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
                    return
                body = b'{"RedfishVersion":"1.8.0"}' if probe else b'{"Name":"Fixture","PowerState":"Off"}'
                tls.sendall(b'HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Type: application/json\r\n'
                            b'Content-Length: %d\r\n\r\n' % len(body) + body)
        except (ssl.SSLError, ConnectionError):
            if allowed:
                raise


def run(exe):
    first, pin = identity()
    second, replacement = identity()
    expired, expired_pin = identity(expired=True)
    cases = [
        ('untrusted by default', first, '', False),
        ('matching SHA-256', first, pin, True),
        ('certificate verification without credentials', first, 'probe:' + pin, True),
        ('anonymous probe forbidden', first, 'forbidden:' + pin, True),
        ('expired even with matching SHA-256', expired, expired_pin, False),
        ('default after pinned client', first, '', False),
        ('wrong SHA-256', first, replacement, False),
        ('original certificate', first, pin, True),
        ('certificate changed on same client', second, 'reuse', False),
        ('matching replacement SHA-256', second, replacement, True),
    ]
    with socket.create_server(('127.0.0.1', 0)) as listener:
        listener.settimeout(10)
        command = [str(Path(exe).resolve()), str(listener.getsockname()[1])]
        with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as client:
            for label, context, value, allowed in cases:
                client.stdin.write(value + '\n')
                client.stdin.flush()
                serve(listener, context, allowed, value.partition(':')[0] if ':' in value else '')
                result = client.stdout.readline().strip()
                if result != ('accepted' if allowed else 'rejected'):
                    raise AssertionError((label, result))
                print('PASS', label)
            client.stdin.close()
            if client.wait(timeout=10):
                raise RuntimeError('Redfish client failed')


if __name__ == '__main__':
    run(sys.argv[1])
