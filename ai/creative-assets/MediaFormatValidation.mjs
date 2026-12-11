import {execFile} from 'node:child_process';
import {promisify,TextDecoder} from 'node:util';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const run=promisify(execFile);
export async function validateMediaFormat({kind,bytes}){
 if(!Buffer.isBuffer(bytes)||!bytes.length)throw Error('FORMAT_BYTES');
 if(['script','subtitle'].includes(kind)){
 const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
 if(!text.trim()||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text))throw Error('FORMAT_TEXT');
 if(kind==='subtitle'&&!/^(?:WEBVTT(?:\s|$)|\s*\d+\s*\r?\n\d{2}:\d{2}:\d{2},\d{3}\s+-->)/.test(text))throw Error('FORMAT_SUBTITLE');
 return;
 }
 if(!['image','audio','video'].includes(kind))throw Error('FORMAT_KIND');
 const dir=await mkdtemp(join(tmpdir(),'mm-ingest-probe-'));
 try{const path=join(dir,'input');await writeFile(path,bytes,{mode:0o600,flag:'wx'});
 const {stdout}=await run('/usr/bin/ffprobe',['-v','error','-protocol_whitelist','file','-format_whitelist','mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,wav,mp3,ogg,flac,png_pipe,jpeg_pipe,webp_pipe','-show_streams','-show_format','-of','json',path],{timeout:10000,maxBuffer:1024*1024});
 const info=JSON.parse(stdout), streams=info.streams||[];
 if(streams.length>16||streams.some(s=>s.codec_type==='video'&&(!Number.isSafeInteger(s.width)||!Number.isSafeInteger(s.height)||s.width<1||s.height<1||s.width*s.height>3840*2160)))throw Error('FORMAT_RESOURCE_LIMIT');
 if(!streams.length||streams.some(s=>!['audio','video','subtitle'].includes(s.codec_type)))throw Error('FORMAT_STREAM_TYPE');
 const still=/^(png_pipe|jpeg_pipe|webp_pipe)$/.test(info.format?.format_name||'');
 if(kind==='audio'&&streams.some(s=>s.codec_type==='video'&&s.disposition?.attached_pic!==1))throw Error('FORMAT_MISMATCH');
 if(kind==='image'&&streams.length!==1)throw Error('FORMAT_MISMATCH');
 if(kind==='image'?!(still&&streams.some(s=>s.codec_type==='video'&&s.width>0&&s.height>0)):still||!streams.some(s=>s.codec_type===kind&&s.disposition?.attached_pic!==1))throw Error('FORMAT_MISMATCH');
 }finally{await rm(dir,{recursive:true,force:true});}
}
