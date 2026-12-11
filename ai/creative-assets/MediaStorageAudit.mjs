import {opendir,lstat,open} from 'node:fs/promises';
import {constants} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x);
const kinds=new Set(['image','video','audio','script','subtitle']);
// Observational only: a negative reference lookup is never deletion authority.
export function createMediaStorageAudit({root,authorize,referenceLookup:trustedLookup,maxBytes=64*1024*1024}){
 return async function audit({actor,projectId,kind,limit=100,after=null,referenceLookup:providedLookup}){
  const referenceLookup=trustedLookup??providedLookup;
  if(!id(actor)||!id(projectId)||!kinds.has(kind)||await authorize(actor,projectId)!==true)throw Error('AUDIT_ACCESS_DENIED');
  if(!Number.isSafeInteger(limit)||limit<1||limit>500||typeof referenceLookup!=='function'||(after!==null&&(typeof after!=='string'||after.length>255||after.includes('/')||after.includes('\0'))))throw Error('AUDIT_INPUT_INVALID');
  // Linux descriptor-relative traversal prevents ancestor substitution from redirecting reads.
  const handles=[];let dir=root;
  try{
   for(const part of [null,actor,projectId,kind]){
    try{const f=await open(part===null?dir:join(dir,part),constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);handles.push(f);dir=`/proc/self/fd/${f.fd}`;}catch(e){if(e.code==='ENOENT')return {entries:[],truncated:false,nextAfter:null};throw e;}
   }
   // Keep only the smallest limit+1 names beyond the cursor; memory is bounded.
   const page=[];
   for await(const entry of await opendir(dir)){
    if(after!==null&&entry.name<=after)continue;
    page.push(entry);page.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);if(page.length>limit+1)page.pop();
   }
   const entries=[];const truncated=page.length>limit;
   for(const entry of page.slice(0,limit)){
   const name=entry.name;let status='unexpected';
   if(entry.isFile()&&/^[a-f0-9-]{36}\.tmp$/.test(name))status='temporary-held';
   else if(entry.isFile()&&/^[a-f0-9]{64}$/.test(name)){
    const f=await open(join(dir,name),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);try{const s=await f.stat();if(!s.isFile()||s.size<1||s.size>maxBytes)status='integrity-failed';else{const h=createHash('sha256');let count=0;for await(const b of f.createReadStream({autoClose:false})){count+=b.length;if(count>maxBytes)break;h.update(b);}if(count!==s.size||count>maxBytes||h.digest('hex')!==name)status='integrity-failed';else{const end=await f.stat();const current=await lstat(join(dir,name));if(end.mtimeMs!==s.mtimeMs||end.ctimeMs!==s.ctimeMs||end.size!==s.size||current.ino!==s.ino||current.dev!==s.dev)throw Error('AUDIT_OBJECT_CHANGED');const ref=await referenceLookup({ownerId:actor,projectId,kind,objectId:name});status=ref===true?'referenced':ref===false?'unreferenced-candidate':'reference-unknown';}}}finally{await f.close();}
   }
   entries.push({name,status});
  }
  return {entries,truncated,nextAfter:truncated?entries.at(-1).name:null};
  }finally{for(const f of handles.reverse())await f.close();}
 };
}
