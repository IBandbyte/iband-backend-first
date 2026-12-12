import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createConnection} from 'node:net';
import {createProductionHttpDrain} from '../ai/creative-assets/ProductionHttpDrain.mjs';

let respond;
let entered;
const requested = new Promise(resolve => { entered = resolve; });
const host = createProductionHttpDrain((req, res) => {
  respond = () => res.end('finished');
  entered();
});
host.server.listen(0, '127.0.0.1');
await once(host.server, 'listening');
const connect = () => createConnection(host.server.address().port, '127.0.0.1');
const idle = connect();
const active = connect();
try {
  await Promise.all([once(idle, 'connect'), once(active, 'connect')]);
  active.write('GET /health HTTP/1.1\r\nHost: localhost\r\n\r\n');
  await requested;
  const closedIdle = once(idle, 'close');
  const response = [];
  active.on('data', chunk => response.push(chunk));
  const closedActive = once(active, 'close');
  const drain = host.close();
  let complete = false;
  void drain.then(() => { complete = true; });
  await closedIdle;
  assert.equal(complete, false, 'idle shutdown must not cut off the active response');
  respond();
  await Promise.all([closedActive, drain]);
  assert.match(Buffer.concat(response).toString(), /finished/);
} finally {
  active.destroy();
  idle.destroy();
  await host.close();
}

let started;
const stalled = new Promise(resolve => { started = resolve; });
const expiry = createProductionHttpDrain(() => started(), {timeoutMs: 80});
expiry.server.listen(0, '127.0.0.1');
await once(expiry.server, 'listening');
const blocked = createConnection(expiry.server.address().port, '127.0.0.1');
try {
  await once(blocked, 'connect');
  blocked.write('GET /private-film HTTP/1.1\r\nHost: localhost\r\n\r\n');
  await stalled;
  const forced = once(blocked, 'close');
  await assert.rejects(expiry.close(), /PRODUCTION_HTTP_DRAIN_DEADLINE/);
  await forced;
} finally {
  blocked.destroy();
  await expiry.close().catch(() => {});
}
console.log('GREEN CREATIVE_ASSET_LISTENER_DRAINS_ACTIVE_AND_BOUNDS_STUCK_HTTP');
