"""Exercise the socket broker with no host service, real credentials or OS actions."""
import io
import json
from pathlib import Path
import runpy
import struct
import unittest
from unittest.mock import MagicMock, Mock, patch


class TestPowerBroker(unittest.TestCase):
    def setUp(self):
        script=Path(__file__).resolve().parents[1]/'deploy/portal/labcompute-power-control.py'
        with patch.dict('sys.modules',{'pwd':Mock()}):
            self.main=runpy.run_path(str(script))['main']

    def request(self,action,*,enabled=False,uid=1001,pid=71,exit_code=0):
        peer=MagicMock()
        peer.getsockopt.return_value=struct.pack('3i',pid,uid,1001)
        peer.makefile.return_value=io.BytesIO(json.dumps({'action':action}).encode()+b'\n')
        transport=MagicMock()
        transport.socket.return_value.__enter__.return_value=peer
        os=Mock(environ={'PORTAL_UID':'1001','PORTAL_UNIT':'test.service'})
        os.path.isfile.return_value=enabled
        commands=[]
        def run(args,**kwargs):
            if args[:3]==['/usr/bin/systemctl','--user','show']:
                return Mock(returncode=0,stdout=b'71\n')
            commands.append(args)
            return Mock(returncode=exit_code)
        with patch.dict(self.main.__globals__,{'socket':transport,'os':os,'subprocess':Mock(run=run),
                                             'open':Mock(side_effect=AssertionError('Unexpected password read'))}):
            self.main()
        return commands,peer.sendall.call_args.args[0] if peer.sendall.called else None

    def test_probes_never_change_power(self):
        self.assertEqual(self.request('probe'),([],b'OK\n'))
        self.assertEqual(self.request('probe-confirmed-poweroff'),([],None))
        self.assertEqual(self.request('probe-confirmed-poweroff',enabled=True),([],b'OK\n'))

    def test_explicit_policy_only_allows_the_authorized_portal_to_power_off(self):
        for options in ({},{'enabled':True,'uid':1002},{'enabled':True,'pid':72}):
            self.assertEqual(self.request('confirmed-poweroff',**options),([],None))
        for action in ('poweroff','reboot','confirmed-reboot','unexpected'):
            self.assertEqual(self.request(action,enabled=True),([],None))
        command=[['/usr/bin/systemctl','--no-block','poweroff']]
        self.assertEqual(self.request('confirmed-poweroff',enabled=True),(command,b'OK\n'))
        self.assertEqual(self.request('confirmed-poweroff',enabled=True,exit_code=1),(command,b'ERROR\n'))
