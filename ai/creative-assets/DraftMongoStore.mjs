const key={ownerId:1,projectId:1,draftId:1};
const identity=i=>Object.fromEntries(Object.keys(key).map(k=>[k,i[k]]));
const readOptions={projection:{_id:0},readConcern:{level:'majority'},readPreference:'primary',collation:{locale:'simple'}};
const insertOptions={writeConcern:{w:'majority',j:true}};
const writeOptions={...insertOptions,collation:{locale:'simple'}};
export function createDraftMongoStore(c){
 async function ready(){if(!(await c.indexes()).some(i=>i.unique===true&&!i.sparse&&!i.partialFilterExpression&&(!i.collation||i.collation.locale==='simple')&&JSON.stringify(i.key)===JSON.stringify(key)))throw Error('DRAFT_INDEX_REQUIRED');}
 async function read(k){await ready();return c.findOne(identity(k),readOptions);}
 return Object.freeze({read,async compareAndSet(k,revision,next){await ready();try{if(revision===0)await c.insertOne({...next},insertOptions);else if((await c.replaceOne({...identity(k),revision},{...next},writeOptions)).matchedCount!==1)return null;}catch(e){const saved=await read(k);if(saved?.digest===next.digest)return saved;throw e;}return read(k);}});
}
