"""Notebook admission policy; all capacities are in MiB."""
from pathlib import Path

from fastapi import HTTPException


def automatic_memory(cpus, gpus, reserved, limit):
    try:
        fields = {key: int(rest.split()[0]) // 1024
                  for key, rest in (line.split(':', 1) for line in Path('/proc/meminfo').read_text().splitlines())
                  if key in ('MemAvailable', 'MemTotal')}
        total, available = fields['MemTotal'], fields['MemAvailable']
    except (OSError, ValueError, KeyError):
        raise HTTPException(503, 'Available node memory could not be sampled. Choose a manual allocation.') from None
    headroom = max(512, total // 10)
    budget = available - reserved - headroom
    target = max(2048, cpus * 2048, gpus * 8192)
    allocation = min(target, limit, budget) // 64 * 64
    if allocation < 256:
        raise HTTPException(409, 'Insufficient free memory for a notebook. Retry when resources are available.')
    return allocation
