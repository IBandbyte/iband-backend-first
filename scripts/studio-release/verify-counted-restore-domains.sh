#!/usr/bin/env bash
# Local synthetic-only rehearsal. The Docker daemon and pinned image must already exist.
set -euo pipefail
evidence=$(realpath "${1:?usage: $0 PHYSICAL_COUNTED_EVIDENCE_JSON}")
source_dir=$(cd "$(dirname "$0")/../studio-spend" && pwd -P)
base=python@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016
docker image inspect "$base" >/dev/null
context=$(mktemp -d)
name=counted-restore-$(basename "$context" | tr '[:upper:]' '[:lower:]')
cleanup() {
  docker volume rm "$name-ledger" "$name-witness" >/dev/null 2>&1 || true
  docker image rm "$name" >/dev/null 2>&1 || true
  rm -rf -- "$context"
}
trap cleanup EXIT
for file in application_counted_ledger complete_journey_admission complete_journey_fixture_broker     counted_journey_authority isolated_responses_authority ledger_replay_guard     model_financial_authority provider_gate routed_fixture_journey_broker     run_application_counted_fixture structured_envelope_review verify_application_counted_failures; do
  install -m 0444 "$source_dir/$file.py" "$context/$file.py"
done
install -m 0444 "$evidence" "$context/application-evidence.json"
cat > "$context/Dockerfile" <<EOF
FROM $base
WORKDIR /proof
COPY . .
ENTRYPOINT ["python","-Bu","verify_application_counted_failures.py","application-evidence.json"]
EOF
docker build --network none --pull=false --tag "$name" "$context"
docker volume create "$name-ledger" >/dev/null
docker volume create "$name-witness" >/dev/null
printf 'Synthetic only, network=none, distinct ledger and witness mounts, pinned image %s\n' "$base"
docker run --pull=never --rm --network none --read-only --cap-drop ALL   --security-opt no-new-privileges   --mount "type=volume,source=$name-ledger,target=/accepted-ledger"   --mount "type=volume,source=$name-witness,target=/independent-witness"   --env STUDIO_COUNTED_LEDGER_VOLUME=/accepted-ledger   --env STUDIO_COUNTED_WITNESS_VOLUME=/independent-witness "$name"
