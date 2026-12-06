import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const adapter = fileURLToPath(new URL('./admission.py', import.meta.url));
const maxInput = 65536;
const maxOutput = 1024;

function ledgerAction(path, action, payload) {
  const result = spawnSync('python3', ['-B', adapter, action, path], {
    input: JSON.stringify(payload), encoding: 'utf8', timeout: 5000,
  });
  if (result.status === 3) return false;
  if (result.status !== 0) throw new Error('Acceptance ledger unavailable');
  return action === "inspect_reviewed_fixture" ? JSON.parse(result.stdout) : true;
}

export function initializeFixtureLedger(path, ceiling) {
  ledgerAction(path, 'initialize', ceiling === undefined ? {} : {ceiling});
}

export function readFixtureEnvelopeReviews(path) {
  return ledgerAction(path, 'inspect_reviewed_fixture', {});
}

export function guardFixtureProvider(path, handler, {reviewExactEnvelope = false} = {}) {
  const receipts = new Map();
  return async (req, res) => {
    const deny = (status, message) => {
      res.writeHead(status, {'Content-Type': 'application/json'});
      res.end(JSON.stringify({error: {message}}));
    };
    const operation = req.headers['idempotency-key'];
    if (req.method === 'PUT' && req.url === '/v1/responses/receipt') {
      const receipt = req.headers['x-studio-receipt'];
      if (typeof receipt !== 'string' || receipts.get(receipt) !== operation || !receipts.has(receipt)) {
        deny(403, 'Acceptance receipt denied');
        return;
      }
      try {
        ledgerAction(path, 'finish', {operation, state: 'complete'});
        receipts.delete(receipt);
        res.writeHead(204);
        res.end();
      } catch {
        deny(503, 'Acceptance receipt unavailable');
      }
      return;
    }
    if (req.method !== 'POST' || req.url !== '/v1/responses') {
      deny(405, 'Acceptance fixture only accepts inference POSTs');
      return;
    }
    const turn = req.headers['x-studio-execution'];
    if (typeof operation !== 'string' || typeof turn !== 'string') {
      deny(403, 'Missing durable admission identity');
      return;
    }
    const chunks = [];
    let size = 0;
    try {
      for await (const chunk of req) {
        size += chunk.length;
        if (size > maxInput) {
          // Drain without synchronously buffering an unbounded body.
          res.shouldKeepAlive = false;
          deny(413, 'Input bound exceeded');
          return;
        }
        chunks.push(chunk);
      }
      const bytes = Buffer.concat(chunks);
      let body, wire;
      try {
        wire = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes);
        body = JSON.parse(wire);
      } catch {
        deny(400, 'Invalid fixture JSON');
        return;
      }
      if (body?.model !== 'gpt-isolated' || !Number.isInteger(body.max_output_tokens) ||
          body.max_output_tokens < 1 || body.max_output_tokens > maxOutput) {
        deny(400, 'Fixture model or output bound denied');
        return;
      }
      // One synthetic microdollar per input byte and reserved output byte.
      const admitted = reviewExactEnvelope
        ? ledgerAction(path, 'admit_reviewed_fixture', {turn, operation, wire})
        : ledgerAction(path, 'admit', {turn, operation, reserve: size + body.max_output_tokens});
      if (!admitted) {
        deny(409, 'Durable admission denied');
        return;
      }
      let settled = false;
      const finish = state => {
        if (settled) return;
        settled = true;
        ledgerAction(path, 'finish', {operation, state});
      };
      const receipt = randomUUID();
      res.setHeader('X-Studio-Receipt', receipt);
      res.once('close', () => {
        if (res.writableFinished && res.statusCode === 200) return;
        receipts.delete(receipt);
        try { finish('uncertain'); } catch { /* Pending remains fail-closed. */ }
      });
      const end = res.end.bind(res);
      res.end = (chunk, ...args) => {
        if (res.statusCode === 200) {
          try {
            const output = JSON.parse(chunk).output.flatMap(item => item.content)
              .map(item => item.text ?? '').join('');
            if (Buffer.byteLength(output) > body.max_output_tokens) throw new Error('Output bound exceeded');
          } catch {
            finish('uncertain');
            res.destroy();
            return res;
          }
        }
        if (res.statusCode === 200) receipts.set(receipt, operation);
        return end(chunk, ...args);
      };
      await handler(req, res, wire);
    } catch {
      if (!res.headersSent && !res.destroyed) deny(503, 'Acceptance fixture unavailable');
      else res.destroy();
    }
  };
}
