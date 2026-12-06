import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {guardFixtureProvider, initializeFixtureLedger} from './studio-spend/fixture-admission.mjs';
import {acceptanceProviderRequest, acknowledgeAcceptanceProviderResponse} from '../ai/MovieMentorAcceptanceProviderTransport.js';

const directory=await mkdtemp(join(tmpdir(),'studio-admission-'));
const body={model:'gpt-isolated',max_output_tokens:32,input:'fixture'};
let server, url, calls=0, arrival, release, behavior;
async function start(ledger, ceiling) {
  if(ceiling!==null)initializeFixtureLedger(ledger,ceiling);
  server=createServer(guardFixtureProvider(ledger,async(req,res)=>{
    calls++;
    if(behavior==='hold'){arrival();await new Promise(resolve=>{release=resolve;});}
    if(behavior==='lost'){res.destroy();return;}
    res.writeHead(200,{'Content-Type':'application/json'});
    res.end(JSON.stringify({output:[{content:[{text:'fixture'}]}]}));
  }));
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  url='http://127.0.0.1:'+server.address().port+'/v1/responses';
}
async function stop() {
  if(server?.listening)await new Promise(resolve=>server.close(resolve));
}
async function post(id, input=body, turn='turn', signal){
  const response=await fetch(url,{method:'POST',
    headers:id?{'idempotency-key':id,'x-studio-execution':turn}:{},body:JSON.stringify(input),signal});
  await response.text();
  await acknowledgeAcceptanceProviderResponse(url,response,{providerOperationId:id},signal);
  return response;
}

try{
  const quota=join(directory,'quota.sqlite');
  await start(quota);
  process.env.STUDIO_ACCEPTANCE_PROVIDER_ENDPOINT=url;
  assert.throws(()=>acceptanceProviderRequest('https://example.invalid/v1/responses',body,{},
    {executionId:'turn',providerOperationId:'blocked'}),/transport denied/);
  assert.equal((await post(null)).status,403);
  assert.equal((await post('bad-model',{...body,model:'other'})).status,400);
  assert.equal((await post('bad-output',{...body,max_output_tokens:1025})).status,400);
  assert.equal((await post('bad-input',{...body,input:'x'.repeat(65537)})).status,413);
  behavior='hold';
  const entered=new Promise(resolve=>{arrival=resolve;});
  const inFlight=post('one');
  await entered;
  assert.equal((await post('concurrent')).status,409);
  release();
  assert.equal((await inFlight).status,200);
  behavior=null;
  assert.equal((await post('one')).status,409);
  for(let i=2;i<=15;i++)assert.equal((await post(String(i),body,'turn-'+(i%2))).status,200);
  await stop();
  await start(quota,null);
  assert.equal((await post('sixteen')).status,409);
  assert.equal(calls,15);
  console.log('GREEN STUDIO_COMPULSORY_GATE_MODEL_BOUNDS_CONCURRENCY_AND_RESTART_CEILING');

  const money=join(directory,'money.sqlite');
  await stop();
  await start(money,Buffer.byteLength(JSON.stringify(body))+body.max_output_tokens);
  assert.equal((await post('cost-one')).status,200);
  await stop();
  await start(money,null);
  assert.equal((await post('cost-two')).status,409);
  console.log('GREEN STUDIO_COMPULSORY_GATE_PERSISTENT_COST_CEILING');

  await stop();
  await start(join(directory,'lost.sqlite'));
  behavior='lost';
  await assert.rejects(post('lost'));
  behavior=null;
  assert.equal((await post('lost-retry')).status,409);
  console.log('GREEN STUDIO_COMPULSORY_GATE_LOST_RESPONSE_HOLD');

  await stop();
  await start(join(directory,'timeout.sqlite'));
  behavior='hold';
  const accepted=new Promise(resolve=>{arrival=resolve;});
  const controller=new AbortController();
  const timed=post('timeout',body,'turn',controller.signal);
  await accepted;
  setTimeout(()=>controller.abort(),25);
  await assert.rejects(timed,/abort/i);
  release();
  behavior=null;
  assert.equal((await post('timeout-retry')).status,409);
  console.log('GREEN STUDIO_COMPULSORY_GATE_TIMEOUT_HOLD');
}finally{await stop();}
