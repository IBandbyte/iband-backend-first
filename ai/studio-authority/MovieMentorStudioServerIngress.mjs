import mongoose from 'mongoose';
import {createConfiguredClerkSessionAuthority} from './MovieMentorClerkSessionAuthority.mjs';
import {createMovieMentorStudioAuthority} from './MovieMentorStudioAuthority.mjs';
import {createMovieMentorCanonicalAtomicMongoConnection} from '../MovieMentorCreatorStateCanonicalMongoConnection.js';
import {createMovieMentorProductionAuthenticationComposition,isMovieMentorProductionAuthenticationOwnerProof} from '../MovieMentorProductionAuthenticationComposition.js';
import {MOVIE_MENTOR_INFERENCE_EXECUTION_REQUIRED_UNIQUE_INDEXES as EXECUTION_REQUIRED} from '../MovieMentorInferenceExecutionPhysicalAuthority.js';
import {MOVIE_MENTOR_INFERENCE_SETTLEMENT_REQUIRED_UNIQUE_INDEXES as SETTLEMENT_REQUIRED} from '../MovieMentorInferenceSettlementPhysicalAuthority.js';

// Explicit opt-in, closed on readiness failure; no fallback router.
export async function mountMovieMentorStudioServerIngress({app,browserOriginAuthority,mongoStartup,env=process.env}={}){
 let mounted=false,reason='studio-disabled',creativeAssetAuthority=null;
 if(env.MOVIE_MENTOR_CANONICAL_STUDIO_ENABLED==='true'){
  reason='studio-readiness-unproven';
  try{
   if(mongoStartup?.ready!==true||mongoStartup.connection!==mongoose.connection||browserOriginAuthority?.ready!==true||browserOriginAuthority.configured!==true||!browserOriginAuthority.allowedOrigins.length||!browserOriginAuthority.protectedPathPrefixes.includes('/studio'))throw Error('studio-startup-unproven');
   const auth=createMovieMentorProductionAuthenticationComposition({env});
   if(!auth.ready||!isMovieMentorProductionAuthenticationOwnerProof(auth,auth.getStatus()))throw Error('studio-auth-unproven');
   const {db}=createMovieMentorCanonicalAtomicMongoConnection(mongoose.connection);
   const hello=await db.admin().command({hello:1});
   if(!hello.setName||!hello.isWritablePrimary)throw Error('studio-transaction-readiness-unproven');
   const required=[...EXECUTION_REQUIRED,...SETTLEMENT_REQUIRED,{collection:'movie_mentor_provider_operation_reality',key:{providerCallId:1}},...([{resultReference:1},{candidateReference:1},{executionId:1},{principalId:1,projectId:1,creatorTurnId:1},{reservationId:1}].map(key=>({collection:'movie_mentor_canonical_result',key})))];
   for(const {collection,key} of required){
    const indexes=await db.collection(collection).indexes();
    if(!indexes.some(i=>i.unique===true&&JSON.stringify(i.key)===JSON.stringify(key)&&!i.sparse&&!i.partialFilterExpression))throw Error('studio-index-readiness-unproven');
   }
   if(env.MOVIE_MENTOR_CLERK_SESSION_POLICY!=='remote-required')throw Error('studio-session-policy-required');
   const sessionAuthority=createConfiguredClerkSessionAuthority(env);
   const authority=await createMovieMentorStudioAuthority({connection:mongoose.connection,env,sessionAuthority});
   const composed=authority.canonicalExecution();
   app.use('/studio',async(req,res,next)=>{
    res.set('Cache-Control','no-store');
    if(!browserOriginAuthority.authorizeRequest({origin:req.get('Origin')||null,path:'/studio'}).allowed)return res.status(403).json({ok:false});
    if(mongoose.connection.readyState!==1)return res.status(503).json({ok:false});
    const match=/^Bearer ([^\s]+)$/.exec(req.get('authorization')||'');
    if(!match)return res.status(401).json({ok:false});
    return authority.withRequestAuthentication(match[1],res,async()=>{
     try{if(!await authority.authenticateOwner(match[1]))return res.status(401).json({ok:false});}catch{return res.status(503).json({ok:false});}
     return next();
    });
   },composed.router);
   mounted=true;reason='studio-canonical-owner-proven';
   creativeAssetAuthority=Object.freeze({authenticateOwner:authority.authenticateOwner,
    authorizeCreativeAssetProject:authority.authorizeCreativeAssetProject,readGenerationContext:authority.readGenerationContext,
    productionBudgetStore:authority.productionBudgetStore});
  }catch{reason='studio-readiness-unproven';}
 }
 app.use('/studio',(_req,res)=>res.status(mounted?404:503).json({ok:false}));
 return Object.freeze({mounted,reason,creativeAssetAuthority});
}
