#!/usr/bin/python3
"""Issue a long-lived, tunnel-only SSH invitation or serve one forced relay command."""
import argparse
import base64
import fcntl
import hashlib
import hmac
import json
import os
from pathlib import Path
import pwd
import re
import secrets
import socket
import sys
import threading

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

MAGIC = b'LabCompute Connect\x01'
ROOT = Path.home()/'.ssh'/'labcompute-connect'
CONTEXT = b'LabCompute relay identity v1'


def encode(data):
    return base64.urlsafe_b64encode(data).decode().rstrip('=')


def decode(data):
    return base64.urlsafe_b64decode(data + '=' * (-len(data) % 4))


def site_key(create=False):
    path = ROOT/'seal.key'
    if create:
        ROOT.mkdir(mode=0o700, parents=True, exist_ok=True)
        try:
            with path.open('xb') as stream:
                stream.write(secrets.token_bytes(32))
        except FileExistsError:
            pass
    return path.read_bytes()


def issue(args):
    if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9.:-]{0,252}',args.host):
        raise ValueError('Invalid SSH host')
    if not all(0 < p < 65536 for p in (args.ssh_port,args.portal_port)):
        raise ValueError('Invalid port')
    hostkey = Path('/etc/ssh/ssh_host_ed25519_key.pub').read_text().split()
    if hostkey[0] != 'ssh-ed25519':
        raise ValueError('An Ed25519 host key is required')
    user = pwd.getpwuid(os.getuid()).pw_name
    key = site_key(True)
    seed = secrets.token_bytes(32)
    identity = Ed25519PrivateKey.from_private_bytes(hmac.digest(seed,CONTEXT,'sha256'))
    pub = identity.public_key().public_bytes(serialization.Encoding.OpenSSH,serialization.PublicFormat.OpenSSH)
    nonce = secrets.token_bytes(12)
    config = json.dumps({'host':args.host,'user':user,'portal':args.portal_port,'format':1}).encode()
    permit = encode(nonce+AESGCM(key).encrypt(nonce,config,MAGIC))
    fingerprint = hashlib.sha256(permit.encode()).hexdigest()
    # A client must locate SSH before the site can open the sealed routing configuration.
    header = json.dumps(dict(host=args.host,user=user,port=args.ssh_port,hostkey=hostkey[1],
                            seed=encode(seed),public=pub.decode().split()[1],permit=permit)).encode()
    script = Path(__file__).resolve()
    if not re.fullmatch(r'[/A-Za-z0-9_.-]+',str(script)):
        raise ValueError('Install the relay in a stable path without shell metacharacters')
    command = f'/usr/bin/python3 -I {script} relay {fingerprint}'
    entry = b'restrict,command="'+command.encode()+b'" '+pub+b' labcompute-'+fingerprint[:12].encode()+b'\n'
    output = Path(args.output)
    # Publish the invitation only after its restricted key has been appended.
    with output.open('xb') as invite:
        try:
            with (Path.home()/'.ssh'/'authorized_keys').open('ab+') as keys:
                fcntl.flock(keys,fcntl.LOCK_EX)
                keys.seek(0,os.SEEK_END)
                if keys.tell():
                    keys.seek(-1,os.SEEK_END)
                    if keys.read(1)!=b'\n':
                        keys.write(b'\n')
                keys.write(entry)
                keys.flush()
                os.fsync(keys.fileno())
            invite.write(MAGIC+b'\n'+base64.b64encode(header))
        except BaseException:
            output.unlink(missing_ok=True)
            raise
    print('Issued invitation. Revocation label: labcompute-'+fingerprint[:12])


def relay(fingerprint):
    words = os.environ.get('SSH_ORIGINAL_COMMAND','').split()
    if not 2 <= len(words) <= 3 or len(words[1])>4096:
        return 1
    action, ticket = words[:2]
    if not hmac.compare_digest(hashlib.sha256(ticket.encode()).hexdigest(),fingerprint):
        return 1
    wire = decode(ticket)
    config = json.loads(AESGCM(site_key()).decrypt(wire[:12],wire[12:],MAGIC))
    if action=='portal' and len(words)==2:
        dest = socket.create_connection(('127.0.0.1',config['portal']),timeout=8)
    elif action=='notebook' and len(words)==3 and re.fullmatch(
            rf'/run/(?:user/{os.getuid()}|labcompute-ide)/lc-ide-[0-9a-f]{{32}}\.sock',words[2]):
        dest = socket.socket(socket.AF_UNIX)
        dest.connect(words[2])
    else:
        return 1
    with dest:
        dest.settimeout(None)
        def upload():
            try:
                while data:=os.read(0,65536):
                    dest.sendall(data)
                dest.shutdown(socket.SHUT_WR)
            except OSError:
                pass
        threading.Thread(target=upload,daemon=True).start()
        out=sys.stdout.buffer
        while data:=dest.recv(65536):
            out.write(data)
            out.flush()
    return 0


if __name__=='__main__':
    os.umask(0o077)
    if len(sys.argv)==3 and sys.argv[1]=='relay':
        try:
            sys.exit(relay(sys.argv[2]))
        except Exception:
            sys.exit(1)
    parser=argparse.ArgumentParser()
    parser.add_argument('--host',required=True)
    parser.add_argument('--ssh-port',type=int,default=22)
    parser.add_argument('--portal-port',type=int,default=18748)
    parser.add_argument('--output',required=True)
    issue(parser.parse_args())
