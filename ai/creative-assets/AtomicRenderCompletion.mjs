import {randomUUID} from 'node:crypto';
export function createAtomicRenderCompletion({client,approvals,jobs}){
 if(typeof client?.startSession!=='function')throw Error('RENDER_TRANSACTION_CLIENT_REQUIRED');
 const requireFence=f=>{if(typeof jobs.findOneAndUpdate==='function'&&(!f||typeof f.renewalId!=='string'||!f.renewalId.trim()||!Number.isSafeInteger(f.leaseUntil)))throw Error('RENDER_COMPLETION_FENCE_REQUIRED');};
 const complete=async function complete(jobId,token,result,key,fence){
  requireFence(fence);
  if(!key||!Number.isSafeInteger(key.approvalRevision)||key.approvalRevision<1)throw Error('RENDER_COMPLETION_IDENTITY_REQUIRED');
  const session=client.startSession();
  const identity={ownerId:key.ownerId,projectId:key.projectId,cutId:key.cutId,cutDigest:key.cutDigest};
  const filter={jobId,token,...(fence?{leaseUntil:fence.leaseUntil,...(fence.renewalId!==undefined?{renewalId:fence.renewalId}:{})}:{}),...identity,approvalRevision:key.approvalRevision,...(key.profile?{profile:key.profile}:{}),...(key.profileRevision?{profileRevision:key.profileRevision}:{}),durationMs:result.durationMs,...Object.fromEntries(['ownerId','projectId','kind','objectId','versionId','sha256','bytes'].map(k=>['receipt.'+k,result.receipt[k]]))};
  try{const committed=await session.withTransaction(async()=>{
   const a=await approvals.updateOne({...identity,revision:key.approvalRevision},{$set:{lastRenderCompletion:randomUUID()}},{session,collation:{locale:'simple'}});
   if(a.matchedCount!==1)throw Error('CUT_NOT_APPROVED');
   const r=await jobs.updateOne({...filter,state:'staged'},{$set:{state:'complete'}},{session,collation:{locale:'simple'}});
   const saved=await jobs.findOne({...filter,state:'complete'},{session,projection:{_id:0},collation:{locale:'simple'}});
   if(!saved||saved.profile!==key.profile||saved.profileRevision!==key.profileRevision||r.matchedCount>1)throw Error('RENDER_COMPLETION_UNCONFIRMED');
   return saved;
  },{readConcern:{level:'snapshot'},writeConcern:{w:'majority',j:true},readPreference:'primary'});if(!committed)throw Error('RENDER_TRANSACTION_UNCONFIRMED');return committed;}finally{await session.endSession();}
 };
 complete.reconcile=async function(jobId,token,result,key,fence){
  requireFence(fence);
  if(!key||!Number.isSafeInteger(key.approvalRevision)||key.approvalRevision<1)throw Error('RENDER_COMPLETION_IDENTITY_REQUIRED');
  const identity={ownerId:key.ownerId,projectId:key.projectId,cutId:key.cutId,cutDigest:key.cutDigest};
  const fields={jobId,token,...(fence?{leaseUntil:fence.leaseUntil,...(fence.renewalId!==undefined?{renewalId:fence.renewalId}:{})}:{}),...identity,approvalRevision:key.approvalRevision,...(key.profile?{profile:key.profile}:{}),...(key.profileRevision?{profileRevision:key.profileRevision}:{}),durationMs:result.durationMs,state:'complete'};
  const receiptFields=['ownerId','projectId','kind','objectId','versionId','sha256','bytes'];
  const filter={...fields,...Object.fromEntries(receiptFields.map(k=>['receipt.'+k,result.receipt[k]]))};
  const read={readConcern:{level:'majority'},readPreference:'primary',projection:{_id:0},collation:{locale:'simple'}};
  const saved=await jobs.findOne(filter,read);
  if(!saved||saved.profile!==key.profile||saved.profileRevision!==key.profileRevision||!Object.entries(fields).every(([k,v])=>saved[k]===v)||!receiptFields.every(k=>saved.receipt?.[k]===result.receipt[k]))throw Error('RENDER_COMPLETION_UNCONFIRMED');
  const approval=await approvals.findOne({...identity,revision:key.approvalRevision},read);
  if(!approval||approval.revision!==key.approvalRevision||!Object.entries(identity).every(([k,v])=>approval[k]===v))throw Error('CUT_NOT_APPROVED');
  return saved;
 };
 return complete;
}
