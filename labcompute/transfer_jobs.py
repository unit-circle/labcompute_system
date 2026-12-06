"""Recent account-scoped download jobs for the single running workspace."""
import asyncio
from collections import deque
import logging
from threading import Lock
import time
import uuid

from fastapi import HTTPException


class Transfer:
    def __init__(self, owner, command, project):
        self.owner = owner
        self.task = None
        self.lock = Lock()
        self.events = deque(maxlen=256)
        self.sample = None
        self.info = dict(id=uuid.uuid4().hex, command=command, project=project, state='running',
                         phase='queued', index=0, count=0, file='', received=0, total=None, speed=0)

    def phase(self, phase, message='', **changes):
        with self.lock:
            self.info.update(changes, phase=phase)
            self.events.append((time.time(), phase, message))

    def progress(self, received, total):
        now = time.monotonic()
        with self.lock:
            if received == 0 or self.sample is None:
                self.sample = (now, received)
                self.info['speed'] = 0
            elapsed = now - self.sample[0]
            if elapsed >= 0.5 or (received and total == received and elapsed > 0):
                self.info['speed'] = (received - self.sample[1]) / elapsed
                self.sample = (now, received)
            self.info.update(received=received, total=total)

    def snapshot(self):
        with self.lock:
            data = dict(self.info, events=list(self.events))
            if self.sample and time.monotonic() - self.sample[0] > 3:
                data['speed'] = 0
            return data


class TransferJobs:
    def __init__(self):
        self.jobs = []

    async def start(self, slots, owner, command, project, run):
        if slots.locked():
            raise HTTPException(429, 'Other transfers are in progress. Retry shortly.')
        await slots.acquire()
        job = Transfer(owner, command, project)
        async def worker():
            try:
                await run(job)
                job.phase('done', state='done')
            except HTTPException as error:
                job.phase('failed', str(error.detail), state='failed')
            except Exception:
                logging.getLogger(__name__).error('Package transfer %s failed', job.info['id'])
                job.phase('failed', 'The server could not complete the transfer.', state='failed')
            finally:
                slots.release()
        self.jobs = [item for item in self.jobs[:-30] if not item.task.done()] + self.jobs[-30:]
        self.jobs.append(job)
        job.task = asyncio.create_task(worker())
        return job.snapshot()

    async def finish(self):
        await asyncio.gather(*(job.task for job in self.jobs))

    def visible(self, owner, manager, projects):
        return [j.snapshot() for j in reversed(self.jobs) if j.owner == owner and
                (j.info['project'] in projects if j.info['project'] else manager)]
