import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from labcompute.gpu_software import NodeSoftware, driver_catalog, driver_versions, read_node_software
from labcompute.torch_version import torch_build


class GpuSoftwareTest(unittest.TestCase):
    def test_driver_catalog_keeps_exact_ubuntu_recommendations(self):
        listing = ("driver : nvidia-driver-580-server-open - distro non-free\n"
                   "driver : nvidia-driver-595 - distro non-free recommended\n"
                   "driver : xserver-xorg-video-nouveau - distro free builtin\n")
        with patch("labcompute.gpu_software.find_tool", return_value="/usr/bin/ubuntu-drivers"), \
             patch("labcompute.gpu_software.command", return_value=listing):
            catalog = driver_catalog()
        self.assertEqual(catalog["recommended"], ["nvidia-driver-595"])
        self.assertEqual(catalog["candidates"], ["nvidia-driver-580-server-open", "nvidia-driver-595"])

    def test_driver_api_and_compiler_versions_remain_distinct(self):
        output = {"smi": "DRIVER version : Deprecated\nCUDA version : Deprecated\n"
                         "KMD version : 621.47\nCUDA UMD version : 13.5\n",
                  "compiler": "Cuda compilation tools, release 12.8, V12.8.93"}
        tools = {"nvidia-smi": "smi", "nvcc": "compiler"}
        with patch("labcompute.gpu_software.find_tool", side_effect=tools.get), \
             patch("labcompute.gpu_software.command", side_effect=lambda prog, *args: output[prog]):
            result = read_node_software()
        self.assertEqual((result["driver_version"], result["cuda_driver_max"], result["cuda_toolkit"]),
                         ("621.47", "13.5", "12.8"))

    def test_old_driver_and_independent_missing_fields(self):
        with patch("labcompute.gpu_software.command", return_value="DRIVER version : 535.104.05\nCUDA version : 12.2"):
            self.assertEqual(driver_versions("smi"), ("535.104.05", "12.2"))
        with patch("labcompute.gpu_software.command", side_effect=["", "<s><driver_version>550.1</driver_version>"
                   "<cuda_version>N/A</cuda_version></s>"]):
            self.assertEqual(driver_versions("smi"), ("550.1", None))
        with patch("labcompute.gpu_software.find_tool", return_value=None):
            result = read_node_software()
        self.assertTrue(all(result[name] is None for name in ("driver_version", "cuda_driver_max", "cuda_toolkit")))

    def test_host_readings_are_cached_across_clients_and_expire(self):
        cache = NodeSoftware()
        with patch("labcompute.gpu_software.read_node_software", side_effect=[{"v":1},{"v":2}]) as read, \
             patch("labcompute.gpu_software.time.monotonic", side_effect=[0, 20, 61, 61]):
            cache.snapshot()["v"] = 999
            self.assertEqual(cache.snapshot()["v"], 1)
            self.assertEqual(cache.snapshot()["v"], 2)
            self.assertEqual(read.call_count, 2)

    def test_build_metadata_never_executes_project_code(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            (root / "torch").mkdir()
            version = root / "torch" / "version.py"
            marker = root / "ran"
            version.write_text("from pathlib import Path\nPath(" + repr(str(marker)) + ").touch()\n"
                               "__version__ = '2.7.0+cu128'\ncuda: str = '12.8'\n")
            self.assertEqual(torch_build(root), {"status":"cuda","version":"2.7.0+cu128","cuda":"12.8"})
            self.assertFalse(marker.exists())
            for code, expected in [("cuda=None\n__version__='2.7.0+cpu'","cpu"),
                                   ("cuda=None\nhip='6.3'", "rocm"),("cuda=None","no_cuda"),
                                   ("cuda = compute_version()", "unknown"),("broken syntax", "unknown")]:
                with self.subTest(code=code):
                    version.write_text(code)
                    self.assertEqual(torch_build(root)["status"],expected)
