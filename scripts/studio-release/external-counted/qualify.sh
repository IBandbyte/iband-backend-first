#!/usr/bin/env bash
# Synthetic only, disposable local Docker. No registry pull, publish or deploy.
set -euo pipefail
backend=$(realpath "${1:?usage: qualify.sh BACKEND FRONTEND RECOVERED_ENVELOPE_JSON EVIDENCE_DIR [full|lost|redirect|tls-name]}")
frontend=$(realpath "${2:?pinned frontend required}")
previous=$(realpath "${3:?prior certified fixture envelope evidence required}")
result=$(realpath "${4:?private evidence directory required}")
scenario=${5:-full}
case "$scenario" in full|lost|redirect|tls-name) ;; *) exit 2;; esac
profile=${STUDIO_QUALIFY_PROFILE:-standard}
case "$profile" in standard|compact|observe) ;; *) echo "Unknown runner profile" >&2; exit 2;; esac
front_tree=06802a10826838b43db4e9343c0e2930ea2d564a
test "$(git -C "$frontend" rev-parse HEAD^{tree})" = "$front_tree"
git -C "$backend" diff --quiet HEAD
backend_tree=$(git -C "$backend" rev-parse HEAD^{tree})
test "$backend_tree" = "${STUDIO_EXPECTED_BACKEND_TREE:?set to the reviewed exact backend tree}"
umask 077
ctx=$(mktemp -d)
tag=studio-namespaced-$(basename "$ctx" | tr '[:upper:]' '[:lower:]')
d() { env -u DOCKER_HOST -u DOCKER_CONTEXT -u DOCKER_TLS -u DOCKER_TLS_VERIFY -u DOCKER_CERT_PATH \
  docker --host="unix://${STUDIO_DOCKER_SOCKET:-/var/run/docker.sock}" "$@"; }
cleanup() {
  d rm -f "$tag-broker" "$tag-provider" "$tag-witness" "$tag-worker" >/dev/null 2>&1 || true
  for volume in ipc ledger authority witness-storage witness provider trust trace origin-identity plan; do
    d volume rm "$tag-$volume" >/dev/null 2>&1 || true
  done
  d image rm "$tag" >/dev/null 2>&1 || true
  rm -rf -- "$ctx"
}
trap cleanup EXIT
while read -r path; do
  if [[ $path == *.py ]]; then git -C "$backend" show "HEAD:$path" > "$ctx/$(basename "$path")"; fi
done < <(git -C "$backend" ls-tree -r --name-only HEAD -- scripts/studio-spend scripts/studio-release/external-counted)
python3 - "$previous" > "$ctx/plan.json" <<'PY'
import json, sys
with open(sys.argv[1]) as source:
    evidence = json.load(source)
rows = evidence["ledger"]["stages"]
assert [item["stage"] for item in rows] == ["connectivity","semantic","story","character","continuity","synthesis"]
print(json.dumps([{**json.loads(row["generation_wire"]), "input":"Reviewed late input"} for row in rows]))
PY
# Share only read-only Debian system packages. Docker VFS never copies the browser runtime.
grep -qx 'VERSION_CODENAME=trixie' /etc/os-release
/usr/bin/python3 "$backend/scripts/studio-release/external-counted/runtime-root.py" "$ctx" |
 d import --change 'ENV PYTHONDONTWRITEBYTECODE=1' --change 'WORKDIR /runner-code' \
   --change 'ENTRYPOINT ["/usr/bin/python3","-Bu","/runner-code/roles.py"]' - "$tag"

for volume in ipc ledger authority witness-storage witness provider trust trace origin-identity plan; do
 d volume create "$tag-$volume" >/dev/null
done
mount_role() { printf 'type=volume,source=%s-%s,target=/runner/%s%s' "$tag" "$1" "$1" "${2:-}"; }
hard=(--pull=never --network none --read-only --cap-drop ALL --security-opt no-new-privileges)
for runtime in /usr/bin /usr/lib /usr/lib64 /etc/ssl/openssl.cnf; do
  test -e "$runtime"
  hard+=(--mount "type=bind,source=$runtime,target=$runtime,readonly")
done
common=(--mount "$(mount_role plan ,readonly)")
small_role=()
worker_role=()
if [[ $profile == compact ]]; then
 small_role=(--memory 128m --memory-swap 128m)
 worker_role=(--memory 3g --memory-swap 3g --cpus 2)
fi
measure_role() {
  local role=$1 limit=$2
  d exec "$tag-$role" sh -ec '
    limit=$(cat /sys/fs/cgroup/memory.max)
    swap=$(cat /sys/fs/cgroup/memory.swap.max)
    peak=$(cat /sys/fs/cgroup/memory.peak)
    printf "ROLE_MEMORY role=%s limit_bytes=%s peak_bytes=%s swap_limit_bytes=%s\n" "$2" "$limit" "$peak" "$swap"
    test "$limit" = "$1"
    test "$swap" = 0
    grep -qx "oom_kill 0" /sys/fs/cgroup/memory.events
  ' _ "$limit" "$role"
}
provider_mode=origin
certname=studio-provider.test
if [[ $scenario == redirect ]]; then provider_mode=redirect-origin; fi
if [[ $scenario == tls-name ]]; then certname=wrong-name.studio-provider.test; fi
d run --rm "${hard[@]}" --entrypoint /bin/sh \
  --mount "$(mount_role ledger)" --mount "$(mount_role authority)" --mount "$(mount_role witness-storage)" \
  --mount "$(mount_role trust)" --mount "$(mount_role trace)" --mount "$(mount_role plan)" --mount "$(mount_role origin-identity)" \
  "$tag" -ec '
umask 077
chmod 700 /runner/ledger /runner/authority /runner/witness-storage /runner/origin-identity
openssl rand -hex 32 > /runner/authority/fixture-token
printf "Bearer nonpaid-fixture-%s" "$(cat /runner/authority/fixture-token)" | sha256sum | cut -d " " -f 1 > /runner/trust/digest
if ! OPENSSL_CONF=/etc/ssl/openssl.cnf openssl req -x509 -newkey rsa:2048 -noenc -days 1 -subj "/CN=$1" \
     -addext "subjectAltName=DNS:$1" -keyout /runner/origin-identity/fixture.key \
     -out /runner/origin-identity/fixture.pem > /dev/null 2>/runner/origin-identity/setup.log; then
  cat /runner/origin-identity/setup.log >&2
  exit 1
fi
cp /runner/origin-identity/fixture.pem /runner/trust/fixture.pem
cp /runner-code/plan.json /runner/plan/plan.json
: > /runner/trace/posts.ndjson
' _ "$certname"
wait_for() {
  local cname=$1 pattern=$2
  for _ in {1..55}; do if d logs "$cname" 2>&1 | grep -q "$pattern"; then return; fi; sleep .15; done
  d logs "$cname" >&2
  return 1
}
if [[ -n ${STUDIO_INDEPENDENT_WITNESS_DIR:-} ]]; then
 witness_mount="type=bind,source=$(realpath "$STUDIO_INDEPENDENT_WITNESS_DIR"),target=/runner/witness,readonly"
 witness_scope=operator-supplied-socket-administration-unverified
else
 witness_mount=$(mount_role witness ,readonly)
 witness_scope=local-namespace-only
 d run -d "${hard[@]}" "${small_role[@]}" --name "$tag-witness" --mount "$(mount_role witness)" \
   --mount "$(mount_role witness-storage)" "$tag" witness >/dev/null
 wait_for "$tag-witness" WITNESS_READY
fi
d run -d "${hard[@]}" "${small_role[@]}" --name "$tag-provider" --mount "$(mount_role provider)" \
  --mount "$(mount_role trust ,readonly)" --mount "$(mount_role trace)" \
  --mount "$(mount_role origin-identity ,readonly)" "$tag" "$provider_mode" >/dev/null
wait_for "$tag-provider" TLS_ORIGIN_READY
d run -d "${hard[@]}" "${small_role[@]}" --name "$tag-broker" "${common[@]}" --mount "$witness_mount" \
  --mount "$(mount_role ipc)" --mount "$(mount_role provider ,readonly)" --mount "$(mount_role trace ,readonly)" \
  --mount "$(mount_role trust ,readonly)" --mount "$(mount_role ledger)" --mount "$(mount_role authority)" \
  "$tag" broker >/dev/null
wait_for "$tag-broker" BROKER_READY
probe() {
 d run --rm "${hard[@]}" "${common[@]}" --mount "$(mount_role ipc ,readonly)" \
   --entrypoint /usr/bin/python3 "$tag" -Bu /runner-code/probe.py "$1"
}
printf 'backend_tree=%s frontend_tree=%s witness=%s scenario=%s profile=%s\n' "$backend_tree" "$front_tree" "$witness_scope" "$scenario" "$profile"
namespaces() {
  d inspect --format '{{.HostConfig.NetworkMode}} {{range .Mounts}}{{.Destination}} {{end}}' "$@"
}
namespaces "$tag-broker" "$tag-provider"
d logs "$tag-broker"
d logs "$tag-provider"
if [[ $scenario != full ]]; then
 probe "$scenario"
 d restart "$tag-broker" >/dev/null
 wait_for "$tag-broker" BROKER_READY
 probe held
 exit
fi
: "${STUDIO_WORKER_NODE:?absolute path to approved Node executable}"
: "${STUDIO_WORKER_MONGOD:?absolute path to approved mongod executable}"
: "${STUDIO_BACKEND_MODULES:?exact-lockfile backend node_modules directory}"
: "${STUDIO_FRONTEND_MODULES:?exact-lockfile frontend node_modules directory}"
for which in backend frontend; do
  if [[ $which == backend ]]; then
    checkout=$backend
    modules=$STUDIO_BACKEND_MODULES
  else
    checkout=$frontend
    modules=$STUDIO_FRONTEND_MODULES
  fi
  lock="$(dirname "$(realpath "$modules")")/package-lock.json"
  actual=$(git -C "$checkout" hash-object "$lock")
  expected=$(git -C "$checkout" rev-parse HEAD:package-lock.json)
  test "$actual" = "$expected"
  printf '%s dependency lock %s\n' "$which" "$actual"
done
# Local packaged runtime dependencies on Debian Trixie amd64.
for dir in /usr/lib/chromium /usr/share/fonts /etc/fonts; do test -d "$dir"; done
mounts=()
for dir in /usr/share/fonts /etc/fonts; do
 mounts+=(--mount "type=bind,source=$dir,target=$dir,readonly")
done
# The rollback operator's shell has a ledger mount only. It neither sees nor copies the witness/anchor.
d exec "$tag-broker" /bin/sh -ec '
  cp /runner/ledger/journey.sqlite /runner/ledger/before-dispatch
  sha256sum /runner/ledger/before-dispatch
'
d run -d "${hard[@]}" "${worker_role[@]}" --name "$tag-worker" --mount "$(mount_role ipc ,readonly)" \
  --tmpfs /work:exec,size=640m "${mounts[@]}" --tmpfs /tmp:exec,size=768m \
  --entrypoint /bin/sleep "$tag" infinity >/dev/null
get_ns() { d exec "$1" readlink /proc/self/ns/net; }
worker_ns=$(get_ns "$tag-worker")
test "$worker_ns" != "$(get_ns "$tag-broker")"
test "$worker_ns" != "$(get_ns "$tag-provider")"
test "$(get_ns "$tag-broker")" != "$(get_ns "$tag-provider")"
if [[ $witness_scope == local-namespace-only ]]; then
 witness_ns=$(get_ns "$tag-witness")
 test "$witness_ns" != "$worker_ns"
 test "$witness_ns" != "$(get_ns "$tag-broker")"
 test "$witness_ns" != "$(get_ns "$tag-provider")"
 printf 'WITNESS_NAMESPACE %s\n' "$witness_ns"
fi
namespaces "$tag-worker"
if [[ $profile == compact ]]; then
 d exec "$tag-worker" sh -ec '
  set -- $(cat /sys/fs/cgroup/cpu.max)
  test "$1" -eq "$(($2 * 2))"
  printf "WORKER_CPU quota_usec=%s period_usec=%s\n" "$1" "$2"
 '
 measure_role worker 3221225472
fi
d exec "$tag-worker" mkdir -p /work/backend/frontend /work/backend/node_modules /work/backend/frontend/node_modules /work/runtime
git -C "$backend" archive HEAD | d exec -i "$tag-worker" tar --no-same-owner -xf - -C /work/backend
git -C "$frontend" archive HEAD | d exec -i "$tag-worker" tar --no-same-owner -xf - -C /work/backend/frontend
tar -C "$STUDIO_BACKEND_MODULES" -cf - . | d exec -i "$tag-worker" tar --no-same-owner -xf - -C /work/backend/node_modules
tar -C "$STUDIO_FRONTEND_MODULES" -cf - . | d exec -i "$tag-worker" tar --no-same-owner -xf - -C /work/backend/frontend/node_modules
d exec -i "$tag-worker" sh -ec 'cat > /work/runtime/node' < "$STUDIO_WORKER_NODE"
d exec -i "$tag-worker" sh -ec 'cat > /work/runtime/mongod' < "$STUDIO_WORKER_MONGOD"
d exec "$tag-worker" chmod +x /work/runtime/node /work/runtime/mongod
sha256sum "$STUDIO_WORKER_NODE" "$STUDIO_WORKER_MONGOD" /usr/lib/chromium/chromium /usr/bin/python3
d exec --env "STUDIO_QUALIFY_PROFILE=$profile" "$tag-worker" \
  bash /work/backend/scripts/studio-release/external-counted/worker.sh
d exec "$tag-worker" cat /work/counted-evidence.json > "$result/routed-counted-evidence.json"
if [[ $profile == compact ]]; then
 measure_role worker 3221225472
 measure_role broker 134217728
 measure_role provider 134217728
 if [[ $witness_scope == local-namespace-only ]]; then measure_role witness 134217728; fi
 printf 'GREEN COMPACT_RUNNER_KERNEL_LIMITS_AND_CREATOR_JOURNEY\n'
fi
d rm -f "$tag-worker" >/dev/null
if [[ $witness_scope == local-namespace-only ]]; then
 d restart "$tag-witness" >/dev/null
 wait_for "$tag-witness" WITNESS_READY
fi
d restart "$tag-broker" >/dev/null
wait_for "$tag-broker" BROKER_READY
probe replay
d rm -f "$tag-broker" >/dev/null
d run --rm "${hard[@]}" --entrypoint /bin/sh --mount "$(mount_role ledger)" "$tag" -ec '
  before=$(stat -c "%i" /runner/ledger/journey.sqlite)
  cat /runner/ledger/before-dispatch > /runner/ledger/journey.sqlite
  sync
  test "$before" = "$(stat -c "%i" /runner/ledger/journey.sqlite)"
  cmp /runner/ledger/before-dispatch /runner/ledger/journey.sqlite
  echo "LEDGER_ONLY_SAME_INODE_RESTORE"
'
d run -d "${hard[@]}" "${small_role[@]}" --name "$tag-broker" "${common[@]}" --mount "$witness_mount" \
  --mount "$(mount_role ipc)" --mount "$(mount_role provider ,readonly)" --mount "$(mount_role trace ,readonly)" \
  --mount "$(mount_role trust ,readonly)" --mount "$(mount_role ledger)" --mount "$(mount_role authority)" \
  "$tag" broker >/dev/null
for _ in {1..55}; do
  if [[ $(d inspect -f '{{.State.Status}}' "$tag-broker") == exited ]]; then break; fi
  sleep .15
done
test "$(d inspect -f '{{.State.Status}}' "$tag-broker")" = exited
test "$(d inspect -f '{{.State.ExitCode}}' "$tag-broker")" != 0
d logs "$tag-broker" 2>&1 | tee "$result/rollback-broker.log" | grep 'independent witness holds admission'
probe closed
