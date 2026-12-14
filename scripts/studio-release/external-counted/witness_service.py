"""Durable single-ledger compare-and-swap witness. The broker has no storage mount."""
from contextlib import contextmanager
import fcntl
import json
import os
from pathlib import Path
import re
import secrets
import socket
from socketserver import StreamRequestHandler, UnixStreamServer
import stat

from ledger_replay_guard import create_private_database, private_path, transaction
from provider_gate import Denied
from structured_envelope_review import unique_object

FRAME = 8192


def _hex(value):
    return type(value) is str and re.fullmatch(r"[0-9a-f]{64}", value)


def _send(path, **command):
    try:
        with socket.socket(socket.AF_UNIX) as channel:
            channel.settimeout(5)
            channel.connect(str(path))
            channel.sendall(json.dumps(command).encode() + b"\n")
            with channel.makefile("rb") as response:
                line = response.readline(FRAME)
        result = json.loads(line, object_pairs_hook=unique_object)
        if type(result) is dict and result.keys() == {"identity", "sequence", "digest"}:
            return result
    except (OSError, ValueError):
        pass
    raise Denied("independent replay witness unavailable or denied")


class WitnessClient:
    def __init__(self, socket_path):
        self.path = Path(socket_path)

    def create(self, binding, digest):
        result = _send(self.path, action="initialize", binding=binding, digest=digest)
        return tuple(result["identity"])

    def check(self, identity, binding):
        result = _send(self.path, action="read", binding=binding)
        if tuple(result["identity"]) != identity:
            raise Denied("independent replay witness identity changed")
        return result

    @contextmanager
    def mutation(self, identity, binding, state):
        before = self.check(identity, binding)
        if before["digest"] != state():
            raise Denied("ledger replay or interrupted commit; independent witness holds admission")
        yield
        after = state()
        if after != before["digest"]:
            result = _send(self.path, action="advance", binding=binding, identity=list(identity),
                           before=before["digest"], sequence=before["sequence"], digest=after)
            if (tuple(result["identity"]) != identity or result["sequence"] != before["sequence"] + 1
                    or result["digest"] != after):
                raise Denied("independent replay witness commit could not be established")


class WitnessStore:
    def __init__(self, path):
        self.path = private_path(path)
        if not self.path.exists():
            create_private_database(self.path)
            with transaction(self.path) as db:
                db.execute("""CREATE TABLE witness (id INTEGER PRIMARY KEY CHECK (id=1),
                    binding TEXT NOT NULL, first INTEGER NOT NULL, second INTEGER NOT NULL,
                    sequence INTEGER NOT NULL, digest TEXT NOT NULL)""")

    def apply(self, message):
        action = message.get("action")
        binding = message.get("binding")
        if not _hex(binding):
            raise Denied("missing witness binding")
        with transaction(self.path) as db:
            row = db.execute("SELECT binding,first,second,sequence,digest FROM witness").fetchone()
            if action == "initialize":
                if row is not None or message.keys() != {"action", "binding", "digest"} or not _hex(message["digest"]):
                    raise Denied("witness already anchored or invalid")
                row = (binding, secrets.randbits(62), secrets.randbits(62), 0, message["digest"])
                db.execute("INSERT INTO witness VALUES (1,?,?,?,?,?)", row)
            elif row is None or row[0] != binding:
                raise Denied("untrusted witness binding")
            elif action == "advance":
                _, first, second, sequence, previous = row
                if (message.keys() != {"action", "binding", "identity", "before", "sequence", "digest"}
                        or message["identity"] != [first, second] or message["before"] != previous
                        or type(message["sequence"]) is not int or message["sequence"] != sequence
                        or sequence >= 2**63 - 1 or not _hex(message["digest"])):
                    raise Denied("stale witness compare-and-swap")
                row = (binding, first, second, sequence + 1, message["digest"])
                db.execute("UPDATE witness SET sequence=?,digest=? WHERE id=1", row[-2:])
            elif action != "read" or message.keys() != {"action", "binding"}:
                raise Denied("unsupported witness operation")
            return {"identity": row[1:3], "sequence": row[3], "digest": row[4]}


class WitnessHandler(StreamRequestHandler):
    def handle(self):
        self.request.settimeout(4)
        try:
            line = self.rfile.readline(FRAME)
            if not line.endswith(b"\n"):
                return
            command = json.loads(line, object_pairs_hook=unique_object)
            response = self.server.store.apply(command) if type(command) is dict else {}
            self.wfile.write(json.dumps(response).encode() + b"\n")
        except (Denied, OSError, ValueError):
            pass


def serve_witness(path, storage):
    os.umask(0o077)
    path = Path(path)
    lease = private_path(storage).with_suffix(".lock")
    with lease.open("a") as owner:
        try:
            fcntl.flock(owner, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            raise Denied("witness storage is already served") from None
        try:
            existing = path.lstat()
        except FileNotFoundError:
            pass
        else:
            if not stat.S_ISSOCK(existing.st_mode) or existing.st_uid != os.geteuid():
                raise Denied("unknown witness endpoint")
            path.unlink()
        with UnixStreamServer(str(path), WitnessHandler) as server:
            server.store = WitnessStore(storage)
            print("WITNESS_READY", flush=True)
            server.serve_forever()


if __name__ == "__main__":
    import sys
    serve_witness(sys.argv[1], sys.argv[2])
