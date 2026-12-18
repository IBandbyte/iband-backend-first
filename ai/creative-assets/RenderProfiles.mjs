export const COMPACT_OUTPUT=Object.freeze({width:320,height:180,reason:null});

export function renderProfile(value='compact'){
 if(value!=='compact'&&value!=='source-detail')throw Error('RENDER_PROFILE_INVALID');
 return value;
}

export function renderJobKey({actor,projectId,cutId,cutDigest,expectedRevision,profile},cut){
 const key={ownerId:actor,projectId,cutId,cutDigest,approvalRevision:expectedRevision};
 if(renderProfile(profile)==='compact')return key;
 if(!cut||cut.cutId!==cutId||cut.cutDigest!==cutDigest)throw Error('RENDER_PROFILE_CUT_INVALID');
 // Keep Compact and single-picture jobs compatible. Older multi-picture jobs rendered a fallback.
 const sequence=cut.clips.filter(clip=>clip.track==='video').length>1;
 return {...key,profile,...(sequence?{profileRevision:2}:{})};
}

export async function resolveRenderJobKey(input,cuts){
 return renderJobKey(input,input.profile==='source-detail'?await cuts.read(input):undefined);
}

export function matchesRenderJobKey(row,key){
 return Boolean(row)&&row.profile===key.profile&&row.profileRevision===key.profileRevision&&
  Object.keys(key).every(field=>row[field]===key[field]);
}

export function describeRenderTimeline(clips){
 const picture=clips.map((clip,index)=>({clip,index})).filter(({clip})=>clip.track==='video')
  .sort((a,b)=>a.clip.startMs-b.clip.startMs);
 let durationMs=0;
 for(const {clip} of picture){
  if([clip.startMs,clip.inMs,clip.outMs].some(ms=>ms%40!==0)){
   return {error:'RENDER_FRAME_ALIGNMENT',reason:'Align picture starts and trims to the 25 fps grid (40 ms per frame) before rendering either profile.'};
  }
  if(clip.startMs!==durationMs){
   return {error:'RENDER_VIDEO_GAP_OR_OVERLAP',reason:'Close picture gaps or overlaps before rendering either profile.'};
  }
  durationMs+=clip.outMs-clip.inMs;
 }
 if(!durationMs||clips.some(clip=>clip.startMs+clip.outMs-clip.inMs>durationMs)){
  return {error:'RENDER_AUDIO_OUTSIDE_VIDEO',reason:'Keep all audio inside the picture timeline before rendering either profile.'};
 }
 if(durationMs>120000){
  return {error:'RENDER_DURATION_LIMIT',reason:'The local renderer supports cuts up to 120 seconds.'};
 }
 return {picture,durationMs};
}

export function chooseRenderOutput(profile,timeline){
 if(timeline.error)return {...COMPACT_OUTPUT,reason:timeline.reason,renderable:false};
 if(renderProfile(profile)==='compact')return COMPACT_OUTPUT;
 const geometries=timeline.picture.map(({clip})=>clip.media.geometry);
 const [first]=geometries;
 let reason;
 if(geometries.some(geometry=>!geometry||!geometry.squarePixels||geometry.transformed||
   geometry.width%2!==0||geometry.height%2!==0)){
  reason='Source detail requires unrotated picture clips with square pixels and even dimensions. Compact is available.';
 }else if(geometries.some(geometry=>geometry.width!==first.width||geometry.height!==first.height)){
  reason='Picture clips must have matching dimensions and aspect ratio for Source detail. Compact is available.';
 }else if(Math.max(first.width,first.height)>1280||Math.min(first.width,first.height)>720){
  reason='The source exceeds the local 1,280 by 720 limit (720 by 1,280 in portrait). Compact is available.';
 }else{
  return {width:first.width,height:first.height,reason:null};
 }
 return {...COMPACT_OUTPUT,reason};
}
