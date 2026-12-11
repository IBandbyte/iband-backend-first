import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
const run=promisify(execFile);
const check=(ok,code)=>{if(!ok)throw Object.assign(new Error(code),{code});};
export function createPhysicalMediaInspection({assets,readVerifiedBytes, maxBytes=64*1024*1024}){
 return Object.freeze({async inspect({actor,projectId,version}){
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
 const {stdout}=await run('/usr/bin/ffprobe',['-v','error','-protocol_whitelist','file','-format_whitelist','mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,wav,mp3,ogg,flac','-show_streams','-show_format','-of','json',path],{timeout:10000,maxBuffer:1024*1024});
 const info=JSON.parse(stdout);const streams=info.streams.filter(s=>s.codec_type===version.kind&&s.disposition?.attached_pic!==1);
 check(streams.length===1,'PROBE_STREAM_AMBIGUOUS');const s=streams[0];
 const durationMs=Math.floor(Number(s.duration)*1000);
 check(Number.isSafeInteger(durationMs)&&durationMs>0&&durationMs<=86400000&&Number(s.start_time??0)===0,'PROBE_DURATION_INVALID');
 return Object.freeze({ownerId:actor,projectId,familyId:version.familyId,versionId:version.versionId,digest:version.digest,kind:version.kind,durationMs,streamIndex:s.index});
 }finally{await rm(dir,{recursive:true,force:true});}
 }});
}
export function createApprovedRenderPlan({approvals,versions,inspection}){
 return Object.freeze({async prepare(input){const cut=await approvals.assertApproved(input);const clips=[];for(const c of cut.clips){const v=await versions.read({ownerId:input.actor,projectId:input.projectId,familyId:c.familyId,versionId:c.versionId});check(v&&v.familyId===c.familyId&&v.versionId===c.versionId&&v.digest===c.versionDigest&&v.kind===c.track,'RENDER_VERSION_INVALID');const media=await inspection.inspect({actor:input.actor,projectId:input.projectId,version:v});check(c.outMs<=media.durationMs,'RENDER_TRIM_EXCEEDS_MEDIA');clips.push({...c,media});}await approvals.assertApproved(input);return {ownerId:input.actor,projectId:input.projectId,cutId:cut.cutId,cutDigest:cut.cutDigest,approvalRevision:input.expectedRevision,clips};}});
}
