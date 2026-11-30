import {createHash} from 'node:crypto';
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
 const deny=()=>({ok:false});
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
   if(!state)return deny();
   const identity={ownerId:subject,projectId,creatorTurnId};
   const binding={...identity,selectionVaultId,operationId,expectedRevision,fence,requestDigest:digest,creatorText:creatorMessage.text};
   const prior=await bindings.findOne(identity,{session});
   if(prior&&Object.entries(binding).some(([k,v])=>prior[k]!==v))return deny();
   const lock=await gate.states.updateOne({_id:vault._id,revision:vault.revision,revoked:false,'state.content.activeProjectId':projectId},{$inc:{nativeExecutionInitiationFence:1}},{session});
   const writerLock=await gate.states.updateOne({_id:state._id,revision:expectedRevision,activeWriterFence:fence,revoked:false},{$inc:{nativeExecutionInitiationFence:1},$set:{nativeExecutionBoundWriterFence:fence}},{session});
   if(lock.modifiedCount!==1||writerLock.modifiedCount!==1)throw Error('native-initiation-race');
   if(!prior)await bindings.insertOne(binding,{session});
   return {ok:true,projectId,creatorTurnId,requestDigest:digest,replayed:!!prior};
  },{readConcern:{level:'snapshot'},writeConcern:{w:'majority'}})}catch{return deny()}finally{await session.endSession()}
 }
 // Only the server-owned execution and accounting compositions may supply these capabilities.
 function strictAuthority({execution,accounting}){
  if(typeof execution?.readCanonicalResult!=='function'||typeof accounting?.reconcile!=='function')throw Error('canonical-authority-required');
  const strict=createPhysicalProvenanceFencedSceneSettlement({client,gate,projects,receipts,verifyMentorExecution:async({ownerId,projectId,creatorTurnId,creatorMessage,mentorMessage})=>{
   const requestDigest=buildRequestDigest({creatorMessage:creatorMessage.text.trim(),projectId,options:{}});
   const row=await db.collection('movie_mentor_inference_execution').findOne({principalId:ownerId,projectId,creatorTurnId,requestDigest,phase:'settled'});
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
  return Object.freeze({settle,readReceipt:strict.readConversationReceipt,retire:strict.retireConversationWriter,recover:strict.recoverInterruptedConversation,cancel:strict.cancelUncommittedConversation});
 }
 return Object.freeze({bind,strictAuthority});
}
