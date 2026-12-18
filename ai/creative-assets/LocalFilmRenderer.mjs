import {renderProfile,renderProfileFields} from './RenderProfiles.mjs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,writeFile,readFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
const run=promisify(execFile), hash=b=>createHash('sha256').update(b).digest('hex');
const check=(v,code)=>{if(!v)throw Object.assign(new Error(code),{code});};
export function createLocalFilmRenderer({plans,approvals,versions,assets,readVerifiedBytes}){
 return Object.freeze({async render(input,{signal}={}){
 signal?.throwIfAborted();
 const plan=await plans.prepare(input);const cut=await approvals.assertApproved(input);
 const {width,height,reason}=plan.output;
 const preserveSource=plan.profile==='source-detail'&&!reason;
 check(plan.profile===renderProfile(input.profile)&&plan.ownerId===input.actor&&plan.projectId===input.projectId&&plan.cutId===cut.cutId&&plan.cutDigest===cut.cutDigest&&plan.approvalRevision===input.expectedRevision,'RENDER_SCOPE_INVALID');
 check(plan.clips.length===cut.clips.length&&plan.clips.length<=32,'RENDER_CLIP_LIMIT');
 const dir=await mkdtemp(join(tmpdir(),'mm-render-'));
 try{const args=['-nostdin','-v','error','-threads','1','-filter_complex_threads','1'];const filters=[],video=[],audio=[];let total=0,bytesTotal=0;
 for(const [i,c] of plan.clips.entries()){
 signal?.throwIfAborted();
 const {media,...clip}=c;check(JSON.stringify(clip)===JSON.stringify(cut.clips[i]),'RENDER_CUT_MISMATCH');
 check(['video','audio'].includes(c.track)&&[c.startMs,c.inMs,c.outMs,media.streamIndex].every(n=>Number.isSafeInteger(n)&&n>=0)&&c.outMs>c.inMs&&c.outMs<=media.durationMs,'RENDER_TIMING_INVALID');
 const v=await versions.read({ownerId:input.actor,projectId:input.projectId,familyId:c.familyId,versionId:c.versionId});const {digest,...vb}=v;
 check(v.ownerId===input.actor&&v.projectId===input.projectId&&v.familyId===c.familyId&&v.versionId===c.versionId&&v.kind===c.track&&digest===c.versionDigest&&hash(JSON.stringify(vb))===digest,'RENDER_VERSION_INVALID');
 const a=await assets.read({actor:input.actor,projectId:input.projectId,assetId:v.assetId});const {digest:ad,...ab}=a;
 check(a.ownerId===input.actor&&a.projectId===input.projectId&&a.assetId===v.assetId&&a.kind===v.kind&&ad===v.assetDigest&&hash(JSON.stringify(ab))===ad,'RENDER_ASSET_INVALID');
 const raw=await readVerifiedBytes({actor:input.actor,projectId:input.projectId,asset:a});check(Buffer.isBuffer(raw)&&raw.length>0,'RENDER_BYTES_INVALID');const b=Buffer.from(raw);bytesTotal+=b.length;check(bytesTotal<=128*1024*1024&&hash(b)===a.sha256,'RENDER_BYTES_INVALID');
 const path=join(dir,`source-${i}`);await writeFile(path,b,{flag:'wx',mode:0o600});args.push('-protocol_whitelist','file','-format_whitelist','mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,wav,mp3,ogg,flac','-i',path);
 const duration=c.outMs-c.inMs;total=Math.max(total,c.startMs+duration);check(total<=120000,'RENDER_DURATION_LIMIT');
 if(c.track==='video'){check([c.startMs,c.inMs,c.outMs].every(n=>n%40===0),'RENDER_FRAME_ALIGNMENT');filters.push(`[${i}:${media.streamIndex}]trim=start=${c.inMs/1000}:end=${c.outMs/1000},setpts=PTS-STARTPTS,fps=25,${preserveSource?'':`scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,`}setsar=1,format=yuv420p[v${i}]`);video.push({...c,label:`v${i}`});}
 else{filters.push(`[${i}:${media.streamIndex}]atrim=start=${c.inMs/1000}:end=${c.outMs/1000},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,adelay=${c.startMs}:all=1[a${i}]`);audio.push(`[a${i}]`);}
 }
 video.sort((a,b)=>a.startMs-b.startMs);let end=0;for(const c of video){check(c.startMs===end,'RENDER_VIDEO_GAP_OR_OVERLAP');end+=c.outMs-c.inMs;}check(end>0&&total===end,'RENDER_AUDIO_OUTSIDE_VIDEO');
 filters.push(video.map(c=>`[${c.label}]`).join('')+`concat=n=${video.length}:v=1:a=0[outv]`);
 if(audio.length)filters.push(audio.join('')+`amix=inputs=${audio.length}:duration=longest:normalize=1,apad,atrim=duration=${end/1000}[outa]`);
 const output=join(dir,'output.mp4');args.push('-filter_complex',filters.join(';'),'-map','[outv]');if(audio.length)args.push('-map','[outa]','-c:a','aac');args.push('-c:v','libx264');if(preserveSource)args.push('-crf','18');args.push('-threads','1','-pix_fmt','yuv420p','-t',String(end/1000),'-fs','67108864','-f','mp4',output);
 await approvals.assertApproved(input);await run('/usr/bin/ffmpeg',args,{signal,timeout:60000,maxBuffer:1024*1024});
 const {stdout}=await run('/usr/bin/ffprobe',['-v','error','-show_streams','-show_format','-of','json',output],{signal,timeout:10000,maxBuffer:1024*1024});const info=JSON.parse(stdout);check(Math.abs(Number(info.format.duration)*1000-end)<=40&&info.streams.some(s=>s.codec_type==='video'&&s.width===width&&s.height===height&&s.sample_aspect_ratio==='1:1')&&(!audio.length||info.streams.some(s=>s.codec_type==='audio')),'RENDER_OUTPUT_INVALID');check((await stat(output)).size<67108864,'RENDER_OUTPUT_LIMIT');const bytes=await readFile(output);await approvals.assertApproved(input);signal?.throwIfAborted();return {ownerId:input.actor,projectId:input.projectId,cutId:cut.cutId,cutDigest:cut.cutDigest,approvalRevision:input.expectedRevision,...renderProfileFields(input.profile),sha256:hash(bytes),durationMs:end,bytes};
 }finally{await rm(dir,{recursive:true,force:true});}
 }});
}
