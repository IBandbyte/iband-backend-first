import express from "express";
import {mountMovieMentorStudioServerIngress} from "./ai/studio-authority/MovieMentorStudioServerIngress.mjs";
import mongoose from "mongoose";
import {prepareMovieMentorCreativeAssetIngress} from "./ai/creative-assets/MovieMentorCreativeAssetIngress.mjs";
import { prepareMovieMentorCreatorMongoConnection } from "./ai/MovieMentorCreatorMongoStartupPreparation.js";
import { registerMovieMentorCreatorGatewayRecovery } from "./ai/MovieMentorCreatorGatewayRecovery.js";
import {createProductionHttpDrain} from "./ai/creative-assets/ProductionHttpDrain.mjs";
import { createMovieMentorCreatorStateAtomicCompositionFromMongoose } from "./ai/MovieMentorCreatorStateAtomicComposition.js";
import { assertMovieMentorCreatorGatewayAtomicMountReadiness } from "./ai/MovieMentorCreatorGatewayAtomicMountGate.js";
import cors from "cors";
import { assembleMovieMentorJourneyRecoveryProductionBoot } from "./ai/MovieMentorJourneyRecoveryProductionBootAssembly.js";
import { createMovieMentorProductionAuthenticationComposition, isMovieMentorProductionAuthenticationOwnerProof } from "./ai/MovieMentorProductionAuthenticationComposition.js";
import { createMovieMentorCreatorRequestAuthority } from "./ai/MovieMentorCreatorRequestAuthority.js";
import { createMovieMentorProductionBrowserOriginAuthority } from "./ai/MovieMentorProductionBrowserOriginAuthority.js";
import { createMovieMentorProductionInferenceSpendComposition, isMovieMentorProductionInferenceSpendOwnerProof } from "./ai/MovieMentorProductionInferenceSpendComposition.js";
import { createMovieMentorProductionInferenceExecutionComposition, isMovieMentorProductionInferenceExecutionOwnerProof } from "./ai/MovieMentorProductionInferenceExecutionComposition.js";
import { createMovieMentorProductionInferenceSettlementComposition, isMovieMentorProductionInferenceSettlementOwnerProof } from "./ai/MovieMentorProductionInferenceSettlementComposition.js";
import { createMovieMentorProjectOwnershipAuthority } from "./ai/MovieMentorProjectOwnershipRegistry.js";
import { createMovieMentorNativeProjectCreationAuthority } from "./ai/MovieMentorNativeProjectCreationAuthority.js";
import { mountMovieMentorProductionCommercialHttpIngress } from "./ai/MovieMentorProductionCommercialHttpIngress.js";
import { createMovieMentorProjectsRouter } from "./movieMentorProjects.js";
import { createMovieMentorTurnRouter } from "./movieMentorTurn.js";
import { createMovieMentorCreatorStateRecoveryProductionComposition } from "./ai/MovieMentorCreatorStateRecoveryProductionComposition.js";
import { createMovieMentorCreatorStateReadExpressRouter } from "./ai/MovieMentorCreatorStateReadExpressRouter.js";
import { readAuthoritativeTurnSource } from "./ai/MovieMentorCreatorStateStore.js";

const app=express(),browserOriginAuthority=createMovieMentorProductionBrowserOriginAuthority();
const AUTH_DOMAIN="iband.movie-mentor.production-authentication-composition";
const OWNERSHIP_DOMAIN="iband.movie-mentor.project-ownership-authority";
const SPEND_DOMAIN="iband.movie-mentor.production-inference-spend-composition";
const EXECUTION_DOMAIN="iband.movie-mentor.production-inference-execution-composition";
const SETTLEMENT_DOMAIN="iband.movie-mentor.production-inference-settlement-composition";
function authenticationCompositionProven(composition,status){return isMovieMentorProductionAuthenticationOwnerProof(composition,status)&&status===composition?.status&&status?.domain===AUTH_DOMAIN&&status?.production===true&&status?.ready===true&&status?.provider==="clerk"&&status?.ownerBoundAuthentication===true&&status?.pinnedPublicKeyVerifierRequired===true&&status?.verifier===composition?.verifier&&status?.verifyCredential===composition?.verifyCredential&&status?.expectedIssuer===composition?.expectedIssuer&&status?.expectedAudience===composition?.expectedAudience&&status?.verifierDomain===composition?.verifierDomain&&status?.verifierVersion===composition?.verifierVersion&&status?.verifierAlgorithm==="RS256"&&status?.verifierNetworkMode==="pinned-public-key"&&status?.processLocalFallback===false;}
function ownershipAuthorityProven(authority,status){return Boolean(authority&&status&&typeof authority.establishNativeOwnership==="function"&&typeof authority.authorizeProject==="function"&&status?.domain===OWNERSHIP_DOMAIN&&status?.configured===true&&status?.durable===true&&status?.authorization==="durable-owner-match"&&status?.createOnce===true&&status?.projectUnique===true&&status?.establishmentAuthorityUnique===true&&status?.physicalUniqueIndexReadiness==="required-before-durable-mint"&&status?.legacyAdoption==="certified-attestation-only"&&status?.ownershipTransfer===false&&status?.processLocalFallback===false);}
function spendCompositionProven(composition,status){return isMovieMentorProductionInferenceSpendOwnerProof(composition,status)&&status===composition?.status&&status?.domain===SPEND_DOMAIN&&status?.production===true&&status?.ready===true&&status?.durableStoreProvenanceRequired===true&&status?.storeStatus===composition?.storeStatus&&status?.reserveTurn===true&&status?.durableReservationRead===true&&status?.processLocalFallback===false;}
function executionCompositionProven(composition,status){return isMovieMentorProductionInferenceExecutionOwnerProof(composition,status)&&status===composition?.status&&status?.domain===EXECUTION_DOMAIN&&status?.production===true&&status?.ready===true&&status?.fullExecutionAuthority===true&&status?.durableStoreProvenanceRequired===true&&status?.providerEffectStoreProvenanceRequired===true&&status?.canonicalResultStoreProvenanceRequired===true&&status?.resultCandidateStoreProvenanceRequired===true&&status?.authority===composition?.authority&&status?.storeStatus===composition?.storeStatus&&status?.effectStoreStatus===composition?.effectStoreStatus&&status?.resultStoreStatus===composition?.resultStoreStatus&&status?.candidateStoreStatus===composition?.candidateStoreStatus&&status?.processLocalFallback===false;}
function settlementCompositionProven(composition,status){return isMovieMentorProductionInferenceSettlementOwnerProof(composition,status)&&status===composition?.status&&status?.domain===SETTLEMENT_DOMAIN&&status?.production===true&&status?.ready===true&&status?.settledExecutionAuthority===true&&status?.atomicFinalizedToSettledDebit===true&&status?.explicitDebitBinding===true&&status?.proofTimeFailClosed===true&&status?.durableStoreProvenanceRequired===true&&status?.authority===composition?.authority&&status?.storeStatus===composition?.storeStatus&&status?.processLocalFallback===false;}
let stripeClient=null;if(process.env.MOVIE_MENTOR_STRIPE_SECRET_KEY){try{const{default:Stripe}=await import("stripe");stripeClient=new Stripe(process.env.MOVIE_MENTOR_STRIPE_SECRET_KEY);}catch{stripeClient=null;}}
const commercialMount=await mountMovieMentorProductionCommercialHttpIngress({app,stripe:stripeClient});console.log(`[mount:${commercialMount.mounted?"provider-ok":"closed"}] ${commercialMount.stripeWebhookPath} (${commercialMount.reason})`);
app.use((req,res,next)=>{const decision=browserOriginAuthority.authorizeRequest({origin:req.get("Origin")||null,path:req.path});if(decision.allowed)return next();return res.status(403).json({success:false,code:"MOVIE_MENTOR_BROWSER_ORIGIN_NOT_AUTHORIZED",message:"This browser origin is not authorized for the requested Movie Mentor production surface."});});app.use(cors(browserOriginAuthority.createCorsOptions()));
const creativeAssets=prepareMovieMentorCreativeAssetIngress({app,connection:mongoose.connection});
app.use(express.json({limit:"2mb"}));app.use(express.urlencoded({extended:true}));if(commercialMount.mounted&&commercialMount.creatorRouter){app.use(commercialMount.creatorBasePath,commercialMount.creatorRouter);console.log(`[mount:ok] ${commercialMount.creatorBasePath} <- browser-origin + CORS + JSON + authenticated durable commercial authority`);}app.get("/",(_req,res)=>res.json({ok:true,service:"iband-backend-first"}));app.get("/health",(_req,res)=>res.json({ok:true}));
const movieMentorProjectOwnershipAuthority=createMovieMentorProjectOwnershipAuthority();
async function mountMovieMentorNativeProjectCreationIngress(){const authentication=createMovieMentorProductionAuthenticationComposition(),authenticationStatus=typeof authentication?.getStatus==="function"?authentication.getStatus():null;if(authentication?.ready!==true||!authenticationCompositionProven(authentication,authenticationStatus)||typeof authentication?.verifyCredential!=="function"){const reason=authentication?.ready===true?"production-authentication-owner-proof-not-proven":authentication?.reason||"production-authentication-not-ready";console.log(`[mount:closed] /api/movie-mentor/projects (${reason})`);return Object.freeze({mounted:false,basePath:"/api/movie-mentor",route:"/projects",reason});}const ownershipStatus=typeof movieMentorProjectOwnershipAuthority?.getStatus==="function"?movieMentorProjectOwnershipAuthority.getStatus():null;if(!ownershipAuthorityProven(movieMentorProjectOwnershipAuthority,ownershipStatus)){const reason="production-project-ownership-authority-not-proven";console.log(`[mount:closed] /api/movie-mentor/projects (${reason})`);return Object.freeze({mounted:false,basePath:"/api/movie-mentor",route:"/projects",reason});}const nativeProjectCreationAuthority=createMovieMentorNativeProjectCreationAuthority({verifyCredential:authentication.verifyCredential,expectedIssuer:authentication.expectedIssuer,expectedAudience:authentication.expectedAudience,ownershipAuthority:movieMentorProjectOwnershipAuthority});const router=createMovieMentorProjectsRouter({nativeProjectCreationAuthority});app.use("/api/movie-mentor",router);console.log("[mount:ok] /api/movie-mentor/projects <- exact authentication owner proof + canonical secure-web-crypto project identity + server-derived deterministic native creation authority + durable create-once ownership");return Object.freeze({mounted:true,basePath:"/api/movie-mentor",route:"/projects",reason:"owner-proven-authenticated-native-project-creation-ingress-mounted"});}
async function mountMovieMentorCreatorGateway(){const authentication=createMovieMentorProductionAuthenticationComposition(),authenticationStatus=typeof authentication?.getStatus==="function"?authentication.getStatus():null;if(authentication?.ready!==true||!authenticationCompositionProven(authentication,authenticationStatus)||typeof authentication?.verifyCredential!=="function"){const reason=authentication?.ready===true?"production-authentication-owner-proof-not-proven":authentication?.reason||"production-authentication-not-ready";console.log(`[mount:closed] /api/movie-mentor (${reason})`);return Object.freeze({mounted:false,basePath:"/api/movie-mentor",reason});}const ownershipStatus=typeof movieMentorProjectOwnershipAuthority?.getStatus==="function"?movieMentorProjectOwnershipAuthority.getStatus():null;if(!ownershipAuthorityProven(movieMentorProjectOwnershipAuthority,ownershipStatus)){const reason="production-project-ownership-authority-not-proven";console.log(`[mount:closed] /api/movie-mentor (${reason})`);return Object.freeze({mounted:false,basePath:"/api/movie-mentor",reason});}const spendComposition=createMovieMentorProductionInferenceSpendComposition(),spendStatus=typeof spendComposition?.getStatus==="function"?spendComposition.getStatus():null;if(spendComposition?.ready!==true||!spendCompositionProven(spendComposition,spendStatus)||typeof spendComposition?.authority?.reserveTurn!=="function"||typeof spendComposition?.authority?.readReservation!=="function"){const reason=spendComposition?.reason||"production-inference-spend-capability-not-proven";console.log(`[mount:closed] /api/movie-mentor (${reason})`);return Object.freeze({mounted:false,basePath:"/api/movie-mentor",reason});}const executionComposition=createMovieMentorProductionInferenceExecutionComposition(),executionAuthority=executionComposition?.authority,executionStatus=typeof executionComposition?.getStatus==="function"?executionComposition.getStatus():null;if(executionComposition?.ready!==true||!executionCompositionProven(executionComposition,executionStatus)||typeof executionAuthority?.findExecutionByCreatorTurn!=="function"||typeof executionAuthority?.openExecution!=="function"||typeof executionAuthority?.acquireExecution!=="function"||typeof executionAuthority?.assertFence!=="function"||typeof executionAuthority?.claimProviderCall!=="function"||typeof executionAuthority?.beginProviderDispatch!=="function"||typeof executionAuthority?.assertProviderDispatch!=="function"||typeof executionAuthority?.contributeProviderEffectEvidence!=="function"||typeof executionAuthority?.stageResultCandidate!=="function"||typeof executionAuthority?.readResultCandidate!=="function"||typeof executionAuthority?.beginExecutionClosing!=="function"||typeof executionAuthority?.reconcileExecutionClosure!=="function"||typeof executionAuthority?.assertCurrentExecutionClosure!=="function"||typeof executionAuthority?.commitCanonicalResult!=="function"||typeof executionAuthority?.readCanonicalResult!=="function"){const reason=executionComposition?.reason||"production-complete-inference-execution-capability-not-proven";console.log(`[mount:closed] /api/movie-mentor (${reason})`);return Object.freeze({mounted:false,basePath:"/api/movie-mentor",reason});}const settlementComposition=createMovieMentorProductionInferenceSettlementComposition(),settlementStatus=typeof settlementComposition?.getStatus==="function"?settlementComposition.getStatus():null;if(settlementComposition?.ready!==true||!settlementCompositionProven(settlementComposition,settlementStatus)||typeof settlementComposition?.authority?.reconcile!=="function"||typeof settlementComposition?.authority?.releaseUnclaimed!=="function"||typeof settlementComposition?.authority?.releaseUnbound!=="function"){const reason=settlementComposition?.reason||"production-inference-settlement-capability-not-proven";console.log(`[mount:closed] /api/movie-mentor (${reason})`);return Object.freeze({mounted:false,basePath:"/api/movie-mentor",reason});}const requestAuthority=createMovieMentorCreatorRequestAuthority({verifyCredential:authentication.verifyCredential,expectedIssuer:authentication.expectedIssuer,expectedAudience:authentication.expectedAudience,ownershipAuthority:movieMentorProjectOwnershipAuthority});if(mongoose.connection.readyState!==1){const reason="canonical-creator-state-mongo-connection-not-connected";console.log(`[mount:closed] /api/movie-mentor (${reason})`);return Object.freeze({mounted:false,basePath:"/api/movie-mentor",reason});}let atomicCreatorStateReadiness;try{const atomicComposition=createMovieMentorCreatorStateAtomicCompositionFromMongoose(mongoose.connection);atomicCreatorStateReadiness=atomicComposition.atomicCreatorStateReadiness;await assertMovieMentorCreatorGatewayAtomicMountReadiness({atomicCreatorStateReadiness});}catch(error){const reason=error?.code||"canonical-creator-state-atomic-readiness-not-proven";console.log(`[mount:closed] /api/movie-mentor (${reason})`);return Object.freeze({mounted:false,basePath:"/api/movie-mentor",reason});}const router=createMovieMentorTurnRouter({requestAuthority,inferenceSpendAuthority:spendComposition.authority,inferenceExecutionAuthority:executionAuthority,inferenceSettlementAuthority:settlementComposition.authority,atomicCreatorStateReadiness:atomicCreatorStateReadiness,requireAtomicCreatorStateOperation:true});app.use("/api/movie-mentor", router);console.log("[mount:ok] /api/movie-mentor <- exact authentication owner proof + authenticated creator gateway + exact durable project ownership authority + exact spend owner proof + exact execution owner proof + exact settlement owner proof + full lease/provider-effect dispatch fence + current provider reality + canonical FINALIZED result + atomic FINALIZED-to-SETTLED creator debit + unclaimed/unbound release settlement");return Object.freeze({mounted:true,basePath:"/api/movie-mentor",reason:"owner-proven-authenticated-budgeted-fully-fenced-current-reality-finalized-result-atomic-settled-debit-gateway-mounted"});}
let movieMentorReadOnlyRecoveryIngressMounted=false;
let movieMentorReadOnlyRecoveryIngressMountPromise=null;
function mountMovieMentorReadOnlyRecoveryIngress(){
  if(movieMentorReadOnlyRecoveryIngressMounted)return Promise.resolve(Object.freeze({mounted:true,reason:"read-only-ingress-already-mounted"}));
  if(movieMentorReadOnlyRecoveryIngressMountPromise)return movieMentorReadOnlyRecoveryIngressMountPromise;
  movieMentorReadOnlyRecoveryIngressMountPromise=(async()=>{
  const basePath="/api/movie-mentor";
  const routes=["/api/movie-mentor/state/recovery/:projectId","/api/movie-mentor/projects/owned"];
  const authentication=createMovieMentorProductionAuthenticationComposition();
  const authenticationStatus=typeof authentication?.getStatus==="function"?authentication.getStatus():null;
  if(authentication?.ready!==true||!authenticationCompositionProven(authentication,authenticationStatus)){
    console.log("[mount:closed] read-only creator recovery (production-authentication-owner-proof-not-proven)");
    return Object.freeze({mounted:false,reason:"production-authentication-owner-proof-not-proven"});
  }
  const ownershipStatus=typeof movieMentorProjectOwnershipAuthority?.getStatus==="function"?movieMentorProjectOwnershipAuthority.getStatus():null;
  if(!ownershipAuthorityProven(movieMentorProjectOwnershipAuthority,ownershipStatus)||mongoose.connection.readyState!==1){
    console.log("[mount:closed] read-only creator recovery (durable-ownership-or-mongo-unavailable)");
    return Object.freeze({mounted:false,reason:"durable-ownership-or-mongo-unavailable"});
  }
  try {
    // Require the canonical Mongo atomic readiness before exposing any read surface.
    const atomicComposition=createMovieMentorCreatorStateAtomicCompositionFromMongoose(mongoose.connection);
    await assertMovieMentorCreatorGatewayAtomicMountReadiness({atomicCreatorStateReadiness:atomicComposition.atomicCreatorStateReadiness});
    // Construct the proven owner-bound recovery composition before route registration.
    createMovieMentorCreatorStateRecoveryProductionComposition({
      authentication,ownershipAuthority:movieMentorProjectOwnershipAuthority,readCreatorState:readAuthoritativeTurnSource,
    });
    const router=createMovieMentorCreatorStateReadExpressRouter({
      authentication,ownershipAuthority:movieMentorProjectOwnershipAuthority,readCreatorState:readAuthoritativeTurnSource,
    });
    app.use(basePath,router);
    movieMentorReadOnlyRecoveryIngressMounted=true;
    console.log("[mount:ok] "+routes.join(" + ")+" <- signed owner-bound read-only durable recovery");
    return Object.freeze({mounted:true,basePath,routes});
  } catch(error) {
    const reason=error?.code||"read-only-recovery-readiness-unproven";
    console.log(`[mount:closed] read-only creator recovery (${reason})`);
    return Object.freeze({mounted:false,reason});
  }
  })();
  const pending=movieMentorReadOnlyRecoveryIngressMountPromise;
  void pending.then(
    ()=>{if(movieMentorReadOnlyRecoveryIngressMountPromise===pending)movieMentorReadOnlyRecoveryIngressMountPromise=null;},
    ()=>{if(movieMentorReadOnlyRecoveryIngressMountPromise===pending)movieMentorReadOnlyRecoveryIngressMountPromise=null;}
  );
  return pending;
}
await mountMovieMentorNativeProjectCreationIngress();const creatorMongoStartup=await prepareMovieMentorCreatorMongoConnection();if(!creatorMongoStartup.ready)console.log(`[mount:closed] /api/movie-mentor (${creatorMongoStartup.reason})`);const studioMount=await mountMovieMentorStudioServerIngress({app,browserOriginAuthority,mongoStartup:creatorMongoStartup});console.log(`[mount:${studioMount.mounted?"ok":"closed"}] /studio (${studioMount.reason})`);if(creativeAssets){
 try{
  await creativeAssets.start(studioMount.creativeAssetAuthority);
  console.log("[mount:ok] /production and /private-film");
 }catch{
  console.warn("[mount:closed] /production and /private-film (creative asset readiness unproven)");
 }
}
const initialCreatorGatewayMount=await mountMovieMentorCreatorGateway();await mountMovieMentorReadOnlyRecoveryIngress();const creatorGatewayRecovery=registerMovieMentorCreatorGatewayRecovery({initialMount:initialCreatorGatewayMount,prepare:prepareMovieMentorCreatorMongoConnection,mount:mountMovieMentorCreatorGateway,onResult:async result=>{console.log(`[mount:${result.mounted?"ok":"closed"}] /api/movie-mentor (recovery: ${result.reason}; attempt ${result.attempts})`);if(result.mounted===true)await mountMovieMentorReadOnlyRecoveryIngress();}});const recoveryMount=await assembleMovieMentorJourneyRecoveryProductionBoot({app});console.log(`[mount:${recoveryMount.mounted?"ok":"closed"}] ${recoveryMount.basePath} (${recoveryMount.reason})`);const PORT=process.env.PORT||3000;const onListen=()=>console.log(`iBand backend listening on ${PORT}`);
const mediaHttpDrain=creativeAssets?createProductionHttpDrain(app):null;
if(mediaHttpDrain)mediaHttpDrain.server.listen(PORT,onListen);
else app.listen(PORT,onListen);
if(creativeAssets){
 let stopping=false;
 const shutdown=async()=>{
  if(stopping)return;
  stopping=true;
  creatorGatewayRecovery.stop();
  try{
   const outcomes=await Promise.allSettled([creativeAssets.stop(),mediaHttpDrain.close()]);
   await mongoose.disconnect();
   if(outcomes.some(outcome=>outcome.status==='rejected'))throw Error('SERVICE_DRAIN_FAILED');
  }catch{
   console.error('[creative-assets] graceful shutdown failed');
   process.exitCode=1;
  }
 };
 process.once('SIGTERM',shutdown);
 process.once('SIGINT',shutdown);
}
// 5A.25: native project identity may originate in secure Web Crypto, but first durable ownership is minted only by authenticated server authority and converges by deterministic principal/project binding.
// 5A.24: production creator inference requires explicit UNKNOWN-before-network + fresh dispatch fencing. Generic spend authority can reserve/read only; creator debit requires exact FINALIZED proof -> atomic SETTLED execution + explicit durable debit lineage in one settlement transaction.
