"""Isolated Responses transport preparation. Live dispatch is closed."""
from contextlib import contextmanager
from dataclasses import dataclass
from hashlib import sha256
import json
import os
import re
import secrets

from ledger_replay_guard import (
    create_witness, identity as _identity, private_file as _private_file,
    private_path as _private_path, state_digest, witness_mutation,
)
from model_financial_authority import ModelFinancialLedger, ModelSyntheticBroker
from provider_gate import Denied

LIVE_DESTINATION = ("https", "api.openai.com", 443, "POST", "/v1/responses")


def _plan_digest(db):
    immutable = db.execute("""SELECT position,operation,digest,reserve,stage,
        max_input,max_output,rate_in,rate_out FROM attempts ORDER BY position""").fetchall()
    return sha256(json.dumps(immutable, ensure_ascii=True, separators=(",", ":")).encode()).hexdigest()


def _state_digest(db):
    return state_digest(db, "SELECT * FROM isolation", "SELECT * FROM attempts ORDER BY position")


@dataclass(frozen=True)
class LedgerAnchor:
    """Hold outside SQLite in trusted broker configuration across restart."""
    id: str
    plan_sha256: str
    device: int
    inode: int
    witness_device: int
    witness_inode: int


class _IsolatedLedgerFormat(ModelFinancialLedger):
    # Separate from legacy unanchored ledgers and the preexisting fixture.
    _application_id = 0x4D4D5231


class AnchoredModelLedger(_IsolatedLedgerFormat):
    def __init__(self, path, anchor):
        if type(anchor) is not LedgerAnchor:
            raise Denied("trusted broker ledger anchor required")
        super().__init__(_private_path(path))
        self._anchor = anchor
        self._witness = _private_path(self.path.with_suffix(self.path.suffix + '.witness'))

    @classmethod
    def create(cls, path, attempts):
        """Operator-only bootstrap. Never re-provision or re-anchor on restart."""
        path = _private_path(path)
        fresh = _IsolatedLedgerFormat(path)
        reserve = fresh.provision(attempts)
        device, inode = _identity(path)
        with fresh._transaction() as db:
            if db.execute("SELECT 1 FROM attempts WHERE phase!='ready'").fetchone():
                raise Denied("ledger already used before anchor")
            db.execute("CREATE TABLE isolation (id TEXT NOT NULL, plan_sha256 TEXT NOT NULL)")
            binding, plan = secrets.token_hex(32), _plan_digest(db)
            db.execute("INSERT INTO isolation VALUES (?,?)", (binding, plan))
            witness_path = _private_path(path.with_suffix(path.suffix + ".witness"))
            witness = create_witness(witness_path, binding, _state_digest(db))
            anchor = LedgerAnchor(binding, plan, device, inode, *witness)
            if _identity(path) != (device, inode):
                raise Denied("ledger file identity changed during anchor creation")
        return reserve, anchor

    def provision(self, *_args, **_kwargs):
        raise Denied("anchored ledger cannot be reprovisioned")

    @contextmanager
    def _transaction(self):
        expected = (self._anchor.device, self._anchor.inode)
        if _identity(self.path) != expected:
            raise Denied("ledger file identity changed")
        with super()._transaction() as db:
            binding = db.execute("SELECT id, plan_sha256 FROM isolation").fetchall()
            # Check the private plan and pathname while holding SQLite's
            # write lock, before spending or settling anything.
            if (binding != [(self._anchor.id, self._anchor.plan_sha256)]
                    or _plan_digest(db) != self._anchor.plan_sha256):
                raise Denied("ledger plan or anchor changed")
            if _identity(self.path) != expected:
                raise Denied("ledger file identity changed")
            witness = (self._anchor.witness_device, self._anchor.witness_inode)
            with witness_mutation(self._witness, witness, self._anchor.id, lambda: _state_digest(db)):
                yield db
                if _identity(self.path) != expected:
                    raise Denied("ledger file identity changed")

    def verify_identity(self):
        with self._transaction():
            pass


def _read_synthetic_credential(path):
    path = _private_path(path)
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK)
        try:
            _private_file("credential file", os.fstat(fd))
            value = os.read(fd, 128)
        finally:
            os.close(fd)
    except OSError:
        raise Denied("private synthetic broker credential unavailable") from None
    if not re.fullmatch(rb"nonpaid-fixture-[0-9a-f]{64}\n?", value):
        raise Denied("synthetic broker credential required")
    return value.rstrip(b"\n").decode("ascii")


class AnchoredSyntheticResponsesBroker(ModelSyntheticBroker):
    """Qualified private TLS and no-redirect path with a pinned ledger."""

    def __init__(self, ledger, anchor, address, port, *, credential_file, fixture_ca, timeout=2):
        pinned = AnchoredModelLedger(ledger, anchor)
        pinned.verify_identity()
        credential = _read_synthetic_credential(credential_file)
        super().__init__(ledger, address, port, credential, fixture_ca=fixture_ca, timeout=timeout)
        self.ledger = pinned


class PreparedLiveResponsesAuthority:
    """Fixed production destination and ledger identity, with no live capability."""

    __slots__ = ("_ledger",)

    def __init__(self, ledger, anchor):
        self._ledger = AnchoredModelLedger(ledger, anchor)
        self._ledger.verify_identity()

    @property
    def destination(self):
        return LIVE_DESTINATION

    def submit(self, _request):
        raise Denied("live transport disabled: authoritative billing bounds and approval required")
