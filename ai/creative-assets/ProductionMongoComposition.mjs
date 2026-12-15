import {createMediaReferenceMongoLookup} from './MediaReferenceMongoLookup.mjs';
import {createAtomicRenderCompletion} from './AtomicRenderCompletion.mjs';
import {createDraftMongoStore} from './DraftMongoStore.mjs';
import {lstat,realpath,open,unlink} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {createProductionComposition} from './ProductionComposition.mjs';
import {createCreativeAssetMongoStore} from './CreativeAssetMongoStore.mjs';
import {createCreativeAssetVersionMongoStore} from './CreativeAssetVersionMongoStore.mjs';
import {createFilmCutMongoStore} from './FilmCutMongoStore.mjs';
import {createSelectionMongoStore} from './CreatorVersionSelectionMongoStore.mjs';
import {createCutApprovalMongoStore} from './CutApprovalMongoStore.mjs';
import {createRenderJobMongoStore} from './RenderJobMongoStore.mjs';
const specs={assets:[createCreativeAssetMongoStore,{ownerId:1,projectId:1,assetId:1}],versions:[createCreativeAssetVersionMongoStore,{ownerId:1,projectId:1,familyId:1,versionId:1}],cuts:[createFilmCutMongoStore,{ownerId:1,projectId:1,cutId:1}],selections:[createSelectionMongoStore,{ownerId:1,projectId:1,familyId:1}],approvals:[createCutApprovalMongoStore,{ownerId:1,projectId:1}],jobs:[createRenderJobMongoStore,{jobId:1}]};
export async function createProductionMongoComposition({collections,root,authenticate,authorize,readGenerationContext,generationEvidence,client,mediaLimits}){
 if(typeof authenticate!=='function'||typeof authorize!=='function')throw Error('PRODUCTION_AUTH_REQUIRED');
 if(typeof root!=='string'||!root.startsWith('/')||await realpath(root)!==resolve(root))throw Error('PRIVATE_ROOT_REQUIRED');
 const stat=await lstat(root);if(!stat.isDirectory()||(stat.mode&0o077)!==0)throw Error('PRIVATE_ROOT_REQUIRED');
 const stores={};const seen=new Set();
 for(const [name,[factory,key]] of Object.entries(specs)){
 const c=collections?.[name];if(!c||seen.has(c)||['indexes','findOne',name==='jobs'||name==='selections'||name==='approvals'?'updateOne':'insertOne','insertOne'].some(m=>typeof c[m]!=='function'))throw Error('COLLECTION_REQUIRED:'+name);seen.add(c);
 if(!(await c.indexes()).some(i=>i.unique===true&&!i.sparse&&!i.partialFilterExpression&&(!i.collation||i.collation.locale==='simple')&&JSON.stringify(i.key)===JSON.stringify(key)))throw Error('INDEX_REQUIRED:'+name);
 stores[name]=factory(c);
 }
 if(!collections.drafts)throw Error('DRAFT_COLLECTION_REQUIRED');
 {const c=collections.drafts;if(seen.has(c)||['indexes','findOne','insertOne','replaceOne'].some(m=>typeof c[m]!=='function'))throw Error('DRAFT_COLLECTION_REQUIRED');stores.drafts=createDraftMongoStore(c);await stores.drafts.read({ownerId:'readiness',projectId:'readiness',draftId:'readiness'});}
 const probe=join(root,'.readiness-'+randomUUID());const f=await open(probe,'wx',0o600);try{await f.writeFile('ready');await f.sync();}finally{try{await f.close();}finally{await unlink(probe);}}
 const completeAtomic=createAtomicRenderCompletion({client,approvals:collections.approvals,jobs:collections.jobs});
 stores.jobs=Object.freeze({...stores.jobs,completeAtomic,reconcileCompletion:completeAtomic.reconcile});
 return createProductionComposition({stores,root,authenticate,authorize,readGenerationContext,generationEvidence,strict:true,mediaLimits,referenceLookup:createMediaReferenceMongoLookup(collections)});
}
