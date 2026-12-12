import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createImmutableMediaStore} from '../ai/creative-assets/ImmutableMediaStore.mjs';

const root=await mkdtemp(join(tmpdir(),'studio-snapshot-lock-cancel-'));
const spawn=childProcess.spawn;
let pausedChild,clock,opening;
try{
 const bytes=Buffer.alloc(2048,9);
 const scope={actor:'owner',projectId:'project'};
 const media=createImmutableMediaStore({root,authorize:async()=>true,maxSnapshots:1,exclusiveProcessSnapshots:true});
 const receipt=await media.put({...scope,kind:'video',bytes});
 let entered;
 const started=new Promise(resolve=>{entered=resolve;});
 const controller=new AbortController();
 childProcess.spawn=(executable,args,options)=>{
  if(executable!=='/usr/bin/flock'||pausedChild)return spawn(executable,args,options);
  // Stop this test-owned helper before it acquires the real file lock.
  pausedChild=spawn('/bin/sh',['-c','kill -STOP $$; exec "$@"','sh',executable,...args],options);
  pausedChild.once('spawn',entered);
  return pausedChild;
 };
 syncBuiltinESMExports();
 opening=media.openVerified({...scope,receipt,signal:controller.signal});
 const outcome=opening.then(snapshot=>({snapshot}),error=>({error}));
 await started;
 controller.abort();
 const grace=new Promise(resolve=>{clock=setTimeout(()=>resolve(null),750);});
 const result=await Promise.race([outcome,grace]);
 assert.ok(result,'cancelled snapshot kept waiting for the lock helper');
 assert.equal(result.error?.name,'AbortError');
 assert.equal(pausedChild.signalCode,'SIGKILL');
 const next=await media.openVerified({...scope,receipt});
 try{assert.deepEqual(await next.readChunk(0,bytes.length),bytes);}
 finally{await next.close();}
 console.log('GREEN CREATIVE_ASSET_CANCELLED_LOCK_HELPER_EXITS_AND_CAPACITY_REOPENS');
}finally{
 clearTimeout(clock);
 childProcess.spawn=spawn;
 syncBuiltinESMExports();
 pausedChild?.kill('SIGKILL');
 const snapshot=await opening?.catch(()=>null);
 await snapshot?.close();
 await rm(root,{recursive:true,force:true});
}
