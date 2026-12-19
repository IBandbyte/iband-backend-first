const id=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x);
const ms=x=>Number.isSafeInteger(x)&&x>=0&&x<=86400000;
export function createTimelineDraft(){
 let clips=[],baseline="[]";
 const snapshot=()=>structuredClone(clips);
 function validate(next){const ids=new Set();if(next.length>1000)throw Error('CLIP_LIMIT');for(const c of next){if(!c||![c.clipId,c.familyId,c.versionId].every(id)||ids.has(c.clipId)||!['video','audio'].includes(c.track)||![c.startMs,c.inMs,c.outMs,c.startMs+c.outMs-c.inMs].every(ms)||c.outMs<=c.inMs)throw Error('INVALID_CLIP');ids.add(c.clipId);}const video=next.filter(c=>c.track==='video').sort((a,b)=>a.startMs-b.startMs);if(video.some((c,i)=>i&&c.startMs<video[i-1].startMs+video[i-1].outMs-video[i-1].inMs))throw Error('VIDEO_OVERLAP');return next;}
 const clean=c=>{
  if(c.sourceAudio!==undefined&&(c.track!=='video'||typeof c.sourceAudio!=='boolean'))throw Error('INVALID_CLIP_AUDIO');
  if(c.gainPercent!==undefined&&(c.track!=='audio'||!Number.isInteger(c.gainPercent)||c.gainPercent<0||c.gainPercent>100))throw Error('INVALID_CLIP_GAIN');
  return {clipId:c.clipId,familyId:c.familyId,versionId:c.versionId,track:c.track,startMs:c.startMs,inMs:c.inMs,outMs:c.outMs,...(c.sourceAudio===true?{sourceAudio:true}:{}),
   ...(c.gainPercent!==undefined&&c.gainPercent!==100?{gainPercent:c.gainPercent}:{})};
 };
 function commit(next){clips=validate(next.map(clean));return snapshot();}
 return Object.freeze({snapshot,restore(){return commit(JSON.parse(baseline));},dirty:()=>JSON.stringify(clips)!==baseline,load(next){commit(next);baseline=JSON.stringify(clips);},add(c){return commit([...clips,c]);},update(clipId,patch){if(!clips.some(c=>c.clipId===clipId))throw Error('CLIP_NOT_FOUND');return commit(clips.map(c=>c.clipId===clipId?{...c,...patch,clipId}:c));},remove(clipId){if(!clips.some(c=>c.clipId===clipId))throw Error('CLIP_NOT_FOUND');return commit(clips.filter(c=>c.clipId!==clipId));}});
}
