const key={ownerId:1,projectId:1,familyId:1,versionId:1};
const fields=Object.keys(key);
const identity=r=>Object.fromEntries(fields.map(k=>[k,r[k]]));
const options={readConcern:{level:'majority'},readPreference:'primary'};
const fail=code=>Object.assign(new Error(code),{code});
const exactIndex=i=>i.unique===true&&!i.sparse&&!i.partialFilterExpression&&(!i.collation||i.collation.locale==='simple')&&JSON.stringify(i.key)===JSON.stringify(key);
// Provision only in an explicitly authorized isolated database or migration.
export async function provisionCreativeAssetVersionIndex(collection){return collection.createIndex(key,{unique:true,name:'creative_asset_version_identity',collation:{locale:'simple'}});}
export function createCreativeAssetVersionMongoStore(collection){
 if(!collection?.indexes||!collection?.findOne||!collection?.insertOne)throw fail('VERSION_MONGO_REQUIRED');
 async function ready(){if(!(await collection.indexes()).some(exactIndex))throw fail('VERSION_PHYSICAL_INDEX_REQUIRED');}
 async function read(r){await ready();const row=await collection.findOne(identity(r),{...options,projection:{_id:0},collation:{locale:'simple'}});return row??null;}
 async function children({ownerId,projectId,familyId,parentVersionId,after}){
  await ready();
  const query={ownerId,projectId,familyId,parentVersionId,kind:'video',...(after?{versionId:{$gt:after}}:{})};
  const rows=await collection.find(query,{...options,projection:{_id:0,versionId:1},collation:{locale:'simple'}})
   .sort({versionId:1}).limit(25).toArray();
  const versions=rows.slice(0,24).map(row=>row.versionId);
  return {versions,next:rows.length>24?versions.at(-1):null};
 }
 return Object.freeze({read,children,async insertOrRead(record){await ready();try{await collection.insertOne({...record},{writeConcern:{w:'majority',j:true}});}catch(error){const existing=await read(record);if(existing)return existing;throw error;}const saved=await read(record);if(!saved)throw fail('VERSION_DURABLE_RECEIPT_REQUIRED');return saved;}});
}
