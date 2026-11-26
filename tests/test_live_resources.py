from copy import deepcopy
from datetime import datetime, timezone
import socket
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from ubuntu_live_resources import Portal, Reading, VerificationError, capture, evaluate, native_gpus, scheduler, workload_ref


class LiveResourceComparison(unittest.TestCase):
    def setUp(self):
        self.refs = [('158cdfef-31fd-42b0-8af5-b867f91cdaed', '187'),
                     ('1bc46243-98eb-479e-bbc0-8776c6fd313e', '200')]
        self.cards = {'GPU-aa': 'NVIDIA A100', 'GPU-bb': 'NVIDIA A100'}
        self.now = time.time()
        self.trace = [{job: Reading(self.now-6+second, 60+second, 100+i, 100+second*1_000_000, 16*1024**2)
                       for i,(_,job) in enumerate(self.refs)} for second in range(7)]
        self.processes = {'187': {}, '200': {('GPU-bb', 444): 128*1024**2}}
        self.snapshot = {'node': socket.gethostname(), 'sampled_at': datetime.now(timezone.utc).isoformat(),
                         'gpus': [], 'projects': [], 'workloads': []}
        for i, (project, job) in enumerate(self.refs):
            gpu = ['GPU-bb'] if i else []
            attrs = {'project_id': project, 'owner': 'lab_member', 'cpu_cores': 1.,
                     'memory_bytes': 16*1024**2, 'allocated_gpu_uuids': gpu}
            self.snapshot['projects'].append({**attrs, 'workload_count': 1})
            self.snapshot['workloads'].append({**attrs, 'cpu_interval': {'start':self.now-6, 'end':self.now, 'duration_seconds':6},
                    'sample_timestamps': {'cpu_cores':self.now,'memory_bytes':self.now}, 'gpus': i, 'gpu_uuids': gpu, 'state': 'RUNNING',
                    'scheduler_id': job, 'id': f'workload{i}'})
        self.snapshot['gpus'] = [{'uuid': 'GPU-aa', 'name':'NVIDIA A100', 'process_sample_available':True, 'processes_sampled_at':self.now, 'processes': []},
                {'uuid': 'GPU-bb', 'name':'NVIDIA A100', 'process_sample_available':True, 'processes_sampled_at':self.now,
                 'processes': [{'sampled_at':self.now,'pid': 444, 'owner': 'lab_member', 'workload_id': 'workload1',
                 'project_id': self.refs[1][0], 'memory_bytes': 128*1024**2}]}]

    def compare(self, snapshot):
        return evaluate(snapshot, self.refs, 'lab_member', self.trace, self.cards, self.processes, self.now, 2, 'A100')

    def test_compares_two_projects_to_native_observations(self):
        result = self.compare(self.snapshot)
        self.assertEqual(result['workloads'][0]['cgroup_cores'], 1.)
        self.assertNotIn('gpu_uuid', result['workloads'][0])
        self.assertEqual(result['workloads'][1]['gpu_uuid'], 'GPU-bb')

    def test_swapped_jobs_wrong_device_and_stale_samples_fail(self):
        for section, index, key, value in [('workloads', 0, 'project_id', self.refs[1][0]),
                ('workloads', 1, 'allocated_gpu_uuids', ['GPU-aa']), ('workloads', 0, 'gpu_uuids', ['GPU-bb']),
                ('projects', 0, 'cpu_cores', 2), ('workloads', 0, 'memory_bytes', 256),
                ('gpus', 1, 'processes', []), ('workloads', 0, 'cpu_cores', None)]:
            with self.subTest(section=section, key=key):
                sample = deepcopy(self.snapshot)
                sample[section][index][key] = value
                with self.assertRaises(VerificationError):
                    self.compare(sample)
        self.snapshot['sampled_at'] = '2020-01-01T00:00:00+00:00'
        with self.assertRaises(VerificationError):
            self.compare(self.snapshot)

    def test_uses_actual_shared_sampler_window_and_accepts_zero_gpu_host_cpu(self):
        # Another browser sampled mid-test. CPU usage was zero before that
        # interval and one core during it. Comparing against the full six
        # seconds would falsely measure half a core.
        cpu,gpu=self.snapshot['workloads']
        cpu['cpu_interval']={'start':self.now-3,'end':self.now,'duration_seconds':3}
        for second, point in enumerate(self.trace):
            point['187']=point['187']._replace(cpu=100+max(0,second-3)*1_000_000)
            point['200']=point['200']._replace(cpu=100)
        gpu['cpu_cores']=self.snapshot['projects'][1]['cpu_cores']=0
        result=self.compare(self.snapshot)
        self.assertEqual([w['cgroup_cores'] for w in result['workloads']], [1,0])

    def test_recent_envelope_cannot_hide_stale_missing_or_inconsistent_observations(self):
        mutations=[
            ('workloads',0,'cpu_interval',{'start':self.now-120,'end':self.now,'duration_seconds':120}),
            ('workloads',0,'sample_timestamps',{'cpu_cores':self.now,'memory_bytes':self.now-90}),
            ('workloads',0,'sample_timestamps',{'cpu_cores':self.now-5,'memory_bytes':self.now}),
            ('workloads',1,'requested_gpu_uuid','GPU-aa'),
            ('gpus',1,'process_sample_available',False),
            ('gpus',1,'processes_sampled_at',self.now-90),
            ('gpus',0,'name','another model')]
        for section,index,key,value in mutations:
            with self.subTest(section=section,key=key):
                sample=deepcopy(self.snapshot)
                sample[section][index][key]=value
                with self.assertRaises(VerificationError):
                    self.compare(sample)
        self.processes['187'][('GPU-bb',212)]=16*1024**2
        with self.assertRaisesRegex(VerificationError,'CPU-only job has a native'):
            self.compare(self.snapshot)

    def test_native_check_attributes_both_jobs_and_rejects_unreadable_gpu_pids(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory)
            for pid,job in [('100','187'),('200','200'),('300','999')]:
                (root/pid).mkdir()
                (root/pid/'cgroup').write_text('0::/slurm/job_'+job+'/step_batch\n')
            answers=['GPU-aa, NVIDIA A100\n','GPU-aa, 100, 3\nGPU-aa, 200, 4\nGPU-aa, 300, 5\n']
            with patch('ubuntu_live_resources.command',side_effect=answers):
                _,processes,_=native_gpus(['187','200'],root)
            self.assertEqual(processes['187'],{('GPU-aa',100):3*1024**2})
            self.assertEqual(processes['200'],{('GPU-aa',200):4*1024**2})
            with patch('ubuntu_live_resources.command',side_effect=[answers[0],'GPU-aa, 400, 1\n']):
                with self.assertRaisesRegex(VerificationError,'Cannot attribute NVIDIA PID'):
                    native_gpus(['187','200'],root)

    def test_scheduler_requires_unique_local_running_identity(self):
        rows='187|lc158cdfef31fd42b08af5b867|RUNNING\n200|lc1bc4624398eb479ebbc08776|RUNNING\n'
        with patch('ubuntu_live_resources.command',return_value=rows) as read:
            scheduler(self.refs)
            read.assert_called_once_with(['squeue','--local','--noheader','--jobs=187,200','--format=%i|%u|%T'])
        with patch('ubuntu_live_resources.command',return_value=rows+rows):
            with self.assertRaises(VerificationError):
                scheduler(self.refs)

    def test_cached_initial_snapshot_is_warmed_while_raw_counters_are_recorded(self):
        class CachedPortal:
            def __init__(self):
                self.calls=0
            def call(self,route):
                self.calls+=1
                stamp=time.time()-(5 if self.calls==1 else 0)
                return {'sampled_at':stamp,'workloads':[{'scheduler_id':'187','cgroup_sampled_at':stamp}]}
        portal=CachedPortal()
        def native(groups):
            return {'187':Reading(time.time(),time.monotonic(),1,200,1024)}
        def short_wait(seconds):
            threading.Event().wait(.012 if seconds>=1 else .001)
        with patch('ubuntu_live_resources.counters',side_effect=native),patch('ubuntu_live_resources.time.sleep',side_effect=short_wait):
            snapshot,trace=capture(portal,{'187':None})
        self.assertEqual(portal.calls,3)
        self.assertGreaterEqual(len(trace),3)
        self.assertLess(trace[0]['187'].wall,snapshot['sampled_at'])
        self.assertGreaterEqual(trace[-1]['187'].wall,snapshot['sampled_at'])

    def test_credentials_use_an_https_origin_and_job_ids_are_validated(self):
        for origin in ('http://example.org', 'https://u:p@example.org', 'https://example.org/login'):
            with self.assertRaises(VerificationError):
                Portal(origin)
        self.assertEqual(workload_ref(self.refs[0]), self.refs[0])
        with self.assertRaises(VerificationError):
            workload_ref([self.refs[0][0], '12,13'])


if __name__ == '__main__':
    unittest.main()
