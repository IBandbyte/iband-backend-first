const id=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x);
export function createMediaReferenceMongoLookup({assets,jobs}){
 if(typeof assets?.findOne!=='function'||typeof jobs?.findOne!=='function')throw Error('REFERENCE_COLLECTION_REQUIRED');
 const options={readConcern:{level:'majority'},readPreference:'primary',projection:{_id:1},collation:{locale:'simple'},maxTimeMS:5000};
 return async ({ownerId,projectId,kind,objectId})=>{
 if(!id(ownerId)||!id(projectId)||!['image','video','audio','script','subtitle'].includes(kind)||!/^[a-f0-9]{64}$/.test(objectId))throw Error('REFERENCE_SCOPE_INVALID');
 if(await assets.findOne({ownerId,projectId,kind,objectId},options))return true;
 if(await jobs.findOne({ownerId,projectId,'receipt.ownerId':ownerId,'receipt.projectId':projectId,'receipt.kind':kind,'receipt.objectId':objectId},options))return true;
 // Separate majority reads are not a consistent cross-collection snapshot.
 return undefined;
 };
}
