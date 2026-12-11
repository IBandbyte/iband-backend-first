"""Export redacted transcripts and marker provenance, leaving source ZIPs intact."""
import argparse
import hashlib
import io
from pathlib import PurePosixPath
import zipfile

from evidence_redaction import redact


def export_history(source, destination):
    rows = []

    def visit(incoming, output, prefix):
        with zipfile.ZipFile(incoming) as original:
            names = original.namelist()
            if len(set(names)) != len(names):
                raise ValueError("duplicate evidence member")
            for name in names:
                path = PurePosixPath(name)
                if path.is_absolute() or ".." in path.parts or "\\" in name:
                    raise ValueError("invalid evidence path")
                if name.endswith(".zip"):
                    visit(io.BytesIO(original.read(name)), output, f"{prefix}{name[:-4]}/")
                elif (path.suffix in {".log", ".tsv", ".txt", ".json"}
                      and not any(part == "source" for part in path.parts)):
                    raw = original.read(name)
                    text = raw.decode("utf-8-sig", errors="replace")
                    safe = redact(text)
                    if redact(safe) != safe:
                        raise ValueError("non-idempotent evidence redaction")
                    output.writestr(prefix + name, safe)
                    rows.append((prefix + name, hashlib.sha256(raw).hexdigest(),
                                 hashlib.sha256(safe.encode()).hexdigest(),
                                 safe.count("[REDACTED]") - text.count("[REDACTED]")))

    with zipfile.ZipFile(destination, "x", compression=zipfile.ZIP_DEFLATED) as output:
        visit(source, output, "")
        output.writestr("REDACTION-INDEX.tsv",
                        "path\toriginal_sha256\texported_sha256\tadditional_masks\n" +
                        "".join("\t".join(map(str, row)) + "\n" for row in rows))
    return len(rows), sum(row[3] for row in rows)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source")
    parser.add_argument("destination")
    args = parser.parse_args()
    count, masks = export_history(args.source, args.destination)
    print(f"Sanitized evidence records: {count}; additional masks: {masks}")
