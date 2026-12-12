"""Read-only sizing check for a declared local media volume and service topology."""
import argparse
import json
import os
from pathlib import Path
import stat

MIB = 1024 * 1024
SNAPSHOT_MIB_PER_PROCESS = 16
STORE_FREE_FLOOR_MIB = 64
MAX_MEDIA_MIB = 64
MAX_PUBLISHERS_PER_PROCESS = 4


def quantity(value):
    number = int(value)
    if number < 1:
        raise argparse.ArgumentTypeError("positive integer MiB or process count required")
    return number


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path, help="absolute private media root")
    parser.add_argument("--workers", type=quantity, required=True)
    parser.add_argument("--storage-roots", type=quantity, required=True,
                        help="independent snapshot lock roots on this volume")
    parser.add_argument("--memory-limit-mib", type=quantity, required=True,
                        help="enforced aggregate limit for the declared processes")
    parser.add_argument("--measured-process-mib", type=quantity, required=True,
                        help="measured peak per process under load excluding the snapshot buffer")
    parser.add_argument("--other-memory-mib", type=quantity, required=True,
                        help="aggregate renderer, operating system and emergency reserve")
    parser.add_argument("--storage-growth-mib", type=quantity, required=True,
                        help="retention growth and non-snapshot transient storage allowance")
    specs = parser.parse_args()
    try:
        root = specs.root
        if (not root.is_absolute() or root.resolve(strict=True) != root
                or not stat.S_ISDIR(root.stat().st_mode)
                or stat.S_IMODE(root.stat().st_mode) != 0o700
                or root.stat().st_uid != os.geteuid()):
            parser.error("run as the service identity against its real mode-0700 directory")
        fs = os.statvfs(root)
    except OSError:
        parser.error("cannot inspect private storage")
    ram = (specs.measured_process_mib + SNAPSHOT_MIB_PER_PROCESS) * specs.workers + specs.other_memory_mib
    # One snapshot per same-inode root in production. A publisher consumes
    # a separate transient allowance; conservatively reserve the full bound.
    disk = (STORE_FREE_FLOOR_MIB + specs.storage_roots * MAX_MEDIA_MIB
            + specs.workers * MAX_PUBLISHERS_PER_PROCESS * MAX_MEDIA_MIB + specs.storage_growth_mib)
    free = fs.f_bavail * fs.f_frsize // MIB
    fits = specs.memory_limit_mib >= ram and free >= disk and fs.f_favail > 0
    print(json.dumps({"declared_topology_fits": fits, "required_memory_mib": ram,
                      "required_free_storage_mib": disk, "available_storage_mib": free,
                      "available_inodes": fs.f_favail}))
    return 0 if fits else 1


if __name__ == "__main__":
    raise SystemExit(main())
