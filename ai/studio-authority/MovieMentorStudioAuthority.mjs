import {createStudioFilmDevelopment, readPublishedStudioFilm, verifyStudioPublication} from './StudioFilmDevelopment.mjs';
import {readAuthoritativeTurnSource} from '../MovieMentorCreatorStateStore.js';
import {buildCurrentCreatorTruthView} from '../MovieMentorCreatorTruthViewControl.js';
import mongoose from 'mongoose';
import {AsyncLocalStorage} from 'node:async_hooks';
import {bindClerkSessionVerification} from './MovieMentorClerkSessionAuthority.mjs';
import express from 'express';
import {createHash,randomUUID} from 'node:crypto';
import {createMovieMentorTurnRouter} from '../../movieMentorTurn.js';
import {createMovieMentorCreatorRequestAuthority} from '../MovieMentorCreatorRequestAuthority.js';
import {createMovieMentorProductionInferenceSpendComposition,isMovieMentorProductionInferenceSpendOwnerProof} from '../MovieMentorProductionInferenceSpendComposition.js';
import {createStudioCanonicalPublication} from './MovieMentorStudioCanonicalPublication.mjs';
import {createMovieMentorProductionInferenceExecutionComposition,isMovieMentorProductionInferenceExecutionOwnerProof} from '../MovieMentorProductionInferenceExecutionComposition.js';
import {createMovieMentorProductionInferenceSettlementComposition,isMovieMentorProductionInferenceSettlementOwnerProof} from '../MovieMentorProductionInferenceSettlementComposition.js';
import {createMovieMentorNativeProjectCreationAuthority} from '../MovieMentorNativeProjectCreationAuthority.js';
import {createMovieMentorCreatorStateAtomicComposition} from '../MovieMentorCreatorStateAtomicComposition.js';
import {CREATOR_STATE_COLLECTION,CREATOR_STATE_OPERATION_COLLECTION} from '../MovieMentorCreatorStateAtomicReadiness.js';
import {deriveMovieMentorPrincipal} from '../MovieMentorDeterministicPrincipalAdapter.js';
import {createMovieMentorProductionAuthenticationComposition,isMovieMentorProductionAuthenticationOwnerProof} from '../MovieMentorProductionAuthenticationComposition.js';
import {createMovieMentorCanonicalAtomicMongoConnection} from '../MovieMentorCreatorStateCanonicalMongoConnection.js';
import {createMovieMentorProjectOwnershipAuthority} from '../MovieMentorProjectOwnershipRegistry.js';
import {createProvenanceAuthority} from './isolated-server-publication-provenance.mjs';
import {createWritableAdmissionGate} from './isolated-writable-admission-gate.mjs';
import {createServerProjectSelectionAuthority} from './isolated-server-original-red-project-selection.mjs';
import {createStudioOwnerVaultAuthority} from './isolated-studio-owner-vault-authority.mjs';
import {createNativeFilmRegistration} from './isolated-native-film-registration.mjs';
import {createStudioVaultExpressRouter} from './isolated-studio-vault-express-router.mjs';
import {createProductionBudgetProjectStore} from '../creative-assets/ProductionBudgetProjectStore.mjs';

const publishableMentorStatuses=new Set(['mentor-response-ready','clarification-required','continuity-clarification-required']);
export function studioMentorPublicationResponse(value,{projectId,creatorTurnId,requestDigest}){
 if(value?.success!==true||!publishableMentorStatuses.has(value.status)||typeof value.text!=='string'||!value.text.trim())return value;
 return {
  ...value,ok:true,projectId,creatorTurnId,requestDigest,
  mentorMessage:{id:'mentor-'+creatorTurnId,role:'mentor',text:value.text,metadata:{backendMetadata:{creatorTurnId}}},
 };
}

// Explicit initialization only. No production mount or connection side effect.
export async function createMovieMentorStudioAuthority({connection=mongoose.connection,env=process.env,sessionAuthority=null}={}){
 const auth=createMovieMentorProductionAuthenticationComposition({env});
 if(!auth.ready||!isMovieMentorProductionAuthenticationOwnerProof(auth,auth.getStatus()))throw Error('studio-authentication-unavailable');
 const remoteVerify=sessionAuthority?bindClerkSessionVerification(auth.verifyCredential,sessionAuthority):auth.verifyCredential;
 // A single HTTP request shares its authenticated principal evidence, never another
 // request's result. Internal service calls outside ingress still verify independently.
 const requestScope=new AsyncLocalStorage();
 const withRequestAuthentication=(token,res,next)=>{
  const scope={token,active:true,proof:null};
  const close=()=>{scope.active=false;scope.token=null;scope.proof=null;};
  res.once('finish',close);res.once('close',close);
  return requestScope.run(scope,next);
 };
 async function verifyCredential(input){
  const scope=requestScope.getStore();
  if(!scope)return remoteVerify(input);
  if(!scope.active||input.credential!==scope.token||input.expectedIssuer!==auth.expectedIssuer||input.expectedAudience!==auth.expectedAudience)throw Error('studio-request-authentication-denied');
  if(!scope.proof)scope.proof=Promise.resolve().then(()=>remoteVerify(input));
  const evidence=await scope.proof;
  if(!scope.active||evidence?.verified!==true||!Number.isFinite(Date.parse(evidence.expiresAt))||Date.parse(evidence.expiresAt)<=Date.now())throw Error('studio-request-authentication-denied');
  return evidence;
 }
 if(connection!==mongoose.connection)throw Error('studio-ownership-connection-mismatch');
 const {db,client}=createMovieMentorCanonicalAtomicMongoConnection(connection);
 const ownershipAuthority=createMovieMentorProjectOwnershipAuthority();
 if(ownershipAuthority.getStatus().configured!==true)throw Error('studio-ownership-unconfigured');
 async function authenticateOwner(token){
  if(typeof token!=='string'||!token||/\s/.test(token))return null;
  try{
   const principal=await deriveMovieMentorPrincipal({request:{headers:{authorization:'Bearer '+token}},verifyCredential,expectedIssuer:auth.expectedIssuer,expectedAudience:auth.expectedAudience});
   return principal.authenticated===true?principal.principalId:null;
  }catch{return null}
 }
 const provenance=createProvenanceAuthority({db,client,authenticateOwner});
 const gate=createWritableAdmissionGate({db,client,authenticateOwner});
 const registrationIntents=db.collection('studio_registration_intents'),registrationCompletions=db.collection('studio_registration_completions');
 await registrationIntents.createIndex({ownerId:1},{unique:true});
 await registrationCompletions.createIndex({ownerId:1,projectId:1},{unique:true});
 const selection=createServerProjectSelectionAuthority({gate,db,client,registrationIntents});
 const bindings=db.collection('studio_owner_vault_bindings'),projects=db.collection('projects');
 const vault=createStudioOwnerVaultAuthority({bindings,states:provenance.states,ledger:provenance.ledger,client,authenticateOwner,readSelection:selection.read});
 await vault.initialize();
 await gate.grants.createIndex({grantId:1},{unique:true});
 await gate.admissions.createIndex({projectId:1,operationId:1},{unique:true});
 await selection.receipts.createIndex({projectId:1,operationId:1},{unique:true});
 const canonicalCreatorStates=db.collection(CREATOR_STATE_COLLECTION);
 await canonicalCreatorStates.createIndex({projectId:1},{unique:true,partialFilterExpression:{projectId:{$type:'string'}}});
 await db.collection(CREATOR_STATE_OPERATION_COLLECTION).createIndex({projectId:1,principalId:1,operationId:1},{unique:true});
 const ownerships=db.collection('movie_mentor_project_ownership');
 await ownerships.createIndex({projectId:1},{unique:true});
 await ownerships.createIndex({establishmentAuthorityId:1},{unique:true});
 const atomicAccept=await createMovieMentorCreatorStateAtomicComposition({client,db}).atomicCreatorStateReadiness();
 const nativeCreation=createMovieMentorNativeProjectCreationAuthority({verifyCredential,expectedIssuer:auth.expectedIssuer,expectedAudience:auth.expectedAudience,ownershipAuthority});
 const registration=createNativeFilmRegistration({client,states:provenance.states,ledger:provenance.ledger,bindings,projects,ownershipAuthority,authenticateOwner,canonicalEnabled:()=>true,canonicalCreatorStates});
 // Internal application service only; do not expose until strict execution transport is integrated.
 async function establishAndRegister({token,projectId,identity}={}){
  if(!(await vault.resolve({token})).ok)return {ok:false};
  try{await nativeCreation.establishFromRequest({request:{headers:{authorization:'Bearer '+token}},projectId,identity});}
  catch{return {ok:false}}
  return registration.register({token,projectId});
 }
 const publication=await createStudioCanonicalPublication({client,db,gate,projects,ownershipAuthority});
 function canonicalExecution(){
  const execution=createMovieMentorProductionInferenceExecutionComposition(),accounting=createMovieMentorProductionInferenceSettlementComposition();
  if(!execution.ready||!accounting.ready||!isMovieMentorProductionInferenceExecutionOwnerProof(execution,execution.getStatus())||execution.getStatus().fullExecutionAuthority!==true||!isMovieMentorProductionInferenceSettlementOwnerProof(accounting,accounting.getStatus()))throw Error('canonical-execution-unavailable');
  const spend=createMovieMentorProductionInferenceSpendComposition();
  if(!spend.ready||!isMovieMentorProductionInferenceSpendOwnerProof(spend,spend.getStatus()))throw Error('canonical-spend-unavailable');
  const requestAuthority=createMovieMentorCreatorRequestAuthority({verifyCredential,expectedIssuer:auth.expectedIssuer,expectedAudience:auth.expectedAudience,ownershipAuthority});
  const strict=publication.strictAuthority({execution:execution.authority,accounting:accounting.authority});
  const router=express.Router();
  // No public generic turn route: only the authenticated, durably bound input reaches it.
  const turns=createMovieMentorTurnRouter({
   requestAuthority,
   inferenceSpendAuthority:spend.authority,
   inferenceExecutionAuthority:execution.authority,
   inferenceSettlementAuthority:accounting.authority,
   atomicCreatorStateReadiness:async()=>atomicAccept,
   requireAtomicCreatorStateOperation:true,
   readSavedFilmContext: req => req.res.locals.savedStudioFilm
  });
  router.post('/native-execution-initiate',async(req,res,next)=>{
   try{
    const token=req.get('authorization')?.replace(/^Bearer /,'');
    const body=req.body||{};
    const bound=await publication.bind({...body,token});
    if(!bound.ok)return res.status(403).json({ok:false});
    res.locals.savedStudioFilm=bound.savedFilm;
    req.body={projectId:bound.projectId,creatorTurnId:bound.creatorTurnId,message:body.creatorMessage.text,options:{}};
    const reply=res.json.bind(res);
    res.json=value=>reply(studioMentorPublicationResponse(value,bound));
    req.url='/turn';
    return turns(req,res,next);
   }catch(error){return next(error)}
  });
  router.post('/strict-conversation-settle',async(req,res,next)=>{try{return res.json(await strict.settle({...req.body,token:req.get('authorization')?.replace(/^Bearer /,'')}))}catch(error){return next(error)}});
  router.post('/native-conversation-receipt',async(req,res,next)=>{try{return res.json(await strict.readReceipt({...req.body,token:req.get('authorization')?.replace(/^Bearer /,'')}))}catch(error){return next(error)}});
  router.post('/native-conversation-recover',async(req,res,next)=>{try{return res.json(await strict.recover({...req.body,token:req.get('authorization')?.replace(/^Bearer /,'')}))}catch(error){return next(error)}});
  router.use(createStudioVaultExpressRouter({authority:vault,authenticateOwner}));
  const post=(path,fn)=>router.post(path,async(req,res,next)=>{try{const token=req.get('authorization')?.replace(/^Bearer /,'');if(!await authenticateOwner(token))return res.status(401).json({ok:false});return res.json(await fn({...req.body,token}));}catch(error){return next(error)}});
  post('/native-registration-intent',async({token,projectId})=>{
   const ownerId=await authenticateOwner(token);
   if(!(await vault.resolve({token})).ok)return {ok:false};
   if(projectId!==undefined){
    if(typeof projectId!=='string'||!/^movie-project-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(projectId))return {ok:false};
    try{await registrationIntents.updateOne({ownerId},{$setOnInsert:{ownerId,projectId,createdAt:new Date()}},{upsert:true});}catch(e){if(e.code!==11000)throw e}
   }
   const intent=await registrationIntents.findOne({ownerId});
   return {ok:true,enabled:true,...(intent?{projectId:intent.projectId}:{})};
  });
  post('/native-registration-complete',async({token,projectId})=>{
   const ownerId=await authenticateOwner(token),binding=await bindings.findOne({ownerId,revoked:false});
   if(!binding||typeof projectId!=='string')return {ok:false};
   const selected=await selection.read({token,projectId:binding.vaultId});
   const proof=await ownershipAuthority.authorizeProject({principal:{authenticated:true,principalId:ownerId},projectId});
   if(!selected.ok||selected.activeProjectId!==projectId||proof?.authorized!==true||!await projects.findOne({_id:projectId,ownerId})||!await canonicalCreatorStates.findOne({projectId}))return {ok:false};
   const session=client.startSession();
   try{return await session.withTransaction(async()=>{
    const pending=await registrationIntents.findOne({ownerId},{session});
    if(pending&&pending.projectId!==projectId)return {ok:false};
    const v=await gate.states.findOne({projectId:binding.vaultId,ownerId,revoked:false},{session});
    if(v?.state?.content?.activeProjectId!==projectId)return {ok:false};
    const fence=await gate.states.updateOne({_id:v._id,revision:v.revision,revoked:false},{$inc:{registrationCompletionFence:1}},{session});
    if(fence.modifiedCount!==1)throw Error('registration-completion-fence-conflict');
    if(!pending)return await registrationCompletions.findOne({ownerId,projectId},{session})?{ok:true,replayed:true}:{ok:false};
    await registrationCompletions.insertOne({ownerId,projectId,completedAt:new Date()},{session});
    const cleared=await registrationIntents.deleteOne({_id:pending._id},{session});
    if(cleared.deletedCount!==1)throw Error('registration-completion-conflict');
    return {ok:true,replayed:false};
   },{readConcern:{level:'snapshot'},writeConcern:{w:'majority'}})}finally{await session.endSession()}
  });
  post('/native-project-establish',async({token,projectId,identity})=>{
   const ownerId=await authenticateOwner(token);
   if(!(await vault.resolve({token})).ok||!await registrationIntents.findOne({ownerId,projectId}))return {ok:false};
   try{const result=await nativeCreation.establishFromRequest({request:{headers:{authorization:'Bearer '+token}},projectId,identity});return {success:true,...result}}catch{return {ok:false}}
  });
  const validFilmBrief=x=>x&&x.mode==='ai-movie'&&typeof x.prompt==='string'&&x.prompt.length<=12000&&!x.prompt.includes(String.fromCharCode(0));
  // Discovery derives the vault from authenticated ownership, never a browser-supplied ID.
  post('/owned-films',async({token})=>{
   const ownerId=await authenticateOwner(token);
   if(!ownerId)return {ok:false};
   const proof=await vault.resolve({token});
   if(!proof.ok)return {ok:false};
   const v=await gate.states.findOne({projectId:proof.vaultId,ownerId,revoked:false});
   if(!v||!Array.isArray(v.state?.content?.projects))return {ok:false};
   const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
   const records=await gate.ledger.find({projectId:proof.vaultId,ownerId,ownershipRevision:v.ownershipRevision}).sort({revision:1}).toArray();
   const outbox=v.state.durablePublicationOutbox;
   if(!Array.isArray(outbox)||!records.length||records.length!==outbox.length||records.some((r,i)=>hash(r.entry)!==hash(outbox[i]))||records.at(-1).stateDigest!==hash(v.state)||records.at(-1).fullOutboxDigest!==hash(outbox))return {ok:false};
   const films=[];
   for(const item of v.state.content.projects){
    if(item.ownerId!==ownerId||typeof item.id!=='string'||films.some(f=>f.projectId===item.id))return {ok:false};
    const own=await ownershipAuthority.authorizeProject({principal:{authenticated:true,principalId:ownerId},projectId:item.id});
    const project=await projects.findOne({_id:item.id,ownerId});
    if(own?.authorized!==true||!project)return {ok:false};
    if(item.title!==undefined&&(typeof item.title!=='string'||!item.title.trim()||item.title.length>120))return {ok:false};
    if(item.brief!==undefined&&!validFilmBrief(item.brief))return {ok:false};
    films.push({projectId:item.id,...(item.title===undefined?{}:{title:item.title}),...(item.brief===undefined?{}:{brief:{mode:'ai-movie',prompt:item.brief.prompt}})});
   }
   const after=await vault.resolve({token});
   const current=await gate.states.findOne({_id:v._id,ownerId,revision:v.revision,revoked:false});
   if(!after.ok||after.vaultId!==proof.vaultId||!current)return {ok:false};
   return {ok:true,films,activeProjectId:v.state.content.activeProjectId,revision:v.revision};
  });
  // Titles are vault metadata, not conversation content or writer authority.
  post('/film-title',async({token,projectId,title,expectedRevision})=>{
   const ownerId=await authenticateOwner(token);
   if(!ownerId||typeof projectId!=='string'||typeof title!=='string'||!title.trim()||title.trim().length>120||/[\x00-\x1f\x7f]/.test(title)||!Number.isSafeInteger(expectedRevision)||expectedRevision<0)return {ok:false};
   const normalized=title.trim(),proof=await vault.resolve({token});
   if(!proof.ok)return {ok:false};
   const own=await ownershipAuthority.authorizeProject({principal:{authenticated:true,principalId:ownerId},projectId});
   if(own?.authorized!==true)return {ok:false};
   const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
   const session=client.startSession();
   try{return await session.withTransaction(async()=>{
    const binding=await bindings.findOne({ownerId,vaultId:proof.vaultId,revoked:false},{session});
    const v=await gate.states.findOne({projectId:proof.vaultId,ownerId,revision:expectedRevision,revoked:false,activeAdoptionGrant:{$exists:false}},{session});
    const p=await projects.findOne({_id:projectId,ownerId},{session});
    const c=await gate.states.findOne({projectId,ownerId,ownershipRevision:own.ownershipRevision,revoked:false},{session});
    if(!binding||!v||!p||!c||!Array.isArray(v.state?.content?.projects)||!v.state.content.projects.some(x=>x.id===projectId&&x.ownerId===ownerId))return {ok:false};
    const records=await gate.ledger.find({projectId:v.projectId,ownerId,ownershipRevision:v.ownershipRevision},{session}).sort({revision:1}).toArray();
    const outbox=v.state.durablePublicationOutbox;
    if(!Array.isArray(outbox)||!records.length||records.length!==outbox.length||records.some((r,i)=>hash(r.entry)!==hash(outbox[i]))||records.at(-1).stateDigest!==hash(v.state)||records.at(-1).fullOutboxDigest!==hash(outbox))return {ok:false};
    const content={...v.state.content,projects:v.state.content.projects.map(x=>x.id===projectId?{...x,title:normalized}:x)};
    const revision=v.revision+1,entry={id:randomUUID(),status:'pending',committedStateVersion:outbox.length+1,snapshotDigest:hash({content,revision})};
    const next={...v.state,content,durablePublicationOutbox:[...outbox,entry]};
    const changed=await gate.states.updateOne({_id:v._id,revision:expectedRevision,revoked:false},{$set:{revision,state:next}},{session});
    if(changed.modifiedCount!==1)throw Error('film-title-revision-conflict');
    await gate.ledger.insertOne({projectId:v.projectId,ownerId,ownershipRevision:v.ownershipRevision,revision,operationId:'film-title:'+entry.id,entry,stateDigest:hash(next),fullOutboxDigest:hash(next.durablePublicationOutbox)},{session});
    return {ok:true,projectId,title:normalized,revision};
   },{readConcern:{level:'snapshot'},writeConcern:{w:'majority'}})}finally{await session.endSession()}
  });
  // Planning metadata remains separate from canonical conversation revisions.
  post('/film-brief',async({token,projectId,brief,expectedRevision})=>{
   const ownerId=await authenticateOwner(token);
   if(!ownerId||typeof projectId!=='string'||!validFilmBrief(brief)||!Number.isSafeInteger(expectedRevision)||expectedRevision<0)return {ok:false};
   const normalized={mode:'ai-movie',prompt:brief.prompt},proof=await vault.resolve({token});
   if(!proof.ok)return {ok:false};
   const own=await ownershipAuthority.authorizeProject({principal:{authenticated:true,principalId:ownerId},projectId});
   if(own?.authorized!==true)return {ok:false};
   const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
   const session=client.startSession();
   try{return await session.withTransaction(async()=>{
    const binding=await bindings.findOne({ownerId,vaultId:proof.vaultId,revoked:false},{session});
    const v=await gate.states.findOne({projectId:proof.vaultId,ownerId,revision:expectedRevision,revoked:false,activeAdoptionGrant:{$exists:false}},{session});
    const p=await projects.findOne({_id:projectId,ownerId},{session});
    const c=await gate.states.findOne({projectId,ownerId,ownershipRevision:own.ownershipRevision,revoked:false},{session});
    if(!binding||!v||!p||!c||c.activeWriterFence||c.activeAdoptionGrant||v.state?.content?.activeProjectId!==projectId||!Array.isArray(v.state?.content?.projects)||!v.state.content.projects.some(x=>x.id===projectId&&x.ownerId===ownerId))return {ok:false};
    const records=await gate.ledger.find({projectId:v.projectId,ownerId,ownershipRevision:v.ownershipRevision},{session}).sort({revision:1}).toArray();
    const outbox=v.state.durablePublicationOutbox;
    if(!Array.isArray(outbox)||!records.length||records.length!==outbox.length||records.some((r,i)=>hash(r.entry)!==hash(outbox[i]))||records.at(-1).stateDigest!==hash(v.state)||records.at(-1).fullOutboxDigest!==hash(outbox))return {ok:false};
    const content={...v.state.content,projects:v.state.content.projects.map(x=>x.id===projectId?{...x,brief:normalized}:x)};
    const revision=v.revision+1,entry={id:randomUUID(),status:'pending',committedStateVersion:outbox.length+1,snapshotDigest:hash({content,revision})};
    const next={...v.state,content,durablePublicationOutbox:[...outbox,entry]};
    const changed=await gate.states.updateOne({_id:v._id,revision:expectedRevision,revoked:false},{$set:{revision,state:next}},{session});
    if(changed.modifiedCount!==1)throw Error('film-brief-revision-conflict');
    await gate.ledger.insertOne({projectId:v.projectId,ownerId,ownershipRevision:v.ownershipRevision,revision,operationId:'film-brief:'+entry.id,entry,stateDigest:hash(next),fullOutboxDigest:hash(next.durablePublicationOutbox)},{session});
    return {ok:true,projectId,brief:normalized,revision};
   },{readConcern:{level:'snapshot'},writeConcern:{w:'majority'}})}finally{await session.endSession()}
  });
  post('/film-development',createStudioFilmDevelopment({client,gate,projects,vault,ownershipAuthority}));
  post('/selection-read',selection.read);
  post('/selection-change',selection.select);
  post('/native-film-register',registration.register);
  post('/publication-grant',async input=>{const grant=await provenance.issue(input);return grant?{grantId:grant.grantId,projectId:input.projectId,revision:input.revision}:null});
  post('/admit-publication',gate.admit);
  post('/read-admission',gate.readAdmission);
  post('/native-conversation-retire',strict.retire);
  post('/native-conversation-cancel',strict.cancel);
  post('/read',async({token,projectId})=>{
   const ownerId=await authenticateOwner(token);
   if(!ownerId||typeof projectId!=='string')return {ok:false};
   const proof=await ownershipAuthority.authorizeProject({principal:{authenticated:true,principalId:ownerId},projectId});
   if(proof?.authorized!==true)return {ok:false};
   const p=await projects.findOne({_id:projectId,ownerId});
   const c=await provenance.states.findOne({projectId,ownerId,ownershipRevision:proof.ownershipRevision,revoked:false});
   if(!await readPublishedStudioFilm({gate,project:p,canonical:c}))return {ok:false};
   const handoff=p.state.sessionHandoff;
   if(handoff&&handoff.revision!==p.revision){
    const receipt=await db.collection('studio_conversation_receipts').findOne({
     projectId,ownerId,operationId:handoff.operationId,creatorTurnId:handoff.creatorTurnId,revision:handoff.revision
    });
    if(!receipt)return {ok:false};
   }
   return {ok:true,projectId,revision:p.revision,state:p.state,...(handoff?{handoffRevision:handoff.revision}:{})};
  });
  post('/creator-decisions',async({token,projectId})=>{
   const ownerId=await authenticateOwner(token);
   if(!ownerId||typeof projectId!=='string')return {ok:false};
   const proof=await ownershipAuthority.authorizeProject({principal:{authenticated:true,principalId:ownerId},projectId});
   if(proof?.authorized!==true)return {ok:false};
   const creatorState=await readAuthoritativeTurnSource({projectId});
   const creatorDecisions=(creatorState.creatorConfirmedContext||[]).filter(item=>
    item.current===true&&item.authority==='creator'&&typeof item.decisionId==='string'
   ).map(({decisionId,evidence,value})=>({id:decisionId,evidence,value}));
   return {ok:true,projectId,creatorDecisions};
  });
  return Object.freeze({router,strict});
 }
 function canonicalPublication(){return canonicalExecution().strict;
 }
 async function readCreativeAssetFilm(ownerId,projectId,session){
  if(!ownerId||typeof projectId!=='string')return null;
  const proof=await ownershipAuthority.authorizeProject({principal:{authenticated:true,principalId:ownerId},projectId});
  if(proof?.authorized!==true)return null;
  const loadProject=()=>projects.findOne({_id:projectId,ownerId},{session});
  const loadCanonical=()=>provenance.states.findOne({projectId,ownerId,ownershipRevision:proof.ownershipRevision,revoked:false},{session});
  const [project,canonical]=session?[await loadProject(),await loadCanonical()]:await Promise.all([loadProject(),loadCanonical()]);
  return await readPublishedStudioFilm({gate,project,canonical,session})?{project,canonical}:null;
 }
 async function authorizeCreativeAssetProject(ownerId,projectId){
  return Boolean(await readCreativeAssetFilm(ownerId,projectId));
 }
 async function readActiveCreativeVault(ownerId,projectId,session){
  const binding=await bindings.findOne({ownerId,revoked:false},{session});
  if(!binding)return null;
  const vaultState=await provenance.states.findOne({projectId:binding.vaultId,ownerId,revoked:false,
   'state.content.activeProjectId':projectId},{session});
  if(!vaultState||!await verifyStudioPublication({gate,canonical:vaultState,session}))return null;
  return vaultState;
 }
 async function readGenerationContext(ownerId,projectId){
  const film=await readCreativeAssetFilm(ownerId,projectId);
  if(!film||film.canonical.activeWriterFence||film.canonical.activeAdoptionGrant)return null;
  const vaultState=await readActiveCreativeVault(ownerId,projectId);
  if(!vaultState)return null;
  const entry=vaultState.state.content.projects.find(item=>item.id===projectId&&item.ownerId===ownerId);
  if(!entry)return null;
  const authority=await readAuthoritativeTurnSource({projectId});
  const {scenes,development}=film.project.state;
  return {
   stamp:[film.project.revision,film.canonical.ownershipRevision,vaultState.projectId,vaultState.revision,
    authority.revision,authority.creatorStateFingerprint],
   brief:entry.brief?.prompt??null,script:development?.script??'',scenes,
   approvals:(development?.approvals??[]).filter(item=>!item.withdrawn),
   creatorTruth:buildCurrentCreatorTruthView(authority.creatorConfirmedContext).filter(item=>
    item.current===true&&item.authority==='creator'&&typeof item.decisionId==='string'),
  };
 }
 const productionBudgetStore=createProductionBudgetProjectStore({client,projects,async readScope(ownerId,projectId,session){
  const film=await readCreativeAssetFilm(ownerId,projectId,session);
  if(!film||film.canonical.activeWriterFence||film.canonical.activeAdoptionGrant)return null;
  const selected=await readActiveCreativeVault(ownerId,projectId,session);
  if(!selected)return null;
  const {project}=film;
  const budget=project.productionBudget??{revision:0,history:[]};
  return {project,...budget,scenes:project.state.scenes,async fence(session){
   const result=await gate.states.updateOne({_id:selected._id,ownerId,revision:selected.revision,revoked:false,
    'state.content.activeProjectId':projectId},{$inc:{filmDevelopmentFence:1}},{session});
   if(result.modifiedCount!==1)throw Error('BUDGET_FILM_SELECTION_CHANGED');
  }};
 }});
 const vaultRouter=createStudioVaultExpressRouter({authority:vault,authenticateOwner});
 return Object.freeze({authenticateOwner,authorizeCreativeAssetProject,readGenerationContext,productionBudgetStore,withRequestAuthentication,vault,selection,provenance,gate,registration,establishAndRegister,atomicAccept,vaultRouter,bindCreatorTurn:publication.bind,canonicalPublication,canonicalExecution});
}
