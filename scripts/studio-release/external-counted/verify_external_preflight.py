"""Physical synthetic checks using an existing public OpenSSH regression key."""
from contextlib import contextmanager, redirect_stdout
from hashlib import sha256
from io import StringIO
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Thread
from time import monotonic, sleep, time

from counted_journey_authority import JOURNEY_STAGES, StagePlan
from provider_gate import Denied
from roles import ExternalLedger
from run_application_counted_fixture import MAX_FIXTURE_INPUT, SYNTHETIC_COUNT_FEE
from runner_preflight import check_policy
from witness_backup import restore_drill, snapshot
from witness_service import SignedWitnessClient, WitnessClient, WitnessStore, _exchange
from witness_signatures import canonical, check_keyring, sign

HERE = Path(__file__).resolve().parent
BINDING = "a" * 64
INITIAL = "b" * 64
NEXT = "c" * 64


def reject(action, *args):
    try:
        action(*args)
    except Denied:
        return
    raise AssertionError("preflight or witness admitted a denied operation")


@contextmanager
def start_service(root, key):
    state, ipc, floor_dir = root / "state", root / "ipc", root / "floor"
    for path in (state, ipc, floor_dir):
        path.mkdir(mode=0o700, exist_ok=True)
    endpoint, database = ipc / "witness.sock", state / "witness.sqlite"
    floor = floor_dir / "commitment.floor"
    process = subprocess.Popen([sys.executable, "-B", str(HERE / "witness_service.py"),
                                str(endpoint), str(database), str(key), str(floor)],
                               stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    try:
        deadline = monotonic() + 6
        while not endpoint.exists():
            if process.poll() is not None or monotonic() >= deadline:
                raise RuntimeError("signed witness startup failed")
            sleep(0.02)
        yield endpoint, database
    finally:
        process.terminate()
        try:
            process.wait(timeout=3)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=3)
        process.stderr.close()


def replay_signed_response(path, signed, keyring):
    with socket.socket(socket.AF_UNIX) as origin:
        origin.bind(str(path))
        origin.listen(1)
        origin.settimeout(3)

        def serve():
            with origin.accept()[0] as client, client.makefile("rb") as body:
                body.readline()
                client.sendall(canonical(signed) + b"\n")

        thread = Thread(target=serve)
        thread.start()
        try:
            reject(SignedWitnessClient(path, keyring).identify)
        finally:
            thread.join(timeout=4)
    assert not thread.is_alive()


def verify_contract(root, signer, keyring_file, fingerprint):
    now = int(time())
    policy = {
        "version": 1,
        "runner_machine_sha256": sha256(Path("/etc/machine-id").read_bytes().strip()).hexdigest(),
        "witness_host_id": "synthetic-independent-machine",
        "runner_operator": "test runner administrator",
        "witness_custodian": "test witness custodian",
        "backend_tree": "1" * 40, "frontend_tree": "2" * 40,
        "scenario": "full", "transport": "ssh-streamlocal",
        "expires_at": now + 60, "retention_until": now + 3600,
        "independent_restore_domain": True, "runner_witness_admin_denied": True,
    }
    signature = root / "authority.json.sig"
    path = root / "authority.json"

    def save():
        data = canonical(policy)
        path.write_bytes(data)
        signature.write_text(sign(signer, data))

    def preflight():
        check_policy(root, fingerprint, policy["backend_tree"], policy["frontend_tree"], "full")

    save()
    with redirect_stdout(StringIO()):
        preflight()
    reject(check_keyring, keyring_file, "3" * 64)
    reject(check_policy, root, fingerprint, "3" * 40, policy["frontend_tree"], "full")
    path.write_bytes(path.read_bytes() + b" ")
    reject(preflight)
    policy["witness_custodian"] = "Test Runner Administrator"
    save()
    reject(preflight)
    policy["witness_custodian"] = "test witness custodian"
    policy["expires_at"] = now - 1
    save()
    reject(preflight)
    print("GREEN WITNESS_CUSTODY_ATTESTATION_TAMPER_SCOPE_EXPIRY_AND_SHARED_ROLE_DENIAL")


def verify_floor_commit_gap(root):
    root.mkdir(mode=0o700)
    ledger = root / "witness.sqlite"
    witness = WitnessStore(ledger)
    anchor = witness.apply({"action": "initialize", "binding": BINDING, "digest": INITIAL})
    child = """
import json, os, sys
from witness_service import WitnessStore
payload = json.load(sys.stdin)
witness = WitnessStore(payload["database"])
commit_floor = witness._write_floor
def interrupt_after_sync(state):
    commit_floor(state)
    os._exit(73)
witness._write_floor = interrupt_after_sync
witness.apply(payload["advance"])
"""
    died = subprocess.run([sys.executable, "-B", "-c", child], input=json.dumps({
        "database": str(ledger), "advance": {"action": "advance", "binding": BINDING,
                                            "identity": list(anchor["identity"]), "before": INITIAL,
                                            "sequence": 0, "digest": NEXT},
    }), text=True, capture_output=True, timeout=5)
    assert died.returncode == 73, died.stderr
    reject(WitnessStore, ledger)
    print("GREEN WITNESS_PROCESS_KILL_BETWEEN_FLOOR_AND_SQLITE_COMMITS_HELD")



def verify_counted_broker_ledger(root, signer, keyring, corpus):
    root.mkdir(mode=0o700)
    prior = json.loads(Path(corpus).read_text())["ledger"]
    stages = prior["stages"]
    assert [stage["stage"] for stage in stages] == list(JOURNEY_STAGES)
    plans = [StagePlan(stage["stage"], stage["generation_wire"].encode(), MAX_FIXTURE_INPUT,
                       SYNTHETIC_COUNT_FEE) for stage in stages]
    ledger_dir = root / "broker-ledger"
    ledger_dir.mkdir(mode=0o700)
    ledger_file = ledger_dir / "journey.sqlite"
    with start_service(root, signer) as (endpoint, _):
        witness = SignedWitnessClient(endpoint, keyring)
        total, anchor = ExternalLedger.create(ledger_file, witness, plans)
        assert total == prior["reserved_microdollars"] == 459822
        ledger = ExternalLedger(ledger_file, witness, anchor)
        first = stages[0]
        ledger.seal_application(first["application_operation"], first["application_execution"],
                                first["generation_wire"].encode())
        admission = ledger.next_request()
        assert admission["wire"] == first["count_wire"]
        saved = ledger_file.read_bytes()
        approved, stage = ledger.begin_dispatch(admission["operation"], admission["wire"].encode())
        assert approved == SYNTHETIC_COUNT_FEE and stage == "count"
        assert ledger.evidence()["planned_posts"] == 12 and ledger.evidence()["creator_turns"] == 1
        inode = ledger_file.stat().st_ino
        ledger_file.write_bytes(saved)
        assert ledger_file.stat().st_ino == inode
        reject(ledger.begin_dispatch, admission["operation"], admission["wire"].encode())
        print("GREEN SIGNED_WITNESS_COUNTED_BROKER_LEDGER_RESERVATION_AND_SAME_INODE_REPLAY_DENIAL")



def main(public_test_key, corpus):
    os.umask(0o077)
    signer = Path(public_test_key).resolve(strict=True)
    public = Path(str(signer) + ".pub").read_bytes()
    with TemporaryDirectory() as directory:
        root = Path(directory).resolve()
        keyring_file = root / "allowed-signers"
        keyring_file.write_bytes(b"studio-witness " + public)
        fingerprint = sha256(keyring_file.read_bytes()).hexdigest()
        keyring = check_keyring(keyring_file, fingerprint)
        verify_contract(root, signer, keyring_file, fingerprint)
        with start_service(root, signer) as (endpoint, database):
            witness = SignedWitnessClient(endpoint, keyring)
            assert witness.identify() == "fresh"
            signed = _exchange(endpoint, {"challenge": "d" * 64, "command": {"action": "identify"}})
            replay_signed_response(root / "replayed.sock", signed, keyring)
            owner = witness.create(BINDING, INITIAL)
            assert witness.identify() == "initialized"
            reject(WitnessClient(endpoint).check, owner, BINDING)
            assert witness.check(owner, BINDING)["sequence"] == 0
            print("GREEN WITNESS_AUTHENTICATED_CHALLENGE_REPLAY_AND_UNSIGNED_DOWNGRADE_DENIAL")

            retention = int(time()) + 3600
            earlier = root / "earlier"
            first_receipt = snapshot(database, earlier, signer, retention)
            inode = database.stat().st_ino
            state = [INITIAL]
            with witness.mutation(owner, BINDING, lambda: state[0]):
                state[0] = NEXT
            assert witness.check(owner, BINDING)["sequence"] == 1
            reject(lambda: witness._request(action="advance", binding=BINDING, identity=list(owner),
                                             before=NEXT, sequence=1, digest=INITIAL))
            assert witness.check(owner, BINDING)["sequence"] == 1
            print("GREEN WITNESS_HIGHER_SEQUENCE_CANNOT_REINTRODUCE_HISTORICAL_DIGEST")
            later = root / "later"
            latest_receipt = snapshot(database, later, signer, retention)
            assert first_receipt != latest_receipt
            restore_drill(later, root / "verified-drill", keyring_file, fingerprint, latest_receipt)
            reject(restore_drill, earlier, root / "denied-stale-drill", keyring_file, fingerprint, latest_receipt)
            with (earlier / "witness.sqlite").open("rb") as image, database.open("wb") as live:
                shutil.copyfileobj(image, live)
            assert database.stat().st_ino == inode
            reject(witness.check, owner, BINDING)
            print("GREEN RUNNING_WITNESS_SAME_INODE_RESTORE_AND_STALE_BACKUP_DENIED")
            replacement = database.with_name("replacement.sqlite")
            shutil.copy2(later / "witness.sqlite", replacement)
            replacement.replace(database)
            assert database.stat().st_ino != inode
            reject(witness.check, owner, BINDING)
            print("GREEN RUNNING_WITNESS_FILE_REPLACEMENT_DENIED")
        # A cold restart against an earlier SQLite archive cannot adopt the
        # restored state while the independently retained floor is current.
        shutil.copy2(earlier / "witness.sqlite", database)
        reject(WitnessStore, database, root / "floor" / "commitment.floor")
        print("GREEN COLD_WITNESS_DATABASE_RESTORE_REJECTED_BY_DURABLE_FLOOR")
        verify_counted_broker_ledger(root / "broker-case", signer, keyring, corpus)
        verify_floor_commit_gap(root / "process-kill-case")


if __name__ == "__main__":
    main(*sys.argv[1:])
