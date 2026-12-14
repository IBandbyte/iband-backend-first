"""Sample the browser worker namespace for sizing only. Enforce no cap here."""
from pathlib import Path
from shutil import disk_usage
import subprocess
from time import monotonic, sleep


def sample():
    rss_bytes, processes = 0, 0
    for proc in Path("/proc").iterdir():
        if not proc.name.isdecimal():
            continue
        try:
            status = (proc / "status").read_text()
        except (FileNotFoundError, ProcessLookupError):
            continue
        for line in status.splitlines():
            if line.startswith("VmRSS:"):
                rss_bytes += int(line.split()[1]) * 1024
                processes += 1
                break
    tmpfs_bytes = sum(disk_usage(path).used for path in ("/work", "/tmp"))
    return rss_bytes, tmpfs_bytes, processes


if __name__ == "__main__":
    start = monotonic()
    peak_rss, peak_tmpfs, peak_combined, peak_processes, samples = 0, 0, 0, 0, 0
    with subprocess.Popen(["node", "scripts/verify-studio-physical-browser.mjs"]) as child:
        while child.poll() is None:
            rss, tmpfs, processes = sample()
            peak_rss = max(peak_rss, rss)
            peak_tmpfs = max(peak_tmpfs, tmpfs)
            peak_combined = max(peak_combined, rss + tmpfs)
            peak_processes = max(peak_processes, processes)
            samples += 1
            sleep(0.05)
    print(f"WORKER_OBSERVED samples={samples} duration_seconds={monotonic()-start:.2f} "
          f"peak_sum_rss_bytes={peak_rss} peak_tmpfs_bytes={peak_tmpfs} "
          f"peak_sampled_sum_bytes={peak_combined} peak_processes={peak_processes}", flush=True)
    raise SystemExit(child.returncode)
