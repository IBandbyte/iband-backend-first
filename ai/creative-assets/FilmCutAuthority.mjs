import {createHash} from 'node:crypto';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x);
const check=(ok,code)=>{if(!ok)throw Object.assign(new Error(code),{code});};
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const ms=x=>Number.isSafeInteger(x)&&x>=0&&x<=86400000;
export function normalizeCutDisplayName(value) {
 if(value===undefined)return null;
 check(typeof value==='string'&&value.length<=80&&!/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(value),'CUT_NAME_INVALID');
 const name=value.trim();
 check(name.length>0,'CUT_NAME_INVALID');
 return name;
}
export function createFilmCutAuthority({versions,store,authorize}){
 async function scope({actor,projectId,cutId}){check([actor,projectId,cutId].every(id),'CUT_ID_INVALID');check(await authorize(actor,projectId)===true,'CUT_ACCESS_DENIED');return {ownerId:actor,projectId,cutId};}
 async function read(input){const key=await scope(input);const r=await store.read(key);check(r&&Object.keys(key).every(k=>r[k]===key[k]),'CUT_NOT_FOUND');const {cutDigest,...body}=r;check(digest(body)===cutDigest,'CUT_INTEGRITY_INVALID');return structuredClone(r);}
 async function list({actor,projectId,after}) {
  check([actor,projectId].every(id)&&(after===undefined||id(after)),'CUT_LIST_INPUT_INVALID');
  check(await authorize(actor,projectId)===true,'CUT_ACCESS_DENIED');
  const pageSize=20;
  const rows=await store.list({ownerId:actor,projectId},after,pageSize+1);
  const cuts=rows.slice(0,pageSize).map(({ownerId,projectId:rowProject,cutId,cutDigest,displayName})=>{
   check(ownerId===actor&&rowProject===projectId&&id(cutId)&&/^[a-f0-9]{64}$/.test(cutDigest),'CUT_LIST_INTEGRITY_INVALID');
   return {cutId,cutDigest,displayName:normalizeCutDisplayName(displayName)};
  });
  return {projectId,cuts,next:rows.length>pageSize?cuts.at(-1).cutId:null};
 }
 return Object.freeze({read,list,async save(input){const key=await scope(input);const displayName=normalizeCutDisplayName(input.displayName);const {parentCutId=null,clips}=input;check(parentCutId===null||(id(parentCutId)&&parentCutId!==key.cutId),'CUT_PARENT_INVALID');if(parentCutId!==null)await read({...input,cutId:parentCutId});check(Array.isArray(clips)&&clips.length>0&&clips.length<=1000,'CUT_CLIPS_INVALID');const normalized=[];const ids=new Set();for(const c of clips){check(c&&[c.clipId,c.familyId,c.versionId].every(id)&&!ids.has(c.clipId)&&['video','audio'].includes(c.track)&&ms(c.startMs)&&ms(c.inMs)&&ms(c.outMs)&&c.outMs>c.inMs&&ms(c.startMs+c.outMs-c.inMs),'CUT_CLIP_INVALID');ids.add(c.clipId);const v=await versions.read({ownerId:key.ownerId,projectId:key.projectId,familyId:c.familyId,versionId:c.versionId});check(v&&v.ownerId===key.ownerId&&v.projectId===key.projectId&&v.familyId===c.familyId&&v.versionId===c.versionId&&v.kind===c.track&&/^[a-f0-9]{64}$/.test(v.digest),'CUT_VERSION_INVALID');normalized.push({clipId:c.clipId,familyId:c.familyId,versionId:c.versionId,versionDigest:v.digest,track:c.track,startMs:c.startMs,inMs:c.inMs,outMs:c.outMs});}const video=normalized.filter(c=>c.track==='video').sort((a,b)=>a.startMs-b.startMs);check(video.length>0&&video.every((c,i)=>i===0||c.startMs>=video[i-1].startMs+video[i-1].outMs-video[i-1].inMs),'CUT_VIDEO_OVERLAP');const body={...key,parentCutId,clips:normalized,...(displayName===null?{}:{displayName})};const record={...body,cutDigest:digest(body)};const saved=await store.insertOrRead(structuredClone(record));check(saved&&JSON.stringify(saved)===JSON.stringify(record),'CUT_CONFLICT');return structuredClone(record);}});
}
