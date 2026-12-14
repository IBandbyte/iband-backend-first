import {usesCountedFixture} from '../MovieMentorAcceptanceProviderTransport.js';
import {readPublishedStudioFilm, verifyStudioPublication} from './StudioFilmDevelopment.mjs';
import {createHash} from 'node:crypto';
import {hasDurableUnclaimedAbort} from '../MovieMentorInferenceSettlementMongoStore.js';
import {buildRequestDigest} from '../MovieMentorTurnRuntime.js';
import {createPhysicalProvenanceFencedSceneSettlement} from './isolated-physical-provenance-fenced-scene-settlement.mjs';
const canonicalize=x=>x===null||typeof x!=='object'?x:Array.isArray(x)?x.map(canonicalize):Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonicalize(x[k])]));
const hash=x=>createHash('sha256').update(JSON.stringify(canonicalize(x))).digest('hex');
export async function createStudioCanonicalPublication({client,db,gate,projects,ownershipAuthority}){
 const bindings=db.collection('native_execution_initiation_bindings'),receipts=db.collection('studio_conversation_receipts');
 await bindings.createIndex({ownerId:1,projectId:1,creatorTurnId:1},{unique:true});
 await bindings.createIndex({ownerId:1,projectId:1,fence:1},{unique:true});
 await receipts.createIndex({projectId:1,operationId:1},{unique:true});
 await receipts.createIndex({projectId:1,creatorTurnId:1},{unique:true});
 const executions=db.collection('movie_mentor_inference_execution');
 const reservations=db.collection('movie_mentor_inference_spend_reservation');
 const ownerships=db.collection('movie_mentor_project_ownership');
 const deny=()=>({ok:false});

 // Both initial retirement and replay verify the same source rows in the Studio transaction.
 async function verifyAbortedTurn({ownerId,projectId,selectionVaultId,ownershipRevision,fence,revision,executionId,reservationId,resolution},session){
  const binding=await bindings.findOne({ownerId,projectId,selectionVaultId,fence,expectedRevision:revision,
   creatorTurnId:resolution.creatorTurnId,operationId:resolution.operationId},{session});
  if(!binding||binding.creatorText!==resolution.creatorText||
     binding.requestDigest!==buildRequestDigest({creatorMessage:binding.creatorText,projectId,options:{}}))return false;
  const owner=await ownerships.findOne({projectId,ownerPrincipalId:ownerId,ownershipRevision,status:'active'},{session});
  if(!owner)return false;
  const row=await executions.findOne({executionId,reservationId,principalId:ownerId,projectId,
   creatorTurnId:binding.creatorTurnId,requestDigest:binding.requestDigest},{session});
  if(!row||row.abortReason!=='unclaimed-reservation-released')return false;
  const reservation=await reservations.findOne({reservationId},{session});
  return hasDurableUnclaimedAbort(row,reservation)&&reservation.settlementReason==='execution-aborted-before-provider-claim';
 }
 async function bind({token,projectId,selectionVaultId,operationId,creatorTurnId,expectedRevision,fence,creatorMessage,requestDigest,...extra}={}){
  const subject=await gate.authenticateOwner(token);
  if(!subject||![projectId,selectionVaultId,operationId,fence,creatorTurnId].every(x=>typeof x==='string'&&x.trim()===x&&x.length)||!Number.isSafeInteger(expectedRevision)||creatorMessage?.id!==creatorTurnId||creatorMessage.role!=='creator'||typeof creatorMessage.text!=='string'||!creatorMessage.text.trim()||creatorMessage.text!==creatorMessage.text.trim()||Object.hasOwn(extra,'mentorMessage'))return deny();
  const digest=buildRequestDigest({creatorMessage:creatorMessage.text,projectId,options:{}});
  if(requestDigest!==digest)return deny();
  const ownership=await ownershipAuthority.authorizeProject({principal:{authenticated:true,principalId:subject},projectId});
  if(ownership?.authorized!==true)return deny();
  const session=client.startSession();
  try{return await session.withTransaction(async()=>{
   const vault=await gate.states.findOne({projectId:selectionVaultId,ownerId:subject,revoked:false,'state.content.activeProjectId':projectId},{session});
   const writer=await gate.admissions.findOne({projectId,ownerId:subject,fence,status:'admitted',revision:expectedRevision},{session});
   if(!vault||!writer||operationId!==writer.operationId+':'+creatorTurnId||ownership.ownershipRevision!==writer.ownershipRevision)return deny();
   const state=await gate.states.findOne({projectId,ownerId:subject,revoked:false,revision:expectedRevision,ownershipRevision:writer.ownershipRevision,activeWriterFence:fence,activeAdoptionGrant:writer.grantId,strictCanonicalConversation:true},{session});
   const project=await projects.findOne({_id:projectId,ownerId:subject},{session});
   if(!await verifyStudioPublication({gate,canonical:vault,session})||!await readPublishedStudioFilm({gate,project,canonical:state,session}))return deny();
   const {scenes,development={}}=project.state;
   const film=vault.state.content.projects?.find(item=>item.id===projectId&&item.ownerId===subject);
   if(!film)return deny();
   const complete=usesCountedFixture();
   const text=(value,limit)=>complete?value:value.slice(0,limit);
   const last=(items,limit)=>complete?items:items.slice(-limit);
   const savedFilm={projectId,revision:project.revision,title:film.title??null,brief:film.brief?.prompt??null,
    scenes:scenes.map(scene=>({id:scene.id,text:text(scene.text,400)})),scriptExcerpt:text(development.script??'',12000),
    stage:development.stage??'Story',approvals:last((development.approvals??[]).filter(item=>!item.withdrawn),25)
     .map(item=>({id:item.id,text:text(item.text,400)})),
    recentConversation:last(project.state.conversationMessages??[],6).map(message=>({role:message.role,text:text(message.text,1000)}))};
   const identity={ownerId:subject,projectId,creatorTurnId};
   const binding={...identity,selectionVaultId,operationId,expectedRevision,fence,requestDigest:digest,creatorText:creatorMessage.text};
   const prior=await bindings.findOne(identity,{session});
   if(prior&&Object.entries(binding).some(([k,v])=>prior[k]!==v))return deny();
   const lock=await gate.states.updateOne({_id:vault._id,revision:vault.revision,revoked:false,'state.content.activeProjectId':projectId},{$inc:{nativeExecutionInitiationFence:1}},{session});
   const writerLock=await gate.states.updateOne({_id:state._id,revision:expectedRevision,activeWriterFence:fence,revoked:false},{$inc:{nativeExecutionInitiationFence:1},$set:{nativeExecutionBoundWriterFence:fence},$unset:{lastAbortedConversation:""}},{session});
   if(lock.modifiedCount!==1||writerLock.modifiedCount!==1)throw Error('native-initiation-race');
   if(!prior)await bindings.insertOne(binding,{session});
   return {ok:true,projectId,creatorTurnId,requestDigest:digest,replayed:!!prior,savedFilm};
  },{readConcern:{level:'snapshot'},writeConcern:{w:'majority'}})}catch{return deny()}finally{await session.endSession()}
 }
 // Only the server-owned execution and accounting compositions may supply these capabilities.
 function strictAuthority({execution,accounting}){
  if(typeof execution?.readCanonicalResult!=='function'||typeof accounting?.reconcile!=='function')throw Error('canonical-authority-required');
  const strict=createPhysicalProvenanceFencedSceneSettlement({client,gate,projects,receipts,verifyAbortedTurn,verifyMentorExecution:async({ownerId,projectId,creatorTurnId,creatorMessage,mentorMessage})=>{
   const requestDigest=buildRequestDigest({creatorMessage:creatorMessage.text.trim(),projectId,options:{}});
   const row=await executions.findOne({principalId:ownerId,projectId,creatorTurnId,requestDigest,phase:'settled'});
   if(!row?.executionId)return false;
   const c=await execution.readCanonicalResult({executionId:row.executionId});
   if(c?.authorized!==true||c.committed!==true||c.currentRealityVerified!==true||c.candidateLineageVerified!==true||c.resultFinalizationVerified!==true||c.executionPhase!=='settled'||c.principalId!==ownerId||c.projectId!==projectId||c.creatorTurnId!==creatorTurnId||c.requestDigest!==requestDigest||!c.resultPayload||hash(c.resultPayload)!==c.resultDigest||c.resultPayload.text!==mentorMessage.text)return false;
   const a=await accounting.reconcile({executionId:row.executionId});
   return a?.authorized===true&&a.settled===true&&a.outcome==='consumed'&&a.resultFinalizationVerified===true&&a.executionPhase==='settled'&&['executionId','principalId','projectId','reservationId','resultReference','candidateReference','resultDigest','closureCertificateDigest','providerEffectRealityRevision'].every(k=>a[k]!==undefined&&a[k]===c[k]);
  }});
  async function settle(input={}){
   const ownerId=await gate.authenticateOwner(input.token);
   if(!ownerId)return deny();
   const {projectId,creatorTurnId,operationId,fence,expectedRevision,selectionVaultId}=input;
   if(![projectId,creatorTurnId,operationId,fence,selectionVaultId].every(x=>typeof x==='string'&&x.length)||!Number.isSafeInteger(expectedRevision))return deny();
   const row=await bindings.findOne({ownerId,projectId,creatorTurnId,operationId,fence,expectedRevision,selectionVaultId});
   if(!row||row.creatorText!==input.creatorMessage?.text||row.requestDigest!==buildRequestDigest({creatorMessage:row.creatorText,projectId,options:{}}))return deny();
   return strict.settleConversation(input);
  }
  async function recover({token,selectionVaultId,projectId}={}){
   const input={token,selectionVaultId,projectId},prior=await strict.recoverInterruptedConversation(input);
   if(prior.reason!=='unsettled-writer-held')return prior;
   const ownerId=await gate.authenticateOwner(token),held={ok:false,reason:'unsettled-writer-held'};
   if(!ownerId)return held;
   const vault=await gate.states.findOne({projectId:selectionVaultId,ownerId,revoked:false,'state.content.activeProjectId':projectId});
   const state=await gate.states.findOne({projectId,ownerId,revoked:false,strictCanonicalConversation:true});
   if(!vault||!state)return held;
   if(!state.activeWriterFence)return strict.recoverInterruptedConversation(input);
   const binding=await bindings.findOne({ownerId,projectId,selectionVaultId,fence:state.activeWriterFence,expectedRevision:state.revision});
   if(!binding||typeof binding.creatorText!=='string'||binding.requestDigest!==buildRequestDigest({creatorMessage:binding.creatorText,projectId,options:{}}))return strict.recoverInterruptedConversation(input);
   const admission=await gate.admissions.findOne({ownerId,projectId,fence:binding.fence,revision:binding.expectedRevision,status:'admitted',grantId:state.activeAdoptionGrant,ownershipRevision:state.ownershipRevision});
   if(!admission||state.nativeExecutionBoundWriterFence!==binding.fence||binding.operationId!==admission.operationId+':'+binding.creatorTurnId)return strict.recoverInterruptedConversation(input);
   const ownership=await ownershipAuthority.authorizeProject({principal:{authenticated:true,principalId:ownerId},projectId});
   if(ownership?.authorized!==true||ownership.ownershipRevision!==state.ownershipRevision)return held;
   const row=await executions.findOne({
    principalId:ownerId,projectId,creatorTurnId:binding.creatorTurnId,requestDigest:binding.requestDigest
   });
   if(!row?.executionId)return held;
   // Recovery observes terminal executions. It never aborts an active turn or dispatches a provider.
   if(row.phase==='aborted'){
    if(!row.reservationId)return held;
    const retired=await strict.retireAbortedConversation({...input,expectedRevision:binding.expectedRevision,
     expectedSelectionRevision:vault.revision},binding,state.ownershipRevision,row);
    if(retired.ok)return retired;
    return strict.recoverInterruptedConversation(input);
   }
   if(row.phase!=='settled')return held;
   const result=await execution.readCanonicalResult({executionId:row.executionId});
   if(result?.authorized!==true||typeof result.resultPayload?.text!=='string')return held;
   const creatorMessage={id:binding.creatorTurnId,role:'creator',text:binding.creatorText};
   const mentorMessage={id:'mentor-'+binding.creatorTurnId,role:'mentor',text:result.resultPayload.text,metadata:{backendMetadata:{creatorTurnId:binding.creatorTurnId}}};
   const committed=await settle({...input,operationId:binding.operationId,creatorTurnId:binding.creatorTurnId,expectedRevision:binding.expectedRevision,fence:binding.fence,creatorMessage,mentorMessage});
   const receipt=await strict.readConversationReceipt({token,projectId,operationId:binding.operationId});
   if(!receipt.ok||receipt.creatorTurnId!==binding.creatorTurnId||receipt.committedRevision!==binding.expectedRevision+1||!receipt.serverCommitId)return strict.recoverInterruptedConversation(input);
   if(committed.ok&&committed.serverCommitId!==receipt.serverCommitId)return held;
   const retired=await strict.retireConversationWriter({...input,operationId:binding.operationId,fence:binding.fence,serverCommitId:receipt.serverCommitId});
   if(!retired.ok)return held;
   return {ok:true,projectId,recovered:true,receipt};
  }
  return Object.freeze({settle,readReceipt:strict.readConversationReceipt,retire:strict.retireConversationWriter,recover,cancel:strict.cancelUncommittedConversation});
 }
 return Object.freeze({bind,strictAuthority});
}
