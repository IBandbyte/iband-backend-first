import assert from "node:assert/strict";
import http from "node:http";
import {spawn} from "node:child_process";
import mongoose from "mongoose";

// Independent provider survives in supervisor while the signed-HTTP runtime
// executes in a separate process. This is a positive topology court only;
// SIGKILL/recovery-to-settlement is NOT certified by this verifier.
const uri=process.env.MOVIE_MENTOR_ISOLATED_MONGO_URI||"";
assert.ok(uri.startsWith("mongodb://127.0.0.1:27017/movie_mentor_positive_http_settlement?"),"refuse non-disposable Mongo target");
const providerRequests=[];
const historicalResponses=new Map();
 const providerServer=http.createServer(async(req,res)=>{
  if(req.method==="GET"&&req.url?.startsWith("/v1/responses/")){
   const id=decodeURIComponent(req.url.slice("/v1/responses/".length));
   const historical=historicalResponses.get(id);
   res.writeHead(historical?200:404,{"content-type":"application/json"});
   res.end(JSON.stringify(historical||{error:{message:"Unknown historical response"}}));
   providerRequests.push({path:req.url,method:req.method});
   return;
  }
  const originalEnd=res.end.bind(res);
  res.end=(chunk,...args)=>{
   if(req.method==="POST"&&req.url==="/v1/responses"&&res.statusCode===200){
    try{const payload=JSON.parse(String(chunk));if(payload?.id)historicalResponses.set(payload.id,payload);}catch{}
   }
   return originalEnd(chunk,...args);
  };
  let body="";for await(const chunk of req)body+=chunk;
  providerRequests.push({path:req.url,method:req.method,idempotencyKey:req.headers["idempotency-key"]||null});
  // Hold the second provider response while the first confirmed effect is
  // inspected in Mongo; this makes the pre-finalization crash window physical.
  if(req.method==="POST"&&req.url==="/v1/responses"&&providerRequests.filter(r=>r.method==="POST"&&r.path==="/v1/responses").length===2){
   await new Promise(resolve=>setTimeout(resolve,12000));
  }
  let requestBody;
  try{requestBody=JSON.parse(body);}catch{
   res.writeHead(400,{"content-type":"application/json"});
   res.end(JSON.stringify({error:{message:"Invalid isolated provider JSON"}}));
   return;
  }
  const schema=requestBody?.text?.format?.schema;
  console.log("PHYSICAL POSITIVE PROVIDER SCHEMA: "+JSON.stringify({
   schemaName:requestBody?.text?.format?.name||null,
   topLevelRequired:Array.isArray(schema?.required)?schema.required:[],
   topLevelProperties:Object.keys(schema?.properties||{}),
   propertyContracts:Object.fromEntries(Object.entries(schema?.properties||{}).map(([key,value])=>[key,{type:value?.type||null,required:value?.required||[],properties:Object.keys(value?.properties||{}),itemsType:value?.items?.type||null,itemRequired:value?.items?.required||[],itemProperties:Object.fromEntries(Object.entries(value?.items?.properties||{}).map(([k,v])=>[k,{type:v?.type||null,enum:v?.enum||null}])),nextActionRequired:value?.properties?.required||[],nextActionProperties:Object.fromEntries(Object.entries(value?.properties||{}).map(([k,v])=>[k,{type:v?.type||null,enum:v?.enum||null}])),enum:value?.enum||null}])),
   model:requestBody?.model||null
  }));
  if(requestBody?.text?.format?.name==="movie_journey_intelligence"){
   const semantic={
    understoodContext:[{key:"creator.intent",value:"isolated positive creator turn",evidence:"isolated positive creator turn",confidenceSource:"creator-explicit"}],
    provisionalContext:[],unresolvedContext:[],clarificationNeeded:[],readyToAdvance:true,
    recommendedStageId:null,recommendedTaskId:null,nextAction:null,resumeNote:null
   };
   res.writeHead(200,{"content-type":"application/json"});
   res.end(JSON.stringify({id:"isolated-semantic-response-1",model:"gpt-isolated",output:[{type:"message",content:[{type:"output_text",text:JSON.stringify(semantic)}]}]}));
   return;
  }
  const schemaName=requestBody?.text?.format?.name||"";
  if(["movie_mentor_story_contribution","movie_mentor_character_contribution","movie_mentor_continuity_contribution"].includes(schemaName)){
   const requiredAgent=schema?.properties?.agentId?.enum?.[0];
   const fixture={
    agentId:requiredAgent,
    confidence:0.9,
    provenance:{source:"isolated-local-provider",model:"gpt-isolated",contractVersion:"1"},
   };
   for(const field of schema?.required||[]){
    if(field in fixture)continue;
    const property=schema?.properties?.[field];
    if(property?.type==="array")fixture[field]=[];
    else if(property?.type==="boolean")fixture[field]=false;
    else if(property?.type==="number")fixture[field]=0.9;
    else if(property?.type==="string")fixture[field]=property?.enum?.[0]||"isolated";
    else if(property?.type==="object")fixture[field]={};
    else fixture[field]=null;
   }
   const responseId="isolated-"+schemaName+"-"+providerRequests.length;
   res.writeHead(200,{"content-type":"application/json"});
   res.end(JSON.stringify({id:responseId,model:"gpt-isolated",output:[{type:"message",content:[{type:"output_text",text:JSON.stringify(fixture)}]}]}));
   return;
  }
  if(schemaName==="movie_mentor_synthesis"){
   const synthesis={
    text:"I understand your isolated creator request. What would you like to develop next?",
    usedContributionAgentIds:["story","character","continuity"],
    deferredContributionAgentIds:[],
    continuationObedienceClaims:[],
    conflictsHandled:[],
    confidence:0.9,
    provenance:{source:"isolated-local-provider",model:"gpt-isolated",contractVersion:"1"}
   };
   res.writeHead(200,{"content-type":"application/json"});
   res.end(JSON.stringify({id:"isolated-synthesis-response-1",model:"gpt-isolated",output:[{type:"message",content:[{type:"output_text",text:JSON.stringify(synthesis)}]}]}));
   return;
  }
  res.writeHead(503,{"content-type":"application/json"});
  res.end(JSON.stringify({error:{message:"Unimplemented isolated provider stage: "+String(requestBody?.text?.format?.name||"unknown"),type:"isolated_fixture_pending"}}));
 });

await new Promise(resolve=>providerServer.listen(0,"127.0.0.1",resolve));
const base="http://127.0.0.1:"+providerServer.address().port;
let stdout="",stderr="";
await mongoose.connect(uri,{serverSelectionTimeoutMS:10000});
const db=mongoose.connection.db;
const previousEffectIds=(await db.collection("movie_mentor_provider_effect_reality").find({}).project({_id:1}).toArray()).map(x=>x._id);
const child=spawn(process.execPath,["scripts/verify-movie-mentor-positive-http-settlement-physical.mjs"],{
 env:{...process.env,MOVIE_MENTOR_INDEPENDENT_PROVIDER_BASE_URL:base},stdio:["ignore","pipe","pipe"]
});
child.stdout.on("data",chunk=>{stdout+=chunk.toString();process.stdout.write(chunk);});
child.stderr.on("data",chunk=>{stderr+=chunk.toString();process.stderr.write(chunk);});
const watchdog=setTimeout(()=>child.kill("SIGKILL"),90000);
try{
 const deadline=Date.now()+45000;
 let effect=null,execution=null;
 while(Date.now()<deadline){
  effect=await db.collection("movie_mentor_provider_effect_reality").findOne({_id:{$nin:previousEffectIds},state:"confirmed"});
  if(effect){
   execution=await db.collection("movie_mentor_inference_execution").findOne({executionId:effect.executionId});
   if(execution?.phase==="active")break;
   effect=null;execution=null;
  }
  if(child.exitCode!==null)throw Error("signed HTTP worker exited before durable effect confirmation: "+stdout.slice(-1500)+" "+stderr.slice(-1500));
  await new Promise(resolve=>setTimeout(resolve,20));
 }
 assert.ok(effect,"physical Mongo provider effect must be durably confirmed before SIGKILL");
 assert.ok(execution,"fresh confirmed effect must bind to the current active HTTP-origin execution");
 assert.ok(Array.isArray(effect.evidence)&&effect.evidence.length>0,"confirmed effect requires durable response evidence");
 assert.equal(execution.phase,"active","kill must occur before finalization");
 const postsBefore=providerRequests.filter(r=>r.method==="POST"&&r.path==="/v1/responses").length;
 assert.ok(postsBefore>=1,"provider must have received a real HTTP POST");
 child.kill("SIGKILL");
 const {code,signal}=await new Promise(resolve=>child.on("exit",(code,signal)=>resolve({code,signal})));
 assert.equal(code,null);assert.equal(signal,"SIGKILL");
 assert.equal(providerServer.listening,true,"provider must survive worker SIGKILL");
 const persisted=await db.collection("movie_mentor_provider_effect_reality").findOne({_id:effect._id});
 assert.ok(persisted,"durable effect must survive worker SIGKILL");
 const after=await db.collection("movie_mentor_inference_execution").findOne({executionId:execution.executionId});
 assert.ok(after,"HTTP-origin execution must survive worker SIGKILL");
 assert.equal(after.phase,"active","worker crash must not be mistaken for canonical settlement");
 assert.equal(providerRequests.filter(r=>r.method==="POST"&&r.path==="/v1/responses").length,postsBefore,"SIGKILL must not redispatch provider");
 // A second Node process must independently recover the persisted facts, not
 // inherit the supervisor's Mongoose connection or any in-memory authority.
 const inspectorSource=[
  'import mongoose from "mongoose";',
  'import {createMovieMentorInferenceExecutionLeaseAuthority} from "./ai/MovieMentorInferenceExecutionLeaseAuthority.js";',
  'import {createMovieMentorInferenceExecutionMongoStore} from "./ai/MovieMentorInferenceExecutionMongoStore.js";',
  'import {createMovieMentorProductionInferenceExecutionComposition} from "./ai/MovieMentorProductionInferenceExecutionComposition.js";',
  'import {createMovieMentorProductionInferenceSettlementComposition} from "./ai/MovieMentorProductionInferenceSettlementComposition.js";',
  'import crypto from "node:crypto";',
  'import {createMovieMentorProductionAuthenticationComposition} from "./ai/MovieMentorProductionAuthenticationComposition.js";',
  'import {createMovieMentorCreatorRequestAuthority} from "./ai/MovieMentorCreatorRequestAuthority.js";',
  'import {createMovieMentorProjectOwnershipAuthority} from "./ai/MovieMentorProjectOwnershipRegistry.js";',
  'import {createMovieMentorCreatorStateConsumptionAuthority,assertMovieMentorCreatorStateConsumptionAuthority} from "./ai/MovieMentorCreatorStateConsumptionAuthority.js";',
  'const uri=process.env.MOVIE_MENTOR_ISOLATED_MONGO_URI;',
  'if(!uri?.startsWith("mongodb://127.0.0.1:27017/movie_mentor_positive_http_settlement?"))process.exit(31);',
  'process.env.MONGO_URI=uri;process.env.MONGODB_URI=uri;',
  'await mongoose.connect(uri,{serverSelectionTimeoutMS:10000});',
  'try{',
  'const db=mongoose.connection.db;',
  'const execution=await db.collection("movie_mentor_inference_execution").findOne({executionId:process.env.MOVIE_MENTOR_INSPECT_EXECUTION_ID});',
  'const effect=await db.collection("movie_mentor_provider_effect_reality").findOne({providerCallId:process.env.MOVIE_MENTOR_INSPECT_CALL_ID});',
  'const operation=await db.collection("movie_mentor_provider_operation_reality").findOne({providerCallId:process.env.MOVIE_MENTOR_INSPECT_CALL_ID});',
  'if(!execution||execution.phase!=="active"||!effect||effect.state!=="confirmed"||effect.executionId!==execution.executionId||!operation||operation.executionId!==execution.executionId)process.exitCode=32;',
  'else {',
  'console.log("GREEN FRESH_PROCESS_DURABLE_RECOVERY_INPUTS: execution active; confirmed effect and bound provider operation independently readable");',
  'const oldOwner=execution.ownerId;',
  'const oldLease=execution.leaseGeneration;',
  'const oldExpires=new Date(execution.leaseExpiresAt);',
  'if(!Number.isFinite(oldExpires.getTime()))throw Error("invalid persisted lease expiry");',
  '// Disposable fixture only: expire the killed workers lease to exercise real production takeover without a 60-second wall-clock wait.',
  'const expiry=await db.collection("movie_mentor_inference_execution").updateOne({executionId:execution.executionId,phase:"active",leaseGeneration:oldLease,ownerId:oldOwner},{$set:{leaseAcquiredAt:new Date(Date.now()-120000),leaseExpiresAt:new Date(Date.now()-1000)}});',
  'if(expiry.modifiedCount!==1)throw Error("disposable fixture lease expiration failed");',
  'const composition=createMovieMentorProductionInferenceExecutionComposition();',
  'if(composition?.ready!==true||!composition.authority)throw Error("production composition not ready: "+composition?.reason);',
  'const leaseAuthority=composition.authority;',
  'const intruder=await leaseAuthority.acquireExecution({executionId:execution.executionId,ownerId:"physical-recovery-successor"});',
  'if(intruder?.authorized!==true||intruder?.acquired!==true||intruder.ownerId===oldOwner||intruder.leaseGeneration!==oldLease+1)throw Error("production-issued successor takeover not proven");',
  'const issued=await leaseAuthority.assertFence(intruder);',
  'if(issued?.authorized!==true||issued?.executionAuthorized!==true)throw Error("production lease fence did not authorize successor");',
  'const forged=await leaseAuthority.assertFence({...intruder});',
  'if(forged?.authorized!==false||forged?.reason!=="execution-owner-proof-required")throw Error("copied lease proof was not denied");',
  'const persisted=await db.collection("movie_mentor_inference_execution").findOne({executionId:execution.executionId});',
  'if(persisted?.ownerId!==intruder.ownerId||persisted?.leaseGeneration!==intruder.leaseGeneration||persisted?.fencingToken!==intruder.fencingToken||persisted?.phase!=="active")throw Error("successor takeover was not durable");',
  'console.log("GREEN FRESH_PROCESS_PRODUCTION_LEASE_TAKEOVER: fresh process acquired production-issued successor proof; stale generation fenced, copied proof denied, Mongo takeover durable");',
  'const denied=await leaseAuthority.recoverProviderOutcome({providerCallId:operation.providerCallId,recoveryAuthority:{...intruder}});',
  'if(denied?.recovered!==false||denied?.reason!=="provider-recovery-execution-fenced")throw Error("copied proof unexpectedly authorized provider recovery: "+JSON.stringify(denied));',
  'const recovered=await leaseAuthority.recoverProviderOutcome({providerCallId:operation.providerCallId,recoveryAuthority:intruder});',
  'if(recovered?.outcome!=="CONFIRMED_EFFECT"||recovered?.recovered!==true||recovered?.redispatchAuthorized!==false||recovered?.externalEffectId!==effect.evidence?.[0]?.externalEffectId)throw Error("production recovery authority failed: "+JSON.stringify(recovered));',
  'console.log("GREEN FRESH_PROCESS_PRODUCTION_COMPOSITION_RECOVERY: copied proof denied, actual production composition recovered exact historical response via real provider GET without redispatch");',
  'const settlementComposition=createMovieMentorProductionInferenceSettlementComposition();',
  'if(settlementComposition?.ready!==true||!settlementComposition.authority)throw Error("production settlement composition not ready: "+settlementComposition?.reason);',
  'const beforeReservation=await db.collection("movie_mentor_inference_spend_reservation").findOne({reservationId:execution.reservationId});',
  'const beforeEntitlement=await db.collection("movie_mentor_inference_entitlement").findOne({principalId:execution.principalId});',
  'if(!beforeReservation||!beforeEntitlement)throw Error("HTTP-origin financial ledgers missing");',
  'const premature=await settlementComposition.authority.reconcile({executionId:execution.executionId});',
  'if(premature?.settled!==false||premature?.authorized!==false)throw Error("unfinalized recovered execution was incorrectly settled: "+JSON.stringify(premature));',
  'const afterReservation=await db.collection("movie_mentor_inference_spend_reservation").findOne({reservationId:execution.reservationId});',
  'const afterEntitlement=await db.collection("movie_mentor_inference_entitlement").findOne({principalId:execution.principalId});',
  'const clean=row=>JSON.stringify(row);',
  'if(clean(beforeReservation)!==clean(afterReservation)||clean(beforeEntitlement)!==clean(afterEntitlement))throw Error("premature settlement mutated financial ledgers");',
  'console.log("GREEN RECOVERED_HTTP_PRODUCTION_SETTLEMENT_PRECONDITION: full production settlement composition denied unfinalized recovered execution; original financial ledgers immutable");',
  'const stagedBefore=await db.collection("movie_mentor_result_candidate").countDocuments({executionId:execution.executionId});',
  'let missingProofDenied=false;',
  'try{await leaseAuthority.stageResultCandidate({execution:intruder,resultPayload:{text:"unproven recovered result"}});}catch(error){missingProofDenied=error?.code==="MOVIE_MENTOR_RESULT_CANDIDATE_CREATOR_STATE_PROOF_REQUIRED";if(!missingProofDenied)throw error;}',
  'if(!missingProofDenied)throw Error("production result candidate staging accepted missing creator-state proof");',
  'const stagedAfter=await db.collection("movie_mentor_result_candidate").countDocuments({executionId:execution.executionId});',
  'if(stagedBefore!==stagedAfter)throw Error("missing-proof candidate denial mutated durable result candidates");',
  'console.log("GREEN RECOVERED_HTTP_CANDIDATE_PROOF_BOUNDARY: production result candidate staging denied missing creator-state proof without durable mutation");',
  'const state=await db.collection("movie_mentor_creator_state").findOne({projectId:execution.projectId});',
  'if(!state||!Number.isSafeInteger(state.revision)||!Number.isSafeInteger(state.creatorStateGeneration)||!state.creatorStateFingerprint)throw Error("durable creator-state universe unavailable");',
  'const {publicKey,privateKey}=crypto.generateKeyPairSync("rsa",{modulusLength:2048});',
  'const issuer="https://isolated-clerk.example.test",audience="isolated-movie-mentor",party="https://isolated-app.example.test";',
  'const authentication=createMovieMentorProductionAuthenticationComposition({env:{MOVIE_MENTOR_CLERK_JWT_KEY:publicKey.export({type:"spki",format:"pem"}),MOVIE_MENTOR_CLERK_AUTHORIZED_PARTIES_JSON:JSON.stringify([party]),MOVIE_MENTOR_CLERK_ISSUER:issuer,MOVIE_MENTOR_AUDIENCE:audience}});',
  'const now=Math.floor(Date.now()/1000);',
  'const header=Buffer.from(JSON.stringify({alg:"RS256",typ:"JWT",cat:"cl_B7d4PD111AAA",kid:"isolated-key"})).toString("base64url");',
  'const payload=Buffer.from(JSON.stringify({sub:execution.principalId,iss:issuer,aud:audience,azp:party,sid:"isolated-recovery",iat:now-10,nbf:now-10,exp:now+300})).toString("base64url");',
  'const input=header+"."+payload;',
  'const jwt=input+"."+crypto.sign("RSA-SHA256",Buffer.from(input),privateKey).toString("base64url");',
  'const request={headers:{authorization:"Bearer "+jwt}};',
  'const requestAuthority=createMovieMentorCreatorRequestAuthority({verifyCredential:authentication.verifyCredential,expectedIssuer:authentication.expectedIssuer,expectedAudience:authentication.expectedAudience,ownershipAuthority:createMovieMentorProjectOwnershipAuthority()});',
  'const authorization=await requestAuthority.authorize({request,projectId:execution.projectId});',
  'if(authorization?.authorized!==true||authorization.principalId!==execution.principalId)throw Error("fresh signed credential did not prove original project owner");',
  'const consumption=createMovieMentorCreatorStateConsumptionAuthority({request,authorization,requestAuthority});',
  'const proof=await assertMovieMentorCreatorStateConsumptionAuthority({authority:consumption,projectId:execution.projectId,stage:"result-candidate",revision:state.revision,creatorStateGeneration:state.creatorStateGeneration,creatorStateFingerprint:state.creatorStateFingerprint,executionId:execution.executionId});',
  'if(proof?.authorized!==true||proof?.currentOwnershipVerified!==true||proof?.executionId!==execution.executionId)throw Error("fresh creator-state consumption proof missing");',
  'console.log("GREEN RECOVERED_HTTP_FRESH_AUTHENTICATED_CREATOR_PROOF: independent RS256 credential, durable project ownership and current creator-state consumption proof verified");',
  'const resultPayload={recoveredProviderEffectId:effect.evidence[0].externalEffectId,recoveryMode:"historical-provider-get",executionId:execution.executionId};',
  'const candidate=await leaseAuthority.stageResultCandidate({execution:intruder,resultPayload,creatorStateConsumptionProof:proof});',
  'if(!candidate?.candidateReference||candidate.executionId!==execution.executionId||!candidate.resultDigest)throw Error("genuine proof did not stage a durable candidate: "+JSON.stringify(candidate));',
  'const durableCandidate=await leaseAuthority.readResultCandidate(execution.executionId);',
  'if(durableCandidate?.candidateReference!==candidate.candidateReference||durableCandidate.resultDigest!==candidate.resultDigest)throw Error("durable candidate lineage did not survive readback");',
  'console.log("GREEN RECOVERED_HTTP_POSITIVE_CANDIDATE_STAGING: fresh signed owner proof staged original recovered execution result candidate with durable lineage");',
  'const closing=await leaseAuthority.beginExecutionClosing({execution:intruder});',
  'if(closing?.authorized!==true||!closing.closureReference)throw Error("production closing did not freeze original execution: "+JSON.stringify(closing));',
  'const closure=await leaseAuthority.reconcileExecutionClosure({executionId:execution.executionId});',
  'if(closure?.closed!==true||closure?.authorized!==true||closure?.currentRealityVerified!==true)throw Error("production closure did not certify the frozen provider reality: "+JSON.stringify(closure));',
  'const realities=closure.certificate?.realities;',
  'if(!Array.isArray(realities)||!realities.some(x=>x.reality==="effect-confirmed"))throw Error("closure omitted independently confirmed provider effect");',
  'if(realities.some(x=>!["effect-confirmed","no-dispatch-authority-established"].includes(x.reality)))throw Error("closure accepted an unrecognized or unknown provider reality");',
  'console.log("GREEN RECOVERED_HTTP_PRODUCTION_CLOSURE_REALITY: exact frozen provider universe closed with confirmed effects and explicitly un-dispatched slots, never UNKNOWN");',
  'const candidateAfterClosure=await leaseAuthority.readResultCandidate(execution.executionId);',
  'if(candidateAfterClosure?.candidateReference!==candidate.candidateReference)throw Error("pending closure altered immutable candidate");',
  'console.log("GREEN RECOVERED_HTTP_CANONICAL_CLOSURE_GATE: production closure certified frozen provider reality without changing immutable staged candidate");',
  'let mismatchDenied=false;',
  'try{await leaseAuthority.commitCanonicalResult({closure,result:{...resultPayload,forged:true}});}catch(error){mismatchDenied=error?.code==="MOVIE_MENTOR_CANONICAL_RESULT_CANDIDATE_CONFLICT";if(!mismatchDenied)throw error;}',
  'if(!mismatchDenied)throw Error("canonical result accepted a payload outside immutable candidate lineage");',
  'const finalized=await leaseAuthority.commitCanonicalResult({closure,result:resultPayload});',
  'if(finalized?.authorized!==true||finalized?.committed!==true||finalized?.resultFinalizationVerified!==true||finalized?.candidateReference!==candidate.candidateReference)throw Error("production canonical result did not finalize candidate lineage: "+JSON.stringify(finalized));',
  'const canonical=await leaseAuthority.readCanonicalResult({executionId:execution.executionId});',
  'if(canonical?.authorized!==true||canonical?.resultReference!==finalized.resultReference||canonical?.resultDigest!==candidate.resultDigest)throw Error("canonical finalization not durable/readable");',
  'console.log("GREEN RECOVERED_HTTP_CANONICAL_FINALIZATION: mismatched candidate denied; original signed-HTTP recovered execution finalized with immutable candidate lineage");',
  'const firstSettlement=await settlementComposition.authority.reconcile({executionId:execution.executionId});',
  'if(firstSettlement?.authorized!==true||firstSettlement?.settled!==true||firstSettlement?.idempotent===true||firstSettlement?.resultReference!==finalized.resultReference||firstSettlement?.candidateReference!==candidate.candidateReference)throw Error("production financial settlement did not consume exact canonical result once: "+JSON.stringify(firstSettlement));',
  'const secondSettlement=await settlementComposition.authority.reconcile({executionId:execution.executionId});',
  'if(secondSettlement?.settled!==true||secondSettlement?.idempotent!==true||secondSettlement?.resultReference!==firstSettlement.resultReference)throw Error("settlement replay did not prove idempotent canonical lineage");',
  'const reservationAfter=await db.collection("movie_mentor_inference_spend_reservation").findOne({reservationId:execution.reservationId});',
  'const entitlementAfter=await db.collection("movie_mentor_inference_entitlement").findOne({principalId:execution.principalId});',
  'if(reservationAfter?.status!=="consumed"||entitlementAfter?.consumedUnits!==1||entitlementAfter?.remainingUnits!==0||entitlementAfter?.reservedUnits!==0)throw Error("financial ledger failed exact-once consume invariants: "+JSON.stringify({reservation:reservationAfter?.status,entitlement:entitlementAfter}));',
  'console.log("GREEN RECOVERED_HTTP_EXACTLY_ONCE_SETTLEMENT: production canonical settlement consumed one reservation and one entitlement unit; replay idempotent");',
  '}',
  '}finally{await mongoose.disconnect();}'
 ].join("\n");
 const inspector=spawn(process.execPath,["--input-type=module","-e",inspectorSource],{
  env:{...process.env,MOVIE_MENTOR_INSPECT_EXECUTION_ID:execution.executionId,MOVIE_MENTOR_INSPECT_CALL_ID:effect.providerCallId,IBAND_AI_PROVIDER:"openai",IBAND_AI_MODEL:"gpt-isolated",IBAND_AI_API_KEY:"isolated-only",IBAND_AI_BASE_URL:base+"/v1/responses"},
  stdio:["ignore","pipe","pipe"]
 });
 let inspectorOut="",inspectorErr="";
 inspector.stdout.on("data",chunk=>{inspectorOut+=chunk.toString();process.stdout.write(chunk);});
 inspector.stderr.on("data",chunk=>{inspectorErr+=chunk.toString();process.stderr.write(chunk);});
 const inspectorExit=await new Promise(resolve=>inspector.on("exit",(code,signal)=>resolve({code,signal})));
 assert.equal(inspectorExit.code,0,"fresh process failed durable recovery-input inspection: "+inspectorErr+" "+inspectorOut);
 assert.match(inspectorOut,/GREEN FRESH_PROCESS_DURABLE_RECOVERY_INPUTS/);
 assert.match(inspectorOut,/GREEN FRESH_PROCESS_PRODUCTION_LEASE_TAKEOVER/);
 assert.match(inspectorOut,/GREEN FRESH_PROCESS_PRODUCTION_COMPOSITION_RECOVERY/);
 assert.match(inspectorOut,/GREEN RECOVERED_HTTP_PRODUCTION_SETTLEMENT_PRECONDITION/);
 assert.match(inspectorOut,/GREEN RECOVERED_HTTP_CANDIDATE_PROOF_BOUNDARY/);
 assert.match(inspectorOut,/GREEN RECOVERED_HTTP_FRESH_AUTHENTICATED_CREATOR_PROOF/);
 assert.match(inspectorOut,/GREEN RECOVERED_HTTP_POSITIVE_CANDIDATE_STAGING/);
 assert.match(inspectorOut,/GREEN RECOVERED_HTTP_CANONICAL_CLOSURE_GATE/);
 assert.match(inspectorOut,/GREEN RECOVERED_HTTP_PRODUCTION_CLOSURE_REALITY/);
 assert.match(inspectorOut,/GREEN RECOVERED_HTTP_CANONICAL_FINALIZATION/);
 assert.match(inspectorOut,/GREEN RECOVERED_HTTP_EXACTLY_ONCE_SETTLEMENT/);
 assert.equal(providerRequests.filter(r=>r.method==="POST"&&r.path==="/v1/responses").length,postsBefore,"fresh inspector must not redispatch provider");

 const financialReplaySource=[
  'import mongoose from "mongoose";',
  'import {createMovieMentorProductionInferenceSettlementComposition} from "./ai/MovieMentorProductionInferenceSettlementComposition.js";',
  'const uri=process.env.MOVIE_MENTOR_ISOLATED_MONGO_URI||"";',
  'if(!uri.startsWith("mongodb://127.0.0.1:27017/movie_mentor_positive_http_settlement?"))throw Error("refuse non-disposable replay database");',
  'process.env.MONGO_URI=uri;process.env.MONGODB_URI=uri;',
  'const executionId=process.env.MOVIE_MENTOR_INSPECT_EXECUTION_ID;',
  'const reservationId=process.env.MOVIE_MENTOR_INSPECT_RESERVATION_ID;',
  'const principalId=process.env.MOVIE_MENTOR_INSPECT_PRINCIPAL_ID;',
  'await mongoose.connect(uri);',
  'try{',
  'const db=mongoose.connection.db;',
  'const beforeReservation=await db.collection("movie_mentor_inference_spend_reservation").findOne({reservationId});',
  'const beforeEntitlement=await db.collection("movie_mentor_inference_entitlement").findOne({principalId});',
  'if(beforeReservation?.status!=="consumed"||beforeEntitlement?.consumedUnits!==1||beforeEntitlement?.remainingUnits!==0||beforeEntitlement?.reservedUnits!==0)throw Error("fresh process found invalid settled ledger");',
  'const composition=createMovieMentorProductionInferenceSettlementComposition();',
  'if(composition?.ready!==true||!composition.authority)throw Error("fresh production settlement composition not ready");',
  'const replay=await composition.authority.reconcile({executionId});',
  'if(replay?.authorized!==true||replay?.settled!==true||replay?.idempotent!==true||replay?.reservationId!==reservationId||!replay?.resultFinalizationVerified)throw Error("fresh-process production replay did not prove idempotent settled lineage: "+JSON.stringify(replay));',
  'const afterReservation=await db.collection("movie_mentor_inference_spend_reservation").findOne({reservationId});',
  'const afterEntitlement=await db.collection("movie_mentor_inference_entitlement").findOne({principalId});',
  'if(JSON.stringify(beforeReservation)!==JSON.stringify(afterReservation)||JSON.stringify(beforeEntitlement)!==JSON.stringify(afterEntitlement))throw Error("fresh replay mutated settled financial ledger");',
  'console.log("GREEN FRESH_PROCESS_RECOVERED_HTTP_FINANCIAL_REPLAY: independent process reopened original durable settlement; production reconciliation idempotent and ledgers immutable");',
  '}finally{await mongoose.disconnect();}'
 ].join("\n");
 const financialReplay=spawn(process.execPath,["--input-type=module","-e",financialReplaySource],{
  env:{...process.env,MOVIE_MENTOR_INSPECT_EXECUTION_ID:execution.executionId,MOVIE_MENTOR_INSPECT_RESERVATION_ID:execution.reservationId,MOVIE_MENTOR_INSPECT_PRINCIPAL_ID:execution.principalId},
  stdio:["ignore","pipe","pipe"]
 });
 let financialOut="",financialErr="";
 financialReplay.stdout.on("data",chunk=>{financialOut+=chunk.toString();process.stdout.write(chunk);});
 financialReplay.stderr.on("data",chunk=>{financialErr+=chunk.toString();process.stderr.write(chunk);});
 const financialExit=await new Promise(resolve=>financialReplay.on("exit",(code,signal)=>resolve({code,signal})));
 assert.equal(financialExit.code,0,"fresh-process financial replay failed: "+financialErr+" "+financialOut);
 assert.match(financialOut,/GREEN FRESH_PROCESS_RECOVERED_HTTP_FINANCIAL_REPLAY/);

 const knownId=persisted.evidence?.[0]?.externalEffectId;
 assert.ok(typeof knownId==="string"&&knownId.length>0,"confirmed effect must bind a known historical response ID");
 const historicalReply=await fetch(base+"/v1/responses/"+encodeURIComponent(knownId));
 assert.equal(historicalReply.status,200,"independent provider must retain exact confirmed response after worker SIGKILL");
 const historicalBody=await historicalReply.json();
 assert.equal(historicalBody.id,knownId,"historical provider GET must return exact durable effect identity");
 const unknownReply=await fetch(base+"/v1/responses/"+encodeURIComponent(knownId+"-fabricated"));
 assert.equal(unknownReply.status,404,"fabricated historical provider response must be denied");
 assert.equal(providerRequests.filter(r=>r.method==="POST"&&r.path==="/v1/responses").length,postsBefore,"historical GET must not redispatch provider");
 console.log("GREEN INDEPENDENT_PROVIDER_HISTORICAL_GET_AFTER_SIGKILL: exact confirmed response retrievable, fabricated response denied, no redispatch");
 console.log("GREEN SIGNED_HTTP_DURABLE_EFFECT_SIGKILL_GATE: HTTP-origin active execution and durable provider effect observed in Mongo before SIGKILL; independent provider and durable evidence survived");
 console.log("LIMITATION: recovered HTTP settlement and candidate-proof denial tested; isolated local JWT/provider and disposable Mongo only; no production deployment or live provider certified.");
}finally{
 clearTimeout(watchdog);
 if(child.exitCode===null)child.kill("SIGKILL");
 await mongoose.disconnect();
 await new Promise(resolve=>providerServer.close(resolve));
}
