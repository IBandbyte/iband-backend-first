import {createClerkClient} from '@clerk/backend';
// No positive cache: every authority evaluation observes current remote session state.
export function createClerkSessionAuthority({readSession,timeoutMs=4000,retryDeadlineOnce=false,onDeadline=()=>{}}={}){
 if(typeof readSession!=='function'||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>10000||typeof retryDeadlineOnce!=='boolean'||typeof onDeadline!=='function'||(retryDeadlineOnce&&timeoutMs>5000))throw Error('clerk-session-authority-unconfigured');
 return Object.freeze({async assertActive(evidence){
  if(evidence?.verified!==true||typeof evidence.subject!=='string'||!evidence.subject||typeof evidence.sessionReference!=='string'||!evidence.sessionReference||(!Number.isFinite(Date.parse(evidence.expiresAt))||Date.parse(evidence.expiresAt)<=Date.now()))throw Error('clerk-session-denied');
  const deadline=Symbol('remote-lookup-deadline');
  let session;
  for(let attempt=0;attempt<(retryDeadlineOnce?2:1);attempt++){
   if(Date.parse(evidence.expiresAt)<=Date.now())throw Error('clerk-session-denied');
   let timer;
   try{
    session=await Promise.race([Promise.resolve().then(()=>readSession(evidence.sessionReference)),new Promise(resolve=>{timer=setTimeout(()=>resolve(deadline),timeoutMs)})]);
   }catch{throw Error('clerk-session-unavailable')}finally{clearTimeout(timer)}
   if(session!==deadline)break;
   try{onDeadline({attempt:attempt+1})}catch{}
   // A timed-out result is discarded permanently. Only a new remote read may authorize.
   if(!retryDeadlineOnce||attempt===1)throw Error('clerk-session-unavailable');
  }
  if(!session||session.id!==evidence.sessionReference||session.userId!==evidence.subject||session.status!=='active'||!Number.isFinite(session.expireAt)||session.expireAt<=Date.now()||(!Number.isFinite(Date.parse(evidence.expiresAt))||Date.parse(evidence.expiresAt)<=Date.now()))throw Error('clerk-session-denied');
  return evidence;
 }});
}
export function createConfiguredClerkSessionAuthority(env=process.env){
 const key=typeof env.MOVIE_MENTOR_CLERK_SECRET_KEY==='string'?env.MOVIE_MENTOR_CLERK_SECRET_KEY.trim():'';
 if(!/^sk_(test|live)_\S+$/.test(key))throw Error('clerk-session-authority-unconfigured');
 const client=createClerkClient({secretKey:key});
 const trace=env.NODE_ENV==='test'&&env.STUDIO_GENUINE_CLERK_AUTH_TRACE==='true'&&key.startsWith('sk_test_');
 return createClerkSessionAuthority({retryDeadlineOnce:true,onDeadline:({attempt})=>{if(trace)console.log('EVIDENCE remote Clerk deadline '+JSON.stringify({attempt}));},readSession:async id=>{
  try{
   const session=await client.sessions.getSession(id);
   if(trace)console.log('EVIDENCE remote Clerk lookup '+JSON.stringify({active:session.status==='active',idMatches:session.id===id,expiryFuture:Number.isFinite(session.expireAt)&&session.expireAt>Date.now()}));
   return session;
  }catch(error){
   if(trace)console.log('EVIDENCE remote Clerk lookup unavailable '+JSON.stringify({httpStatus:Number.isInteger(error?.status)?error.status:null}));
   throw error;
  }
 }});
}
export function bindClerkSessionVerification(verifyCredential,sessionAuthority){
 if(typeof verifyCredential!=='function'||typeof sessionAuthority?.assertActive!=='function')throw Error('clerk-session-authority-unconfigured');
 return async input=>{
  const evidence=await verifyCredential(input);
  // Require the actual signed sid, not the offline verifier's jti fallback.
  const claims=JSON.parse(Buffer.from(input.credential.split('.')[1],'base64url').toString('utf8'));
  if(typeof claims.sid!=='string'||!claims.sid||claims.sid!==evidence.sessionReference)throw Error('clerk-session-denied');
  return sessionAuthority.assertActive(evidence);
 };
}
