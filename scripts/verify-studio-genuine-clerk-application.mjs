import {createCreativeAssetAcceptanceMediaRoot,prepareCreativeAssetBrowserCollections,verifyCreativeAssetsInBrowser} from './verify-studio-creative-assets-browser.mjs';
import {saveStudioAcceptanceCreativeWork,assertStudioAcceptanceCreativeWork} from './verify-studio-creative-work-witness.mjs';
import assert from 'node:assert/strict';
import {assertBudgetAuthoritiesDenied,budgetRequest,seedHistoricalBudget,verifyReopenedBudget} from './verify-studio-production-budget-clerk-witness.mjs';
import {seedEditorWitness,verifyReopenedEditor} from './verify-studio-editor-clerk-witness.mjs';
import {verifyStudioFirstFilm} from './verify-studio-first-film-clerk-witness.mjs';
import {verifyStudioCreateFilm} from './verify-studio-create-film-witness.mjs';
import {chromium} from 'playwright';
import {clerkSetup,setupClerkTestingToken} from '@clerk/testing/playwright';
import {createClerkClient} from '@clerk/backend';
import {spawn} from 'node:child_process';
import {resolve} from 'node:path';
import {access,readFile,mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {initializeFixtureLedger} from './studio-spend/fixture-admission.mjs';
import {verifyGatedConnectivity} from './check-studio-gated-connectivity.mjs';
import {constants} from 'node:fs';
import net from 'node:net';
import mongoose from 'mongoose';
import {createMovieMentorProductionAuthenticationComposition,isMovieMentorProductionAuthenticationOwnerProof} from '../ai/MovieMentorProductionAuthenticationComposition.js';
import {createConfiguredClerkSessionAuthority,bindClerkSessionVerification} from '../ai/studio-authority/MovieMentorClerkSessionAuthority.mjs';
import {inspectStudioReleaseConfiguration,STUDIO_ACCEPTANCE_ORIGIN,STUDIO_ACCEPTANCE_DATABASE} from './check-studio-release-readiness.mjs';
import {startIsolatedProvider} from './studio-isolated-provider-fixture.mjs';
import {MOVIE_MENTOR_INFERENCE_EXECUTION_REQUIRED_UNIQUE_INDEXES as EXECUTION_REQUIRED} from '../ai/MovieMentorInferenceExecutionPhysicalAuthority.js';
import {MOVIE_MENTOR_INFERENCE_SETTLEMENT_REQUIRED_UNIQUE_INDEXES as SETTLEMENT_REQUIRED} from '../ai/MovieMentorInferenceSettlementPhysicalAuthority.js';

import {createMovieMentorProviderOutcomeRecoveryAuthority} from '../ai/MovieMentorProviderOutcomeRecoveryAuthority.js';
import {digestMovieMentorProviderReconstructionInput} from '../ai/MovieMentorProviderOperationAuthority.js';

let stage='configuration';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function freePort(){
 const s=net.createServer();await new Promise((r,j)=>{s.once('error',j);s.listen(0,'127.0.0.1',r)});
 const port=s.address().port;await new Promise(r=>s.close(r));return port;
}
async function stop(child){
 if(child&&child.exitCode===null&&child.signalCode===null){
  const exited=new Promise(r=>child.once('exit',r));child.kill('SIGTERM');await exited;
 }
}
async function ready(child,url){
 for(let i=0;i<200;i++){
  if(child.exitCode!==null||child.signalCode!==null)throw Error('child-exited');
  try{if((await fetch(url)).ok)return;}catch{}
  await sleep(100);
 }
 throw Error('child-unready');
}
async function verify(){
 const env=process.env;
 if(env.STUDIO_GENUINE_CLERK_TEST!=='true')throw Error('explicit-development-test-required');
 const creativeAssets=env.STUDIO_CREATIVE_ASSETS_PHYSICAL==='true';
 const genuineAI=env.STUDIO_AI_PROVIDER_TEST==='true';
 const productionBudget=env.STUDIO_PRODUCTION_BUDGET_CLERK==='true';
 const firstFilm=env.STUDIO_FIRST_FILM_CLERK==='true';
 if(firstFilm)assert.ok(creativeAssets&&!productionBudget);
 if(productionBudget)assert.equal(creativeAssets,true);
 if(genuineAI)throw Error('paid-provider-mode-disabled-in-acceptance-package');
 const prerequisites=inspectStudioReleaseConfiguration(env,{live:genuineAI});
 if(prerequisites.missing.length||prerequisites.invalid.length){
  console.log('HELD genuine application configuration '+JSON.stringify(prerequisites));
  throw Error('studio-acceptance-configuration-required');
 }
 const key=env.MOVIE_MENTOR_CLERK_SECRET_KEY||'';
 if(!key.startsWith('sk_test_'))throw Error('development-secret-required');
 if(!/^user_[A-Za-z0-9]+$/.test(env.STUDIO_CLERK_TEST_USER_ID||''))throw Error('designated-test-user-required');
 const issuer=new URL(env.MOVIE_MENTOR_CLERK_ISSUER||'');
 if(issuer.protocol!=='https:'||!issuer.hostname.endsWith('.clerk.accounts.dev'))throw Error('development-issuer-required');
 const composition=createMovieMentorProductionAuthenticationComposition({env});
 if(!composition.ready||!isMovieMentorProductionAuthenticationOwnerProof(composition,composition.getStatus()))throw Error('pinned-authentication-unready');
 const openAIURL='https://api.openai.com/v1/responses';
 if(genuineAI && (env.IBAND_AI_PROVIDER!=='openai'||env.IBAND_AI_BASE_URL!==openAIURL||
    !env.IBAND_AI_API_KEY?.trim()||!env.IBAND_AI_MODEL?.trim()))throw Error('development-openai-required');
 const sdk=createClerkClient({secretKey:key});
 const verifyCredential=bindClerkSessionVerification(composition.verifyCredential,createConfiguredClerkSessionAuthority(env));
 const uri=env.MOVIE_MENTOR_ISOLATED_MONGO_URI;
 assert.equal(uri,STUDIO_ACCEPTANCE_DATABASE);
 const origin=STUDIO_ACCEPTANCE_ORIGIN;
 assert.deepEqual(composition.authorizedParties,[origin]);
 const publishableKey='pk_test_'+Buffer.from(issuer.hostname+String.fromCharCode(36)).toString('base64');
 const root=resolve('frontend');
 let provider,server,vite,browser,sessionId,sessionOwned=false;
 let providerCallCount,privateMedia;
 try{
  stage='local-runner-preflight';
  const index=await readFile(resolve(root,'index.html'),'utf8'),main=await readFile(resolve(root,'src/main.jsx'),'utf8');
  assert.match(index,/src="\/src\/main.jsx"/);assert.match(main,/React.StrictMode/);assert.match(main,/ClerkProvider/);assert.match(main,/MovieMentorCreatorAuthenticationBridge/);
  await access(resolve(root,'node_modules/vite/bin/vite.js'),constants.R_OK);
  await access(env.STUDIO_BROWSER_EXECUTABLE||chromium.executablePath(),constants.X_OK);
  stage='isolated-database';
  await mongoose.connect(uri);
  const db=mongoose.connection.db;
  assert.equal(db.databaseName,'studio_genuine_application');
  assert.equal((await db.listCollections().toArray()).length,0);
  if(creativeAssets){
   await prepareCreativeAssetBrowserCollections(db);
   privateMedia=await createCreativeAssetAcceptanceMediaRoot();
  }
  for(const requirement of [...EXECUTION_REQUIRED,...SETTLEMENT_REQUIRED])await db.collection(requirement.collection).createIndex(requirement.key,{unique:true});
  await db.collection('movie_mentor_provider_operation_reality').createIndex({providerCallId:1},{unique:true});
  await db.collection('movie_mentor_result_candidate').createIndex({candidateReference:1},{unique:true});
 stage='designated-test-user';
 const user=await sdk.users.getUser(env.STUDIO_CLERK_TEST_USER_ID);
 assert.equal(user.id,env.STUDIO_CLERK_TEST_USER_ID);
 assert.equal(user.firstName,'Zorg');
 assert.equal(user.lastName,'Studio Test');
 assert.ok(user.emailAddresses.some(e=>e.emailAddress==='zorg-studio+clerk_test@example.com'));
 const foreignId=env.STUDIO_CLERK_FOREIGN_TEST_USER_ID;
 assert.match(foreignId??'',/^user_[A-Za-z0-9]+$/);
 assert.notEqual(foreignId,user.id);
 const foreign=await sdk.users.getUser(foreignId);
 assert.equal(foreign.id,foreignId);
 assert.ok(foreign.emailAddresses.some(e=>e.emailAddress==='zorg-studio-foreign+clerk_test@example.com'));



  for(const key of [{resultReference:1},{candidateReference:1},{executionId:1},{principalId:1,projectId:1,creatorTurnId:1},{reservationId:1}])await db.collection('movie_mentor_canonical_result').createIndex(key,{unique:true});
  const entitlements=db.collection('movie_mentor_inference_entitlement');
  await entitlements.insertOne({domain:'iband.movie-mentor.inference-spend',schema:1,principalId:user.id,status:'active',remainingUnits:3,reservedUnits:0,consumedUnits:0,entitlementRevision:1});
  stage='actual-backend-startup';
  if(genuineAI){
   const effects=db.collection('movie_mentor_provider_effect_reality');
   providerCallCount=()=>effects.countDocuments();
  }else{
   const ledger=resolve(await mkdtemp(resolve(tmpdir(),'studio-spend-')),'admissions.sqlite');
   initializeFixtureLedger(ledger);
   provider=await startIsolatedProvider({ledger});
   env.STUDIO_ACCEPTANCE_PROVIDER_ENDPOINT=env.IBAND_AI_BASE_URL;
   stage='gated-loopback-connectivity';
   await verifyGatedConnectivity();
   assert.equal(provider.providerRequests.length,1);
   providerCallCount=async()=>provider.providerRequests.length-1;
  }
  const aiEnv=genuineAI
   ? {IBAND_AI_MODEL:env.IBAND_AI_MODEL,IBAND_AI_API_KEY:env.IBAND_AI_API_KEY,IBAND_AI_BASE_URL:openAIURL}
   : {IBAND_AI_MODEL:'gpt-isolated',IBAND_AI_API_KEY:'isolated-only',IBAND_AI_BASE_URL:env.IBAND_AI_BASE_URL,STUDIO_ACCEPTANCE_PROVIDER_ENDPOINT:env.STUDIO_ACCEPTANCE_PROVIDER_ENDPOINT};
  const port=await freePort(),base='http://127.0.0.1:'+port;
  // Only explicit development Clerk and explicit provider and local Mongo configuration reach the child.
  const diagnosticEvents=new Map();
  const remoteTrace=[];
  async function startBackend(){
  server=spawn(process.execPath,['server.js'],{env:{PATH:env.PATH,HOME:env.HOME,NODE_ENV:'test',STUDIO_GENUINE_AI_DIAGNOSTIC:String(genuineAI),STUDIO_GENUINE_CLERK_AUTH_TRACE:'true',MONGO_URI:uri,PORT:String(port),MOVIE_MENTOR_CLERK_SECRET_KEY:key,MOVIE_MENTOR_CLERK_JWT_KEY:env.MOVIE_MENTOR_CLERK_JWT_KEY,MOVIE_MENTOR_CLERK_ISSUER:env.MOVIE_MENTOR_CLERK_ISSUER,MOVIE_MENTOR_AUDIENCE:env.MOVIE_MENTOR_AUDIENCE,MOVIE_MENTOR_CLERK_AUTHORIZED_PARTIES_JSON:env.MOVIE_MENTOR_CLERK_AUTHORIZED_PARTIES_JSON,MOVIE_MENTOR_ALLOWED_BROWSER_ORIGINS:origin,MOVIE_MENTOR_CANONICAL_STUDIO_ENABLED:'true',MOVIE_MENTOR_CLERK_SESSION_POLICY:'remote-required',IBAND_AI_PROVIDER:'openai',...aiEnv,...(creativeAssets?{MOVIE_MENTOR_CREATIVE_ASSETS_ENABLED:'true',MOVIE_MENTOR_CREATIVE_MEDIA_ROOT:privateMedia.root}:{})},stdio:['ignore','pipe','pipe',...(genuineAI?['ipc']:[])]});
  server.on('message', message=>{
   const {studioDiagnostic,providerCallId,status,code}=message??{};
   if(typeof providerCallId!=='string')return;
   const row=diagnosticEvents.get(providerCallId)??{};
   if(studioDiagnostic==='structured-validation'&&['passed','failed'].includes(status))row.validation=status;
   if(studioDiagnostic==='provider-recovery'&&['retrieved','retrieval-failed','denied'].includes(status))row.recovery=status;
   if(studioDiagnostic==='historical-reconstruction'&&['passed','failed'].includes(status)){
    row.reconstruction=status;
    row.reconstructionCode=typeof code==='string'&&/^MOVIE_MENTOR_PROVIDER_RECOVERY_[A-Z0-9_]{1,90}$/.test(code)?code:null;
   }
   diagnosticEvents.set(providerCallId,row);
  });
  let mounted=false;
  let outputTail='';
  let remoteBuffer='';
  for(const stream of [server.stdout,server.stderr])stream.on('data',chunk=>{outputTail=(outputTail+chunk.toString()).slice(-4096);if(outputTail.includes('[mount:ok] /studio'))mounted=true;});
  server.stdout.on('data',chunk=>{
   remoteBuffer+=chunk.toString();const lines=remoteBuffer.split('\n');remoteBuffer=lines.pop();
   for(const line of lines){const deadline=/^EVIDENCE remote Clerk deadline (.+)$/.exec(line);if(deadline){try{const d=JSON.parse(deadline[1]);if(d.attempt===1||d.attempt===2)remoteTrace.push({deadline:true,attempt:d.attempt});}catch{}continue;}const m=/^EVIDENCE remote Clerk lookup( unavailable)? (.+)$/.exec(line);if(!m)continue;try{const data=JSON.parse(m[2]);remoteTrace.push(m[1]?{unavailable:true,httpStatus:Number.isInteger(data.httpStatus)?data.httpStatus:null}:{active:data.active===true,idMatches:data.idMatches===true,expiryFuture:data.expiryFuture===true});}catch{}}
  });
  await ready(server,base+'/health');
  for(let i=0;i<100&&!mounted;i++)await sleep(100);
  assert.equal(mounted,true);
  if(creativeAssets)assert.match(outputTail,/\[mount:ok\] \/production and \/private-film/);
  }
  await startBackend();
  const request=(path,credential,body={})=>fetch(base+path,{method:'POST',headers:{origin,'content-type':'application/json',...(credential?{authorization:'Bearer '+credential}:{})},body:JSON.stringify(body)});
  assert.equal((await request('/studio/selection-vault-create',null)).status,401);
  stage='actual-frontend-startup';
  // Actual pinned frontend and native Vite configuration; no Clerk alias or test entry.
  vite=spawn(process.execPath,[resolve(root,'node_modules/vite/bin/vite.js'),'--mode','studio-development','--host','127.0.0.1','--port','4173','--strictPort'],{cwd:root,env:{PATH:env.PATH,HOME:env.HOME,VITE_CLERK_PUBLISHABLE_KEY:publishableKey,VITE_API_BASE_URL:base,...(creativeAssets?{VITE_MOVIE_MENTOR_CREATIVE_ASSETS_ENABLED:'true'}:{})},stdio:['ignore','ignore','ignore']});
  const url=origin+'/studio/';
  await ready(vite,url);
  stage='genuine-browser-signin';
  browser=await chromium.launch({headless:true,executablePath:env.STUDIO_BROWSER_EXECUTABLE||undefined});const page=await browser.newPage();
  process.env.CLERK_SECRET_KEY=key;process.env.CLERK_PUBLISHABLE_KEY=publishableKey;
  await clerkSetup();await setupClerkTestingToken({page,frontendApiUrl:issuer.hostname});
  await page.goto(url);
  const locked=page.getByRole('status',{name:'Studio authority locked'});
  const workspace=page.getByRole('region',{name:'Canonical Movie Mentor workspace'});
  await locked.waitFor();assert.equal(await workspace.count(),0);
  await page.waitForFunction(()=>window.Clerk?.loaded===true,{},{timeout:30000});
  assert.equal(await page.evaluate(()=>!!window.Clerk.session),false);
  assert.equal(await providerCallCount(),0);
  const ticket=await sdk.signInTokens.createSignInToken({userId:user.id,expiresInSeconds:60});
  sessionId=await page.evaluate(async token=>{
   const r=await window.Clerk.client.signIn.create({strategy:'ticket',ticket:token});
   if(r.status!=='complete'||!r.createdSessionId)throw Error('incomplete');
   return r.createdSessionId;
  },ticket.token);
  assert.equal((await sdk.sessions.getSession(sessionId)).userId,user.id);sessionOwned=true;
  await page.evaluate(id=>window.Clerk.setActive({session:id}),sessionId);
  stage='genuine-workspace-admission';
  await workspace.waitFor({timeout:60000});
  const issue=()=>page.evaluate(()=>window.Clerk.session.getToken({skipCache:true}));
  const input=credential=>({credential,expectedIssuer:composition.expectedIssuer,expectedAudience:composition.expectedAudience});
  const withNewSession=async(userId, run)=>{
   const context=await browser.newContext();
   let id, owned=false;
   try{
    const fresh=await context.newPage();
    await setupClerkTestingToken({page:fresh,frontendApiUrl:issuer.hostname});
    if(userId!==user.id)await fresh.route(base+'/studio/**',route=>route.abort());
    await fresh.goto(url);
    await fresh.waitForFunction(()=>window.Clerk?.loaded===true,{},{timeout:30000});
    assert.equal(await fresh.evaluate(()=>!!window.Clerk.session),false);
    const freshTicket=await sdk.signInTokens.createSignInToken({userId,expiresInSeconds:60});
    id=await fresh.evaluate(async token=>{
     const result=await window.Clerk.client.signIn.create({strategy:'ticket',ticket:token});
     if(result.status!=='complete'||!result.createdSessionId)throw Error('incomplete');
     return result.createdSessionId;
    },freshTicket.token);
    assert.equal((await sdk.sessions.getSession(id)).userId,userId);owned=true;
    assert.notEqual(id,sessionId);
    await fresh.evaluate(session=>window.Clerk.setActive({session}),id);
    const credential=await fresh.evaluate(()=>window.Clerk.session.getToken({skipCache:true}));
    const proof=await verifyCredential(input(credential));
    assert.equal(proof.subject,userId);assert.equal(proof.sessionReference,id);
    await run(fresh,credential);
   }finally{
    try{
     if(owned&&(await sdk.sessions.getSession(id)).status==='active')await sdk.sessions.revokeSession(id);
    }finally{await context.close();}
   }
  };
  const first=await issue();
  const evidence=await verifyCredential(input(first));assert.equal(evidence.subject,user.id);assert.equal(evidence.sessionReference,sessionId);
  const claims=JSON.parse(Buffer.from(first.split('.')[1],'base64url').toString('utf8'));
  assert.equal(claims.azp,origin);
  console.log('EVIDENCE genuine application workspace admitted');
  if(firstFilm){
   const film=await verifyStudioFirstFilm({page,base,origin,db,ownerId:user.id,providerCalls:providerCallCount,
    onStage:value=>{stage=value;}});
   console.log('GREEN APPLICATION_STUDIO_GENUINE_FIRST_FILM_EXPLICIT_CREATE_IMPORT_PREVIEW_APPROVE_RENDER');
   stage='first-film-renewal';
   let renewed=await issue();
   for(let attempt=0;renewed===first&&attempt<5;attempt++){await sleep(1100);renewed=await issue();}
   assert.notEqual(renewed,first);
   assert.equal((await verifyCredential(input(renewed))).sessionReference,sessionId);
   await film.checkAccess(renewed,200);
   stage='first-film-foreign';
   await withNewSession(foreign.id,async(_fresh,credential)=>film.checkAccess(credential,403));
   stage='first-film-fresh-reopen';
   await withNewSession(user.id,async(fresh)=>{
    await film.reopen(fresh);
    console.log('GREEN APPLICATION_STUDIO_GENUINE_FIRST_FILM_FRESH_SAVED_MOVIE_REOPENS_EXACT_BOTH_EXPORTS');
    stage='first-film-signout';
    const credential=await fresh.evaluate(()=>window.Clerk.session.getToken({skipCache:true}));
    await fresh.evaluate(redirectUrl=>window.Clerk.signOut({redirectUrl}),url);
    await fresh.getByRole('status',{name:'Studio authority locked'}).waitFor();
    assert.equal(await fresh.getByRole('region',{name:'Canonical Movie Mentor workspace'}).count(),0);
    await film.checkAccess(null,401);
    await film.checkAccess(credential,401);
   });
   stage='first-film-revocation';
   const unexpired=await issue();
   await sdk.sessions.revokeSession(sessionId);
   assert.equal((await sdk.sessions.getSession(sessionId)).status,'revoked');
   assert.equal((await composition.verifyCredential(input(unexpired))).verified,true);
   await film.checkAccess(unexpired,401);
   await page.reload();
   await locked.waitFor({timeout:60000});
   assert.equal(await workspace.count(),0);
   await film.unchanged();
   console.log('GREEN APPLICATION_STUDIO_GENUINE_FIRST_FILM_RENEWAL_FOREIGN_SIGNOUT_REVOCATION');
   return;
  }
  const trace=[],observations=[],dispatches=[],failures=[];
   page.on('request',req=>{const u=new URL(req.url());if(u.origin===base&&/^\/studio\/[a-z-]+$/.test(u.pathname))dispatches.push({path:u.pathname,method:req.method()});});
   page.on('requestfailed',req=>{const u=new URL(req.url());if(u.origin===base&&/^\/studio\/[a-z-]+$/.test(u.pathname))failures.push({path:u.pathname,aborted:req.failure()?.errorText==='net::ERR_ABORTED'});});
   let createWitness=null,firstLocal=null;
   await page.evaluate(()=>{document.addEventListener('click',e=>{const button=e.target.closest?.('button');if(button?.textContent?.trim()==='Create film')document.documentElement.dataset.studioCreateClicks=String(Number(document.documentElement.dataset.studioCreateClicks||0)+1);},true);});
  let observedFilm=null,previousCredential=null,previousClaims=null,lastDeniedCredential=null;
  page.on('response',res=>{
   const u=new URL(res.url());
   if(u.origin!==base||!/^\/studio\/[a-z-]+$/.test(u.pathname))return;
   const row={path:u.pathname,status:res.status()};trace.push(row);
   observations.push((async()=>{
    try{
     const raw=await res.request().headerValue('authorization');
     const jwt=raw?.startsWith('Bearer ')?raw.slice(7):null;
     if(jwt){
      if(res.status()===401)lastDeniedCredential=jwt;
      const claims=JSON.parse(Buffer.from(jwt.split('.')[1],'base64url').toString('utf8'));
      row.credential={changed:previousCredential!==null&&previousCredential!==jwt,sameSession:claims.sid===sessionId,sameSubject:claims.sub===user.id,samePreviousSession:previousClaims===null||previousClaims.sid===claims.sid,remainingSeconds:Math.floor(claims.exp-Date.now()/1000)};
      previousCredential=jwt;previousClaims=claims;
     }
     const body=await res.json(),sent=res.request().postDataJSON();
     row.ok=body?.ok===true;row.success=body?.success===true;
      if(u.pathname==='/studio/native-registration-intent'){
       const validProject=value=>typeof value==='string'&&/^movie-project-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
       row.registration={requestProjectPresent:Object.hasOwn(sent||{},'projectId'),requestProjectValid:validProject(sent?.projectId),enabled:body?.enabled===true,responseProjectPresent:Object.hasOwn(body||{},'projectId'),responseProjectValid:validProject(body?.projectId),projectMatches:validProject(sent?.projectId)&&sent.projectId===body?.projectId};
      }
     if(u.pathname==='/studio/native-execution-initiate'){
      row.turnStatus=['mentor-response-ready','clarification-required','continuity-clarification-required'].includes(body?.status)?body.status:null;
      if(res.status()>=400){
       const code=body?.code??body?.error?.code;
       row.executionErrorCode=typeof code==='string'&&/^(?:MOVIE_MENTOR|AI_PROVIDER|SEMANTIC|STUDIO)_[A-Z0-9_]{1,100}$/.test(code)?code:null;
      }
     }
     if(u.pathname==='/studio/strict-conversation-settle'){
      row.settlement={projectMatches:body?.projectId===sent?.projectId,operationMatches:body?.operationId===sent?.operationId,turnMatches:body?.creatorTurnId===sent?.creatorTurnId,revisionMatches:body?.committedRevision===sent?.expectedRevision+1,commitPresent:typeof body?.serverCommitId==='string'&&body.serverCommitId.length>0};
     }
    }catch{row.observationUnavailable=true;}
   })());
  });
  try{
  stage='durable-conversation-browser-identity';
  const selected=page.getByLabel('Selected film identity'),conversation=page.getByLabel('Canonical conversation');
  // The message paragraph includes its role label as part of the rendered text.
  const creatorMessage=message=>conversation.getByText('creator: '+message,{exact:true});
  const picker=page.getByRole('combobox',{name:'Your saved movie projects',exact:true});
  const localSession=page.getByLabel('Creator browser session identity',{exact:true});
  firstLocal=await localSession.textContent();
  const film=await verifyStudioCreateFilm({
   page,base,db,ownerId:user.id,
   onStage:value=>{stage=value;},
   onBeforeClick:sessionBefore=>{createWitness={workspaceChanged:sessionBefore!==firstLocal,clickReturned:false};},
   onClickReturned:()=>{createWitness.clickReturned=true;}
  });
  observedFilm=film;
  console.log('EVIDENCE genuine film created');
  if(creativeAssets){
   stage='genuine-creative-asset-authority';
   const beforeCalls=await providerCallCount();
   const beforeEntitlement=await entitlements.findOne({principalId:user.id});
   await withNewSession(foreign.id,async(foreignPage)=>{
    await verifyCreativeAssetsInBrowser({page,browser,base,url,projectId:film,db,witness:'genuine',
     ownerCredential:issue,foreignCredential:()=>foreignPage.evaluate(()=>window.Clerk.session.getToken({skipCache:true})),
     withFreshOwner:verify=>withNewSession(user.id,verify),
     signOutFresh:fresh=>fresh.evaluate(redirectUrl=>window.Clerk.signOut({redirectUrl}),url),
     restart:async()=>{await stop(server);await startBackend();}
    });
   });
   assert.equal(await providerCallCount(),beforeCalls);
   assert.deepEqual(await entitlements.findOne({principalId:user.id}),beforeEntitlement);
  }
  stage='genuine-film-brief';
  await page.getByText('Film brief and guided prompts',{exact:true}).click();
  const opening=genuineAI
   ? 'Help me develop a mystery about a lighthouse keeper who finds a letter from her sister.'
   : 'Genuine application opening scene';
  const briefText=genuineAI?opening:'A genuine authenticated film planning brief';
  const title='The Last Lighthouse Letter';
  await page.getByLabel('Tell me what you have in mind',{exact:true}).fill(briefText);
  await page.getByRole('button',{name:'Save film brief',exact:true}).click();
  await page.getByText('Film brief saved.',{exact:true}).waitFor({timeout:60000});
  assert.equal(await page.getByLabel('Saved film brief').textContent(),briefText);
  assert.equal(await providerCallCount(),0);
  const continuation=genuineAI
   ? 'Continue the screenplay for my saved film, using my confirmed creative decisions.'
   : 'Genuine application continuation';
  stage='genuine-film-development';
  await saveStudioAcceptanceCreativeWork(page,base,title);
  assert.equal(await providerCallCount(),0);
  const send=async message=>{
   stage='durable-conversation-editor-ready';
   await page.getByRole('textbox',{name:'Creator message',exact:true}).fill(message);
   stage='durable-conversation-submit';
   await page.getByRole('button',{name:'Send to Movie Mentor'}).click();
   stage='durable-conversation-publication';
   await workspace.getByText('Conversation saved.',{exact:true}).waitFor({timeout:genuineAI?150000:60000});
   stage='durable-conversation-creator-message';
   await creatorMessage(message).waitFor();
   assert.equal(await page.getByRole('textbox',{name:'Creator message',exact:true}).inputValue(),'');
  };
  if(genuineAI){
   await page.getByRole('button',{name:'Use saved brief in conversation',exact:true}).click();
   assert.equal(await page.getByRole('textbox',{name:'Creator message',exact:true}).inputValue(),opening);
  }
  await send(opening);
  stage='durable-conversation-mongo-readback';
  const original=await db.collection('projects').findOne({_id:film,ownerId:user.id});
  assert.equal(original.state.conversationMessages.length,2);
  assert.equal(original.state.sessionHandoff.value.lastCreatorMessage,opening);
  const openingCalls=await providerCallCount();
  if(!genuineAI)assert.equal(openingCalls,5);
  assert.equal((await entitlements.findOne({principalId:user.id})).consumedUnits,1);
  stage='durable-conversation-film-discovery';
  await page.getByRole('button',{name:'Find my saved movies',exact:true}).click();
  await page.waitForFunction(id=>[...document.querySelector('[aria-label="Your saved movie projects"]').options].some(o=>o.value===id),film);
  assert.deepEqual(await picker.locator('option').evaluateAll(xs=>xs.map(x=>x.value).filter(Boolean)),[film]);
  stage='actual-document-reload';
  let documents=0;const nav=r=>{if(r.isNavigationRequest()&&r.frame()===page.mainFrame()&&new URL(r.url()).pathname==='/studio/')documents++};
  page.on('request',nav);await page.reload();page.off('request',nav);
  assert.equal(documents,1);assert.equal(await page.evaluate(()=>performance.getEntriesByType('navigation')[0]?.type),'reload');
  await workspace.waitFor({timeout:60000});await creatorMessage(opening).waitFor({timeout:60000});
  assert.equal(await selected.textContent(),film);
  await page.waitForFunction(t=>document.querySelector('[aria-label="Saved film brief"]')?.textContent===t,briefText);
  await page.waitForFunction(t=>document.querySelector('[aria-label="Selected movie title"]')?.textContent===t,title);
  assert.notEqual(await localSession.textContent(),firstLocal);
  assert.equal(await page.evaluate(()=>window.Clerk.session.id),sessionId);
  assert.deepEqual(await db.collection('projects').findOne({_id:film}),original);
  assert.equal(await providerCallCount(),openingCalls);
  console.log('EVIDENCE genuine application resumed the same film after document reload');
  let committedTurns=1;
  if(genuineAI){
   const decision="Let's set the climax at dawn.";
   await send(decision);
   await page.getByRole('region',{name:'Saved creator decisions',exact:true}).getByText(decision,{exact:true}).waitFor();
   committedTurns++;
  }
  await send(continuation);
  committedTurns++;
  const continued=await db.collection('projects').findOne({_id:film,ownerId:user.id});
  assert.equal(continued.state.conversationMessages.length,committedTurns*2);
  assert.deepEqual(continued.state.conversationMessages.slice(0,2),original.state.conversationMessages);
  assert.equal(continued.state.sessionHandoff.value.lastCreatorMessage,continuation);
  assert.equal(await db.collection('studio_conversation_receipts').countDocuments({projectId:film}),committedTurns);
  const settledCalls=await providerCallCount();
  assert.equal((await entitlements.findOne({principalId:user.id})).consumedUnits,committedTurns);
  if(genuineAI){
   stage='genuine-openai-durable-evidence';
   const turns=continued.state.conversationMessages.filter(message=>message.role==='creator');
   const executions=db.collection('movie_mentor_inference_execution');
   const effects=db.collection('movie_mentor_provider_effect_reality');
   const operations=db.collection('movie_mentor_provider_operation_reality');
   const responseIds=new Set();
   for(const turn of turns){
    const execution=await executions.findOne({projectId:film,principalId:user.id,creatorTurnId:turn.id});
    assert.ok(execution);
    const observed=await effects.find({executionId:execution.executionId,state:'confirmed'}).toArray();
    for(const slotId of ['semantic','story','character','continuity','synthesis']){
     const effect=observed.find(row=>row.slotId===slotId);
     const result=effect?.evidence.find(row=>row.provider==='openai'&&row.source==='provider-response'&&/^resp_/.test(row.externalEffectId));
     assert.ok(result);
     assert.equal(responseIds.has(result.externalEffectId),false);
     responseIds.add(result.externalEffectId);
    }
    if(turn.text===continuation){
     const synthesis=await operations.findOne({executionId:execution.executionId,slotId:'synthesis'});
     const input=synthesis?.reconstructionInput;
     assert.equal(input?.memoryContext?.savedFilm?.projectId,film);
     assert.equal(input.memoryContext.savedFilm.stage,'Script');
     assert.equal(input.memoryContext.savedFilm.scriptExcerpt,'INT. LIGHTHOUSE - NIGHT');
     assert.equal(input.memoryContext.savedFilm.title,title);
     assert.equal(input.memoryContext.savedFilm.brief,briefText);
     assert.deepEqual(input.memoryContext.savedFilm.scenes.map(scene=>scene.text),
      ['The keeper climbs the lantern stairs','The keeper finds the letter']);
     assert.ok(input.memoryContext.savedFilm.recentConversation.some(message=>message.role==='creator'&&message.text===opening));
     assert.ok(input.memoryContext.savedFilm.approvals.some(approval=>approval.text==='Keep the letter unsigned'));
     assert.ok(input.creatorConfirmedContext.some(item=>item.evidence==="Let's set the climax at dawn."));
    }
   }
   assert.equal(responseIds.size,committedTurns*5);
  }else{
   assert.equal(settledCalls,10);
  }
  console.log('EVIDENCE genuine application continuation committed');
  const requestBudget=productionBudget?budgetRequest({base,origin,projectId:film}):null;
  let budgetFixture;
  if(productionBudget){
   stage='genuine-budget-historical-fixture';
   budgetFixture=await seedHistoricalBudget({db,projectId:film,ownerId:user.id});
  }
  let editorFixture;
  if(creativeAssets){
   stage='genuine-editor-synthetic-fixture';
   editorFixture=await seedEditorWitness({base,origin,projectId:film,db,credential:await issue()});
  }
  stage='genuine-credential-renewal';
  let current=await issue();
  for(let attempt=0;current===first&&attempt<5;attempt++){await sleep(1100);current=await issue();}
  assert.notEqual(current,first);
  stage='genuine-remote-revocation';
  assert.equal((await verifyCredential(input(current))).sessionReference,sessionId);
  assert.equal((await (await request('/studio/read',current,{projectId:film})).json()).ok,true);
  const snapshot=async()=>Promise.all((await db.listCollections().toArray()).map(x=>x.name).filter(n=>!n.startsWith('system.')).sort().map(async n=>[n,await db.collection(n).find({}).sort({_id:1}).toArray()]));
  const before=await snapshot();
  if(productionBudget){
   stage='genuine-budget-renewed-owner-access';
   const renewed=await requestBudget('readProductionBudget',current);
   assert.equal(renewed.status,200);
   assert.deepEqual((await renewed.json()).history[0].forecast.total,budgetFixture.total);
  }
  stage='genuine-remote-revocation';
  if(editorFixture){
   stage='genuine-editor-renewed-owner-access';
   await editorFixture.checkAccess(current,200);
   stage='genuine-remote-revocation';
  }
  const revocationCredential=productionBudget||editorFixture?await issue():current;
  await sdk.sessions.revokeSession(sessionId);
  assert.equal((await sdk.sessions.getSession(sessionId)).status,'revoked');
  assert.equal((await composition.verifyCredential(input(revocationCredential))).verified,true);
  assert.equal((await request('/studio/read',revocationCredential,{projectId:film})).status,401);
  assert.equal((await request('/studio/native-execution-initiate',revocationCredential,{projectId:film,creatorMessage:{id:'denied-turn',role:'creator',text:'must not execute'}})).status,401);
  assert.deepEqual(await snapshot(),before);assert.equal(await providerCallCount(),settledCalls);
  if(productionBudget){
   stage='genuine-budget-remote-revocation';
   await assertBudgetAuthoritiesDenied(requestBudget,revocationCredential,401,budgetFixture.line);
  }
  if(editorFixture){
   stage='genuine-editor-remote-revocation';
   await editorFixture.checkAccess(revocationCredential,401);
  }
  stage='revoked-browser-reload';
  await page.reload();await locked.waitFor({timeout:60000});
  // Wait for genuine SDK initialization, then ensure the server-denied workspace stays absent.
  await page.waitForFunction(()=>window.Clerk?.loaded===true,{},{timeout:30000});
  await page.waitForFunction(()=>!window.Clerk.session||!!document.querySelector('[data-denial-reason]'),{},{timeout:30000});
  assert.equal(await workspace.count(),0);
  assert.deepEqual(await snapshot(),before);assert.equal(await providerCallCount(),settledCalls);
  assert.equal(await readFile(resolve(root,'index.html'),'utf8'),index);assert.equal(await readFile(resolve(root,'src/main.jsx'),'utf8'),main);
  console.log('EVIDENCE genuine application durable reload and revoked request denial');
  stage='genuine-fresh-session-history';
  await withNewSession(user.id,async(fresh,credential)=>{
   await fresh.getByRole('region',{name:'Canonical Movie Mentor workspace'}).waitFor();
   await fresh.waitForFunction(id=>document.querySelector('[aria-label="Selected film identity"]')?.textContent===id,film);
   await fresh.getByLabel('Canonical conversation').getByText('creator: '+continuation,{exact:true}).waitFor();
   const recovered=await (await request('/studio/read',credential,{projectId:film})).json();
   assert.equal(recovered.ok,true);
   assert.deepEqual(recovered.state.conversationMessages,continued.state.conversationMessages);
   assertStudioAcceptanceCreativeWork(recovered.state);
   assert.deepEqual(recovered.state.scenes,continued.state.scenes);
   assert.deepEqual(recovered.state.development,continued.state.development);
   assert.deepEqual(recovered.state.sessionHandoff,continued.state.sessionHandoff);
   await fresh.waitForFunction(t=>document.querySelector('[aria-label="Selected movie title"]')?.textContent===t,title);
   await fresh.waitForFunction(t=>document.querySelector('[aria-label="Saved film brief"]')?.textContent===t,briefText);
   console.log('GREEN APPLICATION_STUDIO_GENUINE_FRESH_COMPLETE_CREATIVE_WORK');

   if(productionBudget){
    stage='genuine-budget-fresh-owner';
    await verifyReopenedBudget({page:fresh,request:requestBudget,credential,fixture:budgetFixture});
   }
   if(editorFixture){
    stage='genuine-editor-fresh-owner';
    const editorCredential=await fresh.evaluate(()=>window.Clerk.session.getToken({skipCache:true}));
    await verifyReopenedEditor({page:fresh,credential:editorCredential,fixture:editorFixture,
     onStage:boundary=>{stage='genuine-editor-'+boundary;}});
    console.log('GREEN APPLICATION_STUDIO_GENUINE_EDITOR_REOPENS_NAMED_APPROVED_CUT_AND_PLAYS_CONTEXT');
    console.log('GREEN APPLICATION_STUDIO_GENUINE_EDITOR_REOPENS_EXACT_PRIVATE_EXPORT');
   }
   stage='genuine-signout-denial';
   const signoutCredential=productionBudget||editorFixture
    ? await fresh.evaluate(()=>window.Clerk.session.getToken({skipCache:true})) : credential;
   await fresh.evaluate(redirectUrl=>window.Clerk.signOut({redirectUrl}),url);
   await fresh.getByRole('status',{name:'Studio authority locked'}).waitFor();
   assert.equal(await fresh.getByRole('region',{name:'Canonical Movie Mentor workspace'}).count(),0);
   assert.equal((await request('/studio/read',null,{projectId:film})).status,401);
   assert.equal((await request('/studio/read',signoutCredential,{projectId:film})).status,401);
   if(editorFixture){
    stage='genuine-editor-signout';
    await editorFixture.checkAccess(null,401);
    await editorFixture.checkAccess(signoutCredential,401);
   }
   if(productionBudget){
    stage='genuine-budget-signout';
    assert.equal(await fresh.getByRole('region',{name:'Film budget'}).count(),0);
    await assertBudgetAuthoritiesDenied(requestBudget,null,401,budgetFixture.line);
    await assertBudgetAuthoritiesDenied(requestBudget,signoutCredential,401,budgetFixture.line);
   }
  });
  stage='genuine-foreign-session-denial';
  await withNewSession(foreign.id,async(_page,credential)=>{
   const denied=await request('/studio/read',credential,{projectId:film});
   assert.equal((await denied.json()).ok,false);
   if(editorFixture){
    stage='genuine-editor-foreign-owner-denial';
    await editorFixture.checkAccess(credential,403);
   }
   if(productionBudget){
    stage='genuine-budget-foreign-owner-denial';
    await assertBudgetAuthoritiesDenied(requestBudget,credential,403,budgetFixture.line);
   }
  });
  assert.deepEqual(await snapshot(),before);
  assert.equal(await providerCallCount(),settledCalls);
  console.log('GREEN APPLICATION_STUDIO_GENUINE_FRESH_FOREIGN_SIGNOUT_RENEWAL_REVOCATION');
  if(productionBudget){
   console.log('GREEN APPLICATION_STUDIO_GENUINE_BUDGET_OWNER_HISTORY_AND_EMPTY_PRICING');
   console.log('GREEN APPLICATION_STUDIO_GENUINE_BUDGET_FOREIGN_SIGNOUT_RENEWAL_REVOCATION');
   console.log('GREEN APPLICATION_STUDIO_GENUINE_BUDGET_ZERO_PROVIDER_RESERVATION_CHARGE_CREATIVE_MUTATION');
  }

  if(editorFixture){
   console.log('GREEN APPLICATION_STUDIO_GENUINE_EDITOR_RENEWAL_FOREIGN_SIGNOUT_REVOCATION');
   console.log('GREEN APPLICATION_STUDIO_GENUINE_EDITOR_BROWSING_NO_WRITES_OR_PROVIDER_SPEND');
  }

  console.log('EVIDENCE genuine remote deadline count '+remoteTrace.filter(x=>x.deadline).length);
  }catch(error){
   await Promise.allSettled(observations);
   console.log('EVIDENCE genuine server remote lookup summary '+JSON.stringify({total:remoteTrace.filter(x=>!x.deadline).length,deadlines:remoteTrace.filter(x=>x.deadline),unavailable:remoteTrace.filter(x=>x.unavailable),inactive:remoteTrace.filter(x=>!x.deadline&&!x.unavailable&&(!x.active||!x.idMatches||!x.expiryFuture))}));
   let durable=null;
   if(observedFilm){
    const projectId=observedFilm,ownerId=user.id;
    const [project,canonical,bindings,admissions,executions,receipts,entitlement]=await Promise.all([
     db.collection('projects').findOne({_id:projectId,ownerId}),
     db.collection('provenance_states').findOne({projectId,ownerId}),
     db.collection('native_execution_initiation_bindings').find({projectId,ownerId}).toArray(),
     db.collection('server_writable_admissions').find({projectId,ownerId}).toArray(),
     db.collection('movie_mentor_inference_execution').find({projectId,principalId:ownerId}).toArray(),
     db.collection('studio_conversation_receipts').find({projectId,ownerId}).toArray(),
     entitlements.findOne({principalId:ownerId})
    ]);
    const allowedPhase=new Set(['active','closing','closed','finalized','settled','aborted','quarantined']);
    durable={projectPresent:!!project,projectRevision:project?.revision??null,canonicalRevision:canonical?.revision??null,messages:project?.state?.conversationMessages?.length??null,handoffPresent:!!project?.state?.sessionHandoff,bindingCount:bindings.length,admissionCount:admissions.length,activeWriter:!!canonical?.activeWriterFence,boundWriterMatches:!!canonical?.activeWriterFence&&canonical.activeWriterFence===canonical.nativeExecutionBoundWriterFence,matchingBinding:bindings.some(x=>x.fence===canonical?.activeWriterFence),matchingAdmission:admissions.some(x=>x.fence===canonical?.activeWriterFence&&x.status==='admitted'),executionCount:executions.length,executionPhases:executions.map(x=>allowedPhase.has(x.phase)?x.phase:'other'),receiptCount:receipts.length,consumedUnits:entitlement?.consumedUnits??null,reservedUnits:entitlement?.reservedUnits??null};
     const slots=['semantic','story','character','continuity','synthesis'];
     const scoped={executionId:{$in:executions.map(row=>row.executionId)}};
     const [operations,effects]=await Promise.all([
      db.collection('movie_mentor_provider_operation_reality').find(scoped).toArray(),
      db.collection('movie_mentor_provider_effect_reality').find(scoped).toArray()
     ]);
     durable.executionSlots=await Promise.all(executions.map(execution=>Promise.all(slots.map(async slotId=>{
      const claim=execution.providerCalls?.find(row=>row.slotId===slotId);
      const matches=row=>row.executionId===execution.executionId&&row.providerCallId===claim?.providerCallId;
      const operation=operations.find(matches);
      const effect=effects.find(matches);
      const operationIdentityMatches=!!operation&&operation.slotId===slotId&&operation.task===claim?.task;
      const observed=diagnosticEvents.get(claim?.providerCallId);
      const reconstructionInputIntegrity=operation?.reconstructionInput!=null&&
       operation.reconstructionInputDigest===digestMovieMentorProviderReconstructionInput(operation.reconstructionInput);
      let recoveryPreflight='slot-unclaimed';
      if(claim&&genuineAI&&!operationIdentityMatches){
       recoveryPreflight=operation?'provider-operation-binding-conflict':'provider-operation-not-found';
      }else if(claim&&genuineAI){
       const authority=createMovieMentorProviderOutcomeRecoveryAuthority({
        readProviderOperation:async()=>operation,
        readProviderEffectReality:async()=>effect,
        requireRecoveryAuthority:true,
        assertCurrentRecoveryAuthority:async()=>({authorized:false}),
        recoverProviderResponse:async()=>{throw Error('diagnostic-retrieval-disabled');},
       });
       try{
        const decision=await authority.reconcile({providerCallId:claim.providerCallId});
        recoveryPreflight=decision.reason==='provider-recovery-authority-required'
         ? (execution.phase==='active'&&new Date(execution.leaseExpiresAt).getTime()>Date.now()
           ? 'provider-evidence-ready-live-lease-proof-required'
           : 'provider-evidence-ready-no-active-lease-at-snapshot')
         : decision.reason;
       }catch{recoveryPreflight='durable-recovery-preflight-failed';}
      }else if(claim){recoveryPreflight='isolated-provider';}
      return {
       slotId,claimed:!!claim,operationBound:!!operation,reconstructionInputBound:!!operation?.reconstructionInputBoundAt,
       operationIdentityMatches,reconstructionInputIntegrity,historicalModelBound:typeof operation?.providerModel==='string'&&!!operation.providerModel.trim(),
       effectState:effect?(['unknown','confirmed','conflict'].includes(effect.state)?effect.state:'other'):null,
       openAIResponseObserved:effect?.evidence?.some(row=>row.provider==='openai'&&row.source==='provider-response')===true,
       structuredValidation:observed?.validation??'not-observed',
       recoveryPreflight,liveRecovery:observed?.recovery??'not-observed',
       historicalReconstruction:observed?.reconstruction??'not-observed',
       historicalReconstructionCode:observed?.reconstructionCode??null,
      };
     }))));
   }
   console.log('EVIDENCE genuine settlement durable state '+JSON.stringify(durable));
   if(lastDeniedCredential){
    const probe={offlineAccepted:false,remoteAccepted:false,remoteStatus:'unknown',remoteIdentityMatches:false,remoteExpiryFuture:false};
    const allowedCodes=new Set(['MOVIE_MENTOR_RECOVERY_CLERK_TOKEN_VERIFICATION_FAILED','MOVIE_MENTOR_RECOVERY_CLERK_ISSUER_MISMATCH','MOVIE_MENTOR_RECOVERY_CLERK_AUDIENCE_MISMATCH']);
    const allowedReasons=new Set(['token-expired','token-not-active-yet','token-issued-in-the-future','token-invalid-signature','token-invalid-audience','token-invalid-authorized-parties']);
    try{probe.offlineAccepted=(await composition.verifyCredential(input(lastDeniedCredential))).verified===true;}catch(e){probe.offlineCode=allowedCodes.has(e?.code)?e.code:'other';probe.offlineReason=allowedReasons.has(e?.cause?.reason)?e.cause.reason:'other';}
    try{probe.remoteAccepted=(await verifyCredential(input(lastDeniedCredential))).verified===true;}catch(e){probe.remoteDenial=['clerk-session-denied','clerk-session-unavailable'].includes(e?.message)?e.message:'other';}
    try{
     const current=await sdk.sessions.getSession(sessionId);
     probe.remoteStatus=['active','revoked','ended','expired','abandoned','removed','pending'].includes(current.status)?current.status:'other';
     probe.remoteIdentityMatches=current.id===sessionId&&current.userId===user.id;
     probe.remoteExpiryFuture=Number.isFinite(current.expireAt)&&current.expireAt>Date.now();
    }catch(e){probe.remoteHttpStatus=Number.isInteger(e?.status)?e.status:null;}
    console.log('EVIDENCE genuine denied credential probe '+JSON.stringify(probe));
   }
   const safeTrace=trace.slice(-80);
    const journal=await db.collection('studio_registration_intents').findOne({ownerId:user.id});
    const browserState=await page.evaluate(()=>({
     clicks:Number(document.documentElement.dataset.studioCreateClicks||0),
     signedIn:!!window.Clerk?.session,
     createDisabled:[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Create film')?.disabled??null,
     status:[...document.querySelectorAll('[role="status"]')].map(x=>x.textContent).filter(t=>['Recovering server authority','Create a film to begin.','Server authority verified','Recovery unavailable. No local editing authority granted.','Server outcome unverified. Recover the film before editing again.','Saving conversation…','Conversation saved.','Conversation save could not be confirmed. Your draft is still here. Recover the film before trying again.'].includes(t)),
     sessionIdentity:document.querySelector('[aria-label="Creator browser session identity"]')?.textContent||null
    }));
    const currentCredential=await page.evaluate(async()=>{try{return await window.Clerk?.session?.getToken()}catch{return null}});
    console.log('EVIDENCE genuine registration boundary '+JSON.stringify({createWitness,clicks:browserState.clicks,createDisabled:browserState.createDisabled,signedIn:browserState.signedIn,workspaceChanged:browserState.sessionIdentity!==firstLocal,status:browserState.status,credentialChanged:!!currentCredential&&currentCredential!==first,journalPresent:!!journal,ownedProjectCount:await db.collection('projects').countDocuments({ownerId:user.id}),dispatches:dispatches.slice(-80),failures:failures.slice(-80)}));
   console.log('EVIDENCE genuine application failure '+JSON.stringify({stage,trace:safeTrace,providerCalls:await providerCallCount(),workspaceVisible:await workspace.count(),lockedVisible:await locked.count(),timeout:error?.name==='TimeoutError',assertion:error?.code==='ERR_ASSERTION'}));
   throw error;
  }
 }finally{
  try{
   if(sessionId&&sessionOwned){
    const current=await sdk.sessions.getSession(sessionId);
    if(current.status==='active')await sdk.sessions.revokeSession(sessionId);
    assert.notEqual((await sdk.sessions.getSession(sessionId)).status,'active');
   }
  }finally{
   if(browser)await browser.close();
   await stop(vite);await stop(server);
   if(provider)await new Promise(r=>provider.providerServer.close(r));
   await mongoose.disconnect();
   if(privateMedia)await privateMedia.discard();
  }
 }
 console.log(genuineAI
  ? 'GREEN APPLICATION_STUDIO_GENUINE_CLERK_OPENAI_DURABLE_CREATOR_JOURNEY'
  : 'GREEN APPLICATION_STUDIO_GENUINE_CLERK_ACTUAL_ENTRYPOINT_DURABLE_RELOAD_REVOCATION');
}
try{await verify()}catch{console.error('HELD genuine application verification at stage: '+stage);process.exitCode=1}
