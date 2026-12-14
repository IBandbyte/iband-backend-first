#!/usr/bin/env bash
set -euo pipefail
cd /work/backend
export PATH="/work/runtime:$PATH" HOME=/tmp
export MOVIE_MENTOR_ISOLATED_MONGO_URI='mongodb://127.0.0.1:27017/studio_browser_acceptance?replicaSet=rs0'
export STUDIO_PHYSICAL_GATED=true STUDIO_BROWSER_EXECUTABLE=/usr/lib/chromium/chromium
export STUDIO_COUNTED_BROKER_SOCKET=/runner/ipc/broker.sock
export STUDIO_COUNTED_APPLICATION_LOG=/work/counted-evidence.json

printf 'WORKER_NAMESPACE %s\n' "$(readlink /proc/self/ns/net)"
python3 - <<'PY'
import errno, socket
from pathlib import Path
assert set(name for _, name in socket.if_nameindex()) == {"lo"}
assert not any(Path("/runner", name).exists() for name in (
    "authority", "ledger", "provider", "witness", "witness-storage", "origin-identity", "trust"
))
assert Path("/runner/ipc/broker.sock").is_socket()
for family, address in ((socket.AF_INET, ("192.0.2.1", 443)), (socket.AF_INET6, ("2001:db8::1", 443))):
    try:
        with socket.socket(family) as probe:
            probe.settimeout(1)
            probe.connect(address)
    except OSError as error:
        assert error.errno in {errno.ENETUNREACH, errno.EADDRNOTAVAIL, errno.EAFNOSUPPORT, errno.EACCES}, error
    else:
        raise AssertionError("worker can reach a non-loopback TCP destination")
print("GREEN RUNNER_WORKER_RAW_IPV4_IPV6_EGRESS_AND_PRIVATE_MOUNTS_DENIED")
PY

mongo=$(mktemp -d /tmp/studio-runner-mongo.XXXXXXXX)
mongod --dbpath "$mongo" --bind_ip 127.0.0.1 --port 27017 --replSet rs0 \
  --wiredTigerCacheSizeGB 0.25 --logpath "$mongo/mongod.log" &
pid=$!
trap 'kill "$pid" 2>/dev/null || true; wait "$pid" || true' EXIT
node --input-type=module <<'JS'
import mongoose from 'mongoose';
for(let attempt=0;attempt<75;attempt++){
 const client=new mongoose.mongo.MongoClient('mongodb://127.0.0.1:27017/admin?directConnection=true',{serverSelectionTimeoutMS:400});
 try{
  await client.connect();
  const db=client.db('admin');
  try{await db.command({replSetInitiate:{_id:'rs0',members:[{_id:0,host:'127.0.0.1:27017'}]}});}
  catch(error){if(error.codeName!=='AlreadyInitialized')throw error;}
  if((await db.command({hello:1})).isWritablePrimary)process.exit(0);
 }catch(error){if(attempt===74)throw error;}
 finally{await client.close();}
 await new Promise(resolve=>setTimeout(resolve,200));
}
throw Error('Isolated MongoDB replica set unavailable');
JS
if [[ ${STUDIO_QUALIFY_PROFILE:-standard} == observe ]]; then
  python3 -B scripts/studio-release/external-counted/observe-worker.py
else
  node scripts/verify-studio-physical-browser.mjs
fi
