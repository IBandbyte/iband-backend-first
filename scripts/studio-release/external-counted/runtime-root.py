"""Build a small role filesystem. System packages are mounted read-only."""
from pathlib import Path
import sys
import tarfile

HOST_LINKS = {"bin": "usr/bin", "sbin": "usr/sbin", "lib": "usr/lib", "lib64": "usr/lib64"}


def normalize(info):
    info.uid = info.gid = 0
    info.uname = info.gname = ""
    info.mtime = 0
    info.mode &= 0o755
    return info


if __name__ == "__main__":
    with tarfile.open(fileobj=sys.stdout.buffer, mode="w|") as archive:
        for alias, target in HOST_LINKS.items():
            member = tarfile.TarInfo(alias)
            member.type, member.linkname, member.mode = tarfile.SYMTYPE, target, 0o777
            archive.addfile(member)
        for file in sorted(Path(sys.argv[1]).iterdir()):
            archive.add(file, arcname="runner-code/" + file.name, recursive=False, filter=normalize)
