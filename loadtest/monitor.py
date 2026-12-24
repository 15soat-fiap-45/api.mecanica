"""Samples CPU and RAM of the API, PostgreSQL and k6 into a CSV until killed.

CPU is in percent of one core (200 = two cores busy), RAM in MiB.
Containers can be overridden with API_CONTAINER and DB_CONTAINER.
"""

import os
import subprocess
import sys
import time

CONTAINERS = {
    os.environ.get('API_CONTAINER', 'apimecanica-api-1'): 'api',
    os.environ.get('DB_CONTAINER', 'oficina-postgres'): 'postgres',
}
TICKS = os.sysconf('SC_CLK_TCK')
UNITS = {'KiB': 1 / 1024, 'MiB': 1, 'GiB': 1024, 'B': 1 / 1048576}


def mib(text):
    for unit in ('KiB', 'MiB', 'GiB', 'B'):
        if text.endswith(unit):
            return float(text[: -len(unit)]) * UNITS[unit]
    raise ValueError(text)


def k6_usage():
    """Returns (cpu seconds, RSS in MiB) summed over running k6 processes."""
    cpu = rss = 0.0
    for pid in filter(str.isdigit, os.listdir('/proc')):
        try:
            with open(f'/proc/{pid}/stat') as file:
                name, rest = file.read().split('(', 1)[1].rsplit(')', 1)
        except OSError:
            continue
        if name == 'k6':
            fields = rest.split()
            cpu += (int(fields[11]) + int(fields[12])) / TICKS
            rss += int(fields[21]) * os.sysconf('SC_PAGE_SIZE') / 1048576
    return cpu, rss


with open(sys.argv[1], 'w', buffering=1) as out:
    out.write('timestamp_ms,service,cpu_percent,ram_mib\n')
    last_cpu, last_time = k6_usage()[0], time.monotonic()
    while True:
        stats = subprocess.run(
            ['docker', 'stats', '--no-stream', '--format',
             '{{.Name}};{{.CPUPerc}};{{.MemUsage}}', *CONTAINERS],
            capture_output=True, text=True, check=True,
        ).stdout
        now_ms = int(time.time() * 1000)
        for line in stats.splitlines():
            name, cpu, memory = line.split(';')
            out.write(f'{now_ms},{CONTAINERS[name]},{cpu.rstrip("%")},'
                      f'{mib(memory.split(" / ")[0]):.0f}\n')
        cpu, rss = k6_usage()
        now = time.monotonic()
        if rss:
            percent = max(0, cpu - last_cpu) / (now - last_time) * 100
            out.write(f'{now_ms},k6,{percent:.1f},{rss:.0f}\n')
        last_cpu, last_time = cpu, now
