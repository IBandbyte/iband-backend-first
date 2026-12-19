export const COMPACT_OUTPUT=Object.freeze({width:320,height:180,reason:null});

const fittedOutputs=new Map([
 ['landscape-fit',{width:640,height:360}],
 ['portrait-fit',{width:360,height:640}],
]);

export function renderProfile(value='compact'){
 if(!['compact','source-detail','portrait-detail'].includes(value)&&!fittedOutputs.has(value))throw Error('RENDER_PROFILE_INVALID');
 return value;
}

export function renderJobKey({actor,projectId,cutId,cutDigest,expectedRevision,profile},cut){
 const key={ownerId:actor,projectId,cutId,cutDigest,approvalRevision:expectedRevision};
 const selected=renderProfile(profile);
 if(selected==='compact')return key;
 if(!cut||cut.cutId!==cutId||cut.cutDigest!==cutDigest)throw Error('RENDER_PROFILE_CUT_INVALID');
 if(selected!=='source-detail')return {...key,profile:selected};
 // Keep Compact and single-picture jobs compatible. Older multi-picture jobs rendered a fallback.
 const sequence=cut.clips.filter(clip=>clip.track==='video').length>1;
 return {...key,profile,...(sequence?{profileRevision:2}:{})};
}

export async function resolveRenderJobKey(input,cuts){
 return renderJobKey(input,renderProfile(input.profile)==='compact'?undefined:await cuts.read(input));
}

export function matchesRenderJobKey(row,key){
 return Boolean(row)&&row.profile===key.profile&&row.profileRevision===key.profileRevision&&
  Object.keys(key).every(field=>row[field]===key[field]);
}

export function verifiedDisplaySize(stream){
 const {width,height}=stream;
 const matrices=(stream.side_data_list??[]).filter(item=>item.side_data_type==='Display Matrix');
 if(stream.tags?.rotate||matrices.length>1)return null;
 if(!matrices.length)return {width,height};
 // FFprobe prints this MOV matrix with 16.16 axes and 2.30 perspective.
 // Limit the new profile to canonical quarter-turn rotations of the full frame.
 const rows=matrices[0].displaymatrix?.trim().split('\n');
 if(rows?.length!==3||rows.some(row=>!/^\s*[a-f0-9]{8}:\s+-?\d+\s+-?\d+\s+-?\d+\s*$/i.test(row)))return null;
 const [a,b,u,c,d,v,x,y,w]=rows.flatMap(row=>row.split(':')[1].trim().split(/\s+/).map(Number));
 const one=65536;
 if(u!==0||v!==0||x!==0||y!==0||w!==1073741824||
    ![a,b,c,d].every(n=>[-one,0,one].includes(n))||
    Math.abs(a)+Math.abs(b)!==one||Math.abs(c)+Math.abs(d)!==one||a*d-b*c!==one*one)return null;
 return a===0?{width:height,height:width}:{width,height};
}

export function describeRenderTimeline(clips){
 const picture=clips.map((clip,index)=>({clip,index})).filter(({clip})=>clip.track==='video')
  .sort((a,b)=>a.clip.startMs-b.clip.startMs);
 let durationMs=0;
 for(const {clip} of picture){
  if([clip.startMs,clip.inMs,clip.outMs].some(ms=>ms%40!==0)){
   return {error:'RENDER_FRAME_ALIGNMENT',reason:'Align picture starts and trims to the 25 fps grid (40 ms per frame) before rendering.'};
  }
  if(clip.startMs!==durationMs){
   return {error:'RENDER_VIDEO_GAP_OR_OVERLAP',reason:'Close picture gaps or overlaps before rendering.'};
  }
  durationMs+=clip.outMs-clip.inMs;
 }
 if(!durationMs||clips.some(clip=>clip.startMs+clip.outMs-clip.inMs>durationMs)){
  return {error:'RENDER_AUDIO_OUTSIDE_VIDEO',reason:'Keep all audio inside the picture timeline before rendering.'};
 }
 if(durationMs>120000){
  return {error:'RENDER_DURATION_LIMIT',reason:'The local renderer supports cuts up to 120 seconds.'};
 }
 return {picture,durationMs};
}

export function chooseRenderOutput(profile,timeline){
 if(timeline.error)return {...COMPACT_OUTPUT,reason:timeline.reason,renderable:false};
 const selected=renderProfile(profile);
 if(selected==='compact')return COMPACT_OUTPUT;
 const geometries=timeline.picture.map(({clip})=>clip.media.geometry);
 const fitted=fittedOutputs.get(selected);
 if(fitted){
  if(geometries.some(geometry=>!geometry?.squarePixels||!geometry.display)){
   return {...fitted,reason:'Fit exports require square pixels and an unrotated frame or a standard quarter-turn rotation.',renderable:false};
  }
  return {...fitted,fit:'contain',reason:null};
 }
 const [first]=geometries;
 if(selected==='portrait-detail'){
  const unavailable=reason=>({...COMPACT_OUTPUT,reason,renderable:false});
  if(geometries.some(geometry=>!geometry?.squarePixels||!geometry.display)){
   return unavailable('Portrait detail requires square pixels and a standard quarter-turn rotation. Compact is available.');
  }
  const {width,height}=first.display;
  if(geometries.some(({display})=>display.width!==width||display.height!==height)||width>=height||width%2||height%2){
   return unavailable('Portrait detail requires matching portrait dimensions with even widths and heights. Compact is available.');
  }
  if(width>720||height>1280){
   return unavailable('Portrait detail supports up to 720 × 1,280. Compact is available.');
  }
  return {width,height,reason:null};
 }
 let reason;
 if(geometries.every(geometry=>geometry?.display&&geometry.display.width<geometry.display.height)&&
    geometries.some(geometry=>geometry.transformed)){
  reason='Choose Portrait detail to keep the upright frame of a rotated portrait clip.';
 }else if(geometries.some(geometry=>!geometry||!geometry.squarePixels||geometry.transformed||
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
