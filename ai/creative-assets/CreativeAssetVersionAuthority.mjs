import {createHash} from 'node:crypto';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x);
const check=(ok,code)=>{if(!ok)throw Object.assign(new Error(code),{code});};
// store.insertOrRead must enforce unique owner/project/family/version identity.
export function createCreativeAssetVersionAuthority({assets,store,authorize}){
 const authority={async read({actor,projectId,familyId,versionId}){
 check([actor,projectId,familyId,versionId].every(id),'VERSION_ID_INVALID');
 check(await authorize(actor,projectId)===true,'VERSION_ACCESS_DENIED');
 const scope={ownerId:actor,projectId,familyId,versionId};const row=await store.read(scope);
 check(row&&Object.keys(scope).every(k=>row[k]===scope[k])&&id(row.assetId),'VERSION_NOT_FOUND');
 const asset=await assets.read({actor,projectId,assetId:row.assetId});
 const record={ownerId:actor,projectId,familyId,versionId,assetId:row.assetId,parentVersionId:row.parentVersionId,kind:asset.kind,assetDigest:asset.digest};
 check((record.parentVersionId===null||id(record.parentVersionId))&&record.parentVersionId!==versionId,'VERSION_PARENT_INVALID');
 const digest=createHash('sha256').update(JSON.stringify(record)).digest('hex');
 check(row.digest===digest&&row.kind===record.kind&&row.assetDigest===record.assetDigest,'VERSION_INTEGRITY_INVALID');
 return Object.freeze({...record,digest});
 },async children({actor,projectId,familyId,parentVersionId,after=null}){
 check([actor,projectId,familyId,parentVersionId].every(id)&&(after===null||id(after)),'VERSION_ID_INVALID');
 check(await authorize(actor,projectId)===true,'VERSION_ACCESS_DENIED');
 const result=await store.children({ownerId:actor,projectId,familyId,parentVersionId,after});
 check(result.versions.every(id)&&(result.next===null||id(result.next)),'VERSION_INTEGRITY_INVALID');
 check(await authorize(actor,projectId)===true,'VERSION_ACCESS_DENIED');
 return result;
 },async append({actor,projectId,familyId,versionId,assetId,parentVersionId=null}){
 check([actor,projectId,familyId,versionId,assetId].every(id)&&(parentVersionId===null||id(parentVersionId))&&parentVersionId!==versionId,'VERSION_ID_INVALID');
 check(await authorize(actor,projectId)===true,'VERSION_ACCESS_DENIED');
 const asset=await assets.read({actor,projectId,assetId});const scope={ownerId:actor,projectId,familyId};
 if(parentVersionId!==null){let p;try{p=await authority.read({actor,projectId,familyId,versionId:parentVersionId});}catch(error){if(error.code==='VERSION_NOT_FOUND')check(false,'VERSION_PARENT_INVALID');throw error;}check(p&&Object.keys(scope).every(k=>p[k]===scope[k])&&p.versionId===parentVersionId&&p.kind===asset.kind,'VERSION_PARENT_INVALID');}
 const record={...scope,versionId,assetId,parentVersionId,kind:asset.kind,assetDigest:asset.digest};
 record.digest=createHash('sha256').update(JSON.stringify(record)).digest('hex');
 const saved=await store.insertOrRead(record);check(saved&&Object.keys(record).every(k=>saved[k]===record[k]),'VERSION_CONFLICT');return Object.freeze({...record});
 }};return Object.freeze(authority);
}
