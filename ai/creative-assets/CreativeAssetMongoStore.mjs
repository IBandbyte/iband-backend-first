const key={ownerId:1,projectId:1,assetId:1};
const fields=Object.keys(key);
const identity=r=>Object.fromEntries(fields.map(k=>[k,r[k]]));
const options={readConcern:{level:'majority'},readPreference:'primary'};
const fail=code=>Object.assign(new Error(code),{code});
const exactIndex=i=>i.unique===true&&!i.sparse&&!i.partialFilterExpression&&(!i.collation||i.collation.locale==='simple')&&JSON.stringify(i.key)===JSON.stringify(key);
// Provision only in an explicitly authorized isolated database or migration.
export async function provisionCreativeAssetIndex(collection){return collection.createIndex(key,{unique:true,name:'creative_asset_identity',collation:{locale:'simple'}});}
export function createCreativeAssetMongoStore(collection){
 if(!collection?.indexes||!collection?.findOne||!collection?.insertOne)throw fail('ASSET_MONGO_REQUIRED');
 async function ready(){if(!(await collection.indexes()).some(exactIndex))throw fail('ASSET_PHYSICAL_INDEX_REQUIRED');}
 async function read(r){await ready();const row=await collection.findOne(identity(r),{...options,projection:{_id:0},collation:{locale:'simple'}});return row??null;}
 return Object.freeze({read,async insertOrRead(record){await ready();try{await collection.insertOne({...record},{writeConcern:{w:'majority',j:true}});}catch(error){const existing=await read(record);if(existing)return existing;throw error;}const saved=await read(record);if(!saved)throw fail('ASSET_DURABLE_RECEIPT_REQUIRED');return saved;}});
}
