const key={ownerId:1,projectId:1,cutId:1};
const fields=Object.keys(key);
const identity=r=>Object.fromEntries(fields.map(k=>[k,r[k]]));
const options={readConcern:{level:'majority'},readPreference:'primary'};
const fail=code=>Object.assign(new Error(code),{code});
const exactIndex=i=>i.unique===true&&!i.sparse&&!i.partialFilterExpression&&(!i.collation||i.collation.locale==='simple')&&JSON.stringify(i.key)===JSON.stringify(key);
// Provision only in an explicitly authorized isolated database or migration.
export async function provisionFilmCutIndex(collection){return collection.createIndex(key,{unique:true,name:'film_cut_identity',collation:{locale:'simple'}});}
export function createFilmCutMongoStore(collection){
 if(!collection?.indexes||!collection?.findOne||!collection?.insertOne)throw fail('CUT_MONGO_REQUIRED');
 async function ready(){if(!(await collection.indexes()).some(exactIndex))throw fail('CUT_PHYSICAL_INDEX_REQUIRED');}
 async function read(r){await ready();const row=await collection.findOne(identity(r),{...options,projection:{_id:0},collation:{locale:'simple'}});return row??null;}
 async function list({ownerId,projectId},after,limit){
  await ready();
  const query={ownerId,projectId,...(after===undefined?{}:{cutId:{$gt:after}})};
  return collection.find(query,{...options,collation:{locale:'simple'},
   projection:{_id:0,ownerId:1,projectId:1,cutId:1,cutDigest:1,displayName:1}})
   .sort({cutId:1}).limit(limit).toArray();
 }
 return Object.freeze({read,list,async insertOrRead(record){await ready();try{await collection.insertOne({...record},{writeConcern:{w:'majority',j:true}});}catch(error){const existing=await read(record);if(existing)return existing;throw error;}const saved=await read(record);if(!saved)throw fail('CUT_DURABLE_RECEIPT_REQUIRED');return saved;}});
}
