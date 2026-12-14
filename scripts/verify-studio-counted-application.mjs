import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import {verifyGatedConnectivity} from './check-studio-gated-connectivity.mjs';
import {
 COUNTED_MODEL, reviewApplicationFixturePlan, startCountedApplicationFixture,
} from './studio-spend/application-counted-fixture.mjs';
import {fixtureStructuredResult} from './studio-isolated-provider-fixture.mjs';

const STAGES=['connectivity','semantic','story','character','continuity','synthesis'];
const sha=wire=>createHash('sha256').update(wire).digest('hex');
const continuation='Develop the lighthouse scene with Mara at the lantern stairs.';
const mentorText='Keep Mara at the lantern stairs and the letter unsigned. Let the lighthouse beam reveal the next clue.';

export async function verifyCountedApplication({
 page,browser,url,base,db,projectId,prior,entitlements,captured,launch,stop,token,foreignToken,
 outputFile,
}) {
 const plan=reviewApplicationFixturePlan(captured);
 assert.equal(plan.length,6);
 const broker=await startCountedApplicationFixture(plan,{createResult(body,context){
  const result=fixtureStructuredResult(body,context);
  if(body.text.format.name==='movie_mentor_synthesis')result.text=mentorText;
  if(result?.provenance)result.provenance.model=COUNTED_MODEL;
  if(result?.agentId==='story')result.observations=[
   {key:'lighthouse.clue',value:'The beam reveals the next clue',reason:'Preserve the setting',confidence:0.9},
  ];
  if(result?.agentId==='character')result.observations=[
   {key:'character.Mara',value:'Mara stays at the lantern stairs',reason:'Preserve character position',confidence:0.9},
  ];
  return result;
 }});
 let child;
 const environment={
  IBAND_AI_PROVIDER:'openai', IBAND_AI_MODEL:COUNTED_MODEL,
  IBAND_AI_BASE_URL:broker.endpoint, IBAND_AI_API_KEY:'', OPENAI_API_KEY:'',
  STUDIO_ACCEPTANCE_PROVIDER_ENDPOINT:broker.endpoint, STUDIO_COUNTED_PROVIDER_FIXTURE:'synthetic-only',
  STUDIO_COUNTED_PROVIDER_SESSION:broker.session, NODE_ENV:'test',
 };
 try {
  const before=await broker.evidence();
  assert.equal(before.ledger.planned_posts,12);
  assert.equal(before.ledger.creator_turns,1);
  assert.equal(before.ledger.reserved_microdollars,459822);
  assert.deepEqual(before.posts,[]);
  const incoming={
   'Content-Type':'application/json','Idempotency-Key':'acceptance-connectivity',
   'X-Studio-Execution':'acceptance-connectivity','X-Studio-Broker-Session':broker.session,
  };
  const submit=(wire,headers=incoming)=>fetch(broker.endpoint,{method:'POST',headers,body:wire,redirect:'error'});
  assert.equal((await fetch(broker.endpoint+'/input_tokens')).status,403);
  assert.equal((await submit(JSON.stringify(plan[0]),{'Content-Type':'application/json'})).status,403);
  const denied=await submit(JSON.stringify({...plan[0],input:JSON.stringify({creatorMessage:'A'.repeat(96000)})}));
  assert.equal(denied.status,409);
  assert.match((await denied.json()).error.message,/pre-reserved fixture input bound/);
  assert.deepEqual(await broker.evidence(),before);
  const envBefore=Object.fromEntries(Object.keys(environment).map(key=>[key,process.env[key]]));
  try {
   Object.assign(process.env,environment);
   const {acceptanceProviderRequest}=await import('../ai/MovieMentorAcceptanceProviderTransport.js');
   const operation={providerOperationId:'acceptance-connectivity',executionId:'acceptance-connectivity'};
   assert.throws(()=>acceptanceProviderRequest('https://api.openai.com/v1/responses',plan[0],{},operation),
    {code:'STUDIO_ACCEPTANCE_TRANSPORT_DENIED'});
   await verifyGatedConnectivity();
  } finally {
   for(const [key,value] of Object.entries(envBefore)) {
    if(value===undefined)delete process.env[key]; else process.env[key]=value;
   }
  }

  const first=await launch(environment);child=first.child;
  const accountingBefore=await entitlements.findOne({principalId:'browser-owner'});
  const receiptStore=db.collection('studio_conversation_receipts');
  const receiptsBefore=await receiptStore.countDocuments({projectId});
  let lostAck;
  await page.route(base+'/studio/strict-conversation-settle',async route=>{
   const response=await route.fetch({maxRedirects:0,maxRetries:0});
   lostAck=await response.json();
   await route.abort('failed');
  },{times:1});
  const workspace=page.getByRole('region',{name:'Canonical Movie Mentor workspace'});
  const conversation=page.getByLabel('Canonical conversation');
  await workspace.waitFor();
  assert.equal(await page.getByLabel('Selected film identity').textContent(),projectId);
  await page.getByRole('textbox',{name:'Creator message',exact:true}).fill(continuation);
  await page.getByRole('button',{name:'Send to Movie Mentor'}).click();
  await conversation.getByText(mentorText,{exact:false}).waitFor();
  await page.getByRole('button',{name:'Request editing'}).waitFor();
  const saved=await db.collection('projects').findOne({_id:projectId});
  const messages=saved.state.conversationMessages;
  assert.equal(saved.ownerId,'browser-owner');
  assert.deepEqual(messages.slice(0,-2),prior.state.conversationMessages);
  assert.equal(messages.at(-2).text,continuation);
  assert.equal(messages.at(-1).text,mentorText);
  assert.deepEqual(saved.state.development,prior.state.development);
  assert.deepEqual(saved.state.scenes,prior.state.scenes);
  assert.equal(saved.revision,prior.revision+1);
  assert.equal(lostAck?.ok,true);
  assert.equal(lostAck.committedRevision,saved.revision);
  const receipt=await receiptStore.findOne({projectId,creatorTurnId:messages.at(-2).id});
  assert.equal(receipt.commitId,lostAck.serverCommitId);
  assert.equal(await receiptStore.countDocuments({projectId}),receiptsBefore+1);
  const after=await entitlements.findOne({principalId:'browser-owner'});
  assert.equal(after.consumedUnits,accountingBefore.consumedUnits+1);
  assert.equal(after.remainingUnits,accountingBefore.remainingUnits-1);
  assert.equal(after.reservedUnits,accountingBefore.reservedUnits);
  console.log('GREEN COUNTED_APPLICATION_CREATOR_APPROVAL_AND_EXACTLY_ONCE_DEBIT_PUBLICATION_AFTER_LOST_ACK');

  const evidence=await broker.evidence();
  assert.deepEqual(evidence.ledger.stages.map(s=>s.stage),STAGES);
  assert.equal(evidence.posts.length,12);
  assert.equal(broker.observed.length,6);
  assert.equal(evidence.ledger.reserved_microdollars,before.ledger.reserved_microdollars);
  for(const [i,stage] of evidence.ledger.stages.entries()){
   const [count,generation]=evidence.posts.slice(i*2,i*2+2);
   assert.deepEqual([count.path,generation.path],['/v1/responses/input_tokens','/v1/responses']);
   assert.equal(stage.phase,'complete');
   assert.equal(sha(stage.count_wire),count.wire_sha256);
   assert.equal(sha(stage.generation_wire),generation.wire_sha256);
   assert.equal(generation.wire_sha256,broker.observed[i].sha256);
   assert.equal(generation.reserved_microdollars,before.ledger.reserved_microdollars);
   const envelope=JSON.parse(stage.generation_wire);
   const {store,max_output_tokens,service_tier,...counted}=envelope;
   assert.deepEqual(JSON.parse(stage.count_wire),counted);
   assert.equal(envelope.model,COUNTED_MODEL);
   assert.equal(stage.counted_input,Buffer.byteLength(stage.count_wire));
   assert.ok(stage.counted_input<=stage.max_input);
  }
  const semantic=JSON.parse(JSON.parse(evidence.ledger.stages[1].generation_wire).input);
  const input=JSON.parse(JSON.parse(evidence.ledger.stages.at(-1).generation_wire).input);
  assert.deepEqual(semantic.movieJourneyContext.memoryContext.savedFilm,input.savedFilm);
  assert.deepEqual(input.savedFilm.recentConversation,prior.state.conversationMessages.map(({role,text})=>({role,text})));
  assert.ok(input.savedFilm.recentConversation[0].text.length>1000);
  assert.equal(input.savedFilm.scriptExcerpt,saved.state.development.script);
  assert.deepEqual(input.savedFilm.scenes,saved.state.scenes.map(({id,text})=>({id,text})));
  assert.deepEqual(input.savedFilm.approvals.map(item=>item.text),['Keep the letter unsigned']);
  assert.deepEqual(input.contributions.map(item=>item.agentId),['story','character','continuity']);
  assert.equal(input.contributions[0].observations[0].value,'The beam reveals the next clue');
  assert.equal(input.contributions[1].observations[0].value,'Mara stays at the lantern stairs');
  assert.equal(input.contributions[2].continuityConsequenceEnvelope.status,'consistent');
  console.log('GREEN COUNTED_APPLICATION_EXACT_TWELVE_TLS_POSTS_WITH_UNTRUNCATED_CONTEXT_AND_ALL_SPECIALISTS');
  await writeFile(outputFile,JSON.stringify(evidence,null,2),{mode:0o600,flag:'wx'});

  await stop(child);child=null;
  await broker.restart();
  const resumed=await launch(environment);child=resumed.child;
  const fresh=await browser.newPage();
  try{
   await fresh.goto(url);
   await fresh.getByRole('button',{name:'Authenticate fresh test session'}).click();
   await fresh.getByRole('button',{name:'Release test credential'}).click();
   await fresh.getByLabel('Canonical conversation').getByText(mentorText,{exact:false}).waitFor();
   assert.equal(await fresh.getByLabel('Selected film identity').textContent(),projectId);
   assert.deepEqual(await fresh.getByLabel('Canonical conversation').locator('p').allTextContents(),
    messages.map(message=>message.role+': '+message.text));
   await fresh.getByRole('button',{name:'Sign out test session'}).click();
   await fresh.getByRole('status',{name:'Studio authority locked'}).waitFor();
   await fresh.getByRole('button',{name:'Authenticate foreign test session'}).click();
   await fresh.getByRole('button',{name:'Release test credential'}).click();
   await fresh.getByRole('button',{name:'Open saved movie',exact:true}).waitFor();
   assert.equal(await fresh.getByLabel('Selected film identity').count(),0);
   for(const [identity,allowed] of [[token,true],[foreignToken,false]]){
    const result=await fetch(base+'/studio/read',{method:'POST',headers:{Origin:new URL(url).origin,
     Authorization:'Bearer '+identity,'Content-Type':'application/json'},body:JSON.stringify({projectId})});
    assert.equal((await result.json()).ok,allowed);
   }
   const old=evidence.ledger.stages.at(-1);
   const replay={...incoming,'Idempotency-Key':old.application_operation,'X-Studio-Execution':old.application_execution};
   const duplicate=await Promise.all(Array.from({length:8},()=>submit(old.generation_wire,replay)));
   assert.ok(duplicate.every(response=>response.status===409));
   const restarted=await broker.evidence();
   assert.deepEqual(restarted.ledger,evidence.ledger);
   assert.deepEqual(restarted.posts,[]);
   assert.deepEqual(await db.collection('projects').findOne({_id:projectId}),saved);
   assert.deepEqual(await entitlements.findOne({principalId:'browser-owner'}),after);
   assert.equal(await receiptStore.countDocuments({projectId}),receiptsBefore+1);
   console.log('GREEN COUNTED_APPLICATION_RESTART_RECOVERY_FOREIGN_DENIAL_AND_CONCURRENT_REPLAY_DENIAL');
  }finally{await fresh.close();}
 }finally{
  if(child)await stop(child);
  await broker.close();
 }
}
