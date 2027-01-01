#!/usr/bin/python3
"""Socket-activated broker. Only the configured portal MainPID may invoke a host action."""
import os
import json
import hashlib
import hmac
import pwd
import socket
import struct
import subprocess
import sys


# Disabled unless explicitly provisioned in the root-only policy directory.
CONFIRM_ONLY = '/etc/labcompute-owner-power/confirm-only-poweroff'


def main():
    with socket.socket(fileno=os.dup(0)) as peer:
        peer.settimeout(4)
        pid, uid, _ = struct.unpack('3i', peer.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
        expected = int(os.environ['PORTAL_UID'])
        if uid != expected:
            return
        unit=os.environ['PORTAL_UNIT']
        user=pwd.getpwuid(uid)
        runtime='/run/user/'+str(uid)
        query=subprocess.run(['/usr/bin/systemctl','--user','show',unit,'-p','MainPID','--value'],
                             user=uid,group=user.pw_gid,extra_groups=[],capture_output=True,timeout=3,
                             env={'PATH':'/usr/bin:/bin','XDG_RUNTIME_DIR':runtime,'DBUS_SESSION_BUS_ADDRESS':'unix:path='+runtime+'/bus'})
        if query.returncode:
            print('Cannot read the portal MainPID from its user service manager.',file=sys.stderr)
            return
        if query.stdout.strip()!=str(pid).encode():
            return
        with peer.makefile('rb') as data:
            payload=json.loads(data.readline(8193))
        action=payload['action']
        if action=='probe':
            peer.sendall(b'OK\n')
            return
        if action in ('probe-confirmed-poweroff','confirmed-poweroff'):
            if not os.path.isfile(CONFIRM_ONLY):
                return
            if action=='probe-confirmed-poweroff':
                peer.sendall(b'OK\n')
                return
            command='poweroff'
        elif action in ('poweroff','reboot'):
            password=payload.get('password')
            if not isinstance(password,str) or not 1<=len(password)<=512:
                return
            with open('/etc/labcompute-owner-power/owner.json',encoding='ascii') as file:
                proof=json.load(file)
            actual=hashlib.scrypt(password.encode('utf8'),salt=bytes.fromhex(proof['salt']),n=32768,r=8,p=1,maxmem=96*1024*1024,dklen=32)
            if not hmac.compare_digest(actual,bytes.fromhex(proof['verifier'])):
                return
            command=action
        else:
            return
        result=subprocess.run(['/usr/bin/systemctl','--no-block',command],timeout=5,stdin=subprocess.DEVNULL,
                              stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,env={'PATH':'/usr/bin:/bin'})
        peer.sendall(b'OK\n' if result.returncode==0 else b'ERROR\n')


if __name__=='__main__':
    try:
        main()
    except (OSError,ValueError,subprocess.SubprocessError):
        sys.exit(1)
