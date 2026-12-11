const key={ownerId:1,projectId:1,familyId:1};
const fail=code=>Object.assign(new Error(code),{code});
const identity=r=>Object.fromEntries(Object.keys(key).map(k=>[k,r[k]]));
const readOptions={readConcern:{level:'majority'},readPreference:'primary',projection:{_id:0},collation:{locale:'simple'}};
const insertOptions={writeConcern:{w:'majority',j:true}};
const writeOptions={...insertOptions,collation:{locale:'simple'}};
export async function provisionSelectionIndex(c){return c.createIndex(key,{unique:true,name:'creator_version_selection',collation:{locale:'simple'}});}
export function createSelectionMongoStore(c){
 async function ready(){if(!(await c.indexes()).some(i=>i.unique===true&&!i.sparse&&!i.partialFilterExpression&&(!i.collation||i.collation.locale==='simple')&&JSON.stringify(i.key)===JSON.stringify(key)))throw fail('SELECTION_PHYSICAL_INDEX_REQUIRED');}
 async function read(k){await ready();return c.findOne(identity(k),readOptions);}
 return Object.freeze({read,async compareAndSet(k,revision,next){await ready();try{if(revision===0)await c.insertOne({...next},insertOptions);else{const r=await c.updateOne({...identity(k),revision},{$set:{versionId:next.versionId,versionDigest:next.versionDigest,revision:next.revision}},writeOptions);if(r.matchedCount!==1)return null;}}catch(error){const saved=await read(k);if(saved&&Object.keys(next).every(k=>saved[k]===next[k]))return saved;throw error;}return read(k);}});
}
