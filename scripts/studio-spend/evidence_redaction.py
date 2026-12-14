"""Sanitize exported evidence. The source evidence stays read-only."""
import re
from urllib.parse import unquote

MASK = "[REDACTED]"
RAW_QUERY = re.compile(
    r"(?P<key>(?:[?&]|&amp;)(?:[-\w.]|%[0-9a-f]{2})+=)"
    r"(?P<value>\[REDACTED\]|[^&#\s\"'<>]*)",
    re.I,
)
ENCODED_QUERY = re.compile(
    r"(?P<key>(?:%3f|%26)(?:[-\w.]|%(?!26|3d|3f)[0-9a-f]{2})+%3d)"
    r"(?P<value>\[REDACTED\]|(?:(?!&|%26|%23)[^\s\"'<>])*)",
    re.I,
)
SENSITIVE_QUERY = re.compile(
    r"token|ticket|secret|session|signature|password|jwt|credential"
    r"|(?:^|[-_.])(?:auth|key)(?:$|[-_.])|^code$|^sig$", re.I,
)
JSON_HEADER = re.compile(
    r'("(?:proxy-authorization|authorization|set-cookie|cookie)"\s*:\s*")'
    r'(?:\\[^\r\n]|[^"\\\r\n])*(")', re.I,
)
HEADER = re.compile(r"(?im)((?<![-\w\"'])(?:proxy-authorization|authorization|set-cookie|cookie)\s*:\s*)[^\r\n]+")
ENV = re.compile(
    r"(?P<key>\b[\w-]*(?:SECRET_KEY|API_KEY|ACCESS_TOKEN|PRIVATE_KEY|JWT_KEY)\s*[=:]\s*)"
    r"(?P<value>\"(?:\\[^\r\n]|[^\"\\\r\n])*\"|'(?:\\[^\r\n]|[^'\\\r\n])*'|"
    r"\[REDACTED\]|[^\s,}\"']+)", re.I,
)
CREDENTIAL = re.compile(
    r"\b(?:sk_(?:test|live)_[\w-]{10,}|sk-(?:proj-)?[\w-]{20,}|gh[pousr]_[\w]{28,}"
    r"|eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}|nonpaid-fixture-[0-9a-f]{64})\b"
)


def redact(text):
    def query(match):
        key = re.sub(r"^(?:[?&]|&amp;|%3f|%26)|(?:=|%3d)$", "", match["key"], flags=re.I)
        return match["key"] + MASK if SENSITIVE_QUERY.search(unquote(key)) else match[0]

    def assignment(match):
        quote = match["value"][0]
        value = quote + MASK + quote if quote in "\"'" else MASK
        return match["key"] + value

    text = RAW_QUERY.sub(query, text)
    text = ENCODED_QUERY.sub(query, text)
    text = JSON_HEADER.sub(r"\1[REDACTED]\2", text)
    text = HEADER.sub(r"\1[REDACTED]", text)
    text = ENV.sub(assignment, text)
    return CREDENTIAL.sub(MASK, text)
