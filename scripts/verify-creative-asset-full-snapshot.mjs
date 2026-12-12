import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,open,readdir,rename,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createImmutableMediaStore} from '../ai/creative-assets/ImmutableMediaStore.mjs';
import {createPrivateFilmHttp} from '../ai/creative-assets/PrivateFilmHttp.mjs';
import {createRenderRecoveryAuthority} from '../ai/creative-assets/RenderRecoveryAuthority.mjs';

const scope={actor:'owner',projectId:'project'};
const authorize=async(actor,project)=>actor===scope.actor&&project===scope.projectId;
if(process.argv[2]==='child'){
 const media=createImmutableMediaStore({root:process.argv[3],authorize,exclusiveProcessSnapshots:true});
 const snapshot=await media.openVerified({...scope,receipt:JSON.parse(process.argv[4])});
 process.send((await snapshot.readChunk(0,1))[0]);
 await new Promise(resolve=>process.once('disconnect',resolve));
 await snapshot.close();
}else{
 const root=await mkdtemp(join(tmpdir(),'studio-full-snapshot-'));
 let restore,server,child;
 try{
  const media=createImmutableMediaStore({root,authorize,maxSnapshots:1,exclusiveProcessSnapshots:true});
  const bytes=Buffer.alloc(16*1024*1024,Buffer.from([7,9,11]));
  const receipt=await media.put({...scope,kind:'video',bytes});
  const mediaDir=join(root,scope.actor,scope.projectId,'video');
  const mediaPath=join(mediaDir,receipt.objectId);
  const probe=await open(join(root,'probe'),'wx');
  const proto=Object.getPrototypeOf(probe);
  await probe.close();
  const write=proto.write;
  let written=0;
  proto.write=async function(...args){
   const result=await Reflect.apply(write,this,args);
   written+=result.bytesWritten;
   return result;
  };
  restore=()=>{proto.write=write;};
  const first=await media.openVerified({...scope,receipt});
  try{
   assert.equal(written,0,'full snapshot rewrote all verified bytes to disk');
   await assert.rejects(media.openVerified({...scope,receipt}),{code:'MEDIA_SNAPSHOT_CAPACITY'});
   await assert.rejects(media.openVerified({...scope,actor:'foreign',receipt}),{code:'MEDIA_ACCESS_DENIED'});
   await rename(mediaPath,mediaPath+'.original');
   await writeFile(mediaPath,Buffer.alloc(bytes.length,33));
   const [a,b]=await Promise.all([first.readChunk(0,4096),first.readChunk(0,4096)]);
   a[0]=255;
   assert.deepEqual(b,bytes.subarray(0,4096));
   assert.deepEqual(await first.readChunk(0,4096),bytes.subarray(0,4096));
  }finally{await first.close();}
  restore();
  await assert.rejects(media.openVerified({...scope,receipt}),{code:'MEDIA_INTEGRITY_INVALID'});
  await rename(mediaPath+'.original',mediaPath);

  const revision=1;
  const key={ownerId:scope.actor,projectId:scope.projectId,cutId:'cut',cutDigest:'a'.repeat(64),approvalRevision:revision};
  const jobId=createHash('sha256').update(JSON.stringify(key)).digest('hex');
  let approved=true,credentialCurrent=true,interrupt;
  const recovery=createRenderRecoveryAuthority({authorize,
   store:{read:async id=>id===jobId?{...key,jobId,state:'complete',receipt}:null},
   approvals:{async assertApproved(input){assert.ok(approved&&input.expectedRevision===revision);}},
   media:{async openVerified(input){const snapshot=await media.openVerified(input);interrupt?.();return snapshot;}},
  });
  const handler=createPrivateFilmHttp({strict:true,authorize,recovery,
   authenticate:async req=>credentialCurrent&&req.headers.authorization==='Bearer owner'?scope.actor:null});
  server=createServer((req,res)=>handler(req,res));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url='http://127.0.0.1:'+server.address().port+'/private-film/preview/project/cut?digest='+key.cutDigest;
  const get=(rev,authorization='Bearer owner')=>fetch(url+'&revision='+rev,{headers:{authorization,range:'bytes=0-15'}});
  assert.equal((await get(revision+1)).status,404);
  assert.equal((await get(revision,'Bearer foreign')).status,401);
  interrupt=()=>{approved=false;};
  assert.equal((await get(revision)).status,404);
  approved=true;
  interrupt=()=>{credentialCurrent=false;};
  assert.equal((await get(revision)).status,404);
  credentialCurrent=true;
  interrupt=undefined;
  const accepted=await get(revision);
  assert.equal(accepted.status,206);
  assert.deepEqual(Buffer.from(await accepted.arrayBuffer()),bytes.subarray(0,16));

  child=fork(new URL(import.meta.url),['child',root,JSON.stringify(receipt)],{stdio:['ignore','ignore','inherit','ipc']});
  assert.equal((await once(child,'message'))[0],bytes[0]);
  await assert.rejects(media.openVerified({...scope,receipt}),{code:'MEDIA_SNAPSHOT_PROCESS_CAPACITY'});
  const exited=once(child,'exit');
  child.kill('SIGKILL');
  await exited;
  const recovered=await media.openVerified({...scope,receipt});
  try{assert.deepEqual(await recovered.readChunk(0,16),bytes.subarray(0,16));}
  finally{await recovered.close();}
  assert.deepEqual(await readdir(mediaDir),[receipt.objectId]);
  console.log('GREEN FULL_MEDIA_SNAPSHOT_NO_DISK_REWRITE_AND_PHYSICAL_AUTHORITY_BOUNDARIES');
 }finally{
  restore?.();
  if(child?.exitCode===null&&child.signalCode===null){const exited=once(child,'exit');child.kill('SIGKILL');await exited;}
  if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  await rm(root,{recursive:true,force:true});
 }
}
