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

 async function normalizeClips({actor,projectId,clips},limit){
  check(Array.isArray(clips)&&clips.length>0&&clips.length<=limit,'CUT_CLIPS_INVALID');
  const normalized=[],ids=new Set();
  for(const clip of clips){
   check(clip&&[clip.clipId,clip.familyId,clip.versionId].every(id)&&!ids.has(clip.clipId)&&
    ['video','audio'].includes(clip.track)&&ms(clip.startMs)&&ms(clip.inMs)&&ms(clip.outMs)&&
    clip.outMs>clip.inMs&&ms(clip.startMs+clip.outMs-clip.inMs),'CUT_CLIP_INVALID');
   const {clipId,familyId,versionId,track,startMs,inMs,outMs,sourceAudio,gainPercent}=clip;
   check(sourceAudio===undefined||(track==='video'&&typeof sourceAudio==='boolean'),'CUT_CLIP_AUDIO_INVALID');
   check(gainPercent===undefined||(track==='audio'&&Number.isInteger(gainPercent)&&gainPercent>=0&&gainPercent<=100),
    'CUT_CLIP_GAIN_INVALID');
   ids.add(clipId);
   const version=await versions.read({ownerId:actor,projectId,familyId,versionId});
   check(version&&version.ownerId===actor&&version.projectId===projectId&&version.familyId===familyId&&
    version.versionId===versionId&&version.kind===track&&/^[a-f0-9]{64}$/.test(version.digest),'CUT_VERSION_INVALID');
   normalized.push({clipId,familyId,versionId,versionDigest:version.digest,track,startMs,inMs,outMs,
    ...(sourceAudio===true?{sourceAudio:true}:{}),
    ...(gainPercent!==undefined&&gainPercent!==100?{gainPercent}:{})});
  }
  const picture=normalized.filter(c=>c.track==='video').sort((a,b)=>a.startMs-b.startMs);
  check(picture.length>0&&picture.every((c,i)=>i===0||c.startMs>=picture[i-1].startMs+picture[i-1].outMs-picture[i-1].inMs),
   'CUT_VIDEO_OVERLAP');
  return normalized;
 }
 async function preview(input){
  const {actor,projectId}=input;
  check([actor,projectId].every(id)&&await authorize(actor,projectId)===true,'CUT_ACCESS_DENIED');
  return {clips:await normalizeClips(input,32)};
 }
 async function save(input){
  const key=await scope(input);
  const displayName=normalizeCutDisplayName(input.displayName);
  const {parentCutId=null}=input;
  check(parentCutId===null||(id(parentCutId)&&parentCutId!==key.cutId),'CUT_PARENT_INVALID');
  if(parentCutId!==null)await read({...input,cutId:parentCutId});
  const clips=await normalizeClips(input,1000);
  const body={...key,parentCutId,clips,...(displayName===null?{}:{displayName})};
  const record={...body,cutDigest:digest(body)};
  const saved=await store.insertOrRead(structuredClone(record));
  check(saved&&JSON.stringify(saved)===JSON.stringify(record),'CUT_CONFLICT');
  return structuredClone(record);
 }
 return Object.freeze({read,list,save,preview});
}
