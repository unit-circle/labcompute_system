import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from fastapi import HTTPException

from labcompute.notebook_cpu import _read_topology, select_session_cpus, session_cpu_limits
from labcompute.notebook_kernel import pin_cpus
from labcompute.ssh_notebooks import SSHNotebooks


class NotebookCPUTests(unittest.TestCase):
    def read_fixture(self, groups, allowed):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for group in groups:
                for cpu in set(group).intersection(allowed):
                    topology = root / f'cpu{cpu}/topology'
                    topology.mkdir(parents=True)
                    (topology / 'thread_siblings_list').write_text(','.join(map(str, group)))
            return _read_topology(tuple(sorted(allowed)), root)

    def test_full_host_spans_56_physical_and_112_logical(self):
        for physical, threads in [(56, 2), (72, 2), (128, 4)]:
            with self.subTest(physical=physical, threads=threads):
                groups = [tuple(core + lane*physical for lane in range(threads)) for core in range(physical)]
                topology = self.read_fixture(groups, set(range(physical*threads)))
                self.assertEqual(session_cpu_limits(topology), {'physical': 56, 'logical': 112})
                selected = select_session_cpus(topology, 112, set())
                self.assertEqual(len(set(selected)), 112)
                self.assertLessEqual(len({cpu % physical for cpu in selected}), 56)
                with self.assertRaises(ValueError):
                    select_session_cpus(topology, 113, set())

    def test_partial_affinity_and_asymmetric_cores(self):
        groups = [(cpu, cpu+72) for cpu in range(72)]
        allowed = {0, 1, 71, 72, 143}
        topology = self.read_fixture(groups, allowed)
        self.assertEqual(session_cpu_limits(topology), {'physical': 3, 'logical': 5})
        self.assertEqual(set(select_session_cpus(topology, 5, set())), allowed)
        self.assertEqual(set(select_session_cpus(topology, 2, {0, 1, 71})), {72,143})
        # Half the physical cores expose all siblings and the rest expose just one.
        allowed = set(range(72)) | set(range(72,108))
        topology = self.read_fixture(groups, allowed)
        self.assertEqual(session_cpu_limits(topology), {'physical': 56, 'logical': 92})
        selected = select_session_cpus(topology, 92, set(range(36)) | set(range(72,108)))
        self.assertEqual(len(set(selected)), 92)
        self.assertLessEqual(len({cpu % 72 for cpu in selected}), 56)

    def test_hidden_topology_conservatively_uses_no_more_than_56_allowed_threads(self):
        topology = self.read_fixture([], set(range(256, 384)))
        self.assertEqual(session_cpu_limits(topology), {'physical': None, 'logical': 56})
        self.assertTrue(set(select_session_cpus(topology, 56, set())).issubset(range(256, 384)))

    def test_status_and_launch_validate_the_same_affinity_limit(self):
        topology = (((2, 7), (5,)), True)
        server = SSHNotebooks(Mock())
        server.available = True
        with patch('labcompute.ssh_notebooks.notebook_topology', return_value=topology):
            self.assertEqual(server.status('alice', 'p')['cpu_limits'], {'physical': 2, 'logical': 3})
            with self.assertRaises(HTTPException) as error:
                server.start('alice', 'p', {'cpus': 4, 'memory_mb': 128})
            self.assertEqual(error.exception.status_code, 422)
            self.assertIn('3 logical CPUs', error.exception.detail)

    def test_kernel_checks_selected_ids_before_starting(self):
        with patch('labcompute.notebook_kernel.os.sched_setaffinity', create=True) as apply, patch(
                'labcompute.notebook_kernel.os.sched_getaffinity', create=True, return_value={5}):
            with self.assertRaisesRegex(RuntimeError, 'Allocated notebook CPUs'):
                pin_cpus([5, 78])
        apply.assert_called_once_with(0, [5, 78])
