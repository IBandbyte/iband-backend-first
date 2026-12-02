import assert from 'node:assert/strict';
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
const root=resolve('frontend'),entry=resolve(root,'studio-court-vite.config.mjs'),jsx=resolve(root,'studio-clerk-court.jsx');
let server,provider,browser,vite,backendPort,clerkFixture;
let remoteMode='active',remoteReads=0,delayNextRemote=false;
async function freePort(){const listener=net.createServer();await new Promise((r,j)=>{listener.once('error',j);listener.listen(0,'127.0.0.1',r)});const port=listener.address().port;await new Promise(r=>listener.close(r));return port;}
async function stopChild(child){if(child&&child.exitCode===null&&child.signalCode===null){const exited=new Promise(r=>child.once('exit',r));child.kill('SIGTERM');await exited;}}
async function launchServer(overrides={}){
 const port=await freePort();
 const child=spawn(process.execPath,['--import','./scripts/studio-clerk-http-fixture-preload.mjs','server.js'],{env:{PATH:process.env.PATH,HOME:process.env.HOME,NODE_ENV:'test',MONGO_URI:uri,...env,IBAND_AI_PROVIDER:'openai',IBAND_AI_MODEL:'gpt-isolated',IBAND_AI_API_KEY:'isolated-only',IBAND_AI_BASE_URL:process.env.IBAND_AI_BASE_URL,MOVIE_MENTOR_ALLOWED_BROWSER_ORIGINS:'http://127.0.0.1:4173',MOVIE_MENTOR_CANONICAL_STUDIO_ENABLED:'true',MOVIE_MENTOR_CLERK_SESSION_POLICY:'remote-required',MOVIE_MENTOR_CLERK_SECRET_KEY:'sk_test_isolated_session_court',STUDIO_COURT_CLERK_ENDPOINT:'http://127.0.0.1:'+clerkFixture.address().port,PORT:String(port),...overrides},stdio:['ignore','pipe','pipe']});
 let output='';for(const stream of [child.stdout,child.stderr])stream.on('data',x=>{output+=x.toString();process.stdout.write(x)});
 try{for(let i=0;i<200;i++){if(child.exitCode!==null||child.signalCode!==null)throw Error('server exited: '+output.slice(-1000));try{if((await fetch('http://127.0.0.1:'+port+'/health')).ok&&output.includes('iBand backend listening'))return {child,port,getOutput:()=>output};}catch{}await new Promise(r=>setTimeout(r,100));}throw Error('actual server startup unavailable: '+output.slice(-1000));}catch(e){await stopChild(child);throw e;}
}
await mongoose.connect(uri);
try{
 const db=mongoose.connection.db;
 for(const requirement of [...EXECUTION_REQUIRED,...SETTLEMENT_REQUIRED])await db.collection(requirement.collection).createIndex(requirement.key,{unique:true});
 await db.collection('movie_mentor_provider_operation_reality').createIndex({providerCallId:1},{unique:true});
 await db.collection('movie_mentor_result_candidate').createIndex({candidateReference:1},{unique:true});
 for(const key of [{resultReference:1},{candidateReference:1},{executionId:1},{principalId:1,projectId:1,creatorTurnId:1},{reservationId:1}])await db.collection('movie_mentor_canonical_result').createIndex(key,{unique:true});
 const entitlements=db.collection('movie_mentor_inference_entitlement');
 await entitlements.insertOne({domain:'iband.movie-mentor.inference-spend',schema:1,principalId:'browser-owner',status:'active',remainingUnits:4,reservedUnits:0,consumedUnits:0,entitlementRevision:1});
 clerkFixture=createServer((req,res)=>{
  remoteReads++;
  const id=req.url.split('/').at(-1);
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
 const decisionText="Let's set the climax at dawn.";
 provider=await startIsolatedProvider({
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
 const actual=await launchServer();server=actual.child;backendPort=actual.port;
 assert.match(actual.getOutput(),/\[mount:ok\] \/studio/);
 const base='http://127.0.0.1:'+backendPort;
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
 const pending=useRef([]),released=useRef(false),currentToken=useRef(${JSON.stringify(token)});
 const getToken=useMemo(()=>()=>released.current?Promise.resolve(currentToken.current):new Promise(resolve=>pending.current.push(resolve)),[generation]);
 const value=useMemo(()=>({isLoaded:true,isSignedIn:signed,sessionId:signed?"browser-session":null,userId:signed?"browser-owner":null,getToken}),[signed,getToken]);
 const [effects,setEffects]=useState(0);
 useEffect(()=>{setEffects(n=>n+1);return ()=>{}},[]);
 return <Context.Provider value={value}><div aria-label="Controlled Clerk fixture"><output aria-label="StrictMode effect count">{effects}</output><button onClick={()=>{released.current=false;setGeneration(n=>n+1);setSigned(true)}}>Authenticate test session</button><button onClick={()=>setSigned(false)}>Sign out test session</button><button onClick={()=>{released.current=true;const batch=pending.current.splice(0);for(const release of batch)release(currentToken.current);}}>Release test credential</button><button onClick={()=>{currentToken.current=${JSON.stringify(renewedToken)};}}>Rotate test session</button><output aria-label="Pending test token count">{/* count polled by test through a DOM event below */}</output></div>{children}</Context.Provider>;
}
`);
 vite=spawn(process.execPath,[resolve(root,'node_modules/vite/bin/vite.js'),'--config',entry,'--host','127.0.0.1','--port','4173','--strictPort'],{cwd:root,env:{PATH:process.env.PATH,HOME:process.env.HOME,VITE_CLERK_PUBLISHABLE_KEY:'pk_test_isolated_entrypoint',VITE_API_BASE_URL:'http://127.0.0.1:'+backendPort},stdio:'inherit'});
 const url='http://127.0.0.1:4173/studio/';
 let ready=false;for(let i=0;i<100;i++){try{if((await fetch(url)).ok){ready=true;break}}catch{}await new Promise(r=>setTimeout(r,100))}
 assert.equal(ready,true,'Vite did not start');
 browser=await chromium.launch({headless:true});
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
 const create=async()=>{
  const previous=await selected.count()?await selected.textContent():null;
  await page.getByRole('button',{name:'Create film',exact:true}).click();
  await page.waitForFunction(prior=>{
   const current=document.querySelector('[aria-label="Selected film identity"]')?.textContent;
   return Boolean(current&&current!==prior);
  },previous);
  return selected.textContent();
 };
 const send=async text=>{await page.getByRole('textbox',{name:'Creator message',exact:true}).fill(text);await page.getByRole('button',{name:'Send to Movie Mentor'}).click();await conversation.getByText(text,{exact:false}).waitFor();await page.getByRole('button',{name:'Request editing'}).waitFor();assert.equal(await page.getByRole('textbox',{name:'Creator message',exact:true}).inputValue(),'')};
 const sessionIdentity=page.getByLabel('Creator browser session identity',{exact:true});
 const firstSession=await sessionIdentity.textContent();
 assert.match(firstSession,/^[0-9a-f-]{36}$/i);
 const filmA=await create();assert.match(filmA,/^movie-project-/);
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
 await page.getByRole('button',{name:'Request editing'}).click();
 await page.getByRole('button',{name:'Use saved brief in conversation'}).click();
 assert.equal(await page.getByRole('textbox',{name:'Creator message',exact:true}).inputValue(),briefText);
 assert.equal(provider.providerRequests.length,0);
 await page.getByRole('textbox',{name:'Creator message',exact:true}).fill('Film A opening scene');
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

}finally{
 if(browser)await browser.close();
 if(vite)await stopChild(vite);
 if(server)await stopChild(server);
 if(provider)await new Promise(r=>provider.providerServer.close(r));
 if(clerkFixture){clerkFixture.closeAllConnections();await new Promise(r=>clerkFixture.close(r));}
 await mongoose.disconnect();await Promise.allSettled([unlink(entry),unlink(jsx)]);
}
