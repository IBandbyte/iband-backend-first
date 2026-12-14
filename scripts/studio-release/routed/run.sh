#!/usr/bin/env bash
# Run only after explicit approval on the named nonproduction Linux host.
set -euo pipefail
backend=${1:?usage: run.sh BACKEND_CHECKOUT EXACT_BACKEND_TREE [DOCKER_SOCKET]}
tree=${2:?exact backend tree required}
sock=${3:-/var/run/docker.sock}
image_base=python@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016
test "$(git -C "$backend" rev-parse HEAD^{tree})" = "$tree"
test -S "$sock"
umask 077
ctx=$(mktemp -d)
run_id="mm-acceptance-$(basename "$ctx" | tr '[:upper:].' '[:lower:]-')"
d() {
  env -u DOCKER_HOST -u DOCKER_CONTEXT -u DOCKER_TLS -u DOCKER_TLS_VERIFY -u DOCKER_CERT_PATH \
    docker --host="unix://$sock" "$@"
}
cleanup() {
  d rm -f "$run_id-broker" "$run_id-mock" "$run_id-interrupt" "$run_id-sink" >/dev/null 2>&1 || true
  d network rm "$run_id-net" >/dev/null 2>&1 || true
  d volume rm "$run_id-digest" "$run_id-secret" "$run_id-ipc" "$run_id-ledger" >/dev/null 2>&1 || true
  d image rm "$run_id" >/dev/null 2>&1 || true
  rm -rf -- "$ctx"
}
trap cleanup EXIT
for module in complete_journey_admission complete_journey_fixture_broker routed_fixture_journey_broker fixture_egress_worker provider_gate structured_envelope_review verify_complete_journey_admission; do
  git -C "$backend" show "$tree:scripts/studio-spend/$module.py" > "$ctx/$module.py"
done
cp "$(dirname "$0")/roles.py" "$ctx/"
cat > "$ctx/Dockerfile" <<EOF
FROM $image_base
WORKDIR /rehearsal
COPY --chmod=0444 *.py ./
ENTRYPOINT ["python", "-EB", "roles.py"]
EOF
d image inspect "$image_base" >/dev/null
d build --network=none --pull=false -t "$run_id" "$ctx"
mkdir -p "$ctx/tls"
openssl req -x509 -newkey rsa:2048 -noenc -days 1 -subj /CN=studio-provider.test \
  -addext subjectAltName=DNS:studio-provider.test -keyout "$ctx/tls/mock-key.pem" \
  -out "$ctx/tls/mock-cert.pem" 2>/dev/null
# Private server key is mounted only into a temporary mock namespace. The
# directory remains host mode 0700, the mock process has its own UID.
chmod 0444 "$ctx/tls/"*.pem
chmod 0755 "$ctx/tls"
install -m 0444 "$ctx/tls/mock-cert.pem" "$ctx/mock-cert.pem"
d network create --internal --subnet 172.30.249.0/29 "$run_id-net" >/dev/null
test "$(d network inspect -f '{{.Internal}}' "$run_id-net")" = true
for volume in secret ipc ledger digest; do d volume create "$run_id-$volume" >/dev/null; done
printf 'candidate=%s image=%s\n' "$tree" "$image_base"
ipc="type=volume,src=$run_id-ipc,dst=/ipc"
ledger="type=volume,src=$run_id-ledger,dst=/ledger"
secret="type=volume,src=$run_id-secret,dst=/fixture-secret"
digest="type=volume,src=$run_id-digest,dst=/fixture-digest"
m_tls="type=bind,src=$ctx/tls,dst=/tls,readonly"
b_tls="type=bind,src=$ctx/mock-cert.pem,dst=/trust/mock-cert.pem,readonly"
hardening=(--read-only --cap-drop=ALL --security-opt no-new-privileges)
d run --rm --network=none "${hardening[@]}" --cap-add=CHOWN \
  --mount "$digest" --mount "$secret" --mount "$ledger" --mount "$ipc" "$run_id" initialize
d run -d --name "$run_id-mock" --network "$run_id-net" --ip 172.30.249.2 --user 10002:10002 "${hardening[@]}" \
  --mount "$digest,readonly" --mount "$m_tls" "$run_id" provider >/dev/null
d run -d --name "$run_id-sink" --network "$run_id-net" --ip 172.30.249.3 --user 10004:10004 "${hardening[@]}" \
  --entrypoint python "$run_id" -Bu -c '
import socket
with socket.create_server(("172.30.249.3", 18089)) as listener:
    print("SINK_READY")
    conn, _ = listener.accept()
    with conn:
        print("UNEXPECTED_REDIRECT_CONNECTION")
' >/dev/null
start_broker() {
  d run -d --name "$run_id-broker" --network "$run_id-net" --ip 172.30.249.4 --user 10001:10001 "${hardening[@]}" \
    --mount "$secret,readonly" --mount "$b_tls" --mount "$ledger" --mount "$ipc" "$run_id" broker "$1" >/dev/null
}
wait_for_log() {
  local container=$1 pattern=$2
  for _ in {1..75}; do
    if d logs "$container" 2>&1 | grep -q "$pattern"; then return 0; fi
    sleep .2
  done
  d logs "$container" >&2
  return 1
}
worker() {
  d run --rm --network=none --user 10003:10003 "${hardening[@]}" \
    --mount "$ipc,readonly" "$run_id" worker "$1"
}
wait_for_log "$run_id-mock" MOCK_READY
wait_for_log "$run_id-sink" SINK_READY
start_broker new
wait_for_log "$run_id-broker" BROKER_READY
d logs "$run_id-broker"
mock_ns=$(d logs "$run_id-mock" | sed -n 's/MOCK_READY netns=//p')
worker_log=$(worker isolation)
printf '%s\n' "$worker_log"
worker_ns=${worker_log##*netns=}
test -n "$mock_ns" && test -n "$worker_ns" && test "$mock_ns" != "$worker_ns"
test "$(d inspect -f '{{.HostConfig.NetworkMode}}' "$run_id-mock")" = "$run_id-net"
for scenario in race unknown redirect; do worker "$scenario"; done
d run -d --name "$run_id-interrupt" --network=none --user 10003:10003 "${hardening[@]}" \
  --mount "$ipc,readonly" "$run_id" worker kill >/dev/null
wait_for_log "$run_id-mock" 'POST kill-count-connectivity'
d kill "$run_id-broker" >/dev/null
test "$(d wait "$run_id-interrupt")" = 0
d logs "$run_id-interrupt"
d rm "$run_id-broker" "$run_id-interrupt" >/dev/null
start_broker restart
wait_for_log "$run_id-broker" BROKER_READY
worker restart
d exec "$run_id-broker" python -EB roles.py verify-ledger
trace=$(d logs "$run_id-mock")
printf '%s\n' "$trace"
test "$(grep -c '^POST ' <<<"$trace")" = 15
test "$(grep -c '^POST race-.* /v1/responses/input_tokens$' <<<"$trace")" = 6
test "$(grep -c '^POST race-.* /v1/responses$' <<<"$trace")" = 6
for scenario in unknown redirect kill; do
  test "$(grep -c "^POST $scenario-count-connectivity /v1/responses/input_tokens$" <<<"$trace")" = 1
done
if grep -Eq 'UNEXPECTED_|UNAUTHORIZED_CLIENT|redirect-target' <<<"$trace"; then exit 1; fi
test "$(d logs "$run_id-sink" 2>&1)" = "SINK_READY"
printf '%s\n' 'PASS synthetic internal-network TLS and durable admission rehearsal'
