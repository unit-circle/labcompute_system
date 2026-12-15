"""Jupyter session CPU capacity within the launching process's Linux affinity."""
import os
from functools import lru_cache
from pathlib import Path

MAX_PHYSICAL_CORES = 56
MAX_LOGICAL_CPUS = 112
SYS_CPU = Path('/sys/devices/system/cpu')


def notebook_topology():
    return _read_topology(tuple(sorted(os.sched_getaffinity(0))), SYS_CPU)


@lru_cache(maxsize=8)
def _read_topology(allowed, sys_cpu):
    # One sysfs sibling list identifies a physical core across sockets and NUMA nodes.
    remaining = set(allowed)
    groups = []
    try:
        for cpu in allowed:
            if cpu not in remaining:
                continue
            raw = (sys_cpu / f'cpu{cpu}/topology/thread_siblings_list').read_text()
            siblings = set()
            for entry in raw.strip().split(','):
                low, _, high = entry.partition('-')
                first = int(low)
                last = int(high) if high else first
                siblings.update(thread for thread in allowed if first <= thread <= last)
            if cpu not in siblings or not siblings.issubset(remaining):
                raise ValueError('Inconsistent CPU topology')
            groups.append(tuple(sorted(siblings)))
            remaining.difference_update(siblings)
    except (OSError, ValueError):
        # Each allowed CPU could occupy its own core when topology is hidden.
        return tuple((cpu,) for cpu in allowed), False
    return tuple(groups), True


def session_cpu_limits(topology):
    groups, known = topology
    largest = sorted((len(group) for group in groups), reverse=True)[:MAX_PHYSICAL_CORES]
    return {'physical': len(largest) if known else None, 'logical': min(MAX_LOGICAL_CPUS, sum(largest))}


def select_session_cpus(topology, count, used):
    groups, _ = topology
    if not 1 <= count <= session_cpu_limits(topology)['logical']:
        raise ValueError('Requested CPUs exceed notebook capacity')
    # Prefer unused threads and only share already allocated CPUs when necessary.
    groups = sorted(groups, key=lambda group: (-sum(cpu not in used for cpu in group), -len(group), group[0]))
    if sum(map(len, groups[:MAX_PHYSICAL_CORES])) < count:
        groups = sorted(groups, key=len, reverse=True)
    threads = []
    for group in groups[:MAX_PHYSICAL_CORES]:
        for rank, cpu in enumerate(sorted(group, key=lambda cpu: (cpu in used, cpu))):
            threads.append((cpu in used, rank, cpu))
    return [cpu for _, _, cpu in sorted(threads)[:count]]
