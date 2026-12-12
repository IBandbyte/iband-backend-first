import {privateFilmRange} from './PrivateFilmRange.mjs';
import {acquireSnapshotProcessCapacity} from './SnapshotProcessCapacity.mjs';
import {createHash,randomUUID} from 'node:crypto';
import {mkdir,open,link,unlink,lstat,statfs} from 'node:fs/promises';
import {constants as C} from 'node:fs';
import {join,resolve} from 'node:path';
// Internal snapshot copies use a bounded buffer. Delivery still reads at most 64 KiB.
const SNAPSHOT_COPY_BUFFER_BYTES=1024*1024;
// Independent process-wide cap. Larger or simultaneous full reads use
// the existing unlinked-file path and keep their original reservations.
const MEMORY_SNAPSHOT_CAPACITY=16*1024*1024;
let memorySnapshotBytes=0;
const hash=b=>createHash('sha256').update(b).digest('hex');
const id=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x);
const kinds=new Set(['image','video','audio','script','subtitle']);
const check=(ok,code)=>{if(!ok)throw Object.assign(new Error(code),{code});};
export function createImmutableMediaStore({root,maxBytes=64*1024*1024,maxSnapshotBytes=4*maxBytes,maxSnapshots=4,minFreeBytes=64*1024*1024,exclusiveProcessSnapshots=false,snapshotAuthTimeoutMs=10000,maxPublications=4,publicationAuthTimeoutMs=10000,maxRetrievals=4,retrievalAuthTimeoutMs=10000,authorize}){
 check(typeof root==='string'&&root.startsWith('/')&&typeof authorize==='function'&&Number.isSafeInteger(maxBytes)&&maxBytes>0,'MEDIA_CONFIG_INVALID');root=resolve(root);
 check(Number.isSafeInteger(maxSnapshotBytes)&&maxSnapshotBytes>0&&Number.isSafeInteger(maxSnapshots)&&maxSnapshots>0,'MEDIA_SNAPSHOT_CONFIG_INVALID');
 check(Number.isSafeInteger(minFreeBytes)&&minFreeBytes>=0,'MEDIA_SNAPSHOT_CONFIG_INVALID');
 check(Number.isSafeInteger(snapshotAuthTimeoutMs)&&snapshotAuthTimeoutMs>0&&snapshotAuthTimeoutMs<=60000,'MEDIA_SNAPSHOT_CONFIG_INVALID');
 check(Number.isSafeInteger(maxPublications)&&maxPublications>0&&maxPublications<=32,'MEDIA_PUBLICATION_CONFIG_INVALID');
 check(Number.isSafeInteger(publicationAuthTimeoutMs)&&publicationAuthTimeoutMs>0&&publicationAuthTimeoutMs<=60000,'MEDIA_PUBLICATION_CONFIG_INVALID');
 check(Number.isSafeInteger(maxRetrievals)&&maxRetrievals>0&&maxRetrievals<=32&&Number.isSafeInteger(retrievalAuthTimeoutMs)&&retrievalAuthTimeoutMs>0&&retrievalAuthTimeoutMs<=60000,'MEDIA_RETRIEVAL_CONFIG_INVALID');
 let retrievalCount=0;
 async function boundedRetrieval(actor,projectId,fn){check(retrievalCount<maxRetrievals,'MEDIA_RETRIEVAL_CAPACITY');retrievalCount++;let timer,expired=false;const authorization=Promise.resolve().then(()=>scope(actor,projectId));try{await Promise.race([authorization,new Promise((_,reject)=>{timer=setTimeout(()=>{expired=true;reject(Object.assign(Error('MEDIA_RETRIEVAL_AUTH_TIMEOUT'),{code:'MEDIA_RETRIEVAL_AUTH_TIMEOUT'}));},retrievalAuthTimeoutMs);})]);clearTimeout(timer);return await fn();}finally{clearTimeout(timer);if(expired)authorization.then(()=>{retrievalCount--;},()=>{retrievalCount--;});else retrievalCount--;}}
 let reservedBytes=0, reservedCount=0, openingCount=0, publicationCount=0;
 async function scope(actor,projectId){check(id(actor)&&id(projectId)&&await authorize(actor,projectId)===true,'MEDIA_ACCESS_DENIED');}
 async function within(actor,projectId,kind,create,fn){const handles=[];let dir='/',result,failure;try{
 for(const part of [...root.split('/').filter(Boolean),actor,projectId,kind]){const path=join(dir,part);if(create){try{await mkdir(path,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}const parent=handles.at(-1);if(parent)await parent.sync();else{const top=await open('/',C.O_RDONLY|C.O_DIRECTORY);try{await top.sync();}finally{await top.close();}}}const f=await open(path,C.O_RDONLY|C.O_DIRECTORY|C.O_NOFOLLOW);handles.push(f);dir=`/proc/self/fd/${f.fd}`;}
 result=await fn(dir,handles.at(-1),handles[root.split("/").filter(Boolean).length-1],async()=>{for(const handle of [...handles].reverse())await handle.sync();const top=await open("/",C.O_RDONLY|C.O_DIRECTORY);try{await top.sync();}finally{await top.close();}});}catch(e){failure=e;}const errors=[];for(const f of handles.reverse()){try{await f.close();}catch(e){errors.push(e);}}if(errors.length){if(typeof result?.close==='function'){try{await result.close();}catch(e){errors.push(e);}}throw new AggregateError(failure?[failure,...errors]:errors,'MEDIA_DIRECTORY_CLOSE_FAILED');}if(failure)throw failure;return result;}
 async function readObject(dir,objectId){const path=join(dir,objectId),f=await open(path,C.O_RDONLY|C.O_NOFOLLOW|C.O_NONBLOCK);try{const s=await f.stat();check(s.isFile()&&s.size>0&&s.size<=maxBytes,'MEDIA_INTEGRITY_INVALID');const bytes=Buffer.alloc(s.size);let offset=0;while(offset<bytes.length){const {bytesRead}=await f.read(bytes,offset,bytes.length-offset,offset);check(bytesRead>0,'MEDIA_INTEGRITY_INVALID');offset+=bytesRead;}const end=await f.stat(),current=await lstat(path);check(end.size===s.size&&end.mtimeMs===s.mtimeMs&&end.ctimeMs===s.ctimeMs&&current.ino===s.ino&&current.dev===s.dev&&hash(bytes)===objectId,'MEDIA_INTEGRITY_INVALID');return bytes;}finally{await f.close();}}
 async function verifyBounded({actor,projectId,receipt},durable=false){receipt=Object.freeze({kind:receipt?.kind,objectId:receipt?.objectId,versionId:receipt?.versionId});check(kinds.has(receipt?.kind)&&/^[a-f0-9]{64}$/.test(receipt?.objectId)&&receipt.versionId===receipt.objectId,'MEDIA_RECEIPT_INVALID');return boundedRetrieval(actor,projectId,()=>within(actor,projectId,receipt.kind,false,async (dir,leaf,rootHandle,syncDirectories)=>{const path=join(dir,receipt.objectId),f=await open(path,C.O_RDONLY|C.O_NOFOLLOW|C.O_NONBLOCK);try{const s=await f.stat({bigint:true});check(s.isFile()&&s.size>0n&&s.size<=BigInt(maxBytes),'MEDIA_INTEGRITY_INVALID');const h=createHash('sha256'),buf=Buffer.alloc(65536);let offset=0;while(offset<Number(s.size)){const {bytesRead}=await f.read(buf,0,Math.min(buf.length,Number(s.size)-offset),offset);check(bytesRead>0,'MEDIA_INTEGRITY_INVALID');h.update(buf.subarray(0,bytesRead));offset+=bytesRead;}if(durable){await f.sync();await syncDirectories();}const end=await f.stat({bigint:true}),current=await lstat(path,{bigint:true});check(['size','mtimeNs','ctimeNs','ino','dev'].every(k=>end[k]===s[k]&&current[k]===s[k])&&h.digest('hex')===receipt.objectId,'MEDIA_INTEGRITY_INVALID');return Object.freeze({ownerId:actor,projectId,kind:receipt.kind,objectId:receipt.objectId,versionId:receipt.objectId,sha256:receipt.objectId,bytes:offset});}finally{await f.close();}}));}
 // Verify a private copy before exposing bytes. Neither the media path
 // nor a caller can modify bytes held in a verified snapshot.
 async function openVerified({actor,projectId,receipt,signal,range}){signal?.throwIfAborted();receipt=Object.freeze({kind:receipt?.kind,objectId:receipt?.objectId,versionId:receipt?.versionId});check(kinds.has(receipt.kind)&&/^[a-f0-9]{64}$/.test(receipt.objectId)&&receipt.versionId===receipt.objectId,'MEDIA_RECEIPT_INVALID');check(openingCount<maxSnapshots,'MEDIA_SNAPSHOT_CAPACITY');openingCount++;let timer,expired=false;const authorization=Promise.resolve().then(()=>scope(actor,projectId));try{await Promise.race([authorization,new Promise((_,reject)=>{timer=setTimeout(()=>{expired=true;reject(Object.assign(Error('MEDIA_SNAPSHOT_AUTH_TIMEOUT'),{code:'MEDIA_SNAPSHOT_AUTH_TIMEOUT'}));},snapshotAuthTimeoutMs);})]);clearTimeout(timer);signal?.throwIfAborted();return await openVerifiedScoped({actor,projectId,receipt,signal,range});}finally{clearTimeout(timer);if(expired){authorization.then(()=>{openingCount--;},()=>{openingCount--;});}else openingCount--;}}

 async function openVerifiedScoped({actor,projectId,receipt,signal,range}){
  check(kinds.has(receipt?.kind)&&/^[a-f0-9]{64}$/.test(receipt?.objectId)&&receipt.versionId===receipt.objectId,'MEDIA_RECEIPT_INVALID');
  return within(actor,projectId,receipt.kind,false,async (dir,leaf,rootHandle)=>{
   signal?.throwIfAborted();
   const path=join(dir,receipt.objectId);
   const source=await open(path,C.O_RDONLY|C.O_NOFOLLOW|C.O_NONBLOCK);
   let processRelease,snapshot,memory,reservation=0,memoryReservation=0,handedOff=false,sourceClosed=false;
   const release=async()=>{
    if(memoryReservation){memory=null;memorySnapshotBytes-=memoryReservation;memoryReservation=0;}
    if(processRelease){await processRelease();processRelease=null;}
    if(reservation){reservedBytes-=reservation;reservedCount--;reservation=0;}
   };
   try{
    const initial=await source.stat({bigint:true});
    check(initial.isFile()&&initial.size>0n&&initial.size<=BigInt(maxBytes),'MEDIA_INTEGRITY_INVALID');
    const length=Number(initial.size);
    const selection=privateFilmRange(range,length);
    // Keep the whole-object reservation, even when writing a smaller slice.
    check(reservedCount<maxSnapshots&&length<=maxSnapshotBytes-reservedBytes,'MEDIA_SNAPSHOT_CAPACITY');
    reservation=length;
    reservedBytes+=reservation;
    reservedCount++;
    if(exclusiveProcessSnapshots)processRelease=await acquireSnapshotProcessCapacity(`/proc/self/fd/${rootHandle.fd}`,true,{signal});
    signal?.throwIfAborted();
    const fs=await statfs(dir,{bigint:true});
    check(fs.bavail*fs.bsize>=BigInt(minFreeBytes)+BigInt(reservedBytes),'MEDIA_SNAPSHOT_DISK_CAPACITY');
    const digest=createHash('sha256');
    if(range===undefined&&length<=MEMORY_SNAPSHOT_CAPACITY-memorySnapshotBytes){
     memoryReservation=length;
     memorySnapshotBytes+=length;
     memory=Buffer.alloc(length);
     let offset=0;
     while(offset<length){
      signal?.throwIfAborted();
      const {bytesRead}=await source.read(memory,offset,length-offset,offset);
      check(bytesRead>0,'MEDIA_INTEGRITY_INVALID');
      offset+=bytesRead;
     }
     signal?.throwIfAborted();
     digest.update(memory);
    }else{
     const tmp=join(dir,randomUUID()+'.tmp');
     snapshot=await open(tmp,'wx+',0o600);
     await unlink(tmp);
     const buffer=Buffer.alloc(SNAPSHOT_COPY_BUFFER_BYTES);
     let offset=0;
     while(offset<length){
      signal?.throwIfAborted();
      const {bytesRead}=await source.read(buffer,0,Math.min(buffer.length,length-offset),offset);
      check(bytesRead>0,'MEDIA_INTEGRITY_INVALID');
      digest.update(buffer.subarray(0,bytesRead));
      if(selection){
       let position=Math.max(offset,selection.start);
       const end=Math.min(offset+bytesRead,selection.end+1);
       while(position<end){
        signal?.throwIfAborted();
        const result=await snapshot.write(buffer,position-offset,end-position,position-selection.start);
        check(result.bytesWritten>0,'MEDIA_INTEGRITY_INVALID');
        position+=result.bytesWritten;
       }
      }
      offset+=bytesRead;
     }
    }
    const final=await source.stat({bigint:true}),current=await lstat(path,{bigint:true});
    check(['size','mtimeNs','ctimeNs','ino','dev'].every(k=>final[k]===initial[k]&&current[k]===initial[k])&&
     digest.digest('hex')===receipt.objectId,'MEDIA_INTEGRITY_INVALID');
    await source.close();
    sourceClosed=true;
    signal?.throwIfAborted();
    const file=snapshot;
    snapshot=null;
    handedOff=true;
    let closed=false,closing;
    const pending=new Set();
    return Object.freeze({
     length,
     async readChunk(start,size){
      check(!closed&&selection&&Number.isSafeInteger(start)&&Number.isSafeInteger(size)&&
       start>=selection.start&&size>0&&size<=65536&&size<=selection.end-start+1,'MEDIA_RANGE_INVALID');
      check(pending.size<32,'MEDIA_SNAPSHOT_READ_CAPACITY');
      const task=(async()=>{
       if(memory)return Buffer.from(memory.subarray(start,start+size));
       const bytes=Buffer.alloc(size);
       let read=0;
       while(read<size){
        const result=await file.read(bytes,read,size-read,start-selection.start+read);
        check(result.bytesRead>0,'MEDIA_INTEGRITY_INVALID');
        read+=result.bytesRead;
       }
       return bytes;
      })();
      pending.add(task);
      try{return await task;}finally{pending.delete(task);}
     },
     async close(){
      if(!closing){closed=true;closing=Promise.allSettled([...pending]).then(()=>file?.close()).then(release);}
      return closing;
     },
    });
   }finally{
    try{if(!sourceClosed)await source.close();}
    finally{
     if(!handedOff){if(snapshot)await snapshot.close();await release();}
    }
   }
  });
 }
 function receiptFor(actor,projectId,kind,objectId,bytes){return Object.freeze({ownerId:actor,projectId,kind,objectId,versionId:objectId,sha256:objectId,bytes:bytes.length});}
 async function load({actor,projectId,receipt}){receipt=Object.freeze({kind:receipt?.kind,objectId:receipt?.objectId,versionId:receipt?.versionId});check(kinds.has(receipt?.kind)&&/^[a-f0-9]{64}$/.test(receipt?.objectId)&&receipt.versionId===receipt.objectId,'MEDIA_RECEIPT_INVALID');return boundedRetrieval(actor,projectId,()=>within(actor,projectId,receipt.kind,false,dir=>readObject(dir,receipt.objectId)));}
 return Object.freeze({verifyImmutableObject:verifyBounded,confirmDurableObject:input=>verifyBounded(input,true),openVerified,read:load,async put({actor,projectId,kind,bytes}){check(kinds.has(kind)&&Buffer.isBuffer(bytes)&&bytes.length>0&&bytes.length<=maxBytes,'MEDIA_INPUT_INVALID');check(publicationCount<maxPublications,'MEDIA_PUBLICATION_CAPACITY');publicationCount++;let timer,expired=false,authorization;try{bytes=Buffer.from(bytes);authorization=Promise.resolve().then(()=>scope(actor,projectId));await Promise.race([authorization,new Promise((_,reject)=>{timer=setTimeout(()=>{expired=true;reject(Object.assign(Error('MEDIA_PUBLICATION_AUTH_TIMEOUT'),{code:'MEDIA_PUBLICATION_AUTH_TIMEOUT'}));},publicationAuthTimeoutMs);})]);clearTimeout(timer);const objectId=hash(bytes);return await within(actor,projectId,kind,true,async(dir,d)=>{const tmp=join(dir,randomUUID()+'.tmp');const f=await open(tmp,'wx',0o600);try{try{await f.writeFile(bytes);await f.sync();}finally{await f.close();}try{await link(tmp,join(dir,objectId));}catch(e){if(e.code!=='EEXIST')throw e;}await d.sync();}finally{await unlink(tmp);await d.sync();}return receiptFor(actor,projectId,kind,objectId,await readObject(dir,objectId));});}finally{clearTimeout(timer);if(expired)authorization.then(()=>{publicationCount--;},()=>{publicationCount--;});else publicationCount--;}}});
}
