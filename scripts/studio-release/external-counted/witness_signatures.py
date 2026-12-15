"""OpenSSH signatures over canonical witness messages and Creator-approved policy."""
from hashlib import sha256
import json
from pathlib import Path
import re
import subprocess
from tempfile import NamedTemporaryFile

from provider_gate import Denied

PRINCIPAL = "studio-witness"
NAMESPACE = "studio-witness-v1"
KEYGEN = "/usr/bin/ssh-keygen"


def canonical(value):
    return json.dumps(value, ensure_ascii=True, sort_keys=True, separators=(",", ":")).encode("ascii")


def check_keyring(path, fingerprint):
    if not isinstance(fingerprint, str) or not re.fullmatch(r"[0-9a-f]{64}", fingerprint):
        raise Denied("Creator-pinned witness keyring SHA-256 required")
    try:
        data = Path(path).read_bytes()
    except OSError:
        raise Denied("approved witness keyring unavailable") from None
    if not 0 < len(data) <= 16384 or sha256(data).hexdigest() != fingerprint:
        raise Denied("approved witness keyring changed")
    return data


def sign(private_key, message):
    try:
        result = subprocess.run([KEYGEN, "-Y", "sign", "-f", str(private_key), "-n", NAMESPACE],
                                input=message, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                timeout=3, check=True)
    except (OSError, subprocess.SubprocessError):
        raise Denied("witness signing unavailable") from None
    return result.stdout.decode("ascii")


def verify(keyring, message, signature):
    if (type(signature) is not str or len(signature) > 4096
            or not signature.startswith("-----BEGIN SSH SIGNATURE-----\n")):
        raise Denied("invalid witness signature")
    try:
        with NamedTemporaryFile() as signers, NamedTemporaryFile() as detached:
            signers.write(keyring)
            signers.flush()
            detached.write(signature.encode("ascii"))
            detached.flush()
            subprocess.run([KEYGEN, "-Y", "verify", "-f", signers.name, "-I", PRINCIPAL,
                            "-n", NAMESPACE, "-s", detached.name], input=message,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=3, check=True)
    except (OSError, ValueError, subprocess.SubprocessError):
        raise Denied("witness signature verification denied") from None
