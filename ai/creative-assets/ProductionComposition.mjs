import {createMediaStorageAudit} from './MediaStorageAudit.mjs';
import {createReconciliationScheduler} from './ReconciliationScheduler.mjs';
import {createRenderReconciler} from './RenderReconciler.mjs';
import {createDraftAuthority} from './DraftAuthority.mjs';
import {createMediaIngestion} from './MediaIngestion.mjs';
import {createCreativeAssetAuthority} from './CreativeAssetAuthority.mjs';
import {createCreativeAssetVersionAuthority} from './CreativeAssetVersionAuthority.mjs';
import {createCreatorVersionSelection} from './CreatorVersionSelection.mjs';
import {createFilmCutAuthority} from './FilmCutAuthority.mjs';
import {createCutApprovalAuthority} from './CutApprovalAuthority.mjs';
import {createRegenerationAnalysis} from './RegenerationAnalysis.mjs';
import {createGenerationPreparation} from './GenerationPreparation.mjs';
import {createGenerationFailureReview} from './GenerationFailureReview.mjs';
import {createGenerationQuoteReview} from './GenerationQuoteReview.mjs';
import {createProductionBudget} from './ProductionBudget.mjs';
import {createSceneReview} from './SceneReview.mjs';
import {createImmutableMediaStore} from './ImmutableMediaStore.mjs';
import {createPhysicalMediaInspection,createApprovedRenderPlan} from './PhysicalMediaInspection.mjs';
import {createLocalFilmRenderer} from './LocalFilmRenderer.mjs';
import {createRenderJobAuthority} from './RenderJobAuthority.mjs';
import {createRenderRecoveryAuthority} from './RenderRecoveryAuthority.mjs';
import {createProductionWorkspaceHttp} from './ProductionWorkspaceHttp.mjs';
export function createProductionComposition({stores,root,authorize,authenticate,readGenerationContext,generationEvidence,strict=false,referenceLookup,mediaLimits={}}){
 if(typeof authorize!=='function'||typeof authenticate!=='function')throw Error('PRODUCTION_AUTH_REQUIRED');
 for(const [name,methods] of Object.entries({assets:['read','insertOrRead'],versions:['read','insertOrRead'],cuts:['read','insertOrRead'],selections:['read','compareAndSet'],approvals:['read','compareAndSet'],jobs:['read','claim','prepare','stage','complete']}))for(const m of methods)if(typeof stores?.[name]?.[m]!=='function')throw Error(`PRODUCTION_STORE_REQUIRED:${name}.${m}`);
 if(strict)for(const [name,methods] of Object.entries({drafts:['read','compareAndSet'],approvals:['admit'],jobs:['retire','renewLease','expireLease','claimDatabase','renewLeaseDatabase','expireLeaseDatabase','listExpired','completeAtomic']}))for(const m of methods)if(typeof stores?.[name]?.[m]!=='function')throw Error(`PRODUCTION_STORE_REQUIRED:${name}.${m}`);
 if(strict&&typeof referenceLookup!=="function")throw Error("REFERENCE_LOOKUP_REQUIRED");
 const media=createImmutableMediaStore({...mediaLimits,root,authorize,exclusiveProcessSnapshots:strict||mediaLimits.exclusiveProcessSnapshots===true});
 const assets=createCreativeAssetAuthority({store:stores.assets,storage:media,authorize});
 const versions=createCreativeAssetVersionAuthority({assets,store:stores.versions,authorize});
 const versionReader={read:i=>versions.read({actor:i.ownerId,projectId:i.projectId,familyId:i.familyId,versionId:i.versionId})};
 const selections=createCreatorVersionSelection({versions:versionReader,store:stores.selections,authorize});
 const cuts=createFilmCutAuthority({versions:versionReader,store:stores.cuts,authorize});
 const drafts=stores.drafts?createDraftAuthority({store:stores.drafts,authorize,cuts,versions:versionReader}):undefined;
 const approvals=createCutApprovalAuthority({cuts,store:stores.approvals,authorize});
 async function verifySource({actor,projectId,version}){
  const asset=await assets.read({actor,projectId,assetId:version.assetId});
  if(asset.digest!==version.assetDigest)return false;
  const receipt=await media.verifyImmutableObject({actor,projectId,receipt:asset});
  return receipt.bytes===asset.bytes&&receipt.sha256===asset.sha256;
 }
 const regeneration=createRegenerationAnalysis({authorize,selections,versions,approvals,verifySource});
 const preparation=typeof readGenerationContext==='function'?createGenerationPreparation({
  readContext:readGenerationContext,regeneration,versions,verifySource,
 }):null;
 const failureReview=preparation?createGenerationFailureReview({preparation,versions,verifySource,
  capabilities:generationEvidence?.capabilities,readAttempt:generationEvidence?.readAttempt}):null;
 const quoteReview=preparation&&generationEvidence?.readBalance?createGenerationQuoteReview({preparation,
  capabilities:generationEvidence.capabilities,readTariffs:generationEvidence.readTariffs,
  readBalance:generationEvidence.readBalance,now:generationEvidence.quoteClock}):null;
 const budget=quoteReview&&generationEvidence.budgetStore?createProductionBudget({quotes:quoteReview,
  store:generationEvidence.budgetStore,readBalance:generationEvidence.readBalance,now:generationEvidence.quoteClock}):null;
 const readVerifiedBytes=({actor,projectId,asset})=>media.read({actor,projectId,receipt:asset});
 const deps={assets,versions:versionReader,approvals,readVerifiedBytes};
 const inspection=createPhysicalMediaInspection(deps),plans=createApprovedRenderPlan({...deps,inspection});
 const sceneReview=createSceneReview({cuts,versions,approvals,inspection,verifySource});
 const renderer=createLocalFilmRenderer({...deps,plans});
 const jobs=createRenderJobAuthority({store:stores.jobs,renderer,approvals,cuts,authorize,media,admissionRequired:strict,durabilityRequired:true});
 const recovery=createRenderRecoveryAuthority({store:stores.jobs,media,approvals,authorize,durabilityRequired:true});
 const reconciler=stores.jobs.listExpired&&stores.jobs.expireLeaseDatabase?createRenderReconciler({store:stores.jobs}):undefined;
 const previewAsset=async({actor,projectId,familyId,versionId})=>{const version=await versions.read({actor,projectId,familyId,versionId});const asset=await assets.read({actor,projectId,assetId:version.assetId});if(asset.digest!==version.assetDigest||asset.bytes>8388608)throw Error("PREVIEW_DENIED");const bytes=await media.read({actor,projectId,receipt:asset});if(bytes.length!==asset.bytes||await authorize(actor,projectId)!==true)throw Error("PREVIEW_DENIED");return bytes;};
 const describeRender=async input=>{
  const plan=await plans.prepare(input);
  const {cutId,cutDigest,approvalRevision,profile,output}=plan;
  return {cutId,cutDigest,approvalRevision,profile,output};
 };
 const http=createProductionWorkspaceHttp({describeRender,previewAsset,authenticate,authorize,cuts,selections,approvals,jobs,recovery,assets,versions,drafts,regeneration,preparation,failureReview,quoteReview,budget,sceneReview,strict,ingest:createMediaIngestion({media})});
 return Object.freeze({media,auditStorage:createMediaStorageAudit({root,authorize,referenceLookup}),assets,versions,selections,cuts,approvals,jobs,recovery,drafts,reconciler,createScheduler:reconciler?options=>createReconciliationScheduler({...options,reconciler}):undefined,http});
}
