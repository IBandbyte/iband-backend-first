import {embeddedAudioMetadata} from './TimelineSourceAudio.mjs';
import {chooseRenderOutput,describeRenderTimeline,renderProfile,verifiedDisplaySize} from './RenderProfiles.mjs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
const run=promisify(execFile);
const formats='mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,wav,mp3,ogg,flac';
const sampleLimitMs=8000;
const check=(ok,code)=>{if(!ok)throw Object.assign(new Error(code),{code});};
export function createPhysicalMediaInspection({assets,readVerifiedBytes, maxBytes=64*1024*1024}){
 async function inspectVerified({actor,projectId,version},review){
 check(version?.ownerId===actor&&version.projectId===projectId&&['video','audio'].includes(version.kind)&&/^[a-f0-9]{64}$/.test(version.digest),'PROBE_VERSION_INVALID');
 const {digest,...versionBody}=version;
 check(createHash('sha256').update(JSON.stringify(versionBody)).digest('hex')===digest,'PROBE_VERSION_DIGEST_INVALID');
 const asset=await assets.read({actor,projectId,assetId:version.assetId});
 const {digest:assetDigest,...assetBody}=asset;
 check(asset.ownerId===actor&&asset.projectId===projectId&&asset.assetId===version.assetId&&asset.kind===version.kind&&assetDigest===version.assetDigest&&createHash('sha256').update(JSON.stringify(assetBody)).digest('hex')===assetDigest,'PROBE_ASSET_INVALID');
 const bytes=await readVerifiedBytes({actor,projectId,asset});
 check(Buffer.isBuffer(bytes)&&bytes.length>0&&bytes.length<=maxBytes,'PROBE_BYTES_INVALID');
 const snapshot=Buffer.from(bytes);
 check(createHash('sha256').update(snapshot).digest('hex')===asset.sha256,'PROBE_DIGEST_INVALID');
 const dir=await mkdtemp(join(tmpdir(),'mm-probe-'));
 try{const path=join(dir,'media');await writeFile(path,snapshot,{mode:0o600,flag:'wx'});
 const {stdout}=await run('/usr/bin/ffprobe',['-v','error','-protocol_whitelist','file','-format_whitelist',formats,'-show_streams','-show_format','-of','json',path],{timeout:10000,maxBuffer:1024*1024});
 const info=JSON.parse(stdout);const streams=info.streams.filter(s=>s.codec_type===version.kind&&s.disposition?.attached_pic!==1);
 check(streams.length===1,'PROBE_STREAM_AMBIGUOUS');const s=streams[0];
 const durationMs=Math.floor(Number(s.duration)*1000);
 check(Number.isSafeInteger(durationMs)&&durationMs>0&&durationMs<=86400000&&Number(s.start_time??0)===0,'PROBE_DURATION_INVALID');
 const identity={ownerId:actor,projectId,familyId:version.familyId,versionId:version.versionId,digest:version.digest,kind:version.kind,durationMs,streamIndex:s.index};
 if(!review){
  if(version.kind==='video')identity.embeddedAudio=embeddedAudioMetadata(info.streams);
  if(version.kind==='video'&&[s.width,s.height].every(n=>Number.isSafeInteger(n)&&n>0)){
   identity.geometry={width:s.width,height:s.height,squarePixels:s.sample_aspect_ratio==='1:1',display:verifiedDisplaySize(s),
    transformed:Boolean(s.tags?.rotate||s.side_data_list?.some(item=>item.side_data_type==='Display Matrix'))};
  }
  return Object.freeze(identity);
 }
 const visual=version.kind==='video';
 const profile=visual
  ? {width:s.width,height:s.height,frameRate:s.avg_frame_rate}
  : {channels:s.channels,sampleRate:Number(s.sample_rate)};
 if(visual)check(Number.isSafeInteger(s.width)&&Number.isSafeInteger(s.height)&&s.width>0&&s.height>0&&
  s.width*s.height<=33554432,'SCENE_REVIEW_FRAME_LIMIT');
 if(review.metadataOnly)return {durationMs,profile};
 const {inMs,outMs}=review;
 check(Number.isSafeInteger(inMs)&&Number.isSafeInteger(outMs)&&inMs>=0&&inMs<outMs&&outMs<=durationMs,'SCENE_REVIEW_SOURCE_RANGE');
 const sampledMs=Math.min(sampleLimitMs,outMs-inMs);
 const args=['-nostdin','-hide_banner','-v','info','-filter_threads','1','-threads','1','-ss',String(inMs/1000),
  '-protocol_whitelist','file','-format_whitelist',formats,'-i',path,'-map','0:'+s.index,'-t',String(sampledMs/1000)];
 if(visual)args.push('-an','-vf','scale=320:180:force_original_aspect_ratio=decrease:force_divisible_by=2,blackdetect=d=0.20:pix_th=0.10,freezedetect=n=-60dB:d=0.50');
 else args.push('-vn','-af','silencedetect=n=-50dB:d=0.35');
 const {stderr}=await run('/usr/bin/ffmpeg',[...args,'-nostats','-f','null','-'],{timeout:10000,maxBuffer:256*1024});
 // FFmpeg may exit successfully without processing a very short or empty interval.
 const processed=[...stderr.matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)].at(-1);
 check(processed,'SCENE_REVIEW_EMPTY_SAMPLE');
 const actualMs=Math.round(((Number(processed[1])*60+Number(processed[2]))*60+Number(processed[3]))*1000);
 check(actualMs>0,'SCENE_REVIEW_EMPTY_SAMPLE');
 return {durationMs,profile,sample:{inMs,outMs:inMs+Math.min(actualMs,sampledMs)},signals:visual
  ? {dark:/\bblack_start:/.test(stderr),still:/\bfreeze_start:/.test(stderr)}
  : {silence:/\bsilence_start:/.test(stderr)}};
 }finally{await rm(dir,{recursive:true,force:true});}
 }
 return Object.freeze({inspect:input=>inspectVerified(input),review:input=>inspectVerified(input,input)});
}
export function createApprovedRenderPlan({approvals,versions,inspection}){
 async function prepare(input){
  const profile=renderProfile(input.profile);
  const cut=await approvals.assertApproved(input);
  check(cut.clips.length<=32,'RENDER_CLIP_LIMIT');
  const identity={ownerId:input.actor,projectId:input.projectId,cutId:cut.cutId,
   cutDigest:cut.cutDigest,approvalRevision:input.expectedRevision,profile};
  const placement=describeRenderTimeline(cut.clips);
  if(placement.error)return {...identity,clips:cut.clips,timeline:placement,output:chooseRenderOutput(profile,placement)};
  const clips=[];
  for(const clip of cut.clips){
   const {familyId,versionId}=clip;
   const version=await versions.read({ownerId:input.actor,projectId:input.projectId,familyId,versionId});
   check(version&&version.familyId===familyId&&version.versionId===versionId&&
    version.digest===clip.versionDigest&&version.kind===clip.track,'RENDER_VERSION_INVALID');
   const media=await inspection.inspect({actor:input.actor,projectId:input.projectId,version});
   check(clip.outMs<=media.durationMs,'RENDER_TRIM_EXCEEDS_MEDIA');
   clips.push({...clip,media});
  }
  await approvals.assertApproved(input);
  const timeline={...placement,picture:placement.picture.map(({index})=>({clip:clips[index],index}))};
  const output=chooseRenderOutput(profile,timeline);
  if(clips.some(clip=>clip.sourceAudio===true&&clip.media.embeddedAudio?.unsupported)){
   return {...identity,clips,timeline,output:{...output,renderable:false,
    reason:'This video has unsupported original audio. Mute its original sound or use a separate soundtrack.'}};
  }
  return {...identity,clips,timeline,output};
 }
 return Object.freeze({prepare});
}
