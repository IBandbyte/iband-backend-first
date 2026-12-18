import {renderProfile} from './RenderProfiles.mjs';
import {privateFilmRange} from './PrivateFilmRange.mjs';

// Mount behind TLS; authenticate must validate the actual request credential.
export function createPrivateFilmHttp({authenticate,recovery,authorize,deliveryTimeoutMs=30000,authorityPollMs=250,strict=false}) {
 if(!Number.isSafeInteger(deliveryTimeoutMs)||deliveryTimeoutMs<1||deliveryTimeoutMs>120000)throw Error("invalid delivery timeout");
 if(!Number.isSafeInteger(authorityPollMs)||authorityPollMs<10||authorityPollMs>10000)throw Error("invalid authority poll");
 if(strict&&(typeof authenticate!=='function'||typeof authorize!=='function'||typeof recovery?.openExport!=='function'||typeof recovery?.assertExportCurrent!=='function'))throw Error('PRIVATE_DELIVERY_AUTHORITY_REQUIRED');
 const exportCurrent=recovery?.assertExportCurrent?.bind(recovery);
 let active=0;
 return async (req,res)=>{
  let admitted=false,snapshot,checking,reading;
  const opening=new AbortController();
  const abortOpening=()=>opening.abort();
  res.once?.('close',abortOpening);
  const initialTimer=setTimeout(()=>{abortOpening();res.destroy();},deliveryTimeoutMs);
  res.setHeader('Cache-Control','private, no-store');res.setHeader('X-Content-Type-Options','nosniff');
  try {
   if(req.method!=='GET'){res.statusCode=405;res.end();return;}
   if(active>=4){res.statusCode=503;res.end();return;}
   active++;admitted=true;
   const actor=await authenticate(req);if(res.destroyed)return;if(typeof actor!=='string'||!actor){res.statusCode=401;res.end();return;}
   const u=new URL(req.url,'http://localhost');const m=/^\/private-film\/(preview|download)\/([A-Za-z0-9_-]{1,128})\/([A-Za-z0-9_-]{1,128})$/.exec(u.pathname);
   const digest=u.searchParams.get('digest'),revision=Number(u.searchParams.get('revision'));
   if(!m||!digest||!/^[a-f0-9]{64}$/.test(digest)||!Number.isSafeInteger(revision)||revision<1){res.statusCode=400;res.end();return;}
   if(authorize && await authorize(actor,m[2])!==true){res.statusCode=404;res.end();return;}
   if(res.destroyed)return;
   const profiles=u.searchParams.getAll('profile');
   let profile;
   try{
    if(profiles.length>1)throw Error('RENDER_PROFILE_INVALID');
    profile=renderProfile(profiles[0]);
   }catch{res.statusCode=400;res.end();return;}
   const identity={actor,projectId:m[2],cutId:m[3],cutDigest:digest,expectedRevision:revision,
    ...(profiles.length?{profile}:{})};
   const current=async()=>await authenticate(req)===actor && (!authorize || await authorize(actor,m[2])===true) && (exportCurrent ? await exportCurrent(identity)===true : !strict);
   const range=req.headers.range;
   const result=typeof recovery.openExport==='function' ? (snapshot=await recovery.openExport(identity,{signal:opening.signal,range}),null) : await recovery.export(identity);
   if(snapshot && (!Number.isSafeInteger(snapshot.length)||snapshot.length<1||typeof snapshot.readChunk!=="function"||typeof snapshot.close!=="function"))throw Error("INVALID_SNAPSHOT");
   if(strict&&!snapshot)throw Error("SNAPSHOT_REQUIRED");
   if(res.destroyed)return;
   if(!await current()){if(!res.destroyed){res.statusCode=404;res.end();}return;}
   if(res.destroyed)return;
   clearTimeout(initialTimer);
   res.setHeader('Content-Type','video/mp4');res.setHeader('Accept-Ranges','bytes');
   const body=result?.bytes;
   const length=snapshot?.length??body.length;
   const selection=privateFilmRange(range,length);
   if(!selection){res.setHeader('Content-Range',`bytes */${length}`);res.statusCode=416;res.end();return;}
   const {start:first,end:last}=selection;
   if(range!==undefined)res.setHeader('Content-Range',`bytes ${first}-${last}/${length}`);
   res.setHeader('Content-Length',last-first+1);res.setHeader('Content-Disposition',`${m[1]==='download'?'attachment':'inline'}; filename="film.mp4"`);res.statusCode=range===undefined?200:206;
   // destroy() initiates shutdown. The response close event owns capacity release.
   await new Promise(resolve=>{let stopped=false,pending=false;const check=()=>{if(!checking)checking=current().finally(()=>{checking=undefined;});return checking;};const done=()=>{stopped=true;clearInterval(poll);clearTimeout(timer);res.removeListener("close",done);res.removeListener("finish",done);resolve();};const timer=setTimeout(()=>{res.destroy();},deliveryTimeoutMs);const poll=setInterval(async()=>{if(stopped||res.destroyed||pending)return;pending=true;try{if(!await check()&&!stopped)res.destroy();}catch{if(!stopped)res.destroy();}finally{pending=false;}},authorityPollMs);res.once("close",done);res.once("finish",done);if(res.destroyed)done();else if(typeof res.write!=="function"&&!snapshot)res.end(body.subarray(first,last+1));else {let offset=first;const pump=async()=>{if(stopped||res.destroyed)return;try{while(offset<=last){const end=Math.min(offset+65536,last+1);const chunk=snapshot?await (reading=Promise.resolve().then(()=>snapshot.readChunk(offset,end-offset)).finally(()=>{reading=undefined;})):body.subarray(offset,end);if(stopped||res.destroyed)return;if(!Buffer.isBuffer(chunk)||chunk.length!==end-offset)throw Error("INVALID_SNAPSHOT_CHUNK");if(checking)await checking;if(stopped||res.destroyed)return;if(!await check()){res.destroy();return;}if(stopped||res.destroyed)return;const ready=res.write(chunk);offset=end;if(!ready){res.once("drain",pump);return;}}res.end();}catch{res.destroy();}};res.once("close",()=>res.removeListener("drain",pump));pump();}});
  }catch{if(res.destroyed)return;if(!res.headersSent){res.statusCode=404;res.end();}else res.destroy();}finally{clearTimeout(initialTimer);res.removeListener?.('close',abortOpening);let released=false;try{if(reading)await reading.catch(()=>{});if(typeof snapshot?.close==="function")await snapshot.close();released=true;}catch{res.destroy();}finally{if(admitted&&released){if(checking)checking.then(()=>active--,()=>active--);else active--;}}}
 };
}
