import {verifySavedCutsInStudio} from './verify-studio-saved-cuts-browser.mjs';
import {verifyShotCarouselInStudio} from './verify-shot-carousel-browser.mjs';
import {assertBudgetAuthoritiesDenied,budgetRequest,seedHistoricalBudget,verifyReopenedBudget} from './verify-studio-production-budget-clerk-witness.mjs';
import {verifyCountedApplication} from './verify-studio-counted-application.mjs';
import {createCreativeAssetAcceptanceMediaRoot,prepareCreativeAssetBrowserCollections,verifyCreativeAssetsInBrowser} from './verify-studio-creative-assets-browser.mjs';
import {saveStudioAcceptanceCreativeWork,assertStudioAcceptanceCreativeWork} from './verify-studio-creative-work-witness.mjs';
import {chmod,mkdir,mkdtemp,readdir,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {initializeFixtureLedger,readFixtureEnvelopeReviews} from './studio-spend/fixture-admission.mjs';
import {verifyGatedConnectivity} from './check-studio-gated-connectivity.mjs';
import assert from 'node:assert/strict';
import {verifyStudioCreateFilm} from './verify-studio-create-film-witness.mjs';
import {generateKeyPairSync,sign} from 'node:crypto';
import {writeFile,unlink,readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {spawn} from 'node:child_process';
import net from 'node:net';
import {createServer} from 'node:http';
import mongoose from 'mongoose';
import {chromium} from 'playwright';
import {createMovieMentorStudioAuthority} from '../ai/studio-authority/MovieMentorStudioAuthority.mjs';
import {startIsolatedProvider} from './studio-isolated-provider-fixture.mjs';
import {MOVIE_MENTOR_INFERENCE_EXECUTION_REQUIRED_UNIQUE_INDEXES as EXECUTION_REQUIRED} from '../ai/MovieMentorInferenceExecutionPhysicalAuthority.js';
import {MOVIE_MENTOR_INFERENCE_SETTLEMENT_REQUIRED_UNIQUE_INDEXES as SETTLEMENT_REQUIRED} from '../ai/MovieMentorInferenceSettlementPhysicalAuthority.js';
import {buildRequestDigest} from '../ai/MovieMentorTurnRuntime.js';
import {createMovieMentorProductionInferenceSpendComposition} from '../ai/MovieMentorProductionInferenceSpendComposition.js';
import {createMovieMentorProductionInferenceExecutionComposition} from '../ai/MovieMentorProductionInferenceExecutionComposition.js';
import {createMovieMentorProductionInferenceSettlementComposition} from '../ai/MovieMentorProductionInferenceSettlementComposition.js';
const assets=process.env.STUDIO_CREATIVE_ASSETS_PHYSICAL==='true';
const gated=process.env.STUDIO_PHYSICAL_GATED==='true';
const uri=process.env.MOVIE_MENTOR_ISOLATED_MONGO_URI;
assert.match(uri,/^mongodb:\/\/127\.0\.0\.1:27017\/studio_browser_acceptance\?/);
process.env.MONGO_URI=uri;
const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048,publicKeyEncoding:{type:'spki',format:'pem'},privateKeyEncoding:{type:'pkcs8',format:'pem'}});
const issuer='https://studio-browser.example',audience='studio-browser',party='https://creator-browser.example';
const env={MOVIE_MENTOR_CLERK_JWT_KEY:publicKey,MOVIE_MENTOR_CLERK_AUTHORIZED_PARTIES_JSON:JSON.stringify([party]),MOVIE_MENTOR_CLERK_ISSUER:issuer,MOVIE_MENTOR_AUDIENCE:audience};
const enc=x=>Buffer.from(JSON.stringify(x)).toString('base64url'),now=Math.floor(Date.now()/1000);
const raw=enc({alg:'RS256',typ:'JWT',cat:'cl_B7d4PD111AAA'})+'.'+enc({sub:'browser-owner',iss:issuer,aud:audience,azp:party,sid:'browser-session',iat:now,nbf:now-1,exp:now+900});
const token=raw+'.'+sign('RSA-SHA256',Buffer.from(raw),privateKey).toString('base64url');
const renewalRaw=enc({alg:'RS256',typ:'JWT',cat:'cl_B7d4PD111AAA'})+'.'+enc({sub:'browser-owner',iss:issuer,aud:audience,azp:party,sid:'browser-session',jti:'renewed',iat:now,nbf:now-1,exp:now+1200});
const renewedToken=renewalRaw+'.'+sign('RSA-SHA256',Buffer.from(renewalRaw),privateKey).toString('base64url');
assert.notEqual(renewedToken,token);
function fixtureCredential(sub,sid){
 const payload=enc({alg:'RS256',typ:'JWT',cat:'cl_B7d4PD111AAA'})+'.'+enc({sub,sid,iss:issuer,aud:audience,azp:party,iat:now,nbf:now-1,exp:now+900});
 return payload+'.'+sign('RSA-SHA256',Buffer.from(payload),privateKey).toString('base64url');
}
const freshSession='fresh-browser-session',freshToken=fixtureCredential('browser-owner',freshSession);
const foreignBrowserToken=fixtureCredential('foreign-browser-owner','foreign-session');
const root=resolve('frontend'),entry=resolve(root,'studio-court-vite.config.mjs'),jsx=resolve(root,'studio-clerk-court.jsx');
let server,provider,browser,vite,backendPort,clerkFixture,privateMedia;
let remoteMode='active',remoteReads=0,delayNextRemote=false;
const remoteSessionIds=new Set();
async function freePort(){const listener=net.createServer();await new Promise((r,j)=>{listener.once('error',j);listener.listen(0,'127.0.0.1',r)});const port=listener.address().port;await new Promise(r=>listener.close(r));return port;}
async function stopChild(child){if(child&&child.exitCode===null&&child.signalCode===null){const exited=new Promise(r=>child.once('exit',r));child.kill('SIGTERM');await exited;}}
async function launchServer(overrides={},fixedPort){
 const port=fixedPort??await freePort();
 const child=spawn(process.execPath,['--import','./scripts/studio-clerk-http-fixture-preload.mjs','server.js'],{env:{PATH:process.env.PATH,HOME:process.env.HOME,NODE_ENV:'test',MONGO_URI:uri,...env,IBAND_AI_PROVIDER:'openai',IBAND_AI_MODEL:'gpt-isolated',IBAND_AI_API_KEY:'isolated-only',IBAND_AI_BASE_URL:process.env.IBAND_AI_BASE_URL,...(gated?{STUDIO_ACCEPTANCE_PROVIDER_ENDPOINT:process.env.IBAND_AI_BASE_URL}:{}),MOVIE_MENTOR_ALLOWED_BROWSER_ORIGINS:'http://127.0.0.1:4173',MOVIE_MENTOR_CANONICAL_STUDIO_ENABLED:'true',MOVIE_MENTOR_CLERK_SESSION_POLICY:'remote-required',MOVIE_MENTOR_CLERK_SECRET_KEY:'sk_test_isolated_session_court',STUDIO_COURT_CLERK_ENDPOINT:'http://127.0.0.1:'+clerkFixture.address().port,PORT:String(port),...overrides},stdio:['ignore','pipe','pipe']});
 let output='';for(const stream of [child.stdout,child.stderr])stream.on('data',x=>{output+=x.toString();process.stdout.write(x)});
 try{for(let i=0;i<200;i++){if(child.exitCode!==null||child.signalCode!==null)throw Error('server exited: '+output.slice(-1000));try{if((await fetch('http://127.0.0.1:'+port+'/health')).ok&&output.includes('iBand backend listening'))return {child,port,getOutput:()=>output};}catch{}await new Promise(r=>setTimeout(r,100));}throw Error('actual server startup unavailable: '+output.slice(-1000));}catch(e){await stopChild(child);throw e;}
}
await mongoose.connect(uri);
try{
 const db=mongoose.connection.db;
 if(assets)await prepareCreativeAssetBrowserCollections(db);
 for(const requirement of [...EXECUTION_REQUIRED,...SETTLEMENT_REQUIRED])await db.collection(requirement.collection).createIndex(requirement.key,{unique:true});
 await db.collection('movie_mentor_provider_operation_reality').createIndex({providerCallId:1},{unique:true});
 await db.collection('movie_mentor_result_candidate').createIndex({candidateReference:1},{unique:true});
 for(const key of [{resultReference:1},{candidateReference:1},{executionId:1},{principalId:1,projectId:1,creatorTurnId:1},{reservationId:1}])await db.collection('movie_mentor_canonical_result').createIndex(key,{unique:true});
 const entitlements=db.collection('movie_mentor_inference_entitlement');
 await entitlements.insertOne({domain:'iband.movie-mentor.inference-spend',schema:1,principalId:'browser-owner',status:'active',remainingUnits:6,reservedUnits:0,consumedUnits:0,entitlementRevision:1});
 clerkFixture=createServer((req,res)=>{
  remoteReads++;
  const id=req.url.split('/').at(-1);
  remoteSessionIds.add(id);
  if(delayNextRemote){
   delayNextRemote=false;
   // Deliberately late ACTIVE response must never authorize a revoked retry.
   const stamp=Date.now();
   setTimeout(()=>{if(!res.destroyed){res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({object:'session',id,user_id:'browser-owner',status:'active',expire_at:stamp+600000,abandon_at:stamp+600000,last_active_at:stamp,created_at:stamp-1000,updated_at:stamp,client_id:'client-fixture'}))}},4500).unref();return;
  }
  if(remoteMode==='timeout'){setTimeout(()=>{if(!res.destroyed){res.writeHead(503);res.end()}},4500).unref();return;}
  if(remoteMode==='rate-limit'){res.writeHead(429,{'content-type':'application/json','retry-after':'1'});res.end(JSON.stringify({errors:[{message:'controlled rate limit',code:'rate_limit_exceeded'}]}));return;}
  if(remoteMode==='outage'){res.writeHead(503,{'content-type':'application/json'});res.end(JSON.stringify({errors:[{message:'controlled outage',code:'service_unavailable'}]}));return;}
  const owner=id==='foreign-session'?'foreign-browser-owner':'browser-owner';
  const stamp=Date.now();
  res.writeHead(200,{'content-type':'application/json'});
  res.end(JSON.stringify({object:'session',id,user_id:remoteMode==='foreign'?'wrong-owner':owner,status:remoteMode==='revoked'?'revoked':'active',expire_at:remoteMode==='expired'?stamp-1000:stamp+600000,abandon_at:stamp+600000,last_active_at:stamp,created_at:stamp-1000,updated_at:stamp,client_id:'client-fixture'}));
 });
 await new Promise(r=>clerkFixture.listen(0,'127.0.0.1',r));
 const synthesisInputs=[];
 const captured=[];
 const capturePath=process.env.STUDIO_ENVELOPE_CAPTURE;
 const countedPath=process.env.STUDIO_COUNTED_APPLICATION_LOG;
 assert.ok(!countedPath||gated&&!assets,'Counted rehearsal requires the gated browser journey');
 assert.ok(!capturePath||gated,'Envelope capture requires controlled transport');
 const decisionText="Let's set the climax at dawn.";
 const ledger=gated?(await mkdtemp(tmpdir()+'/studio-spend-'))+'/admissions.sqlite':undefined;
 if(gated)initializeFixtureLedger(ledger);
 provider=await startIsolatedProvider({ledger,reviewExactEnvelope:gated,
  observeEnvelope:capturePath||countedPath?(request,body)=>captured.push({key:request.idempotencyKey,body}):undefined,
  observeInput:(schema,input)=>{
   if(schema==='movie_mentor_synthesis')synthesisInputs.push(input);
  },
  understandCreatorMessage:message=>message===decisionText
   ? [{key:'climax.time',value:'dawn',evidence:decisionText,confidenceSource:'creator-explicit'}]
   : undefined
 });
 const authority=await createMovieMentorStudioAuthority({env});
 const closed=await launchServer({MOVIE_MENTOR_CANONICAL_STUDIO_ENABLED:'false'});
 try{assert.match(closed.getOutput(),/\[mount:closed\] \/studio/);const denied=await fetch('http://127.0.0.1:'+closed.port+'/studio/selection-vault-create',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:'{}'});assert.equal(denied.status,503);}finally{await stopChild(closed.child);}
 const unready=await launchServer({MOVIE_MENTOR_CLERK_JWT_KEY:''});
 try{assert.match(unready.getOutput(),/\[mount:closed\] \/studio/);const denied=await fetch('http://127.0.0.1:'+unready.port+'/studio/selection-vault-create',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:'{}'});assert.equal(denied.status,503);}finally{await stopChild(unready.child);}
 for(const overrides of [{MOVIE_MENTOR_CLERK_SESSION_POLICY:''},{MOVIE_MENTOR_CLERK_SECRET_KEY:''}]){
  const deniedServer=await launchServer(overrides);
  try{assert.match(deniedServer.getOutput(),/\[mount:closed\] \/studio/);assert.equal((await fetch('http://127.0.0.1:'+deniedServer.port+'/studio/selection-vault-create',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:'{}'})).status,503);}finally{await stopChild(deniedServer.child);}
 }
 if(gated){
  process.env.STUDIO_ACCEPTANCE_PROVIDER_ENDPOINT=process.env.IBAND_AI_BASE_URL;
  await verifyGatedConnectivity();
  assert.equal(provider.providerRequests.shift().idempotencyKey,'acceptance-connectivity');
 }
 if(assets){
  const deniedRoot=await mkdtemp(tmpdir()+'/studio-denied-media-');
  const publicRoot=resolve(deniedRoot,'public-root');
  const alias=resolve(deniedRoot,'alias');
  const privateRoot=await createCreativeAssetAcceptanceMediaRoot();
  try{
   await mkdir(publicRoot,{mode:0o700});
   await chmod(publicRoot,0o755);
   await symlink(privateRoot.root,alias,'dir');
   for(const badRoot of [undefined,publicRoot,alias]){
    const unavailable=await launchServer({MOVIE_MENTOR_CREATIVE_ASSETS_ENABLED:'true',
      ...(badRoot?{MOVIE_MENTOR_CREATIVE_MEDIA_ROOT:badRoot}:{})});
    try{
     assert.match(unavailable.getOutput(),/\[mount:closed\] \/production and \/private-film/);
     const headers={authorization:'Bearer '+token};
     const hostname='http://127.0.0.1:'+unavailable.port;
     const work=await fetch(hostname+'/production/project/readDraft',{method:'POST',headers});
     const film=await fetch(hostname+'/private-film/preview/project/cut',{headers});
     assert.equal(work.status,503);
     assert.equal(film.status,503);
     assert.equal((await fetch(hostname+'/health')).status,200);
    }finally{await stopChild(unavailable.child);}
   }
   assert.deepEqual(await readdir(publicRoot),[]);
   assert.deepEqual(await readdir(privateRoot.root),[]);
   assert.equal(provider.providerRequests.length,0);
   console.log('GREEN APPLICATION_CREATIVE_ASSET_UNSAFE_STORAGE_STARTUP_DENIED');
  }finally{
   await privateRoot.discard();
   await rm(deniedRoot,{recursive:true,force:true});
  }
 }
 if(assets)privateMedia=await createCreativeAssetAcceptanceMediaRoot();
 const creativeEnv=privateMedia?{MOVIE_MENTOR_CREATIVE_ASSETS_ENABLED:'true',
  MOVIE_MENTOR_CREATIVE_MEDIA_ROOT:privateMedia.root}:{};
 const actual=await launchServer(creativeEnv);server=actual.child;backendPort=actual.port;
 if(assets)assert.match(actual.getOutput(),/\[mount:ok\] \/production and \/private-film/);
 assert.match(actual.getOutput(),/\[mount:ok\] \/studio/);
 const base='http://127.0.0.1:'+backendPort;
 for(const [path,expected] of [['/',{ok:true,service:'iband-backend-first'}],['/health',{ok:true}]]){
  const response=await fetch(base+path,{headers:{origin:'https://unrelated.example'}});
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),expected);
 }
 const request=(path,headers={},body={})=>fetch(base+path,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
 const origin='http://127.0.0.1:4173';
 const preflight=await fetch(base+'/studio/selection-vault',{method:'OPTIONS',headers:{origin,'access-control-request-method':'POST','access-control-request-headers':'authorization,content-type'}});
 assert.equal(preflight.status,204);assert.equal(preflight.headers.get('access-control-allow-origin'),origin);
 for(const path of ['/studio/selection-vault-create','/STUDIO/selection-vault-create'])assert.equal((await request(path,{origin:'https://foreign.example',authorization:'Bearer '+token})).status,403);
 assert.equal((await request('/studio/selection-vault-create',{origin})).status,401);
 assert.equal((await request('/studio/selection-vault-create',{origin,authorization:'Bearer invalid'})).status,401);
 assert.equal(provider.providerRequests.length,0);
 // Use the untouched application index.html and main.jsx. Only the external
 // Clerk SDK boundary is substituted by a disposable Vite configuration.
 const mainBefore=await readFile(resolve(root,'src/main.jsx'),'utf8');
 const indexBefore=await readFile(resolve(root,'index.html'),'utf8');
 assert.match(indexBefore,/src="\/src\/main.jsx"/);
 assert.match(mainBefore,/React.StrictMode/);
 assert.match(mainBefore,/MovieMentorCreatorAuthenticationBridge/);
 await writeFile(entry,`import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react-swc';
import {fileURLToPath} from 'node:url';
export default defineConfig({plugins:[react()],resolve:{alias:[{find:/^@clerk\\/react$/,replacement:fileURLToPath(new URL('./studio-clerk-court.jsx',import.meta.url))}]}});`);
 await writeFile(jsx,`import React,{createContext,useContext,useState,useMemo,useEffect,useRef} from 'react';
const Context=createContext(null);
export function useAuth(){return useContext(Context);}
export function ClerkProvider({children,publishableKey}){
 if(publishableKey!=='pk_test_isolated_entrypoint')throw Error('fixture key required');
 const [signed,setSigned]=useState(false),[generation,setGeneration]=useState(0);
 const [identity,setIdentity]=useState({sid:'browser-session',owner:'browser-owner'});
 function authenticate(sid,owner,credential){
  released.current=false;currentToken.current=credential;setIdentity({sid,owner});
  setGeneration(n=>n+1);setSigned(true);
 }
 const pending=useRef([]),released=useRef(false),currentToken=useRef(${JSON.stringify(token)});
 const getToken=useMemo(()=>()=>released.current?Promise.resolve(currentToken.current):new Promise(resolve=>pending.current.push(resolve)),[generation]);
 const value=useMemo(()=>({isLoaded:true,isSignedIn:signed,sessionId:signed?identity.sid:null,userId:signed?identity.owner:null,getToken}),[signed,getToken,identity]);
 const [effects,setEffects]=useState(0);
 useEffect(()=>{setEffects(n=>n+1);return ()=>{}},[]);
 return <Context.Provider value={value}><div aria-label="Controlled Clerk fixture"><output aria-label="StrictMode effect count">{effects}</output><button onClick={()=>{released.current=false;setGeneration(n=>n+1);setSigned(true)}}>Authenticate test session</button><button onClick={()=>authenticate(${JSON.stringify(freshSession)},'browser-owner',${JSON.stringify(freshToken)})}>Authenticate fresh test session</button><button onClick={()=>authenticate('foreign-session','foreign-browser-owner',${JSON.stringify(foreignBrowserToken)})}>Authenticate foreign test session</button><button onClick={()=>setSigned(false)}>Sign out test session</button><button onClick={()=>{released.current=true;const batch=pending.current.splice(0);for(const release of batch)release(currentToken.current);}}>Release test credential</button><button onClick={()=>{currentToken.current=${JSON.stringify(renewedToken)};}}>Rotate test session</button><button onClick={()=>setGeneration(n=>n+1)}>Refresh test auth callback</button><output aria-label="Pending test token count">{/* count polled by test through a DOM event below */}</output></div>{children}</Context.Provider>;
}
`);
 vite=spawn(process.execPath,[resolve(root,'node_modules/vite/bin/vite.js'),'--config',entry,'--host','127.0.0.1','--port','4173','--strictPort'],{cwd:root,env:{PATH:process.env.PATH,HOME:process.env.HOME,VITE_CLERK_PUBLISHABLE_KEY:'pk_test_isolated_entrypoint',VITE_API_BASE_URL:'http://127.0.0.1:'+backendPort,...(assets?{VITE_MOVIE_MENTOR_CREATIVE_ASSETS_ENABLED:'true'}:{})},stdio:'inherit'});
 const url='http://127.0.0.1:4173/studio/';
 let ready=false;for(let i=0;i<100;i++){try{if((await fetch(url)).ok){ready=true;break}}catch{}await new Promise(r=>setTimeout(r,100))}
 assert.equal(ready,true,'Vite did not start');
 browser=await chromium.launch({headless:true,executablePath:process.env.STUDIO_BROWSER_EXECUTABLE||undefined});
 const page=await browser.newPage();
 page.setDefaultTimeout(30000);
 page.on('pageerror',e=>console.log('BROWSER ERROR',e.message));
 await page.goto(url);
 assert.equal(new URL(page.url()).pathname,'/studio/');
 const locked=page.getByRole('status',{name:'Studio authority locked'});
 await locked.waitFor();assert.equal(await page.getByRole('region',{name:'Canonical Movie Mentor workspace'}).count(),0);
 await page.waitForFunction(()=>Number(document.querySelector('[aria-label="StrictMode effect count"]')?.textContent)>=2);
 await page.getByRole('button',{name:'Authenticate test session'}).click();
 await locked.waitFor();
 assert.equal(await page.getByRole('region',{name:'Canonical Movie Mentor workspace'}).count(),0);
 await page.getByRole('button',{name:'Sign out test session'}).click();
 await page.getByRole('button',{name:'Release test credential'}).click();
 await locked.waitFor();
 assert.equal(await page.getByRole('region',{name:'Canonical Movie Mentor workspace'}).count(),0);
 await page.getByRole('button',{name:'Authenticate test session'}).click();
 await page.getByRole('button',{name:'Release test credential'}).click();
 const workspace=page.getByRole('region',{name:'Canonical Movie Mentor workspace'});
 await workspace.waitFor();
 const selected=page.getByLabel('Selected film identity');
 const conversation=page.getByLabel('Canonical conversation');
 const create=()=>verifyStudioCreateFilm({
  page,base,db,ownerId:'browser-owner',onStage:stage=>console.log('EVIDENCE controlled '+stage)
 });
 const send=async text=>{await page.getByRole('textbox',{name:'Creator message',exact:true}).fill(text);await page.getByRole('button',{name:'Send to Movie Mentor'}).click();await conversation.getByText(text,{exact:false}).waitFor();await page.getByRole('button',{name:'Request editing'}).waitFor();assert.equal(await page.getByRole('textbox',{name:'Creator message',exact:true}).inputValue(),'')};
 const sessionIdentity=page.getByLabel('Creator browser session identity',{exact:true});
 const firstSession=await sessionIdentity.textContent();
 assert.match(firstSession,/^[0-9a-f-]{36}$/i);
 await page.getByRole('button',{name:'Refresh test auth callback'}).click();
 const filmA=await create();
 assert.equal(await sessionIdentity.textContent(),firstSession);
 console.log('GREEN APPLICATION_STUDIO_BROWSER_EXPLICIT_CREATE_DURABLE_JOURNAL_AND_RELEASE');
 console.log('GREEN APPLICATION_STUDIO_CREATE_DISPATCH_AFTER_SAME_SESSION_AUTH_RECOMPOSITION');
 if(assets){
  await verifyCreativeAssetsInBrowser({page,browser,base,url,projectId:filmA,token,foreignToken:foreignBrowserToken,db,
   mediaRoot:privateMedia?.root,
   setReviewSessionActive:active=>{remoteMode=active?'active':'revoked';},
   restart:async()=>{
    const idle=net.createConnection({host:'127.0.0.1',port:backendPort});
    try{
     await new Promise((resolve,reject)=>{idle.once('connect',resolve);idle.once('error',reject);});
     const exit=new Promise(resolve=>server.once('exit',(code,signal)=>resolve({code,signal})));
     const exited=Promise.race([exit,new Promise(resolve=>setTimeout(resolve,8000,'timeout').unref())]);
     assert.equal(server.kill('SIGTERM'),true);
     assert.deepEqual(await exited,{code:0,signal:null},'SIGTERM must drain with an open speculative socket');
    }finally{idle.destroy();}
    console.log('GREEN APPLICATION_CREATIVE_ASSET_SIGTERM_IDLE_SOCKET_DRAIN');
    const restarted=await launchServer(creativeEnv,backendPort);
    server=restarted.child;
    assert.match(restarted.getOutput(),/\[mount:ok\] \/production and \/private-film/);
   }});
  assert.equal(provider.providerRequests.length,0);
 }

 const planning=page.getByRole('group',{name:'Film planning'});
 await page.getByText('Film brief and guided prompts',{exact:true}).click();
 const briefInput=page.getByLabel('Tell me what you have in mind',{exact:true});
 const briefText='A winter mystery at a quiet railway station';
 const beforeBrief=await db.collection('projects').findOne({_id:filmA});
 await briefInput.fill(briefText);
 await page.getByRole('button',{name:'Save film brief',exact:true}).click();
 await page.getByText('Film brief saved.',{exact:true}).waitFor();
 assert.equal(await page.getByLabel('Saved film brief').textContent(),briefText);
 assert.deepEqual(await db.collection('projects').findOne({_id:filmA}),beforeBrief);
 assert.equal(provider.providerRequests.length,0);
 const briefVault=await authority.vault.resolve({token});
 const briefState=await db.collection('provenance_states').findOne({projectId:briefVault.vaultId});
 assert.deepEqual(briefState.state.content.projects.find(x=>x.id===filmA).brief,{mode:'ai-movie',prompt:briefText});
 for(const body of [{projectId:filmA,brief:{mode:'ai-movie',prompt:'stale'},expectedRevision:briefState.revision-1},{projectId:filmA,brief:{mode:'unsupported',prompt:'invalid'},expectedRevision:briefState.revision}]){
  assert.equal((await (await request('/studio/film-brief',{origin,authorization:'Bearer '+token},body)).json()).ok,false);
 }
 assert.deepEqual(await db.collection('provenance_states').findOne({projectId:briefVault.vaultId}),briefState);
 if(gated)await saveStudioAcceptanceCreativeWork(page,base,'The Last Lighthouse Letter');
 await page.getByRole('button',{name:'Request editing'}).click();
 await page.getByRole('button',{name:'Use saved brief in conversation'}).click();
 assert.equal(await page.getByRole('textbox',{name:'Creator message',exact:true}).inputValue(),briefText);
 assert.equal(provider.providerRequests.length,0);
 const opening=countedPath?'Film A opening scene. Mara finds an unsigned letter. '+('Lighthouse weather and rail timetables. '.repeat(32))+'End of retained background.':'Film A opening scene';
 await page.getByRole('textbox',{name:'Creator message',exact:true}).fill(opening);
 await page.getByRole('button',{name:'Send to Movie Mentor'}).click();
 await conversation.getByText('Film A opening scene',{exact:false}).waitFor();
 await page.getByRole('button',{name:'Request editing'}).waitFor();


 assert.equal(provider.providerRequests.length,5);assert.equal((await entitlements.findOne({principalId:'browser-owner'})).consumedUnits,1);
 const original=await db.collection('projects').findOne({_id:filmA});
 const firstHandoff=original.state.sessionHandoff;
 assert.equal(firstHandoff.projectId,filmA);
 assert.equal(firstHandoff.creatorTurnId,original.state.conversationMessages[0].id);
 assert.equal(firstHandoff.value.lastCreatorMessage,original.state.conversationMessages[0].text);
 assert.equal(firstHandoff.value.lastMentorResponse,original.state.conversationMessages[1].text);
 assert.equal(firstHandoff.revision,original.revision);
 if(gated){
  assertStudioAcceptanceCreativeWork(original.state);
  console.log('GREEN STUDIO_GATED_CREATIVE_WORK_SAVED_AND_READ_BACK');
  assert.deepEqual(provider.providerRequests.map(request=>request.schemaName).sort(),[
   'movie_journey_intelligence','movie_mentor_character_contribution','movie_mentor_continuity_contribution',
   'movie_mentor_story_contribution','movie_mentor_synthesis'
  ]);
  console.log('GREEN STUDIO_DURABLE_GATE_CONNECTIVITY_SEMANTIC_SPECIALISTS_SYNTHESIS');
  const reviews=readFixtureEnvelopeReviews(ledger);
  assert.deepEqual(reviews.map(r=>r.request_class).sort(),['character','connectivity','continuity','semantic','story','synthesis']);
  assert.equal(reviews.reduce((sum,r)=>sum+r.reserved,0),487680);
  for(const entry of reviews){
   assert.equal(entry.state,'complete');
   assert.equal(entry.input_bound,400000);
   assert.equal(entry.output_bound,1024);
   assert.match(entry.fixture_sha256,/^[0-9a-f]{64}$/);
   assert.match(entry.reviewed_sha256,/^[0-9a-f]{64}$/);
   assert.notEqual(entry.fixture_sha256,entry.reviewed_sha256);
  }
  console.log('EVIDENCE structured financial reservations '+JSON.stringify(reviews));
  console.log('GREEN STUDIO_EXACT_STRUCTURED_LOOPBACK_JOURNEY_RESERVED_WITHIN_DOLLAR');
  if(capturePath)await writeFile(capturePath,JSON.stringify(captured,null,2),{mode:0o600,flag:'wx'});
  if(countedPath){
   await stopChild(server);server=undefined;
   await verifyCountedApplication({page,browser,url,base,db,projectId:filmA,prior:original,
    entitlements,captured,launch:overrides=>launchServer(overrides,backendPort),stop:stopChild,
    token,foreignToken:foreignBrowserToken,outputFile:countedPath});
  }

  process.exitCode=0;
 }else{
 const handoffPanel=page.getByRole('region',{name:'Verified session handoff',exact:true});
 await handoffPanel.waitFor();
 assert.equal(await handoffPanel.getByLabel('Last creator message',{exact:true}).textContent(),firstHandoff.value.lastCreatorMessage);
 assert.equal(await handoffPanel.getByLabel('Last mentor response',{exact:true}).textContent(),firstHandoff.value.lastMentorResponse);
 const savedPicker=page.getByRole('combobox',{name:'Your saved movie projects',exact:true});
 const savedIds=()=>savedPicker.locator('option').evaluateAll(options=>options.map(o=>o.value).filter(Boolean));
 const titleInput=page.getByRole('textbox',{name:'Movie title',exact:true});
 const titleDisplay=page.getByLabel('Selected movie title',{exact:true});
 const saveTitle=async title=>{
  await titleInput.fill(title);
  await page.getByRole('button',{name:'Save movie title',exact:true}).click();
  await page.waitForFunction(t=>document.querySelector('[aria-label="Selected movie title"]')?.textContent===t,title);
  await page.waitForFunction(()=>!document.querySelector('[aria-label="Movie title"]')?.disabled);
 };
 await saveTitle('Midnight Door');
 assert.equal(await selected.textContent(),filmA);
 assert.deepEqual(await db.collection('projects').findOne({_id:filmA}),original);
 const filmB=await create();
 await page.waitForFunction(()=>document.querySelector('[aria-label="Saved film brief"]')?.textContent==='');
 const originalB=await db.collection('projects').findOne({_id:filmB});
 await saveTitle('The Last Horizon');
 assert.equal(await selected.textContent(),filmB);
 assert.deepEqual(await db.collection('projects').findOne({_id:filmB}),originalB);
 const savedTitles=()=>savedPicker.locator('option').evaluateAll(options=>Object.fromEntries(options.filter(o=>o.value).map(o=>[o.value,o.textContent])));
 assert.deepEqual(await savedTitles(),{[filmA]:'Midnight Door',[filmB]:'The Last Horizon'});
 await page.getByRole('button',{name:'Find my saved movies',exact:true}).click();
 await page.waitForFunction(()=>document.querySelector('[aria-label="Your saved movie projects"]')?.options.length===3);
 assert.deepEqual(new Set(await savedIds()),new Set([filmA,filmB]));
 assert.equal(await handoffPanel.count(),0);assert.notEqual(filmB,filmA);
 assert.equal(await conversation.getByText('Film A opening scene',{exact:false}).count(),0);
 assert.equal((await db.collection('projects').findOne({_id:filmB})).state.conversationMessages.length,0);
 await page.getByRole('textbox',{name:'Film identity',exact:true}).fill(filmA);await page.getByRole('button',{name:'Recover film'}).click();
 await conversation.getByText('Film A opening scene',{exact:false}).waitFor();
 assert.equal(await selected.textContent(),filmA);
 console.log('GREEN APPLICATION_STUDIO_BROWSER_AUTHENTICATED_TWO_FILM_CANONICAL_EXECUTION');
 // Count actual navigation requests; do not intercept or substitute HTML.
 let documents=0;
 const navigation=request=>{if(request.isNavigationRequest()&&request.frame()===page.mainFrame()&&new URL(request.url()).pathname==='/studio/')documents++};
 page.on('request',navigation);
 await page.reload();
 await locked.waitFor();assert.equal(documents,1);
 assert.equal(await page.evaluate(()=>performance.getEntriesByType('navigation')[0]?.type),'reload');
 const persisted=await authority.vault.resolve({token});
 assert.equal(persisted.ok,true);
 const persistedSelection=await authority.selection.read({token,projectId:persisted.vaultId});
 assert.equal(persistedSelection.activeProjectId,filmA);
 const persistedProject=await db.collection('projects').findOne({_id:filmA,ownerId:'browser-owner'});
 assert.deepEqual(persistedProject.state.sessionHandoff,firstHandoff);
 assert.deepEqual(persistedProject.state.conversationMessages,original.state.conversationMessages);
 assert.equal((await db.collection('projects').findOne({_id:filmB})).state.sessionHandoff,undefined);
 assert.equal(persistedProject.state.conversationMessages[0].text,'Film A opening scene');
 const reloadTrace=[],failedRequests=[];
 const failed=request=>{const u=new URL(request.url());if(u.port===String(backendPort)&&u.pathname.startsWith('/studio/'))failedRequests.push({path:u.pathname,error:request.failure()?.errorText||'unknown'});};
 page.on('requestfailed',failed);
 const observe=async response=>{
  const u=new URL(response.url());
  if(u.port!==String(backendPort)||!u.pathname.startsWith('/studio/'))return;
  try{const body=await response.json();reloadTrace.push({path:u.pathname,status:response.status(),ok:body?.ok,reason:body?.reason,projectId:body?.projectId,activeProjectId:body?.activeProjectId,revision:body?.revision,recovered:body?.recovered});}catch{reloadTrace.push({path:u.pathname,status:response.status()})}
 };
 page.on('response',observe);
 try{
  await page.getByRole('button',{name:'Authenticate test session'}).click();
  await page.getByRole('button',{name:'Release test credential'}).click();
  await conversation.getByText('Film A opening scene',{exact:false}).waitFor();
 }catch(error){
  console.log('PHYSICAL_RELOAD_RECOVERY_EVIDENCE '+JSON.stringify({url:page.url(),documents,trace:reloadTrace,failedRequests,visibleText:(await page.locator('body').innerText()).slice(0,2000),denial:await page.locator('[data-denial-reason]').count()?await page.locator('[data-denial-reason]').getAttribute('data-denial-reason'):null,persistedSelection:persistedSelection.activeProjectId,projectRevision:persistedProject.revision}));
  throw error;
 }finally{page.off('response',observe);page.off('requestfailed',failed);page.off('request',navigation)}
 assert.equal(await selected.textContent(),filmA);
 await page.waitForFunction(t=>document.querySelector('[aria-label="Saved film brief"]')?.textContent===t,briefText);
 assert.equal(await page.getByLabel('Saved film brief').textContent(),briefText);
 console.log('GREEN APPLICATION_STUDIO_GUIDED_FILM_BRIEF_DURABLE_ISOLATED_RELOAD');
 await page.waitForFunction(()=>document.querySelector('[aria-label="Selected movie title"]')?.textContent==='Midnight Door');
 assert.deepEqual(await savedTitles(),{[filmA]:'Midnight Door',[filmB]:'The Last Horizon'});
 const reloadedSession=await sessionIdentity.textContent();
 assert.match(reloadedSession,/^[0-9a-f-]{36}$/i);
 assert.notEqual(reloadedSession,firstSession);
 await handoffPanel.waitFor();
 assert.equal(await handoffPanel.getByLabel('Last creator message',{exact:true}).textContent(),firstHandoff.value.lastCreatorMessage);
 assert.equal(await handoffPanel.getByLabel('Last mentor response',{exact:true}).textContent(),firstHandoff.value.lastMentorResponse);
 assert.equal(provider.providerRequests.length,5);assert.equal((await entitlements.findOne({principalId:'browser-owner'})).consumedUnits,1);
 await send('Film A continuation');
 assert.equal(provider.providerRequests.length,10);assert.equal((await entitlements.findOne({principalId:'browser-owner'})).consumedUnits,2);
 assert.equal(await db.collection('studio_conversation_receipts').countDocuments({projectId:filmA}),2);
 assert.equal((await db.collection('projects').findOne({_id:filmB})).state.conversationMessages.length,0);
 await handoffPanel.waitFor();
 assert.equal(await handoffPanel.getByLabel('Last creator message',{exact:true}).textContent(),'Film A continuation');
 assert.equal(await sessionIdentity.textContent(),reloadedSession);
 await page.waitForFunction(()=>document.querySelector('[aria-label="Your saved movie projects"]')?.options.length===3);
 assert.deepEqual(new Set(await savedIds()),new Set([filmA,filmB]));
 await savedPicker.selectOption(filmB);
 await page.getByRole('button',{name:'Open saved movie',exact:true}).click();
 await page.waitForFunction(id=>document.querySelector('[aria-label="Selected film identity"]')?.textContent===id,filmB);
 assert.equal(await handoffPanel.count(),0);
 assert.equal(await conversation.getByText('Film A opening scene',{exact:false}).count(),0);
 await savedPicker.selectOption(filmA);
 await page.getByRole('button',{name:'Open saved movie',exact:true}).click();
 await conversation.getByText('Film A continuation',{exact:false}).waitFor();
 assert.equal(await selected.textContent(),filmA);
 assert.equal(await handoffPanel.getByLabel('Last creator message',{exact:true}).textContent(),'Film A continuation');
 assert.equal(provider.providerRequests.length,10);
 assert.equal((await entitlements.findOne({principalId:'browser-owner'})).consumedUnits,2);
 // Rotate the token without changing Clerk's getToken function identity.
 const beforeRotation=await db.collection('projects').findOne({_id:filmA});
 const priorSession=await sessionIdentity.textContent();
 await page.getByRole('button',{name:'Rotate test session',exact:true}).click();
 const discovery = page.waitForResponse(response =>
  response.url() === base + '/studio/owned-films' && response.request().method() === 'POST');
 await page.getByRole('button',{name:'Find my saved movies',exact:true}).click();
 const renewedDiscovery = await discovery;
 assert.equal(await renewedDiscovery.request().headerValue('authorization'), 'Bearer ' + renewedToken);
 assert.equal(renewedDiscovery.status(), 200);
 assert.equal((await renewedDiscovery.json()).ok, true);
 assert.equal(await sessionIdentity.textContent(), priorSession);
 await conversation.getByText('Film A continuation',{exact:false}).waitFor();
 assert.equal(await selected.textContent(),filmA);
 assert.deepEqual(await db.collection('projects').findOne({_id:filmA}),beforeRotation);
 assert.equal(provider.providerRequests.length,10);
 assert.equal((await entitlements.findOne({principalId:'browser-owner'})).consumedUnits,2);
 console.log('GREEN APPLICATION_STUDIO_BROWSER_SAME_SESSION_RENEWED_CREDENTIAL_NO_REPLAY');
 const saveDevelopment = async action => {
  const saved = page.waitForResponse(response =>
   response.url() === base + '/studio/film-development' && response.request().method() === 'POST');
  const [response] = await Promise.all([saved, action()]);
  assert.equal((await response.json()).ok, true);
  await page.getByText('Film development saved.',{exact:true}).waitFor();
 };
 const topics=page.getByRole('region',{name:'Film development',exact:true});
 const message=page.getByRole('textbox',{name:'Creator message',exact:true});
 for(const [label,expected] of [
  ['Story',/premise, theme, and stakes/],['Characters',/character goals/],['Plot',/turning points/],
  ['Scene organisation',/Suggest an order/],['Script',/screenplay draft/],['Review and next step',/creative decisions/]
 ]){
  await topics.getByRole('button',{name:label,exact:true}).click();
  assert.match(await message.inputValue(),expected);
  await message.fill('');
 }
 for(const text of ['Station platform at midnight','A locked service door']){
  await page.getByRole('textbox',{name:'New scene',exact:true}).fill(text);
  await saveDevelopment(()=>page.getByRole('button',{name:'Create scene',exact:true}).click());
 }
 await saveDevelopment(()=>page.getByRole('button',{name:'Move scene 2 up',exact:true}).click());
 const script = 'INT. STATION - NIGHT';
 await page.getByRole('textbox',{name:'Screenplay draft',exact:true}).fill(script);
 await saveDevelopment(()=>page.getByRole('button',{name:'Save script',exact:true}).click());
 for(const text of ['Keep the station closed','Set the film in summer']){
  await page.getByRole('textbox',{name:'Decision to approve',exact:true}).fill(text);
  await saveDevelopment(()=>page.getByRole('button',{name:'Approve and save',exact:true}).click());
 }
 await saveDevelopment(()=>page.getByRole('listitem').filter({hasText:'Set the film in summer'})
  .getByRole('button',{name:'Withdraw approval',exact:true}).click());
 await saveDevelopment(()=>page.getByRole('region',{name:'Film development progression',exact:true}).getByRole('combobox').selectOption('Script'));
 const developed = await db.collection('projects').findOne({_id:filmA,ownerId:'browser-owner'});
 assert.deepEqual(developed.state.scenes.map(scene=>scene.text),['A locked service door','Station platform at midnight']);
 assert.equal(developed.state.development.script,script);
 assert.equal(developed.state.development.stage,'Script');
 assert.deepEqual(developed.state.development.approvals.map(({text,withdrawn})=>[text,Boolean(withdrawn)]),
  [['Keep the station closed',false],['Set the film in summer',true]]);
 await page.getByRole('button',{name:'Sign out test session'}).click();
 await locked.waitFor();
 await page.goto(origin + '/');
 await page.goto(url);
 await page.getByRole('button',{name:'Authenticate test session'}).click();
 await page.getByRole('button',{name:'Release test credential'}).click();
 await conversation.getByText('Film A continuation',{exact:false}).waitFor();
 assert.equal(await selected.textContent(),filmA);
 assert.equal(await page.getByRole('textbox',{name:'Scene 1',exact:true}).inputValue(),'A locked service door');
 assert.equal(await page.getByRole('textbox',{name:'Scene 2',exact:true}).inputValue(),'Station platform at midnight');
 assert.equal(await page.getByRole('textbox',{name:'Screenplay draft',exact:true}).inputValue(),script);
 assert.equal(await page.getByRole('region',{name:'Film development progression',exact:true}).getByRole('combobox').inputValue(),'Script');
 await page.getByText('Set the film in summer (Withdrawn)',{exact:true}).waitFor();
 assert.deepEqual(await db.collection('projects').findOne({_id:filmA}),developed);
 console.log('GREEN APPLICATION_STUDIO_FILM_DEVELOPMENT_SAVE_LEAVE_AND_RESUME');

 const beforeRename=await db.collection('projects').findOne({_id:filmA});
 await saveTitle('Midnight Door Revised');
 assert.equal(await selected.textContent(),filmA);
 assert.deepEqual(await db.collection('projects').findOne({_id:filmA}),beforeRename);
 assert.deepEqual(await savedTitles(),{[filmA]:'Midnight Door Revised',[filmB]:'The Last Horizon'});
 assert.equal(await handoffPanel.getByLabel('Last creator message',{exact:true}).textContent(),'Film A continuation');
 assert.equal(provider.providerRequests.length,10);
 assert.equal((await entitlements.findOne({principalId:'browser-owner'})).consumedUnits,2);
 await page.getByRole('button',{name:'Sign out test session'}).click();await locked.waitFor();
 assert.equal(await titleDisplay.count(),0);
 assert.equal(await savedPicker.count(),0);
 assert.equal(await handoffPanel.count(),0);
 assert.equal(await sessionIdentity.count(),0);
 console.log('GREEN APPLICATION_STUDIO_BROWSER_DOCUMENT_RELOAD_CONTINUATION_EXACTLY_ONCE');
 const continued=await db.collection('projects').findOne({_id:filmA});
 assert.deepEqual(continued.state.conversationMessages.slice(0,2),original.state.conversationMessages);
 assert.equal(continued.state.sessionHandoff.projectId,filmA);
 assert.equal(continued.state.sessionHandoff.creatorTurnId,continued.state.conversationMessages[2].id);
 assert.equal(continued.state.sessionHandoff.value.lastCreatorMessage,'Film A continuation');
 assert.equal(continued.state.sessionHandoff.value.lastMentorResponse,continued.state.conversationMessages[3].text);
 assert.equal(continued.state.sessionHandoff.revision,beforeRotation.revision);
 assert.equal((await db.collection('projects').findOne({_id:filmB})).state.sessionHandoff,undefined);
 console.log('GREEN APPLICATION_STUDIO_MIGRATED_CONTINUITY_DURABLE_HANDOFF_AND_FILM_ISOLATION');
 console.log('GREEN APPLICATION_STUDIO_BROWSER_VERIFIED_HANDOFF_FRESH_SESSION_AND_SIGNOUT');
 console.log('GREEN APPLICATION_STUDIO_BROWSER_SAVED_FILM_DISCOVERY_SELECTION_RELOAD');
 console.log('GREEN APPLICATION_STUDIO_BROWSER_DURABLE_MOVIE_TITLES_RELOAD_RENAME_ISOLATION');
 const foreignRaw=enc({alg:'RS256',typ:'JWT',cat:'cl_B7d4PD111AAA'})+'.'+enc({sub:'foreign-browser-owner',iss:issuer,aud:audience,azp:party,sid:'foreign-session',iat:now,nbf:now-1,exp:now+900});
 const foreignToken=foreignRaw+'.'+sign('RSA-SHA256',Buffer.from(foreignRaw),privateKey).toString('base64url');
 assert.equal((await (await request('/studio/read',{origin,authorization:'Bearer '+foreignToken},{projectId:filmA})).json()).ok,false);
 assert.equal((await request('/studio/native-conversation-settle',{origin,authorization:'Bearer '+token},{projectId:filmA})).status,404);
 assert.equal(provider.providerRequests.length,10);
 console.log('GREEN APPLICATION_STUDIO_ACTUAL_SERVER_ENTRYPOINT_ORIGIN_AUTH_AND_CANONICAL_BROWSER');
 assert.equal(await readFile(resolve(root,'src/main.jsx'),'utf8'),mainBefore);
 assert.equal(await readFile(resolve(root,'index.html'),'utf8'),indexBefore);
 console.log('GREEN APPLICATION_STUDIO_ACTUAL_MAIN_STRICTMODE_CLERK_BRIDGE_CANONICAL_BROWSER');
 const durableSnapshot=async()=>{
  const collections=(await db.listCollections().toArray()).map(x=>x.name).filter(n=>!n.startsWith('system.')).sort();
  return Promise.all(collections.map(async n=>[n,await db.collection(n).find({}).sort({_id:1}).toArray()]));
 };
 const beforeDenials=await durableSnapshot();
 const readsBefore=remoteReads;
 // A fresh remote lookup may recover from a deadline, but the late positive
 // result must not override an authoritative revoked result on the next lookup.
 delayNextRemote=true;remoteMode='active';
 assert.equal((await (await request('/studio/read',{origin,authorization:'Bearer '+renewedToken},{projectId:filmA})).json()).ok,true);
 assert.equal(delayNextRemote,false);
 assert.ok(remoteReads>=readsBefore+2);
 assert.deepEqual(await durableSnapshot(),beforeDenials);
 delayNextRemote=true;remoteMode='revoked';
 const latePositiveDenied=await request('/studio/native-execution-initiate',{origin,authorization:'Bearer '+renewedToken},{projectId:filmA,creatorMessage:{id:'late-positive-denied',role:'creator',text:'must not execute'}});
 assert.equal(latePositiveDenied.status,401);
 assert.equal((await latePositiveDenied.json()).ok,false);
 assert.equal(delayNextRemote,false);
 assert.deepEqual(await durableSnapshot(),beforeDenials);
 assert.equal(provider.providerRequests.length,10);
 console.log('EVIDENCE remote deadline fresh lookup accepted and late positive revoked retry denied');
 for(const mode of ['revoked','foreign','expired','timeout','outage','rate-limit']){
  remoteMode=mode;
  const denied=await request('/studio/native-execution-initiate',{origin,authorization:'Bearer '+renewedToken},{projectId:filmA,creatorMessage:{id:'denied-turn',role:'creator',text:'must not execute'}});
  assert.equal(denied.status,401,mode);
  assert.equal((await denied.json()).ok,false);
  assert.deepEqual(await durableSnapshot(),beforeDenials);
  assert.equal(provider.providerRequests.length,10);
 }
 remoteMode='active';
 const readsAtRecovery=remoteReads;
 assert.equal((await (await request('/studio/read',{origin,authorization:'Bearer '+renewedToken},{projectId:filmA})).json()).ok,true);
 assert.equal(remoteReads-readsAtRecovery,1,'nested authentication must share one fresh request proof');
 const beforeSecondRead=remoteReads;
 assert.equal((await (await request('/studio/read',{origin,authorization:'Bearer '+renewedToken},{projectId:filmA})).json()).ok,true);
 assert.equal(remoteReads-beforeSecondRead,1,'each HTTP request must perform a fresh lookup');
 remoteMode='revoked';
 const beforeRevokedRead=remoteReads;
 assert.equal((await request('/studio/read',{origin,authorization:'Bearer '+renewedToken},{projectId:filmA})).status,401);
 assert.equal(remoteReads-beforeRevokedRead,1);
 assert.deepEqual(await durableSnapshot(),beforeDenials);
 assert.equal(provider.providerRequests.length,10);
 remoteMode='active';
 console.log('EVIDENCE request scoped remote proof one lookup per request fresh revocation and rate limit denial');
 assert.ok(remoteReads>=readsBefore+6);
 console.log('GREEN APPLICATION_STUDIO_ACTUAL_SERVER_REMOTE_REQUIRED_REVOCATION_OUTAGE_NO_MUTATION');
 await page.getByRole('button',{name:'Authenticate test session'}).click();
 await page.getByRole('button',{name:'Release test credential'}).click();
 await conversation.getByText('Film A continuation',{exact:false}).waitFor();
 await send(decisionText);
 const decisions=page.getByRole('region',{name:'Saved creator decisions',exact:true});
 await decisions.getByText(decisionText,{exact:true}).waitFor();
 await send('Continue the screenplay from my saved film.');
 const savedFilm=synthesisInputs.at(-1)?.savedFilm;
 assert.equal(savedFilm?.projectId,filmA);
 assert.equal(savedFilm.title,'Midnight Door Revised');
 assert.equal(savedFilm.brief,briefText);
 assert.deepEqual(savedFilm.scenes,developed.state.scenes);
 assert.equal(savedFilm.scriptExcerpt,script);
 assert.equal(savedFilm.stage,'Script');
 assert.deepEqual(savedFilm.approvals,developed.state.development.approvals.filter(approval=>!approval.withdrawn));
 assert.ok(savedFilm.recentConversation.some(({role,text})=>role==='creator'&&text==='Film A continuation'));
 assert.ok(synthesisInputs.at(-1).creatorConfirmedContext.some(item=>item.value==='dawn'&&item.evidence===decisionText));
 assert.equal(await db.collection('studio_conversation_receipts').countDocuments({projectId:filmA}),4);
 assert.equal((await entitlements.findOne({principalId:'browser-owner'})).consumedUnits,4);
 console.log('GREEN APPLICATION_STUDIO_RESUMED_PROVIDER_RECEIVES_VERIFIED_FILM_CONTEXT');

 // Arrange a real zero-claim abort through the durable authorities. Recover only through the browser.
 const beforeAbort=await db.collection('projects').findOne({_id:filmA});
 const abortVault=await authority.vault.resolve({token});
 const beforeSelection=await authority.selection.read({token,projectId:abortVault.vaultId});
 assert.equal(beforeSelection.activeProjectId,filmA);
 const abortGrant=await authority.provenance.issue({token,projectId:filmA,revision:beforeAbort.revision});
 const writerId='browser-aborted-writer';
 const abortWriter=await authority.gate.admit({token,projectId:filmA,grantId:abortGrant.grantId,operationId:writerId,revision:beforeAbort.revision});
 assert.equal(abortWriter.acquired,true);
 const draft={id:'browser-aborted-turn',role:'creator',text:'Preserve the alternate station ending.'};
 const requestDigest=buildRequestDigest({creatorMessage:draft.text,projectId:filmA,options:{}});
 const bound={token,projectId:filmA,selectionVaultId:abortVault.vaultId,operationId:writerId+':'+draft.id,
  creatorTurnId:draft.id,creatorMessage:draft,expectedRevision:beforeAbort.revision,fence:abortWriter.fence,requestDigest};
 assert.equal((await authority.bindCreatorTurn(bound)).ok,true);
 const principalId='browser-owner';
 const balanceBeforeAbort=await entitlements.findOne({principalId});
 const reservation=await createMovieMentorProductionInferenceSpendComposition().authority.reserveTurn({
  serverAuthority:{authenticated:true,projectAuthorized:true,principalId,projectId:filmA},projectId:filmA});
 const opened=await createMovieMentorProductionInferenceExecutionComposition().authority.openExecution({
  creatorTurnId:draft.id,principalId,projectId:filmA,reservationId:reservation.reservationId,requestDigest,
  ownerId:'browser-abort-fixture',maxProviderCalls:1,
  assertCurrentCreationAuthority:async proof=>({...proof,authorized:true,currentOwnershipVerified:true,transition:'execution-creation'})});
 assert.equal(opened.created,true);
 const released=await createMovieMentorProductionInferenceSettlementComposition().authority.releaseUnclaimed({executionId:opened.executionId});
 assert.equal(released.released,true);
 const balanceAfterAbort=await entitlements.findOne({principalId});
 for(const field of ['remainingUnits','reservedUnits','consumedUnits'])assert.equal(balanceAfterAbort[field],balanceBeforeAbort[field]);
 const providerCount=provider.providerRequests.length;
 const receiptsBefore=await db.collection('studio_conversation_receipts').find({projectId:filmA}).sort({_id:1}).toArray();
 const watchRecovery=()=>page.waitForResponse(response=>response.url()===base+'/studio/native-conversation-recover'&&response.request().method()==='POST');
 const firstRecovery=watchRecovery();
 await page.reload();
 await page.getByRole('button',{name:'Authenticate test session'}).click();
 await page.getByRole('button',{name:'Release test credential'}).click();
 const firstReply=await (await firstRecovery).json();
 assert.deepEqual(firstReply.terminalResolution,{outcome:'aborted',projectId:filmA,revision:beforeAbort.revision,
  operationId:bound.operationId,creatorTurnId:draft.id,creatorText:draft.text});
 const restoredNotice=page.getByText('The turn ended before generation. Your draft is ready to send.',{exact:true});
 await restoredNotice.waitFor();
 assert.equal(await message.inputValue(),draft.text);
 const newerDraft='My unsent draft takes priority.';
 await message.fill(newerDraft);
 const secondRecovery=watchRecovery();
 await page.getByRole('button',{name:'Recover film',exact:true}).click();
 assert.deepEqual(await (await secondRecovery).json(),firstReply);
 await page.waitForFunction(()=>!Array.from(document.querySelectorAll('button')).find(button=>button.textContent==='Recover film')?.disabled);
 assert.equal(await message.inputValue(),newerDraft);
 assert.equal(await selected.textContent(),filmA);
 assert.equal(await page.getByRole('textbox',{name:'Screenplay draft',exact:true}).inputValue(),script);
 const writerAfter=await authority.gate.admissions.findOne({projectId:filmA,ownerId:principalId,operationId:writerId});
 assert.equal(writerAfter.fence,abortWriter.fence);
 assert.equal(writerAfter.status,'retired');
 assert.equal(writerAfter.retirementReason,'durable-unclaimed-execution-abort');
 const studioAfter=await authority.gate.states.findOne({projectId:filmA,ownerId:principalId});
 for(const field of ['activeWriterFence','activeAdoptionGrant','nativeExecutionBoundWriterFence'])assert.equal(studioAfter[field],undefined);
 assert.deepEqual(await authority.selection.read({token,projectId:abortVault.vaultId}),beforeSelection);
 assert.deepEqual(await db.collection('projects').findOne({_id:filmA}),beforeAbort);
 assert.deepEqual(await entitlements.findOne({principalId}),balanceAfterAbort);
 assert.deepEqual(await db.collection('studio_conversation_receipts').find({projectId:filmA}).sort({_id:1}).toArray(),receiptsBefore);
 assert.equal(provider.providerRequests.length,providerCount);
 console.log('GREEN APPLICATION_STUDIO_BROWSER_TERMINAL_ABORT_RESTORES_DRAFT_AND_RETIRES_EXACT_WRITER');

 const openFilm=async(tab,film)=>{
  await tab.getByRole('textbox',{name:'Film identity',exact:true}).fill(film);
  await tab.getByRole('button',{name:'Recover film',exact:true}).click();
  await tab.waitForFunction(id=>document.querySelector('[aria-label="Selected film identity"]')?.textContent===id,film);
  await tab.getByRole('button',{name:'Request editing'}).waitFor();
 };
 if(assets&&process.env.STUDIO_REGENERATION_REVIEW_PHYSICAL==='true'){
  const workbench=page.getByRole('region',{name:'Creative assets'});
  const review=workbench.getByRole('region',{name:'Regeneration impact review'});
  const prep=workbench.getByRole('region',{name:'Generation preparation'});
  const generation=process.env.STUDIO_GENERATION_PREPARATION_PHYSICAL==='true';
  await workbench.getByLabel('Asset family').fill('family-a');
  await workbench.getByLabel('Asset version',{exact:true}).fill('version-a');
  await workbench.getByLabel('Timeline start ms').fill('1600');
  await workbench.getByRole('button',{name:'Add clip',exact:true}).click();
  await workbench.getByRole('button',{name:/version-a at 1600 ms/}).waitFor();
  if(generation){
   const checkpoint=async()=>({project:await db.collection('projects').findOne({_id:filmA}),
    entitlement:await entitlements.findOne({principalId}),
    reservations:await db.collection('movie_mentor_inference_spend_reservation').find({principalId}).sort({_id:1}).toArray(),
    providerCalls:provider.providerRequests.length});
   const before=await checkpoint();
   await review.getByRole('button',{name:'Review regeneration impact'}).click();
   await review.getByText('Selected source version: version-b',{exact:true}).waitFor();
   const run=()=>prep.getByRole('button',{name:'Review preparation'}).click();
   await run();
   await prep.getByRole('button',{name:'Mark findings reviewed'}).waitFor();
   const currentDecision=prep.getByLabel('Lighting saved creator decision',{exact:true});
   const option=currentDecision.getByRole('option',{name:/semantic\.climax\.time.*dawn/});
   const decisionId=await option.getAttribute('value');
   assert.ok(decisionId);
   const sceneId=before.project.state.scenes[0].id;
   await prep.getByLabel('Saved scene',{exact:true}).selectOption(sceneId);
   await prep.getByLabel('Creator intent',{exact:true}).fill('Hold the station reveal until the final shot');
   await prep.getByLabel('Generation prompt',{exact:true}).fill('Preserve the unlit station sign.');
   await prep.getByLabel('Story beat',{exact:true}).fill('Reveal why the station is closed');
   await prep.getByLabel('Character identity',{exact:true}).fill('Station keeper');
   await prep.getByLabel('Character reference family ID',{exact:true}).fill('family-a');
   await prep.getByLabel('Character reference version',{exact:true}).fill('version-a');
   await prep.getByLabel('Wardrobe',{exact:true}).fill('Keep the existing coat');
   await prep.getByLabel('Props',{exact:true}).fill('Use the existing station sign');
   await prep.getByLabel('Location',{exact:true}).fill('The saved station exterior');
   await prep.getByLabel('Scene continuity',{exact:true}).fill('Keep the station closed');
   await prep.getByLabel('Lighting',{exact:true}).fill('midnight');
   await currentDecision.selectOption(decisionId);
   await prep.getByLabel('Output kind',{exact:true}).selectOption('image');
   await prep.getByLabel('Output width in pixels',{exact:true}).fill('1280');
   await prep.getByLabel('Output height in pixels',{exact:true}).fill('720');
   await prep.getByLabel('Output duration in milliseconds',{exact:true}).fill('');
   await run();
   await prep.getByText('Conflict: Lighting',{exact:true}).waitFor();
   if(process.env.STUDIO_GENERATION_DIAGNOSIS_PHYSICAL==='true'){
    const diagnosis=workbench.getByRole('region',{name:'Failure and model review'});
    await diagnosis.getByRole('button',{name:'Review failure and model fit'}).click();
    await diagnosis.getByText('Continuity discrepancy',{exact:true}).waitFor();
    await diagnosis.getByText('Saved creator decision',{exact:true}).waitFor();
    assert.deepEqual(await checkpoint(),before);
    console.log('GREEN APPLICATION_GENERATION_DIAGNOSIS_CURRENT_CREATOR_DECISION_REUSED_WITHOUT_MUTATION');
   }
   await prep.getByLabel('Lighting',{exact:true}).fill('dawn');
   assert.equal(await prep.getByRole('button',{name:'Mark findings reviewed'}).count(),0);
   await run();
   await prep.getByText('Matched saved decisions: Lighting',{exact:true}).waitFor();
   assert.equal(await prep.getByRole('list',{name:'Preparation findings'}).count(),0,
    'Unexpected preparation findings: '+await prep.getByRole('list',{name:'Preparation findings'}).allTextContents());
   await prep.getByText('No missing or conflicting structured requirements were detected.',{exact:true}).waitFor();
   await prep.locator('p').and(prep.getByText(before.project.state.scenes[0].text,{exact:true})).waitFor();
   assert.deepEqual(await checkpoint(),before);
   if(process.env.STUDIO_GENERATION_QUOTE_PHYSICAL==='true'){
    const quote=workbench.getByRole('region',{name:'Generation quote review'});
    await quote.getByLabel('Billing region',{exact:true}).fill('synthetic-unqualified-region');
    await quote.getByLabel('Service tier',{exact:true}).fill('synthetic-standard');
    assert.equal(await quote.getByLabel('Model preference',{exact:true}).inputValue(),'balanced');
    await quote.getByRole('button',{name:'Check model and quote',exact:true}).click();
    await quote.getByText('No qualified model and current reviewed tariff match these requirements.',{exact:true}).waitFor();
    assert.equal(await quote.getByRole('button',{name:'Confirm review of this exact quote'}).count(),0);
    await quote.getByLabel('Model preference',{exact:true}).selectOption('manual');
    await quote.getByLabel('Quote provider ID',{exact:true}).fill('synthetic-unregistered');
    await quote.getByLabel('Quote exact model ID',{exact:true}).fill('synthetic-unregistered-model');
    await quote.getByRole('button',{name:'Check model and quote',exact:true}).click();
    await quote.getByText('No qualified model and current reviewed tariff match these requirements.',{exact:true}).waitFor();
    assert.equal(await prep.getByLabel('Generation prompt',{exact:true}).inputValue(),'Preserve the unlit station sign.');
    assert.deepEqual(await checkpoint(),before);
    console.log('GREEN APPLICATION_GENERATION_QUOTE_EMPTY_PRODUCTION_REGISTRIES_AND_ZERO_FINANCIAL_MUTATION');
   }
   if(process.env.STUDIO_PRODUCTION_BUDGET_PHYSICAL==='true'){
    const budget=workbench.getByRole('region',{name:'Film budget'});
    await budget.getByLabel('Budget scene',{exact:true}).selectOption(sceneId);
    await budget.getByLabel('Planned output name',{exact:true}).fill('Unquoted local film output');
    await budget.getByRole('button',{name:'Add planned output',exact:true}).click();
    await budget.getByRole('button',{name:'Review proposed budget',exact:true}).click();
    await budget.getByText('Incomplete forecast · 0 of 1 outputs have current quotes.',{exact:true}).waitFor();
    await budget.getByText('Unquoted local film output · Quote missing',{exact:true}).waitFor();
    assert.equal(await budget.getByRole('button',{name:'Approve planning budget',exact:true}).count(),0);
    assert.deepEqual(await checkpoint(),before);
    console.log('GREEN APPLICATION_PRODUCTION_BUDGET_UNPRICED_OUTPUT_HAS_NO_APPROVAL_OR_CHARGE');
   }
   const authHeaders={authorization:'Bearer '+token,'content-type':'application/json',origin};
   const planning=await (await fetch(base+'/studio/owned-films',{method:'POST',headers:authHeaders,body:'{}'})).json();
   const savedBrief=planning.films.find(item=>item.projectId===filmA).brief;
   await prep.getByRole('button',{name:'Mark findings reviewed'}).click();
   const refreshed=await (await fetch(base+'/studio/film-brief',{method:'POST',headers:authHeaders,
    body:JSON.stringify({projectId:filmA,brief:savedBrief,expectedRevision:planning.revision})})).json();
   assert.equal(refreshed.ok,true);
   await prep.getByText('Preparation expired. Review it again using the current film and source.',{exact:true}).waitFor();
   assert.equal(await prep.getByRole('button',{name:'Mark findings reviewed'}).count(),0);
   await run();
   await prep.getByText('Matched saved decisions: Lighting',{exact:true}).waitFor();
   assert.deepEqual(await checkpoint(),before);
   console.log('GREEN APPLICATION_GENERATION_PREPARATION_CANONICAL_DECISION_CONFLICT_CREATIVE_STALENESS_AND_NO_CHARGE');
  }
  const endpoint=base+'/production/'+filmA+'/analyzeRegeneration';
  let release;
  let received;
  const delayed=new Promise(resolve=>{release=resolve;});
  const serverResponded=new Promise(resolve=>{received=resolve;});
  await page.route(endpoint,async route=>{
   if(route.request().method()!=='POST')return route.continue();
   const response=await route.fetch();
   received(response.status());
   await delayed;
   await route.fulfill({response}).catch(()=>{});
  });
  try{
   await review.getByRole('button',{name:'Review regeneration impact'}).click();
   let timeout;
   try{
    assert.equal(await Promise.race([serverResponded,new Promise((_,reject)=>{
     timeout=setTimeout(()=>reject(new Error('review did not reach the previous film')),4000);
    })]),200);
   }finally{clearTimeout(timeout);}
   await openFilm(page,filmB);
   release();
   if(process.env.STUDIO_PRODUCTION_BUDGET_PHYSICAL==='true'){
    const budget=workbench.getByRole('region',{name:'Film budget'});
    await budget.getByText('No budget revision has been approved.',{exact:true}).waitFor();
    assert.equal(await budget.getByRole('option',{name:/Unquoted local film output/}).count(),0);
   }
   assert.equal(await workbench.getByRole('button',{name:/version-a at 1600 ms/}).count(),0);
   assert.equal(await review.getByText(/Selected source version:/).count(),0);
   if(generation)assert.equal(await prep.getByLabel('Generation prompt',{exact:true}).inputValue(),'');
   await openFilm(page,filmA);
   if(process.env.STUDIO_PRODUCTION_BUDGET_PHYSICAL==='true'){
    const budget=workbench.getByRole('region',{name:'Film budget'});
    await budget.getByRole('option',{name:/Unquoted local film output/}).waitFor({state:'attached'});
    console.log('GREEN APPLICATION_PRODUCTION_BUDGET_UNSAVED_OUTPUT_FOLLOWS_ONLY_ITS_FILM');
   }
   await workbench.getByRole('button',{name:/version-a at 1600 ms/}).waitFor();
   assert.equal(await review.getByText(/Selected source version:/).count(),0);
   if(generation){
    assert.equal(await prep.getByLabel('Generation prompt',{exact:true}).inputValue(),'Preserve the unlit station sign.');
    assert.equal(await prep.getByRole('button',{name:'Mark findings reviewed'}).count(),0);
    console.log('GREEN APPLICATION_GENERATION_PREPARATION_PROJECT_SWITCH_PRESERVES_ONLY_SAME_FILM_UNSAVED_DRAFT');
   }
   await review.getByRole('button',{name:'Review regeneration impact'}).click();
   await review.getByText('Selected source version: version-b',{exact:true}).waitFor();
   console.log('GREEN APPLICATION_REGENERATION_REVIEW_PROJECT_SWITCH_FENCES_LATE_RESULT_AND_RESTORES_LOCAL_DRAFT');
  }finally{release();await page.unroute(endpoint);}
 }
 await openFilm(page,filmB);
 if(!await briefInput.isVisible())await page.getByText('Film brief and guided prompts',{exact:true}).click();
 const secondBrief='A coastal radio station tracks a missing ship';
 await briefInput.fill(secondBrief);
 await page.getByRole('button',{name:'Save film brief',exact:true}).click();
 await page.getByText('Film brief saved.',{exact:true}).waitFor();
 const sceneTexts=['The storm breaks at the harbour','A message reaches the lighthouse'];
 for(const text of sceneTexts){
  await page.getByRole('textbox',{name:'New scene',exact:true}).fill(text);
  await saveDevelopment(()=>page.getByRole('button',{name:'Create scene',exact:true}).click());
 }
 await saveDevelopment(()=>page.getByRole('button',{name:'Move scene 2 up',exact:true}).click());
 const secondScript='INT. LIGHTHOUSE - NIGHT\nThe radio crackles.\n\nEXT. HARBOUR - DAWN\nThe ship returns.';
 await page.getByRole('textbox',{name:'Screenplay draft',exact:true}).fill(secondScript);
 await saveDevelopment(()=>page.getByRole('button',{name:'Save script',exact:true}).click());
 for(const text of ['Keep the radio message','Remove the empty lifeboat']){
  await page.getByRole('textbox',{name:'Decision to approve',exact:true}).fill(text);
  await saveDevelopment(()=>page.getByRole('button',{name:'Approve and save',exact:true}).click());
 }
 await saveDevelopment(()=>page.getByRole('listitem').filter({hasText:'Remove the empty lifeboat'})
  .getByRole('button',{name:'Withdraw approval',exact:true}).click());
 await saveDevelopment(()=>page.getByRole('region',{name:'Film development progression',exact:true}).getByRole('combobox').selectOption('Plot'));
 await send('Film B lighthouse continuation');
 const savedA=await db.collection('projects').findOne({_id:filmA});
 const savedB=await db.collection('projects').findOne({_id:filmB});
 assert.deepEqual(savedA,beforeAbort);
 assert.equal(savedB.state.development.script,secondScript);
 assert.equal(savedB.state.development.stage,'Plot');
 assert.deepEqual(savedB.state.scenes.map(scene=>scene.text),sceneTexts.toReversed());
 assert.deepEqual(savedB.state.development.approvals.map(item=>[item.text,!!item.withdrawn]),
  [['Keep the radio message',false],['Remove the empty lifeboat',true]]);
 await openFilm(page,filmA);
 const sessionBeforeClose=await sessionIdentity.textContent();
 const pickedBeforeClose=await authority.selection.read({token,projectId:abortVault.vaultId});
 assert.equal(pickedBeforeClose.activeProjectId,filmA);
 const creditsBeforeRestart=await entitlements.findOne({principalId});
 const callsBeforeRestart=provider.providerRequests.length;
 const receiptLedger=db.collection('studio_conversation_receipts');
 const receiptsBeforeRestart=await receiptLedger.find({ownerId:principalId}).sort({_id:1}).toArray();

 await browser.close();
 browser=await chromium.launch({headless:true,executablePath:process.env.STUDIO_BROWSER_EXECUTABLE||undefined});
 const freshPage=await browser.newPage();
 const forgedText='FORGED LOCAL HISTORY MUST NEVER APPEAR';
 const forgedBytes=JSON.stringify({projects:[{id:filmA,title:forgedText}],
  journey:{activeProjectId:filmB},conversations:[{projectId:filmA,creatorMessage:forgedText,mentorResponse:forgedText}]});
 await freshPage.addInitScript(bytes=>localStorage.setItem('iband.creator-memory',bytes),forgedBytes);
 await freshPage.goto(url);
 const freshLocked=freshPage.getByRole('status',{name:'Studio authority locked'});
 await freshLocked.waitFor();
 const readFilm=projectId=>freshPage.waitForResponse(response=>response.url()===base+'/studio/read'&&
  response.request().method()==='POST'&&response.request().postDataJSON().projectId===projectId);
 const restoreA=readFilm(filmA);
 await freshPage.getByRole('button',{name:'Authenticate fresh test session'}).click();
 await freshPage.getByRole('button',{name:'Release test credential'}).click();
 const freshView=await (await restoreA).json();
 assert.deepEqual(freshView.state,savedA.state);
 assert.equal(freshView.revision,savedA.revision);
 await freshPage.getByLabel('Selected film identity').waitFor();
 assert.equal(await freshPage.getByLabel('Selected film identity').textContent(),filmA);
 assert.notEqual(await freshPage.getByLabel('Creator browser session identity').textContent(),sessionBeforeClose);
 assert.ok(remoteSessionIds.has(freshSession));
 assert.deepEqual(await authority.selection.read({token,projectId:abortVault.vaultId}),pickedBeforeClose);
 const verifyVisibleFilm=async ({saved,title,brief})=>{
  await freshPage.waitForFunction(value=>document.querySelector('[aria-label="Saved film brief"]')?.textContent===value,brief);
  assert.equal(await freshPage.getByLabel('Selected movie title').textContent(),title);
  assert.deepEqual(await freshPage.getByLabel('Canonical conversation').locator('p').allTextContents(),
   saved.state.conversationMessages.map(message=>message.role+': '+message.text));
  assert.equal(await freshPage.getByRole('textbox',{name:'Screenplay draft',exact:true}).inputValue(),saved.state.development.script);
  for(const [index,scene] of saved.state.scenes.entries()){
   assert.equal(await freshPage.getByRole('textbox',{name:'Scene '+(index+1),exact:true}).inputValue(),scene.text);
  }
  assert.equal(await freshPage.getByRole('region',{name:'Film development progression',exact:true})
   .getByRole('combobox').inputValue(),saved.state.development.stage);
  for(const approval of saved.state.development.approvals){
   const item=freshPage.getByRole('listitem').filter({hasText:approval.text});
   await item.waitFor();
   assert.equal(await item.getByRole('button',{name:'Withdraw approval',exact:true}).count(),approval.withdrawn?0:1);
   assert.equal((await item.textContent()).includes('(Withdrawn)'),!!approval.withdrawn);
  }
  assert.equal(await freshPage.getByText(forgedText,{exact:false}).count(),0);
 };
 await verifyVisibleFilm({saved:savedA,title:'Midnight Door Revised',brief:briefText});
 await freshPage.getByRole('region',{name:'Saved creator decisions',exact:true}).getByText(decisionText,{exact:true}).waitFor();
 const restoreB=readFilm(filmB);
 await openFilm(freshPage,filmB);
 const secondaryView=await (await restoreB).json();
 assert.deepEqual(secondaryView.state,savedB.state);
 assert.equal(secondaryView.revision,savedB.revision);
 await verifyVisibleFilm({saved:savedB,title:'The Last Horizon',brief:secondBrief});
 assert.deepEqual(await db.collection('projects').findOne({_id:filmA}),savedA);
 assert.deepEqual(await db.collection('projects').findOne({_id:filmB}),savedB);
 assert.equal(await freshPage.evaluate(()=>localStorage.getItem('iband.creator-memory')),forgedBytes);
 assert.deepEqual(await entitlements.findOne({principalId}),creditsBeforeRestart);
 assert.equal(provider.providerRequests.length,callsBeforeRestart);
 assert.deepEqual(await receiptLedger.find({ownerId:principalId}).sort({_id:1}).toArray(),receiptsBeforeRestart);
 console.log('GREEN APPLICATION_STUDIO_FRESH_BROWSER_PROCESS_RESTORES_TWO_FILMS_AND_DENIES_LOCAL_HISTORY_OVERRIDE');

 await openFilm(freshPage,filmA);
 const continuation='Review the verified station story from the stopping point.';
 const settlementURL=base+'/studio/strict-conversation-settle';
 let lostAcknowledgement;
 await freshPage.route(settlementURL,async route=>{
  const response=await route.fetch({maxRedirects:0,maxRetries:0});
  lostAcknowledgement=await response.json();
  await route.abort('failed');
 },{times:1});

 await freshPage.getByRole('textbox',{name:'Creator message',exact:true}).fill(continuation);
 await freshPage.getByRole('button',{name:'Send to Movie Mentor'}).click();
 await freshPage.getByLabel('Canonical conversation').getByText(continuation,{exact:false}).waitFor();
 const afterContinuation=await db.collection('projects').findOne({_id:filmA});
 assert.equal(afterContinuation.revision,savedA.revision+1);
 assert.equal(lostAcknowledgement?.ok,true);
 assert.equal(lostAcknowledgement.committedRevision,afterContinuation.revision);
 assert.equal(lostAcknowledgement.creatorTurnId,afterContinuation.state.conversationMessages.at(-2).id);
 assert.deepEqual(afterContinuation.state.conversationMessages.slice(0,-2),savedA.state.conversationMessages);
 const [newCreator,newMentor]=afterContinuation.state.conversationMessages.slice(-2);
 assert.equal(newCreator.text,continuation);
 assert.equal(newMentor.metadata.backendMetadata.creatorTurnId,newCreator.id);
 assert.equal(newMentor.id,'mentor-'+newCreator.id);
 assert.equal(new Set(afterContinuation.state.conversationMessages.map(message=>message.id)).size,afterContinuation.state.conversationMessages.length);
 assert.ok(synthesisInputs.at(-1).savedFilm.recentConversation.some(message=>message.text==='Continue the screenplay from my saved film.'));
 assert.deepEqual(await db.collection('projects').findOne({_id:filmB}),savedB);
 assert.equal(provider.providerRequests.length,callsBeforeRestart+5);
 assert.equal((await entitlements.findOne({principalId})).consumedUnits,creditsBeforeRestart.consumedUnits+1);
 assert.equal(await receiptLedger.countDocuments({ownerId:principalId}),receiptsBeforeRestart.length+1);
 await freshPage.getByRole('button',{name:'Sign out test session'}).click();
 await freshLocked.waitFor();
 assert.equal(await freshPage.getByLabel('Selected film identity').count(),0);
 await freshPage.getByRole('button',{name:'Authenticate foreign test session'}).click();
 await freshPage.getByRole('button',{name:'Release test credential'}).click();
 await freshPage.getByRole('button',{name:'Open saved movie',exact:true}).waitFor();
 assert.equal(await freshPage.getByLabel('Selected film identity').count(),0);
 assert.equal(await freshPage.getByText(continuation,{exact:false}).count(),0);
 assert.equal((await(await request('/studio/read',{origin,authorization:'Bearer '+foreignBrowserToken},{projectId:filmA})).json()).ok,false);
 console.log('GREEN APPLICATION_STUDIO_FRESH_BROWSER_CONTINUES_EXACT_HISTORY_AND_DENIES_SIGNOUT_AND_FOREIGN_SESSION');
 console.log('GREEN APPLICATION_STUDIO_BROWSER_LOST_SETTLEMENT_HTTP_ACK_RECOVERS_EXACT_RECEIPT');

 if(assets&&process.env.STUDIO_PRODUCTION_BUDGET_PHYSICAL==='true'){
  const fixture=await seedHistoricalBudget({db,projectId:filmA,ownerId:principalId});
  const requestBudget=budgetRequest({base,origin,projectId:filmA});
  const budgetBefore=await db.collection('projects').findOne({_id:filmA,ownerId:principalId});
  const entitlementBefore=await entitlements.findOne({principalId});
  const reservationsBefore=await db.collection('movie_mentor_inference_spend_reservation').find({principalId}).sort({_id:1}).toArray();
  const callsBefore=provider.providerRequests.length;
  await assertBudgetAuthoritiesDenied(requestBudget,foreignBrowserToken,403,fixture.line);
  await assertBudgetAuthoritiesDenied(requestBudget,null,401,fixture.line);
  await freshPage.getByRole('button',{name:'Sign out test session'}).click();
  await freshLocked.waitFor();
  await freshPage.getByRole('button',{name:'Authenticate fresh test session'}).click();
  await freshPage.getByRole('button',{name:'Release test credential'}).click();
  await freshPage.waitForFunction(id=>document.querySelector('[aria-label="Selected film identity"]')?.textContent===id,filmA);
  await verifyReopenedBudget({page:freshPage,request:requestBudget,credential:freshToken,fixture});
  assert.deepEqual(await db.collection('projects').findOne({_id:filmA,ownerId:principalId}),budgetBefore);
  assert.deepEqual(await entitlements.findOne({principalId}),entitlementBefore);
  assert.deepEqual(await db.collection('movie_mentor_inference_spend_reservation').find({principalId}).sort({_id:1}).toArray(),reservationsBefore);
  assert.equal(provider.providerRequests.length,callsBefore);
  console.log('GREEN APPLICATION_PRODUCTION_BUDGET_CLERK_WITNESS_REHEARSED_WITH_SYNTHETIC_AUTH');
  if(process.env.STUDIO_SHOT_CAROUSEL_PHYSICAL==='true'){
   const captures=process.env.STUDIO_SHOT_CAROUSEL_CAPTURES;
   assert.ok(captures?.startsWith('/'));
   await verifyShotCarouselInStudio({page:freshPage,base,origin,projectId:filmA,token:freshToken,
    foreignToken:foreignBrowserToken,db,calls:()=>provider.providerRequests.length,captures});
  }
 }

 if(assets&&process.env.STUDIO_SAVED_CUTS_PHYSICAL==='true'){
  const capture=process.env.STUDIO_SAVED_CUTS_CAPTURE;
  assert.ok(!capture||capture.startsWith('/'));
  if(!await freshPage.getByLabel('Selected film identity').count()){
   await freshPage.getByRole('button',{name:'Sign out test session'}).click();
   await freshLocked.waitFor();
   await freshPage.getByRole('button',{name:'Authenticate fresh test session'}).click();
   await freshPage.getByRole('button',{name:'Release test credential'}).click();
   await freshPage.getByLabel('Selected film identity').waitFor();
  }
  const projectId=await verifyStudioCreateFilm({page:freshPage,base,db,ownerId:principalId});
  await verifySavedCutsInStudio({page:freshPage,base,origin,projectId,otherProjectId:filmB,token:freshToken,
   foreignToken:foreignBrowserToken,db,calls:()=>provider.providerRequests.length,capture});
 }



 }
}finally{
 if(browser)await browser.close();
 if(vite)await stopChild(vite);
 if(server)await stopChild(server);
 if(privateMedia)await privateMedia.discard();
 if(provider)await new Promise(r=>provider.providerServer.close(r));
 if(clerkFixture){clerkFixture.closeAllConnections();await new Promise(r=>clerkFixture.close(r));}
 await mongoose.disconnect();await Promise.allSettled([unlink(entry),unlink(jsx)]);
}
