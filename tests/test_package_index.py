import io
import json
import unittest
from unittest.mock import Mock, patch

from labcompute.package_index import PackageIndex


class ProjectPackageIndexTests(unittest.TestCase):
    def test_pip_index_and_wheel_use_the_shared_connection(self):
        wheel_path = '/packages/example-1.0-py3-none-any.whl'
        index = {'files': [{'url': 'https://files.pythonhosted.org' + wheel_path}]}
        cases = [
            ('pypi.org', '/simple/example/', json.dumps(index).encode(), 'application/vnd.pypi.simple.v1+json'),
            ('files.pythonhosted.org', wheel_path, b'wheel contents', '*/*'),
        ]
        for host, path, content, accept in cases:
            with self.subTest(host=host), patch('labcompute.package_index.connect_package_host') as connect:
                handler = Mock(path=path, wfile=io.BytesIO())
                upstream = connect.return_value
                response = upstream.getresponse.return_value
                response.status = 200
                response.read.side_effect = io.BytesIO(content).read
                response.getheader.return_value = str(len(content))

                PackageIndex.do_GET(handler)

                connect.assert_called_once()
                connected_host, timeout = connect.call_args.args
                self.assertEqual((connected_host, timeout()), (host, 15))
                upstream.request.assert_called_once_with('GET', path, headers={'Accept': accept})
                upstream.close.assert_called_once()
                handler.send_response.assert_called_once_with(200)
                handler.send_error.assert_not_called()
                if path == wheel_path:
                    self.assertEqual(handler.wfile.getvalue(), content)
                else:
                    self.assertEqual(json.loads(handler.wfile.getvalue())['files'], [{'url': wheel_path}])
