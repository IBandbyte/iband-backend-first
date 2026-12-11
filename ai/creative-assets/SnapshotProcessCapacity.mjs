import {open} from 'node:fs/promises';
import {constants as C} from 'node:fs';
import {spawn} from 'node:child_process';
// Conservative shared capacity: one snapshot per root across cooperating processes.
// Lock the root directory inode itself; no removable lockfile or PID reclamation.
export async function acquireSnapshotProcessCapacity(root,pinned=false){
 const dir=await open(root,C.O_RDONLY|C.O_DIRECTORY|(pinned?0:C.O_NOFOLLOW));
 try {
  const code=await new Promise((resolve,reject)=>{const p=spawn('/usr/bin/flock',['-n','-x','3'],{stdio:['ignore','ignore','ignore',dir.fd]});let failure;const timer=setTimeout(()=>{failure=Error('MEDIA_SNAPSHOT_LOCK_TIMEOUT');p.kill('SIGKILL');},5000);p.once('error',e=>{failure=e;});p.once('close',code=>{clearTimeout(timer);if(failure)reject(failure);else resolve(code);});});
  if(code!==0)throw Object.assign(Error('MEDIA_SNAPSHOT_PROCESS_CAPACITY'),{code:'MEDIA_SNAPSHOT_PROCESS_CAPACITY'});
  let closing;
  return ()=>closing??=(dir.close());
 }catch(e){await dir.close();throw e;}
}
