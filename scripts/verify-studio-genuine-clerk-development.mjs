import assert from 'node:assert/strict';
import {createClerkClient} from '@clerk/backend';
import {createMovieMentorProductionAuthenticationComposition,isMovieMentorProductionAuthenticationOwnerProof} from '../ai/MovieMentorProductionAuthenticationComposition.js';
import {createConfiguredClerkSessionAuthority,bindClerkSessionVerification} from '../ai/studio-authority/MovieMentorClerkSessionAuthority.mjs';
// Explicit manual development-only court. No database or inference imports.
// Creates and revokes ONLY a new session belonging to the designated test user.
async function verify(){
 const env=process.env;
 if(env.STUDIO_GENUINE_CLERK_TEST!=='true')throw Error('explicit-development-test-required');
 const key=env.MOVIE_MENTOR_CLERK_SECRET_KEY||'';
 if(!key.startsWith('sk_test_'))throw Error('development-secret-required');
 if(!/^user_[A-Za-z0-9]+$/.test(env.STUDIO_CLERK_TEST_USER_ID||''))throw Error('designated-test-user-required');
 if(!env.STUDIO_CLERK_TEST_JWT_TEMPLATE)throw Error('test-jwt-template-required');
 const issuer=new URL(env.MOVIE_MENTOR_CLERK_ISSUER||'');
 if(issuer.protocol!=='https:'||!issuer.hostname.endsWith('.clerk.accounts.dev'))throw Error('development-issuer-required');
 const composition=createMovieMentorProductionAuthenticationComposition({env});
 if(!composition.ready||!isMovieMentorProductionAuthenticationOwnerProof(composition,composition.getStatus()))throw Error('pinned-authentication-unready');
 const sdk=createClerkClient({secretKey:key});
 const verifyCredential=bindClerkSessionVerification(composition.verifyCredential,createConfiguredClerkSessionAuthority(env));
 let session;
 try{
  session=await sdk.sessions.createSession({userId:env.STUDIO_CLERK_TEST_USER_ID});
  assert.equal(session.userId,env.STUDIO_CLERK_TEST_USER_ID);
  const issue=async()=>{
   const result=await sdk.sessions.getToken(session.id,env.STUDIO_CLERK_TEST_JWT_TEMPLATE);
   if(typeof result.jwt!=='string'||!result.jwt)throw Error('genuine-token-unavailable');
   return result.jwt;
  };
  const input=credential=>({credential,expectedIssuer:composition.expectedIssuer,expectedAudience:composition.expectedAudience});
  const first=await issue();
  const accepted=await verifyCredential(input(first));
  assert.equal(accepted.subject,env.STUDIO_CLERK_TEST_USER_ID);
  assert.equal(accepted.sessionReference,session.id);
  // Wait across the issuance second, not for any user action.
  await new Promise(r=>setTimeout(r,1200));
  const renewed=await issue();
  assert.notEqual(renewed,first);
  const second=await verifyCredential(input(renewed));
  assert.equal(second.subject,accepted.subject);
  assert.equal(second.sessionReference,session.id);
  await sdk.sessions.revokeSession(session.id);
  const remote=await sdk.sessions.getSession(session.id);
  assert.equal(remote.status,'revoked');
  // Prove the same still-unexpired JWT passes offline verification but is denied remotely.
  const offline=await composition.verifyCredential(input(renewed));
  assert.equal(offline.verified,true);
  await assert.rejects(()=>verifyCredential(input(renewed)),/clerk-session-denied/);
  console.log('GREEN GENUINE_CLERK_DEVELOPMENT_ISSUANCE_RENEWAL_AND_REMOTE_REVOCATION');
 }finally{
  if(session?.id){
   const current=await sdk.sessions.getSession(session.id);
   if(current.status==='active')await sdk.sessions.revokeSession(session.id);
  }
 }
}
// Do not print SDK error bodies, user identifiers, JWTs, or secret material.
try{await verify()}catch{console.error('HELD genuine Clerk development verification failed or configuration unavailable');process.exitCode=1}
