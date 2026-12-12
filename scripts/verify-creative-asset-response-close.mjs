import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {createConnection} from 'node:net';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createImmutableMediaStore} from '../ai/creative-assets/ImmutableMediaStore.mjs';
import {createPrivateFilmHttp} from '../ai/creative-assets/PrivateFilmHttp.mjs';

const root=await mkdtemp(join(tmpdir(),'studio-snapshot-close-order-'));
let server,socket,reportClose;
try{
 const scope={actor:'owner',projectId:'project'};
 const media=createImmutableMediaStore({root,authorize:async()=>true,maxSnapshots:1});
 const receipt=await media.put({...scope,kind:'video',bytes:Buffer.alloc(16*1024*1024,7)});
 let held,destroyed,finished,closed=0;
 const terminalEventHeld=new Promise(resolve=>{held=resolve;});
 const responseDestroyed=new Promise(resolve=>{destroyed=resolve;});
 const requestFinished=new Promise(resolve=>{finished=resolve;});
 const handler=createPrivateFilmHttp({strict:true,deliveryTimeoutMs:300,
  authenticate:async()=>scope.actor,authorize:async()=>true,
  recovery:{
   async openExport(){
    const snapshot=await media.openVerified({...scope,receipt});
    return {...snapshot,async close(){await snapshot.close();closed++;}};
   },
   async assertExportCurrent(){return true;},
  },
 });
 server=createServer((req,res)=>{
  const emit=res.emit;
  // Delay only server-side delivery of the real socket close notification.
  res.emit=function(event,...args){
   if(event==='close'){
    res.emit=emit;
    reportClose=()=>Reflect.apply(emit,res,[event,...args]);
    held();
    return true;
   }
   return Reflect.apply(emit,this,[event,...args]);
  };
  const destroy=res.destroy;
  res.destroy=function(...args){destroyed();return Reflect.apply(destroy,this,args);};
  handler(req,res).then(finished,finished);
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 socket=createConnection({host:'127.0.0.1',port:server.address().port});
 await new Promise((resolve,reject)=>{socket.once('connect',resolve);socket.once('error',reject);});
 socket.pause();
 socket.write('GET /private-film/preview/project/cut?digest='+'a'.repeat(64)+'&revision=1 HTTP/1.1\r\nHost: localhost\r\n\r\n');
 await responseDestroyed;
 await terminalEventHeld;
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(closed,0,'snapshot capacity released before the response close notification');
 await assert.rejects(media.openVerified({...scope,receipt}),{code:'MEDIA_SNAPSHOT_CAPACITY'});
 reportClose();
 reportClose=undefined;
 await requestFinished;
 assert.equal(closed,1);
 const next=await media.openVerified({...scope,receipt});
 try{assert.equal((await next.readChunk(0,1))[0],7);}
 finally{await next.close();}
 console.log('GREEN PRIVATE_MEDIA_RESPONSE_CLOSE_PRECEDES_SNAPSHOT_CAPACITY_RELEASE');
}finally{
 reportClose?.();
 socket?.destroy();
 if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
 await rm(root,{recursive:true,force:true});
}
