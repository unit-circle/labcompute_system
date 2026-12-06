import unittest
from unittest.mock import patch

from fastapi import HTTPException

from labcompute.memory_policy import automatic_memory


class AutomaticNotebookMemoryTest(unittest.TestCase):
    @patch('pathlib.Path.read_text', return_value='MemTotal: 16384000 kB\nMemAvailable: 8192000 kB\n')
    def test_auto_accounts_for_gpu_cap_and_other_sessions(self, _):
        self.assertEqual(automatic_memory(1, 0, 0, 4096), 2048)
        self.assertEqual(automatic_memory(1, 1, 0, 4096), 4096)
        self.assertEqual(automatic_memory(8, 0, 5120, 4096), 1280)
        with self.assertRaises(HTTPException) as error:
            automatic_memory(1, 0, 6400, 4096)
        self.assertEqual(error.exception.status_code, 409)
