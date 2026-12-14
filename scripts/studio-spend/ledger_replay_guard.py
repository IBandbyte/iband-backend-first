"""Fail closed when a broker ledger diverges from its private replay witness."""
from contextlib import closing, contextmanager
from hashlib import sha256
import json
import os
from pathlib import Path
import sqlite3
import stat

from provider_gate import Denied


def private_path(path):
    path = Path(path).absolute()
    try:
        directory = path.parent.stat()
        if (path.parent.resolve(strict=True) != path.parent or not stat.S_ISDIR(directory.st_mode)
                or directory.st_uid != os.geteuid() or stat.S_IMODE(directory.st_mode) != 0o700):
            raise Denied("private broker directory required")
    except OSError:
        raise Denied("private broker directory unavailable") from None
    return path


def private_file(kind, info):
    if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid()
            or stat.S_IMODE(info.st_mode) not in (0o400, 0o600) or info.st_nlink != 1):
        raise Denied(f"private broker {kind} required")
    return info.st_dev, info.st_ino


def identity(path):
    try:
        return private_file("ledger file", path.lstat())
    except OSError:
        raise Denied("private broker ledger unavailable") from None


def create_private_database(path):
    try:
        os.close(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_CLOEXEC, 0o600))
    except OSError:
        raise Denied("private database could not be provisioned exclusively") from None


@contextmanager
def transaction(path):
    try:
        with closing(sqlite3.connect(path.as_uri() + "?mode=rw", uri=True)) as db, db:
            db.execute("PRAGMA synchronous=FULL")
            db.execute("BEGIN IMMEDIATE")
            yield db
    except sqlite3.Error:
        raise Denied("broker database unavailable; admission held") from None


def state_digest(db, *queries):
    schema = db.execute("SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY name").fetchall()
    state = [schema, *(db.execute(query).fetchall() for query in queries)]
    return sha256(json.dumps(state, ensure_ascii=True, separators=(",", ":")).encode()).hexdigest()


def create_witness(path, binding, digest):
    create_private_database(path)
    expected = identity(path)
    with transaction(path) as witness:
        witness.execute("CREATE TABLE replay_witness (binding TEXT, sequence INTEGER, digest TEXT)")
        witness.execute("INSERT INTO replay_witness VALUES (?,0,?)", (binding, digest))
        require_identity(path, expected)
    return expected


def require_identity(path, expected):
    if identity(path) != expected:
        raise Denied("broker database file identity changed")


@contextmanager
def witness_mutation(path, expected, binding, digest):
    """Commit the witness first. Interruption between commits requires operator review."""
    require_identity(path, expected)
    with transaction(path) as witness:
        require_identity(path, expected)
        rows = witness.execute("SELECT binding,sequence,digest FROM replay_witness").fetchall()
        before = digest()
        if (len(rows) != 1 or rows[0][0] != binding or rows[0][2] != before
                or type(rows[0][1]) is not int or rows[0][1] < 0):
            raise Denied("ledger replay or incomplete commit; admission held")
        yield
        after = digest()
        if after != before:
            if rows[0][1] >= 2**63 - 1:
                raise Denied("replay witness exhausted")
            witness.execute("UPDATE replay_witness SET sequence=?,digest=?", (rows[0][1] + 1, after))
        require_identity(path, expected)
