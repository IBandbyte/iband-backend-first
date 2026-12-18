export const COMPACT_OUTPUT=Object.freeze({width:320,height:180,reason:null});

export function renderProfile(value='compact'){
 if(value!=='compact'&&value!=='source-detail')throw Error('RENDER_PROFILE_INVALID');
 return value;
}

export function renderProfileFields(value){
 return renderProfile(value)==='compact'?{}:{profile:value};
}

// Keep the legacy compact job key byte-for-byte compatible.
export function renderJobKey({actor,projectId,cutId,cutDigest,expectedRevision,profile}){
 return {ownerId:actor,projectId,cutId,cutDigest,approvalRevision:expectedRevision,
  ...renderProfileFields(profile)};
}

export function matchesRenderJobKey(row,key){
 return Boolean(row)&&row.profile===key.profile&&Object.keys(key).every(field=>row[field]===key[field]);
}

export function chooseRenderOutput(profile,clips){
 if(renderProfile(profile)==='compact')return COMPACT_OUTPUT;
 const picture=clips.filter(clip=>clip.track==='video');
 const geometry=picture[0]?.media.geometry;
 let reason;
 if(picture.length!==1){
  reason='Source detail requires one picture clip.';
 }else if(!geometry||!geometry.squarePixels||geometry.transformed||
   geometry.width%2!==0||geometry.height%2!==0){
  reason='Source detail requires an unrotated source with square pixels and even dimensions.';
 }else if(Math.max(geometry.width,geometry.height)>1280||Math.min(geometry.width,geometry.height)>720){
  reason='The source exceeds the local 1,280 by 720 limit (720 by 1,280 in portrait).';
 }else{
  return {width:geometry.width,height:geometry.height,reason:null};
 }
 return {...COMPACT_OUTPUT,reason};
}
