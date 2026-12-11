"""Sanitize exported evidence. The source evidence stays read-only."""
import re
from urllib.parse import unquote

MASK = "[REDACTED]"
QUERY = re.compile(
    r"(?P<key>(?:[?&]|&amp;|%3[fF]|%26)(?:[-\w.]|%[0-9a-fA-F]{2})+?(?:=|%3[dD]))"
    r"(?P<value>\[REDACTED\]|(?:(?!&|%26)[^\s\"'<>])*)",
    re.I,
)
SENSITIVE_QUERY = re.compile(r"token|ticket|secret|session|signature|password|jwt|credential|(?:^|_)auth(?:$|_)|(?:^|_)key(?:$|_)|^code$|^sig$", re.I)
JSON_HEADER = re.compile(r'("(?:proxy-authorization|authorization|set-cookie|cookie)"\s*:\s*")[^"\r\n]*(")', re.I)
HEADER = re.compile(r"(?im)((?<![-\w\"'])(?:proxy-authorization|authorization|set-cookie|cookie)\s*:\s*)[^\r\n]+")
ENV = re.compile(r"(?im)(\b[\w-]*(?:SECRET_KEY|API_KEY|ACCESS_TOKEN|PRIVATE_KEY|JWT_KEY)\s*[=:]\s*)(?!\[REDACTED\])[^\s,}\"']+")
CREDENTIAL = re.compile(r"\b(?:sk_(?:test|live)_[\w-]{10,}|sk-(?:proj-)?[\w-]{20,}|gh[pousr]_[\w]{28,}|eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,})\b")


def redact(text):
    def query(match):
        key = re.sub(r"^(?:[?&]|&amp;|%3f|%26)|(?:=|%3d)$", "", match["key"], flags=re.I)
        return match["key"] + MASK if SENSITIVE_QUERY.search(unquote(key)) else match[0]

    text = QUERY.sub(query, text)
    text = JSON_HEADER.sub(r"\1[REDACTED]\2", text)
    text = HEADER.sub(r"\1[REDACTED]", text)
    text = ENV.sub(r"\1[REDACTED]", text)
    return CREDENTIAL.sub(MASK, text)
