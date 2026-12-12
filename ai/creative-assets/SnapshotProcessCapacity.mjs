import {open} from 'node:fs/promises';
import {constants as C} from 'node:fs';
import {spawn} from 'node:child_process';

// One snapshot per root across cooperating processes. Lock the root inode.
export async function acquireSnapshotProcessCapacity(root,pinned=false,{signal}={}){
 signal?.throwIfAborted();
 const dir=await open(root,C.O_RDONLY|C.O_DIRECTORY|(pinned?0:C.O_NOFOLLOW));
 try{
  signal?.throwIfAborted();
  const code=await new Promise((resolve,reject)=>{
   const helper=spawn('/usr/bin/flock',['-n','-x','3'],{stdio:['ignore','ignore','ignore',dir.fd]});
   let failure;
   const stop=error=>{
    failure??=error;
    helper.kill('SIGKILL');
   };
   const cancel=()=>stop(signal.reason);
   const timer=setTimeout(()=>stop(Error('MEDIA_SNAPSHOT_LOCK_TIMEOUT')),5000);
   helper.once('error',error=>{failure??=error;});
   helper.once('close',code=>{
    clearTimeout(timer);
    signal?.removeEventListener('abort',cancel);
    if(failure)reject(failure);
    else resolve(code);
   });
   signal?.addEventListener('abort',cancel,{once:true});
   if(signal?.aborted)cancel();
  });
  signal?.throwIfAborted();
  if(code!==0)throw Object.assign(Error('MEDIA_SNAPSHOT_PROCESS_CAPACITY'),{code:'MEDIA_SNAPSHOT_PROCESS_CAPACITY'});
  let closing;
  return ()=>closing??=dir.close();
 }catch(error){
  await dir.close();
  throw error;
 }
}
