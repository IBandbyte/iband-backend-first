"""Durable single-ledger compare-and-swap witness. The broker has no storage mount."""
from contextlib import contextmanager
from hashlib import sha256
import fcntl
import json
import os
from pathlib import Path
import re
import secrets
import socket
from socketserver import StreamRequestHandler, UnixStreamServer
import stat
from tempfile import NamedTemporaryFile

from ledger_replay_guard import create_private_database, identity, private_path, require_identity, transaction
from provider_gate import Denied
from structured_envelope_review import unique_object
from witness_signatures import canonical, sign, verify

FRAME = 8192


def _hex(value):
    return type(value) is str and re.fullmatch(r"[0-9a-f]{64}", value)


def _exchange(path, request):
    try:
        with socket.socket(socket.AF_UNIX) as channel:
            channel.settimeout(5)
            channel.connect(str(path))
            channel.sendall(canonical(request) + b"\n")
            with channel.makefile("rb") as response:
                line = response.readline(FRAME)
        if line.endswith(b"\n"):
            return json.loads(line, object_pairs_hook=unique_object)
    except (OSError, ValueError):
        pass
    raise Denied("independent replay witness unavailable or denied")


def _checked_result(value):
    if (type(value) is not dict or value.keys() != {"identity", "sequence", "digest"}
            or type(value["identity"]) is not list or len(value["identity"]) != 2
            or any(type(part) is not int or not 0 <= part < 2**62 for part in value["identity"])
            or type(value["sequence"]) is not int or not 0 <= value["sequence"] < 2**63
            or not _hex(value["digest"])):
        raise Denied("invalid durable replay witness response")
    return value


def _send(path, **command):
    return _checked_result(_exchange(path, command))


class WitnessClient:
    def __init__(self, socket_path):
        self.path = Path(socket_path)

    def _request(self, **command):
        return _send(self.path, **command)

    def create(self, binding, digest):
        result = self._request(action="initialize", binding=binding, digest=digest)
        return tuple(result["identity"])

    def check(self, identity, binding):
        result = self._request(action="read", binding=binding)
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
            result = self._request(action="advance", binding=binding, identity=list(identity),
                           before=before["digest"], sequence=before["sequence"], digest=after)
            if (tuple(result["identity"]) != identity or result["sequence"] != before["sequence"] + 1
                    or result["digest"] != after):
                raise Denied("independent replay witness commit could not be established")


class SignedWitnessClient(WitnessClient):
    def __init__(self, socket_path, keyring):
        super().__init__(socket_path)
        self.keyring = keyring

    def _signed(self, command):
        request = {"challenge": secrets.token_hex(32), "command": command}
        response = _exchange(self.path, request)
        if type(response) is not dict or response.keys() != {"result", "signature"}:
            raise Denied("authenticated witness response required")
        verify(self.keyring, canonical({**request, "result": response["result"]}), response["signature"])
        return response

    def _request(self, **command):
        return _checked_result(self._signed(command)["result"])

    def identify(self):
        response = self._signed({"action": "identify"})
        if response["result"] not in ({"state": "fresh"}, {"state": "initialized"}):
            raise Denied("authenticated witness identity probe malformed")
        return response["result"]["state"]


class WitnessStore:
    def __init__(self, path, floor=None):
        self.path = private_path(path)
        default_floor = self.path.with_name(self.path.name + ".floor")
        self.floor = private_path(floor or default_floor)
        if self.floor == self.path or self.floor == self.path.with_suffix(".lock"):
            raise Denied("distinct witness commitment floor required")
        if not self.path.exists():
            create_private_database(self.path)
            with transaction(self.path) as db:
                db.execute("""CREATE TABLE witness (id INTEGER PRIMARY KEY CHECK (id=1),
                    binding TEXT NOT NULL, first INTEGER NOT NULL, second INTEGER NOT NULL,
                    sequence INTEGER NOT NULL, digest TEXT NOT NULL)""")
                db.execute("""CREATE TABLE history (sequence INTEGER PRIMARY KEY, digest TEXT UNIQUE NOT NULL)""")
        self.file_identity = identity(self.path)
        with transaction(self.path) as db:
            require_identity(self.path, self.file_identity)
            self.last_seen = self._row(db)
            self.lineage = self._history(db)
        self.commitment = self._commitment(self.last_seen, self.lineage)
        if not self.floor.exists() and self.last_seen is None:
            self._write_floor(self.commitment)
        self._check_floor()

    @staticmethod
    def _commitment(row, lineage):
        return canonical({"row": row, "history_sha256": sha256(canonical(lineage)).hexdigest()})

    def _write_floor(self, state):
        temporary = None
        try:
            with NamedTemporaryFile(dir=self.floor.parent, prefix=".floor-", delete=False) as file:
                temporary = Path(file.name)
                file.write(state)
                file.flush()
                os.fsync(file.fileno())
            temporary.replace(self.floor)
            descriptor = os.open(self.floor.parent, os.O_RDONLY | os.O_DIRECTORY)
            try:
                os.fsync(descriptor)
            finally:
                os.close(descriptor)
        except OSError:
            raise Denied("durable witness commitment floor write failed") from None
        finally:
            if temporary:
                temporary.unlink(missing_ok=True)

    def _check_floor(self):
        identity(self.floor)
        try:
            with self.floor.open("rb") as source:
                observed = source.read(4097)
        except OSError:
            raise Denied("durable witness commitment floor unavailable") from None
        if observed != self.commitment:
            raise Denied("witness database disagrees with the durable commitment floor")

    @staticmethod
    def _row(db):
        return db.execute("SELECT binding,first,second,sequence,digest FROM witness").fetchone()

    def _history(self, db):
        rows = db.execute("SELECT sequence,digest FROM history ORDER BY sequence").fetchall()
        tip = self.last_seen
        if (tip is None and rows) or (tip is not None and (
            not rows or rows[-1] != (tip[3], tip[4]) or len(rows) != tip[3] + 1
            or any(sequence != index or not _hex(value) for index, (sequence, value) in enumerate(rows))
        )):
            raise Denied("witness monotonic history missing or invalid")
        return rows

    def _assert_state(self, db):
        self._check_floor()
        require_identity(self.path, self.file_identity)
        if self._row(db) != self.last_seen or self._history(db) != self.lineage:
            raise Denied("running witness state changed outside its commit path")

    def identify(self):
        with transaction(self.path) as db:
            self._assert_state(db)
        return {"state": "fresh" if self.last_seen is None else "initialized"}

    def apply(self, message):
        action = message.get("action")
        binding = message.get("binding")
        if not _hex(binding):
            raise Denied("missing witness binding")
        with transaction(self.path) as db:
            self._assert_state(db)
            row = self.last_seen
            new_entry = None
            if action == "initialize":
                if row is not None or message.keys() != {"action", "binding", "digest"} or not _hex(message["digest"]):
                    raise Denied("witness already anchored or invalid")
                row = (binding, secrets.randbits(62), secrets.randbits(62), 0, message["digest"])
                db.execute("INSERT INTO witness VALUES (1,?,?,?,?,?)", row)
                new_entry = row[-2:]
            elif row is None or row[0] != binding:
                raise Denied("untrusted witness binding")
            elif action == "advance":
                _, first, second, sequence, previous = row
                if (message.keys() != {"action", "binding", "identity", "before", "sequence", "digest"}
                        or message["identity"] != [first, second] or message["before"] != previous
                        or type(message["sequence"]) is not int or message["sequence"] != sequence
                        or sequence >= 2**63 - 1 or not _hex(message["digest"])):
                    raise Denied("stale witness compare-and-swap")
                if db.execute("SELECT 1 FROM history WHERE digest=?", (message["digest"],)).fetchone():
                    raise Denied("historical ledger digest cannot be admitted again")
                row = (binding, first, second, sequence + 1, message["digest"])
                new_entry = row[-2:]
                db.execute("UPDATE witness SET sequence=?,digest=? WHERE id=1", new_entry)
            elif action != "read" or message.keys() != {"action", "binding"}:
                raise Denied("unsupported witness operation")
            if new_entry:
                db.execute("INSERT INTO history VALUES (?,?)", new_entry)
                commitment = self._commitment(row, [*self.lineage, new_entry])
                # A crash after the floor commit and before SQLite commits holds admission.
                self._write_floor(commitment)
            require_identity(self.path, self.file_identity)
        self.last_seen = row
        if new_entry:
            self.lineage.append(new_entry)
            self.commitment = commitment
        return {"identity": row[1:3], "sequence": row[3], "digest": row[4]}


class WitnessHandler(StreamRequestHandler):
    def handle(self):
        self.request.settimeout(4)
        try:
            line = self.rfile.readline(FRAME)
            if not line.endswith(b"\n"):
                return
            request = json.loads(line, object_pairs_hook=unique_object)
            if type(request) is not dict:
                return
            if self.server.signing_key:
                if (request.keys() != {"challenge", "command"} or not _hex(request["challenge"])
                        or type(request["command"]) is not dict):
                    return
                command = request["command"]
                result = (self.server.store.identify() if command == {"action": "identify"}
                          else self.server.store.apply(command))
                response = {"result": result, "signature": sign(self.server.signing_key, canonical({**request, "result": result}))}
            else:
                response = self.server.store.apply(request)
            self.wfile.write(canonical(response) + b"\n")
        except (Denied, OSError, ValueError):
            pass


def serve_witness(path, storage, signing_key=None, floor=None):
    os.umask(0o077)
    path = private_path(path) if signing_key else Path(path)
    if signing_key:
        if not floor or private_path(storage).parent in private_path(floor).parents:
            raise Denied("signed witness needs its floor outside database restoration scope")
        key = private_path(signing_key)
        identity(key)
        # Refuse startup with a missing, unreadable or unsuitable approved signer.
        sign(key, b"studio-witness-startup")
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
            server.store = WitnessStore(storage, floor)
            server.signing_key = key if signing_key else None
            print("WITNESS_READY", flush=True)
            server.serve_forever()


if __name__ == "__main__":
    import sys
    serve_witness(*sys.argv[1:])
