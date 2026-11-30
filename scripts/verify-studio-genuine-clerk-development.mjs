import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { setupClerkTestingToken } from '@clerk/testing/playwright';
import {createClerkClient} from '@clerk/backend';
import {createMovieMentorProductionAuthenticationComposition,isMovieMentorProductionAuthenticationOwnerProof} from '../ai/MovieMentorProductionAuthenticationComposition.js';
import {createConfiguredClerkSessionAuthority,bindClerkSessionVerification} from '../ai/studio-authority/MovieMentorClerkSessionAuthority.mjs';
// Explicit manual development-only court. No database or inference imports.
// Creates and revokes ONLY a new session belonging to the designated test user.
let stage='configuration';
async function verify(){
 const env=process.env;
 if(env.STUDIO_GENUINE_CLERK_TEST!=='true')throw Error('explicit-development-test-required');
 const key=env.MOVIE_MENTOR_CLERK_SECRET_KEY||'';
 if(!key.startsWith('sk_test_'))throw Error('development-secret-required');
 if(!/^user_[A-Za-z0-9]+$/.test(env.STUDIO_CLERK_TEST_USER_ID||''))throw Error('designated-test-user-required');
 const issuer=new URL(env.MOVIE_MENTOR_CLERK_ISSUER||'');
 if(issuer.protocol!=='https:'||!issuer.hostname.endsWith('.clerk.accounts.dev'))throw Error('development-issuer-required');
 const composition=createMovieMentorProductionAuthenticationComposition({env});
 if(!composition.ready||!isMovieMentorProductionAuthenticationOwnerProof(composition,composition.getStatus()))throw Error('pinned-authentication-unready');
 const sdk=createClerkClient({secretKey:key});
 const verifyCredential=bindClerkSessionVerification(composition.verifyCredential,createConfiguredClerkSessionAuthority(env));
 stage='designated-test-user';
 const user=await sdk.users.getUser(env.STUDIO_CLERK_TEST_USER_ID);
 assert.equal(user.id,env.STUDIO_CLERK_TEST_USER_ID);
 assert.equal(user.firstName,'Zorg');
 assert.equal(user.lastName,'Studio Test');
 assert.ok(user.emailAddresses.some(e=>e.emailAddress==='zorg-studio+clerk_test@example.com'));
 let session,browser,server,ticket;
 const origin='http://127.0.0.1:4173';
 assert.ok(composition.authorizedParties.includes(origin));
 const publishableKey='pk_test_'+Buffer.from(issuer.hostname+'
 try{
  stage='browser-startup';
  server=createServer((req,res)=>{res.setHeader('Content-Type','text/html; charset=utf-8');res.end('<!doctype html><html><head><meta charset="utf-8"></head><body><script async crossorigin="anonymous" data-clerk-publishable-key="'+publishableKey+'" src="'+issuer.origin+'/npm/@clerk/clerk-js@5/dist/clerk.browser.js"></script></body></html>');});
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(4173,'127.0.0.1',resolve)});
  browser=await chromium.launch({headless:true});
  const page=await browser.newPage();
  process.env.CLERK_SECRET_KEY=key;
  stage='browser-testing-token';
  await setupClerkTestingToken({page});
  await page.goto(origin);
  await page.waitForFunction(()=>!!window.Clerk,{},{timeout:30000});
  stage='browser-clerk-load';
  await page.evaluate(async()=>{await window.Clerk.load()});
  assert.equal(await page.evaluate(()=>!!window.Clerk.session),false);
  stage='browser-ticket-creation';
  ticket=await sdk.signInTokens.createSignInToken({userId:user.id,expiresInSeconds:60});
  stage='browser-ticket-redemption';
  const sessionId=await page.evaluate(async token=>{
   const result=await window.Clerk.client.signIn.create({strategy:'ticket',ticket:token});
   if(result.status!=='complete'||!result.createdSessionId)throw Error('browser-sign-in-incomplete');
   return result.createdSessionId;
  },ticket.token);
  session=await sdk.sessions.getSession(sessionId);
  assert.equal(session.userId,user.id);
  stage='browser-session-activation';
  await page.evaluate(async id=>{await window.Clerk.setActive({session:id})},sessionId);
  const issue=async()=>{
   const jwt=await page.evaluate(()=>window.Clerk.session.getToken({skipCache:true}));
   if(typeof jwt!=='string'||!jwt)throw Error('genuine-browser-token-unavailable');
   return jwt;
  };
  const input=credential=>({credential,expectedIssuer:composition.expectedIssuer,expectedAudience:composition.expectedAudience});
  stage='genuine-session-token-issuance';
  const first=await issue();
  const claims=JSON.parse(Buffer.from(first.split('.')[1],'base64url').toString('utf8'));
  stage='signed-session-origin-claim';
  assert.ok(composition.authorizedParties.includes(claims.azp));
  stage='pinned-and-remote-verification';
  const accepted=await verifyCredential(input(first));
  assert.equal(accepted.subject,env.STUDIO_CLERK_TEST_USER_ID);
  assert.equal(accepted.sessionReference,session.id);
  // Wait across the issuance second, not for any user action.
  await new Promise(r=>setTimeout(r,1200));
  stage='genuine-renewal';
  const renewed=await issue();
  assert.ok(composition.authorizedParties.includes(JSON.parse(Buffer.from(renewed.split('.')[1],'base64url').toString('utf8')).azp));
  assert.notEqual(renewed,first);
  const second=await verifyCredential(input(renewed));
  assert.equal(second.subject,accepted.subject);
  assert.equal(second.sessionReference,session.id);
  stage='remote-revocation';
  await sdk.sessions.revokeSession(session.id);
  const remote=await sdk.sessions.getSession(session.id);
  assert.equal(remote.status,'revoked');
  // Prove the same still-unexpired JWT passes offline verification but is denied remotely.
  stage='still-valid-revoked-token-denial';
  const offline=await composition.verifyCredential(input(renewed));
  assert.equal(offline.verified,true);
  await assert.rejects(()=>verifyCredential(input(renewed)),/clerk-session-denied/);

 }finally{
  try{
  if(session?.id){
   const current=await sdk.sessions.getSession(session.id);
   if(current.status==='active')await sdk.sessions.revokeSession(session.id);
   assert.notEqual((await sdk.sessions.getSession(session.id)).status,'active');
  }
  }finally{
   if(browser)await browser.close();
   if(server)await new Promise(resolve=>server.close(resolve));
  }
 }
 console.log('GREEN GENUINE_CLERK_BROWSER_ISSUANCE_RENEWAL_AND_REMOTE_REVOCATION');
}
// Do not print SDK error bodies, user identifiers, JWTs, or secret material.
try{await verify()}catch{console.error('HELD genuine Clerk development verification at stage: '+stage);process.exitCode=1}
).toString('base64');
 try{
  stage='session-creation';
  session=await sdk.sessions.createSession({userId:env.STUDIO_CLERK_TEST_USER_ID});
  assert.equal(session.userId,env.STUDIO_CLERK_TEST_USER_ID);
  const issue=async()=>{
   const result=await sdk.sessions.getToken(session.id);
   if(typeof result.jwt!=='string'||!result.jwt)throw Error('genuine-token-unavailable');
   return result.jwt;
  };
  const input=credential=>({credential,expectedIssuer:composition.expectedIssuer,expectedAudience:composition.expectedAudience});
  stage='genuine-session-token-issuance';
  const first=await issue();
  const claims=JSON.parse(Buffer.from(first.split('.')[1],'base64url').toString('utf8'));
  stage='signed-session-origin-claim';
  assert.ok(composition.authorizedParties.includes(claims.azp));
  stage='pinned-and-remote-verification';
  const accepted=await verifyCredential(input(first));
  assert.equal(accepted.subject,env.STUDIO_CLERK_TEST_USER_ID);
  assert.equal(accepted.sessionReference,session.id);
  // Wait across the issuance second, not for any user action.
  await new Promise(r=>setTimeout(r,1200));
  stage='genuine-renewal';
  const renewed=await issue();
  assert.ok(composition.authorizedParties.includes(JSON.parse(Buffer.from(renewed.split('.')[1],'base64url').toString('utf8')).azp));
  assert.notEqual(renewed,first);
  const second=await verifyCredential(input(renewed));
  assert.equal(second.subject,accepted.subject);
  assert.equal(second.sessionReference,session.id);
  stage='remote-revocation';
  await sdk.sessions.revokeSession(session.id);
  const remote=await sdk.sessions.getSession(session.id);
  assert.equal(remote.status,'revoked');
  // Prove the same still-unexpired JWT passes offline verification but is denied remotely.
  stage='still-valid-revoked-token-denial';
  const offline=await composition.verifyCredential(input(renewed));
  assert.equal(offline.verified,true);
  await assert.rejects(()=>verifyCredential(input(renewed)),/clerk-session-denied/);

 }finally{
  if(session?.id){
   const current=await sdk.sessions.getSession(session.id);
   if(current.status==='active')await sdk.sessions.revokeSession(session.id);
   assert.notEqual((await sdk.sessions.getSession(session.id)).status,'active');
  }
 }
 console.log('GREEN GENUINE_CLERK_DEVELOPMENT_ISSUANCE_RENEWAL_AND_REMOTE_REVOCATION');
}
// Do not print SDK error bodies, user identifiers, JWTs, or secret material.
try{await verify()}catch{console.error('HELD genuine Clerk development verification at stage: '+stage);process.exitCode=1}
