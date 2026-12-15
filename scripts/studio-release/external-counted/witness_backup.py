"""Back up the witness and verify restores in a separate scratch directory."""
from contextlib import closing
from hashlib import file_digest, sha256
import json
import os
from pathlib import Path
import shutil
import sqlite3
import sys
from time import time

from ledger_replay_guard import create_private_database, identity, private_path, require_identity
from provider_gate import Denied
from structured_envelope_review import unique_object
from witness_signatures import canonical, check_keyring, sign, verify

DATABASE = "witness.sqlite"
RECEIPT = "receipt.json"
SIGNATURE = "receipt.json.sig"


def read_only(path):
    # Keep the SQLite sidecars visible during a consistent online backup.
    return sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)


def digest(path):
    with path.open("rb") as source:
        return file_digest(source, "sha256").hexdigest()


def state(db):
    if db.execute("PRAGMA quick_check").fetchall() != [("ok",)]:
        raise Denied("witness archive database integrity failed")
    rows = db.execute("SELECT binding,first,second,sequence,digest FROM witness").fetchall()
    if len(rows) != 1:
        raise Denied("exactly one initialized witness required")
    binding, first, second, sequence, state_digest = rows[0]
    history = db.execute("SELECT sequence,digest FROM history ORDER BY sequence").fetchall()
    if (not history or len(history) != sequence + 1 or history[-1] != (sequence, state_digest)
            or any(index != point[0] for index, point in enumerate(history))):
        raise Denied("witness archive has incomplete monotonic history")
    return {"binding": binding, "identity": [first, second], "sequence": sequence,
            "state_sha256": state_digest, "history_sha256": sha256(canonical(history)).hexdigest()}


def sync_file(path):
    with path.open("rb") as handle:
        os.fsync(handle.fileno())


def sync_directory(path):
    descriptor = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def snapshot(source, destination, private_key, retention_until):
    source = private_path(source)
    anchor = identity(source)
    key = private_path(private_key)
    identity(key)
    destination = private_path(destination)
    retention = int(retention_until)
    if retention <= time():
        raise Denied("future witness evidence retention date required")
    os.mkdir(destination, 0o700)
    backup = destination / DATABASE
    create_private_database(backup)
    with closing(read_only(source)) as live, closing(sqlite3.connect(backup)) as archived:
        live.backup(archived)
        archived_state = state(archived)
        require_identity(source, anchor)
    saved = canonical({"version": 1, "retention_until": retention, "database_sha256": digest(backup), **archived_state})
    (destination / RECEIPT).write_bytes(saved)
    (destination / SIGNATURE).write_text(sign(key, saved))
    for field in (DATABASE, RECEIPT, SIGNATURE):
        sync_file(destination / field)
    sync_directory(destination)
    sync_directory(destination.parent)
    return sha256(saved).hexdigest()


def restore_drill(archive, scratch, signers, fingerprint, approved_receipt):
    root = Path(archive).resolve(strict=True)
    destination = private_path(scratch)
    trusted = check_keyring(signers, fingerprint)
    metadata = (root / RECEIPT).read_bytes()
    signature = (root / SIGNATURE).read_text()
    if (not 0 < len(metadata) <= 8192 or not 0 < len(signature) <= 4096
            or sha256(metadata).hexdigest() != approved_receipt):
        raise Denied("witness archive differs from the independently retained receipt")
    verify(trusted, metadata, signature)
    receipt = json.loads(metadata, object_pairs_hook=unique_object)
    original = root / DATABASE
    if digest(original) != receipt["database_sha256"]:
        raise Denied("witness archive database changed")
    if destination == root or root in destination.parents:
        raise Denied("restore drill requires a separate scratch directory")
    os.mkdir(destination, 0o700)
    restored = destination / DATABASE
    with original.open("rb") as source, restored.open("xb") as output:
        shutil.copyfileobj(source, output)
    sync_file(restored)
    if digest(restored) != receipt["database_sha256"]:
        raise Denied("restore drill database changed")
    with closing(read_only(restored)) as replay:
        if state(replay) != {field: receipt[field] for field in ("binding", "identity", "sequence", "state_sha256", "history_sha256")}:
            raise Denied("restore drill witness state differs from the signed receipt")
    print(f"GREEN WITNESS_BACKUP_RESTORABLE_IN_SCRATCH sequence={receipt['sequence']} receipt_sha256={approved_receipt}")


if __name__ == "__main__":
    os.umask(0o077)
    action, *arguments = sys.argv[1:]
    try:
        if action == "backup":
            print("WITNESS_ARCHIVE_RECEIPT_SHA256=" + snapshot(*arguments))
        elif action == "drill":
            restore_drill(*arguments)
        else:
            raise Denied("use backup or drill; active replacement is unsupported")
    except (Denied, OSError, ValueError, sqlite3.Error) as error:
        print(f"WITNESS ARCHIVE HOLD: {error}", file=sys.stderr)
        raise SystemExit(1)
