import errno
import hashlib
import json
import os
import ssl
import tempfile
import unittest
import zipfile
from contextlib import ExitStack
from pathlib import Path
from unittest.mock import Mock, call, patch

from fastapi import HTTPException

from labcompute.downloads import fetch_archive
from labcompute.shared_command import plan


def connection(*chunks, length, status=200):
    response = Mock(status=status)
    response.getheader.side_effect = {'Content-Length': str(length)}.get
    response.read1.side_effect = [*chunks, b'']
    result = Mock()
    result.getresponse.return_value = response
    return result


class DownloadRetryTests(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        self.temp = Path(stack.enter_context(tempfile.TemporaryDirectory()))
        hosts = 'pypi.org,files.pythonhosted.org'
        stack.enter_context(patch.dict(os.environ, {'LABCOMPUTE_DOWNLOAD_HOSTS': hosts}))
        self.resolve = stack.enter_context(patch('labcompute.downloads.public_addresses', return_value=['1.1.1.1']))
        self.https = stack.enter_context(patch('labcompute.downloads.VerifiedHTTPS'))
        stack.enter_context(patch('labcompute.downloads.time.sleep'))

    def test_resolver_retries_only_truncated_metadata(self):
        filename = 'lc_fixture-1.0-py3-none-any.whl'
        metadata = b'Metadata-Version: 2.1\nName: lc-fixture\nVersion: 1.0\n\n'
        digest = hashlib.sha256(metadata).hexdigest()
        index = json.dumps({'files': [{
            'filename': filename,
            'url': 'https://files.pythonhosted.org/' + filename,
            'hashes': {'sha256': '0' * 64},
            'core-metadata': {'sha256': digest},
        }]}).encode()
        registry = connection(index, length=len(index))
        truncated = connection(metadata[:11], length=len(metadata))
        complete = connection(metadata, length=len(metadata))
        self.https.side_effect = [registry, truncated, complete]

        wheels = plan('pip install lc-fixture==1.0', self.temp)

        self.assertEqual([(wheel.filename, wheel.metadata_digest) for wheel in wheels], [(filename, digest)])
        self.assertEqual(self.resolve.call_args_list, [call('pypi.org'), call('files.pythonhosted.org'),
                                                      call('files.pythonhosted.org')])
        for upstream, path in ((registry, '/simple/lc-fixture/'), (truncated, '/' + filename + '.metadata'),
                               (complete, '/' + filename + '.metadata')):
            self.assertEqual(upstream.request.call_count, 1)
            self.assertEqual(upstream.request.call_args.args[:2], ('GET', path))
            upstream.close.assert_called_once()

    def test_connect_timeout_can_recover(self):
        unavailable = Mock()
        unavailable.connect.side_effect = TimeoutError('Connection timed out')
        self.https.side_effect = [unavailable, connection(b'ok', length=2)]
        output = self.temp / 'download'
        name = fetch_archive('https://files.pythonhosted.org/file.whl', output, 1024, retry=True)
        self.assertEqual((name, output.read_bytes()), ('file.whl', b'ok'))
        unavailable.close.assert_called_once()

    def test_wheel_restarts_progress_after_truncation_and_503(self):
        wheel = self.temp / 'lc_fixture-1.0-py3-none-any.whl'
        info = 'lc_fixture-1.0.dist-info/'
        with zipfile.ZipFile(wheel, 'w') as archive:
            archive.writestr(info + 'METADATA', 'Metadata-Version: 2.1\nName: lc-fixture\nVersion: 1.0\n')
            archive.writestr(info + 'WHEEL', 'Wheel-Version: 1.0\nRoot-Is-Purelib: true\nTag: py3-none-any\n')
            archive.writestr(info + 'RECORD', ''.join(info + name + ',,\n' for name in ('METADATA', 'WHEEL', 'RECORD')))
        body = wheel.read_bytes()
        total = len(body)
        self.https.side_effect = [connection(body[:17], length=total), connection(length=0, status=503),
                                  connection(body, length=total)]
        output = self.temp / 'download'
        progress = Mock()

        name = fetch_archive('https://files.pythonhosted.org/' + wheel.name, output, total, progress=progress, retry=True)

        self.assertEqual(self.https.call_count, 3)
        self.assertEqual(progress.call_args_list, [call(0, total), call(17, total), call(0, total), call(total, total)])
        self.assertEqual((name, output.read_bytes()), (wheel.name, body))

    def test_local_write_error_does_not_retry_the_request(self):
        upstream = connection(b'body', length=4)
        self.https.side_effect = [upstream]
        with patch.object(Path, 'open') as open_output:
            destination = open_output.return_value.__enter__.return_value
            destination.write.side_effect = OSError(errno.ENOSPC, 'No space left on device')
            with self.assertRaises(OSError) as failure:
                fetch_archive('https://files.pythonhosted.org/file.whl', self.temp / 'download', 512, retry=True)
        self.assertEqual(failure.exception.errno, errno.ENOSPC)
        destination.write.assert_called_once_with(b'body')
        self.https.assert_called_once()
        upstream.close.assert_called_once()

    def test_final_read_failure_reports_host_reason_and_last_byte_count(self):
        partial = b'partial-input'
        self.https.side_effect = [connection(partial, ConnectionResetError('peer closed'), length=500)
                                  for _ in range(3)]
        with self.assertRaises(HTTPException) as failure:
            fetch_archive('https://files.pythonhosted.org/data?signature=private-fixture',
                          self.temp / 'download', 1024, retry=True)
        self.assertEqual(self.https.call_count, 3)
        self.assertEqual(failure.exception.status_code, 502)
        detail = failure.exception.detail
        self.assertIn('files.pythonhosted.org', detail)
        self.assertIn('ConnectionResetError', detail)
        self.assertRegex(detail, r'\b13\b')
        self.assertNotIn('private-fixture', detail)

    def test_permanent_failure_does_not_retry(self):
        bad_certificate = Mock()
        bad_certificate.connect.side_effect = ssl.SSLCertVerificationError('Invalid certificate')
        for description, upstream in [('certificate', bad_certificate), ('size', connection(length=1025)),
                                      ('missing file', connection(length=0, status=404))]:
            with self.subTest(reason=description):
                self.https.reset_mock()
                self.https.side_effect = [upstream]
                with self.assertRaises(HTTPException):
                    fetch_archive('https://files.pythonhosted.org/file.whl', self.temp / 'data', 1024, retry=True)
                self.https.assert_called_once()
                upstream.close.assert_called_once()
