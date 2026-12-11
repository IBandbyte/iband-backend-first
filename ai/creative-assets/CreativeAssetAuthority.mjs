import {createHash} from 'node:crypto';
const kinds=new Set(['image','video','audio','script','subtitle']);
const id=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
function requireThat(ok,code){if(!ok)throw Object.assign(new Error(code),{code});}
// Storage adapter must independently authenticate the immutable object receipt.
export function createCreativeAssetAuthority({store,storage,authorize}){
 if(!store?.insertOrRead||!store?.read||!storage?.verifyImmutableObject||!authorize)throw new Error('ASSET_DEPENDENCIES_REQUIRED');
 async function scope(actor,projectId){requireThat(id(actor)&&id(projectId),'ASSET_SCOPE_INVALID');requireThat(await authorize(actor,projectId)===true,'ASSET_ACCESS_DENIED');}
 return Object.freeze({async register({actor,projectId,assetId,kind,receipt}){
 await scope(actor,projectId);requireThat(id(assetId)&&kinds.has(kind),'ASSET_IDENTITY_INVALID');
 const object=await storage.verifyImmutableObject({actor,projectId,receipt});
 requireThat(object?.ownerId===actor&&object?.projectId===projectId&&id(object.objectId)&&id(object.versionId)&&/^[a-f0-9]{64}$/.test(object.sha256)&&Number.isSafeInteger(object.bytes)&&object.bytes>0&&object.kind===kind,'ASSET_STORAGE_RECEIPT_INVALID');
 const record={ownerId:actor,projectId,assetId,kind,objectId:object.objectId,versionId:object.versionId,sha256:object.sha256,bytes:object.bytes};
 record.digest=createHash('sha256').update(JSON.stringify(record)).digest('hex');
 // Atomic unique identity (ownerId, projectId, assetId); no overwrite.
 const saved=await store.insertOrRead(Object.freeze(record));
 requireThat(saved&&Object.keys(record).every(k=>saved[k]===record[k]),'ASSET_IDENTITY_CONFLICT');
 return Object.freeze({...record});
 },async read({actor,projectId,assetId}){await scope(actor,projectId);requireThat(id(assetId),'ASSET_IDENTITY_INVALID');const record=await store.read({ownerId:actor,projectId,assetId});requireThat(record?.ownerId===actor&&record?.projectId===projectId&&record?.assetId===assetId,'ASSET_NOT_FOUND');const canonical={ownerId:actor,projectId,assetId,kind:record.kind,objectId:record.objectId,versionId:record.versionId,sha256:record.sha256,bytes:record.bytes};requireThat(kinds.has(canonical.kind)&&id(canonical.objectId)&&id(canonical.versionId)&&/^[a-f0-9]{64}$/.test(canonical.sha256)&&Number.isSafeInteger(canonical.bytes)&&canonical.bytes>0,'ASSET_INTEGRITY_INVALID');const digest=createHash('sha256').update(JSON.stringify(canonical)).digest('hex');requireThat(record.digest===digest,'ASSET_INTEGRITY_INVALID');return Object.freeze({...canonical,digest});}});
}
