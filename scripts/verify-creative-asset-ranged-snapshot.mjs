import assert from 'node:assert/strict';
import {mkdtemp,open,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createImmutableMediaStore} from '../ai/creative-assets/ImmutableMediaStore.mjs';

const root=await mkdtemp(join(tmpdir(),'studio-ranged-snapshot-'));
let restore;
try{
 const pattern=Buffer.from(Array.from({length:251},(_,index)=>index));
 const bytes=Buffer.alloc(16*1024*1024,pattern);
 const scope={actor:'owner',projectId:'project'};
 const media=createImmutableMediaStore({root,authorize:async()=>true,maxSnapshots:1});
 const receipt=await media.put({...scope,kind:'video',bytes});
 const probe=await open(join(root,'probe'),'wx');
 const prototype=Object.getPrototypeOf(probe);
 await probe.close();
 const write=prototype.write;
 let written=0;
 prototype.write=async function(...args){
  const result=await Reflect.apply(write,this,args);
  written+=result.bytesWritten;
  return result;
 };
 restore=()=>{prototype.write=write;};
 const snapshot=await media.openVerified({...scope,receipt,range:'bytes=65530-200000'});
 try{
  assert.equal(snapshot.length,bytes.length);
  assert.equal(written,200000-65530+1,'narrow range wrote bytes outside the selected range');
  assert.deepEqual(await snapshot.readChunk(65530,65536),bytes.subarray(65530,131066));
  await assert.rejects(snapshot.readChunk(65529,1),{code:'MEDIA_RANGE_INVALID'});
  await assert.rejects(snapshot.readChunk(200000,2),{code:'MEDIA_RANGE_INVALID'});
 }finally{await snapshot.close();}
 written=0;
 const split=1024*1024;
 const crossing=await media.openVerified({...scope,receipt,range:`bytes=${split-9}-${split+12}`});
 try{
  assert.equal(written,22);
  assert.deepEqual(await crossing.readChunk(split-9,22),bytes.subarray(split-9,split+13));
 }finally{await crossing.close();}
 written=0;
 const invalid=await media.openVerified({...scope,receipt,range:'bytes=99999999-'});
 try{
  assert.equal(invalid.length,bytes.length);
  assert.equal(written,0);
  await assert.rejects(invalid.readChunk(0,1),{code:'MEDIA_RANGE_INVALID'});
 }finally{await invalid.close();}
 // A byte outside the requested interval still participates in the digest.
 bytes[0]=8;
 await writeFile(join(root,scope.actor,scope.projectId,'video',receipt.objectId),bytes);
 await assert.rejects(media.openVerified({...scope,receipt,range:'bytes=65530-200000'}),
  {code:'MEDIA_INTEGRITY_INVALID'});
 console.log('GREEN PRIVATE_MEDIA_RANGE_COPIES_ONLY_SELECTED_BYTES_AND_VERIFIES_WHOLE_OBJECT');
}finally{
 restore?.();
 await rm(root,{recursive:true,force:true});
}
