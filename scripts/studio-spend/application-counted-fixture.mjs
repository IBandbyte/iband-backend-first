import {createHash, randomBytes, timingSafeEqual} from 'node:crypto';
import {execFileSync, spawn} from 'node:child_process';
import {lstat, open, mkdtemp, mkdir, rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {createConnection} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {fixtureStructuredResult} from '../studio-isolated-provider-fixture.mjs';

export const COUNTED_MODEL = 'gpt-5.4-mini-2026-03-17';
const driver = fileURLToPath(new URL('./run_application_counted_fixture.py', import.meta.url));
const MAX_BODY = 256_000;

export function reviewApplicationFixturePlan(captured) {
  return captured.map(({body}) => ({
    ...body, model: COUNTED_MODEL, input: 'Late application input is admitted separately.',
    store: false, truncation: 'disabled', service_tier: 'default',
  }));
}

function custodian(directory, witness) {
  const child = spawn('python3', ['-Bu', driver, directory, witness], {
    stdio: ['pipe', 'pipe', 'inherit'], env: {PATH: process.env.PATH},
  });
  const output = createInterface({input: child.stdout})[Symbol.asyncIterator]();
  const exited = new Promise((resolve,reject) => child.once('exit', resolve).once('error', reject));
  exited.catch(() => {});
  child.stdin.on('error', () => {});
  return {
    async verifyPrivateProcess() {
      try {
        const probe = await open('/proc/'+child.pid+'/mem','r');
        await probe.close();
      } catch(error) {
        if (['EACCES','EPERM'].includes(error.code)) return;
        throw error;
      }
      throw Error('Counted broker memory accessible outside custodian');
    },
    async send(message) {
      await new Promise((resolve, reject) => child.stdin.write(JSON.stringify(message) + '\n',
        error => error ? reject(error) : resolve()));
      const value = await output.next();
      if (value.done) throw Error('Counted broker unavailable');
      return JSON.parse(value.value);
    },
    async close() {
      child.stdin.end();
      await exited;
    },
  };
}

function namespacedCustodian(path) {
  return {
    async send(message) {
      const command = message.command === 'bootstrap' ? {command:'ping'} : message;
      const connection = createConnection({path});
      connection.setTimeout(10000,()=>connection.destroy(Error('Namespaced broker timeout')));
      try {
        await new Promise((resolve,reject)=>{
          connection.once('error',reject);
          connection.once('connect',resolve);
        });
        connection.write(JSON.stringify(command)+'\n');
        const output=createInterface({input:connection})[Symbol.asyncIterator]();
        const line=await output.next();
        if (line.done || line.value.length>2_000_000) throw Error('Namespaced broker unavailable');
        const reply=JSON.parse(line.value);
        return reply.ready ? {anchor:{binding:reply.binding}} : reply;
      } finally {connection.destroy();}
    },
    async close() {},
    async verifyPrivateProcess() {
      // The runner separately verifies the worker only mounts this IPC socket.
      if (!(await lstat(path)).isSocket()) throw Error('Namespaced broker IPC is not a socket');
    },
  };
}

async function readWire(req) {
  const chunks = [];
  let size = 0;
  for await (const data of req) {
    size += data.length;
    if (size > MAX_BODY) throw Error('Counted request envelope exceeds body limit');
    chunks.push(data);
  }
  return new TextDecoder('utf-8', {fatal:true, ignoreBOM:true}).decode(Buffer.concat(chunks));
}

export async function startCountedApplicationFixture(plan, {createResult=fixtureStructuredResult}={}) {
  const external = process.env.STUDIO_COUNTED_BROKER_SOCKET;
  const directory = external ? null : await mkdtemp(join(tmpdir(),'studio-counted-app-'));
  const witness = directory ? join(directory,'independent-witness','witness.sqlite') : null;
  if (directory) await mkdir(join(directory,'independent-witness'), {mode:0o700});
  let worker, server;
  try {
    if (external) {
      if (external !== '/runner/ipc/broker.sock' || process.env.STUDIO_PHYSICAL_GATED !== 'true') {
        throw Error('Namespaced broker path denied');
      }
      worker=namespacedCustodian(external);
    } else {
      execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-noenc','-days','1',
        '-subj','/CN=studio-provider.test','-addext','subjectAltName=DNS:studio-provider.test',
        '-keyout',join(directory,'fixture-key.pem'),'-out',join(directory,'fixture-cert.pem')],{stdio:'ignore'});
      worker = custodian(directory,witness);
    }
    const {anchor} = await worker.send({command:'bootstrap', plan});
    if (!anchor) throw Error('Counted broker did not establish authority');
    await worker.verifyPrivateProcess();
    const session = randomBytes(32).toString('hex');
    let busy = false;
    const observed = [];
    server = createServer(async (req,res) => {
      const respond = (status,object) => {
        res.writeHead(status, {'Content-Type':'application/json'});
        res.end(JSON.stringify(object));
      };
      const token = req.headers['x-studio-broker-session'];
      if (req.method !== 'POST' || req.url !== '/v1/responses' || req.headers.authorization ||
          typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token) ||
          !timingSafeEqual(Buffer.from(token), Buffer.from(session))) {
        respond(403,{error:{message:'Counted broker ingress denied'}});
        return;
      }
      if (busy) {
        respond(409,{error:{message:'Counted broker already processing a request'}});
        return;
      }
      busy = true;
      try {
        const wire = await readWire(req);
        const body = JSON.parse(wire);
        const operation = req.headers['idempotency-key'];
        const execution = req.headers['x-studio-execution'];
        const reply = createResult(body,{input:JSON.parse(body.input)});
        if (!reply) return respond(400,{error:{message:'Unreviewed counted schema'}});
        const result = await worker.send({command:'submit',operation,execution,wire,reply});
        if (result.denied) return respond(409,{error:{message:result.denied}});
        if (result.uncertain) return respond(503,{error:{message:'Provider outcome held'}});
        observed.push({operation,execution,sha256:createHash('sha256').update(wire).digest('hex')});
        respond(200,{
          id:'counted-fixture-'+operation, model:COUNTED_MODEL, usage:result.usage,
          output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(result.result)}]}],
        });
      } catch {
        respond(503,{error:{message:'Counted fixture unavailable'}});
      } finally {
        busy = false;
      }
    });
    await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
    return {
      endpoint:'http://127.0.0.1:'+server.address().port+'/v1/responses',
      session, observed,
      async evidence() {return worker.send({command:'inspect'});},
      async restart() {
        if (busy) throw Error('Counted broker is busy');
        busy=true;
        try {
          if (!external) {
            await worker.close();
            worker=custodian(directory,witness);
          }
          const {anchor:reopened}=await worker.send({command:'reopen',anchor});
          if (reopened?.binding!==anchor.binding) throw Error('Counted broker anchor changed');
          await worker.verifyPrivateProcess();
        } finally {busy=false;}
      },
      async close() {
        server.closeAllConnections();
        await new Promise(resolve=>server.close(resolve));
        await worker.close();
        if (directory) await rm(directory,{recursive:true,force:true});
      },
    };
  } catch(error) {
    if (server?.listening) await new Promise(resolve=>server.close(resolve));
    if (worker) await worker.close();
    if (directory) await rm(directory,{recursive:true,force:true});
    throw error;
  }
}
