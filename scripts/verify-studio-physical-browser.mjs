import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {writeFile,unlink,mkdir,rmdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {spawn} from 'node:child_process';
import express from 'express';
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
const root=resolve('frontend'),entry=resolve(root,'studio/index.html'),jsx=resolve(root,'studio-browser-court.jsx');
let server,provider,browser,vite;
await mongoose.connect(uri);
try{
 const db=mongoose.connection.db;
 for(const requirement of [...EXECUTION_REQUIRED,...SETTLEMENT_REQUIRED])await db.collection(requirement.collection).createIndex(requirement.key,{unique:true});
 await db.collection('movie_mentor_provider_operation_reality').createIndex({providerCallId:1},{unique:true});
 await db.collection('movie_mentor_result_candidate').createIndex({candidateReference:1},{unique:true});
 for(const key of [{resultReference:1},{candidateReference:1},{executionId:1},{principalId:1,projectId:1,creatorTurnId:1},{reservationId:1}])await db.collection('movie_mentor_canonical_result').createIndex(key,{unique:true});
 const entitlements=db.collection('movie_mentor_inference_entitlement');
 await entitlements.insertOne({domain:'iband.movie-mentor.inference-spend',schema:1,principalId:'browser-owner',status:'active',remainingUnits:3,reservedUnits:0,consumedUnits:0,entitlementRevision:1});
 provider=await startIsolatedProvider();
 const authority=await createMovieMentorStudioAuthority({env});
 const app=express();
 app.use((req,res,next)=>{res.set('Access-Control-Allow-Origin','http://127.0.0.1:4173');res.set('Access-Control-Allow-Headers','authorization,content-type');res.set('Access-Control-Allow-Methods','POST,OPTIONS');if(req.method==='OPTIONS')return res.sendStatus(204);next()});
 app.use(express.json());app.use('/studio',authority.canonicalExecution().router);
 server=app.listen(0,'127.0.0.1');await new Promise((r,j)=>{server.once('listening',r);server.once('error',j)});
 // Test-only auth driver calls the real application auth transport. No runtime globals or source rewrites.
 await mkdir(resolve(root,'studio'),{recursive:true});
 await writeFile(entry,'<!doctype html><html><body><div id="root"></div><script type="module" src="/studio-browser-court.jsx"></script></body></html>');
 await writeFile(jsx,`import React from 'react';
import {createRoot} from 'react-dom/client';
import {BrowserRouter} from 'react-router-dom';
import App from './src/App.jsx';
import {setMovieMentorCreatorAuthState,clearMovieMentorCreatorAuthState} from './src/components/studio/mentor/MovieMentorCreatorAuthenticationTransport.js';
function Driver(){return <><button onClick={()=>setMovieMentorCreatorAuthState({isLoaded:true,isSignedIn:true,getToken:async()=>${JSON.stringify(token)}})}>Authenticate test session</button><button onClick={clearMovieMentorCreatorAuthState}>Sign out test session</button><App/></>}
createRoot(document.getElementById('root')).render(<BrowserRouter><Driver/></BrowserRouter>);`);
 vite=spawn(process.execPath,[resolve(root,'node_modules/vite/bin/vite.js'),'--host','127.0.0.1','--port','4173','--strictPort'],{cwd:root,env:{...process.env,VITE_API_BASE_URL:'http://127.0.0.1:'+server.address().port},stdio:'inherit'});
 const url='http://127.0.0.1:4173/studio/';
 let ready=false;for(let i=0;i<100;i++){try{if((await fetch(url)).ok){ready=true;break}}catch{}await new Promise(r=>setTimeout(r,100))}
 assert.equal(ready,true,'Vite did not start');
 browser=await chromium.launch({headless:true});
 const page=await browser.newPage();
 page.on('pageerror',e=>console.log('BROWSER ERROR',e.message));
 await page.goto(url);
 assert.equal(new URL(page.url()).pathname,'/studio/');
 const locked=page.getByRole('status',{name:'Studio authority locked'});
 await locked.waitFor();assert.equal(await page.getByRole('region',{name:'Canonical Movie Mentor workspace'}).count(),0);
 await page.getByRole('button',{name:'Authenticate test session'}).click();
 const workspace=page.getByRole('region',{name:'Canonical Movie Mentor workspace'});
 await workspace.waitFor();
 const selected=page.getByLabel('Selected film identity');
 const conversation=page.getByLabel('Canonical conversation');
 const create=async()=>{await page.getByRole('button',{name:'Create film',exact:true}).click();await selected.waitFor();return selected.textContent()};
 const send=async text=>{await page.getByRole('button',{name:'Request editing'}).click();await page.getByLabel('Creator message').fill(text);await page.getByRole('button',{name:'Send to Movie Mentor'}).click();await conversation.getByText(text,{exact:false}).waitFor();await page.getByRole('button',{name:'Request editing'}).waitFor();await page.waitForFunction(()=>!document.querySelector('textarea')||document.querySelector('textarea').disabled)};
 const filmA=await create();assert.match(filmA,/^movie-project-/);
 await send('Film A opening scene');
 assert.equal(provider.providerRequests.length,5);assert.equal((await entitlements.findOne({principalId:'browser-owner'})).consumedUnits,1);
 const original=await db.collection('projects').findOne({_id:filmA});
 const firstHandoff=original.state.sessionHandoff;
 assert.equal(firstHandoff.projectId,filmA);
 assert.equal(firstHandoff.creatorTurnId,original.state.conversationMessages[0].id);
 assert.equal(firstHandoff.value.lastCreatorMessage,original.state.conversationMessages[0].text);
 assert.equal(firstHandoff.value.lastMentorResponse,original.state.conversationMessages[1].text);
 assert.equal(firstHandoff.revision,original.revision);
 const filmB=await create();assert.notEqual(filmB,filmA);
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
 const failed=request=>{const u=new URL(request.url());if(u.port===String(server.address().port)&&u.pathname.startsWith('/studio/'))failedRequests.push({path:u.pathname,error:request.failure()?.errorText||'unknown'});};
 page.on('requestfailed',failed);
 const observe=async response=>{
  const u=new URL(response.url());
  if(u.port!==String(server.address().port)||!u.pathname.startsWith('/studio/'))return;
  try{const body=await response.json();reloadTrace.push({path:u.pathname,status:response.status(),ok:body?.ok,reason:body?.reason,projectId:body?.projectId,activeProjectId:body?.activeProjectId,revision:body?.revision,recovered:body?.recovered});}catch{reloadTrace.push({path:u.pathname,status:response.status()})}
 };
 page.on('response',observe);
 try{
  await page.getByRole('button',{name:'Authenticate test session'}).click();
  await conversation.getByText('Film A opening scene',{exact:false}).waitFor();
 }catch(error){
  console.log('PHYSICAL_RELOAD_RECOVERY_EVIDENCE '+JSON.stringify({url:page.url(),documents,trace:reloadTrace,failedRequests,visibleText:(await page.locator('body').innerText()).slice(0,2000),denial:await page.locator('[data-denial-reason]').count()?await page.locator('[data-denial-reason]').getAttribute('data-denial-reason'):null,persistedSelection:persistedSelection.activeProjectId,projectRevision:persistedProject.revision}));
  throw error;
 }finally{page.off('response',observe);page.off('requestfailed',failed);page.off('request',navigation)}
 assert.equal(await selected.textContent(),filmA);
 assert.equal(provider.providerRequests.length,5);assert.equal((await entitlements.findOne({principalId:'browser-owner'})).consumedUnits,1);
 await send('Film A continuation');
 assert.equal(provider.providerRequests.length,10);assert.equal((await entitlements.findOne({principalId:'browser-owner'})).consumedUnits,2);
 assert.equal(await db.collection('studio_conversation_receipts').countDocuments({projectId:filmA}),2);
 assert.equal((await db.collection('projects').findOne({_id:filmB})).state.conversationMessages.length,0);
 await page.getByRole('button',{name:'Sign out test session'}).click();await locked.waitFor();
 console.log('GREEN APPLICATION_STUDIO_BROWSER_DOCUMENT_RELOAD_CONTINUATION_EXACTLY_ONCE');
 const continued=await db.collection('projects').findOne({_id:filmA});
 assert.deepEqual(continued.state.conversationMessages.slice(0,2),original.state.conversationMessages);
 assert.equal(continued.state.sessionHandoff.projectId,filmA);
 assert.equal(continued.state.sessionHandoff.creatorTurnId,continued.state.conversationMessages[2].id);
 assert.equal(continued.state.sessionHandoff.value.lastCreatorMessage,'Film A continuation');
 assert.equal(continued.state.sessionHandoff.value.lastMentorResponse,continued.state.conversationMessages[3].text);
 assert.equal(continued.state.sessionHandoff.revision,continued.revision);
 assert.equal((await db.collection('projects').findOne({_id:filmB})).state.sessionHandoff,undefined);
 console.log('GREEN APPLICATION_STUDIO_MIGRATED_CONTINUITY_DURABLE_HANDOFF_AND_FILM_ISOLATION');
}finally{
 if(browser)await browser.close();
 if(vite){vite.kill('SIGTERM');await new Promise(r=>vite.once('exit',r))}
 if(server)await new Promise(r=>server.close(r));
 if(provider)await new Promise(r=>provider.providerServer.close(r));
 await mongoose.disconnect();await Promise.allSettled([unlink(entry),unlink(jsx)]);await rmdir(resolve(root,'studio')).catch(()=>{});
}
