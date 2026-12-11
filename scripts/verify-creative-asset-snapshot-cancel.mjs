import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,open,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {createConnection} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createImmutableMediaStore} from '../ai/creative-assets/ImmutableMediaStore.mjs';
import {createPrivateFilmHttp} from '../ai/creative-assets/PrivateFilmHttp.mjs';
import {createRenderRecoveryAuthority} from '../ai/creative-assets/RenderRecoveryAuthority.mjs';

const root=await mkdtemp(join(tmpdir(),'studio-snapshot-cancel-'));
const receiptInput={actor:'owner',projectId:'project',kind:'video',bytes:Buffer.alloc(8*1024*1024,7)};
const authorize=async(actor,projectId)=>actor==='owner'&&projectId==='project';
let restoreRead,server,socket,releaseRead;
try {
 const media=createImmutableMediaStore({root,authorize,maxSnapshots:1});
 const receipt=await media.put(receiptInput);
 const key={ownerId:'owner',projectId:'project',cutId:'cut',cutDigest:'a'.repeat(64),approvalRevision:1};
 const jobId=createHash('sha256').update(JSON.stringify(key)).digest('hex');
 const recovery=createRenderRecoveryAuthority({media,authorize,
  store:{read:async id=>id===jobId?{...key,jobId,state:'complete',receipt}:null},
  approvals:{assertApproved:async()=>true},
 });
 const handler=createPrivateFilmHttp({authenticate:async()=>key.ownerId,authorize,recovery,strict:true});
 const probe=await open(join(root,'probe'),'wx');
 const prototype=Object.getPrototypeOf(probe);
 await probe.close();
 const read=prototype.read;
 const barrier=new Promise(resolve=>{releaseRead=resolve;});
 let entered,requestClosed,requestDone,reads=0;
 const copying=new Promise(resolve=>{entered=resolve;});
 const closed=new Promise(resolve=>{requestClosed=resolve;});
 const finished=new Promise(resolve=>{requestDone=resolve;});
 prototype.read=async function(buffer,offset,length,position){
  if(Buffer.isBuffer(buffer)&&buffer.length>=1024*1024&&++reads===1){
   entered();
   await barrier;
  }
  return Reflect.apply(read,this,[buffer,offset,length,position]);
 };
 restoreRead=()=>{prototype.read=read;};
 server=createServer((req,res)=>{
  res.once('close',requestClosed);
  handler(req,res).then(requestDone,requestDone);
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 socket=createConnection({host:'127.0.0.1',port:server.address().port});
 await new Promise((resolve,reject)=>{socket.once('connect',resolve);socket.once('error',reject);});
 socket.write('GET /private-film/preview/project/cut?digest='+key.cutDigest+'&revision=1 HTTP/1.1\r\nHost: localhost\r\n\r\n');
 await copying;
 socket.destroy();
 await closed;
 releaseRead();
 await finished;
 assert.equal(reads,1,'disconnected request continued reading the source');
 restoreRead();
 const next=await media.openVerified({actor:key.ownerId,projectId:key.projectId,receipt});
 try{
  assert.equal(next.length,receipt.bytes);
  assert.deepEqual(await next.readChunk(0,16),receiptInput.bytes.subarray(0,16));
 }finally{await next.close();}
 console.log('GREEN CREATIVE_ASSET_DISCONNECT_STOPS_SNAPSHOT_COPY_AND_RELEASES_CAPACITY');
}finally{
 releaseRead?.();
 restoreRead?.();
 socket?.destroy();
 if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
 await rm(root,{recursive:true,force:true});
}
