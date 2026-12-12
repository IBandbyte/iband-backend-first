import assert from 'node:assert/strict';
import {mkdtemp, mkdir, open, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createImmutableMediaStore} from '../ai/creative-assets/ImmutableMediaStore.mjs';

const MiB = 1024 * 1024;
const snapshotSize = 8 * MiB;
const root = await mkdtemp(join(tmpdir(), 'studio-snapshot-topology-'));
const scope = {actor: 'owner', projectId: 'project'};
const snapshots = [];
let restoreWrite;

try {
  const stores = [];
  for (const name of ['first', 'second', 'third']) {
    const storageRoot = join(root, name);
    await mkdir(storageRoot, {mode: 0o700});
    stores.push(createImmutableMediaStore({
      root: storageRoot,
      authorize: async () => true,
      exclusiveProcessSnapshots: true,
    }));
  }
  const content = Buffer.alloc(snapshotSize, 41);
  const receipts = await Promise.all(stores.map(store =>
    store.put({...scope, kind: 'video', bytes: content}),
  ));
  const oversized = await stores[0].put({
    ...scope, kind: 'video', bytes: Buffer.alloc(17 * MiB, 13),
  });
  const probe = await open(join(root, 'write-probe'), 'wx');
  const fileHandle = Object.getPrototypeOf(probe);
  await probe.close();
  const originalWrite = fileHandle.write;
  let bytesWritten = 0;
  fileHandle.write = async function (...args) {
    const result = await Reflect.apply(originalWrite, this, args);
    bytesWritten += result.bytesWritten;
    return result;
  };
  restoreWrite = () => { fileHandle.write = originalWrite; };

  const admitted = await Promise.allSettled(stores.map(async (store, index) => {
    const snapshot = await store.openVerified({...scope, receipt: receipts[index]});
    snapshots.push(snapshot);
    return snapshot;
  }));
  for (const result of admitted) {
    assert.equal(result.status, 'fulfilled', String(result.reason));
    assert.deepEqual(await result.value.readChunk(snapshotSize - 2, 2), Buffer.from([41, 41]));
  }
  assert.equal(bytesWritten, snapshotSize, 'the third independent root must share the process ceiling');
  await Promise.all(snapshots.map(snapshot => snapshot.close()));

  bytesWritten = 0;
  const large = await stores[0].openVerified({...scope, receipt: oversized});
  snapshots.push(large);
  assert.equal(bytesWritten, 17 * MiB, 'large full objects must use the verified file fallback');
  assert.deepEqual(await large.readChunk(17 * MiB - 2, 2), Buffer.from([13, 13]));
  await large.close();
  bytesWritten = 0;
  const reopened = await stores[0].openVerified({...scope, receipt: receipts[0]});
  snapshots.push(reopened);
  assert.equal(bytesWritten, 0, 'closing all snapshots must restore process memory capacity');
  assert.deepEqual(await reopened.readChunk(0, 2), Buffer.from([41, 41]));
  await reopened.close();
  console.log('GREEN PRIVATE_MEDIA_PROCESS_SNAPSHOT_BUDGET_AND_FILE_FALLBACK');
} finally {
  restoreWrite?.();
  try {
    await Promise.all(snapshots.map(snapshot => snapshot.close()));
  } finally {
    await rm(root, {recursive: true, force: true});
  }
}
