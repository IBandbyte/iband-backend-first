import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {lstat,mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {CREATIVE_ASSET_COLLECTIONS} from '../ai/creative-assets/MovieMentorCreativeAssetIngress.mjs';

export async function prepareCreativeAssetBrowserCollections(db){
 const indexes={
  assets:{ownerId:1,projectId:1,assetId:1},versions:{ownerId:1,projectId:1,familyId:1,versionId:1},
  cuts:{ownerId:1,projectId:1,cutId:1},selections:{ownerId:1,projectId:1,familyId:1},
  approvals:{ownerId:1,projectId:1},jobs:{jobId:1},drafts:{ownerId:1,projectId:1,draftId:1}
 };
 for(const [name,key] of Object.entries(indexes)){
  const collection=db.collection(CREATIVE_ASSET_COLLECTIONS[name]);
  const indexName=await collection.createIndex(key,{unique:true,collation:{locale:'simple'}});
  const index=(await collection.indexes()).find(entry=>entry.name===indexName);
  assert.ok(index?.unique&&!index.sparse&&!index.partialFilterExpression);
  assert.deepEqual(index.key,key);
  assert.equal(index.collation?.locale??'simple','simple');
 }
}

export async function createCreativeAssetAcceptanceMediaRoot(){
 const root=await mkdtemp(join(tmpdir(),'studio-creative-media-'));
 const discard=async()=>{
  await rm(root,{recursive:true,force:true});
  await assert.rejects(lstat(root),{code:'ENOENT'});
 };
 try{
  const details=await lstat(root);
  assert.ok(details.isDirectory()&&!details.isSymbolicLink());
  assert.equal(details.mode&0o777,0o700);
  return {root,discard};
 }catch(error){
  await discard();
  throw error;
 }
}

const workbench=page=>page.getByRole('region',{name:'Creative assets'});
const action=async(root,label)=>{
 await root.getByRole('button',{name:label,exact:true}).click();
 await root.getByText(new RegExp('^Completed: '+label)).waitFor({timeout:12000})
  .catch(async error=>{throw Error(label+': '+await root.getByRole('status').textContent(),{cause:error});});
};

export async function verifyCreativeAssetsInBrowser({
 page,browser,base,url,projectId,token,foreignToken,db,restart,
 ownerCredential=()=>token,foreignCredential=()=>foreignToken,withFreshOwner,
 signOutFresh=fresh=>fresh.getByRole('button',{name:'Sign out test session'}).click(),witness='controlled'
}){
 const root=workbench(page);
 const access=(path,credential,init={})=>fetch(base+path,{...init,headers:{
  origin:'http://127.0.0.1:4173',...(credential?{authorization:'Bearer '+credential}:{}),...init.headers
 }});
 const api=(operation,credential,body)=>access('/production/'+projectId+'/'+operation,credential,{
  method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)
 });
 await root.getByRole('heading',{name:'Film editing workspace'}).waitFor();
 const temp=await mkdtemp(join(tmpdir(),'creator-asset-fixture-'));
 let clip;
 try{
  const file=join(temp,'clip.mp4');
  execFileSync('/usr/bin/ffmpeg',['-hide_banner','-loglevel','error','-f','lavfi','-i',
   'color=c=red:s=160x120:r=25:d=1','-c:v','libx264','-threads','1','-pix_fmt','yuv420p',file]);
  clip=await readFile(file);
 }finally{await rm(temp,{recursive:true,force:true});}
 await root.getByLabel('Creator media file').setInputFiles({name:'clip.mp4',mimeType:'video/mp4',buffer:clip});
 await root.getByLabel('New asset ID').fill('asset-a');
 await root.getByLabel('Asset family').fill('family-a');
 await root.getByLabel('Asset version',{exact:true}).fill('version-a');
 await action(root,'Import media and register version');
 await action(root,'Preview asset version');
 await action(root,'Select asset version');
 const preview='/production/'+projectId+'/assetPreview/family-a/version-a';
 const ownerMedia=await access(preview,await ownerCredential());
 assert.equal(ownerMedia.status,200);
 assert.deepEqual(Buffer.from(await ownerMedia.arrayBuffer()),clip);
 assert.equal((await access(preview,await foreignCredential())).status,403);
 assert.equal((await access(preview,null)).status,401);
 assert.equal((await access(preview,await ownerCredential(),{headers:{origin:'https://foreign.example'}})).status,403);
 await root.getByLabel('Source end ms').fill('480');
 await action(root,'Add inspected asset to timeline');
 await root.getByLabel('Persistent draft ID').fill('draft-a');
 if(witness==='controlled'){
  const endpoint=base+'/production/'+projectId+'/saveDraft';
  const drafts=db.collection(CREATIVE_ASSET_COLLECTIONS.drafts);
  const key={projectId,draftId:'draft-a'};
  let writes=0;
  await page.route(endpoint,async route=>{
   if(route.request().method()!=='POST')return route.continue();
   writes++;
   if(writes!==1)return route.continue();
   const committed=await route.fetch();
   assert.equal(committed.status(),200);
   await route.abort('failed');
  });
  try{
   await action(root,'Save unfinished draft');
   const saved=await drafts.findOne(key);
   assert.equal(saved.revision,1);
   assert.equal(saved.clips.length,1);
   assert.equal(writes,1,'must confirm through read-back, not replay the write');

   // A divergent durable revision must not be adopted as the basis of a retry.
   const foreign=await foreignCredential();
   const owner=await ownerCredential();
   const writeDraft=(credential,outMs)=>api('saveDraft',credential,{
    draftId:'draft-a',parentCutId:null,clips:[{...saved.clips[0],outMs}],expectedRevision:1
   });
   assert.equal((await api('readDraft',foreign,{draftId:'draft-a'})).status,403);
   assert.equal((await writeDraft(foreign,300)).status,403);
   assert.deepEqual(await drafts.findOne(key),saved);
   const competing=[320,360];
   const outcomes=await Promise.all(competing.map(length=>writeDraft(owner,length)));
   assert.deepEqual(outcomes.map(result=>result.status).sort(),[200,409]);
   const separateEdit=[{...saved.clips[0],outMs:competing[outcomes.findIndex(result=>result.status===200)]}];
   await root.getByRole('button',{name:'Save unfinished draft',exact:true}).click();
   await root.getByText('Draft has changed elsewhere. Your edits are still here. Save under a different draft ID to keep both versions.').waitFor({timeout:12000});
   const unchanged=await drafts.findOne(key);
   assert.equal(unchanged.revision,2);
   assert.deepEqual(unchanged.clips,separateEdit);
   await root.getByRole('button',{name:/video: family-a\/version-a .*480/}).waitFor();
   await root.getByLabel('Persistent draft ID').fill('draft-recovered-copy');
   await action(root,'Save unfinished draft');
   assert.equal((await drafts.findOne({projectId,draftId:'draft-recovered-copy'})).clips[0].outMs,480);
   assert.equal(writes,3,'uncertain and conflicting saves each get one write');
   console.log('GREEN APPLICATION_CREATIVE_DRAFT_LOST_ACK_READBACK_AND_CONFLICT_PRESERVED');
  }finally{await page.unroute(endpoint);}
 }else await action(root,'Save unfinished draft');
 await root.getByLabel('New or existing cut ID').fill('cut-a');
 await action(root,'Save cut');
 assert.equal(await db.collection(CREATIVE_ASSET_COLLECTIONS.approvals).countDocuments({projectId}),0);
 await action(root,'Approve saved cut');
 const first=await db.collection(CREATIVE_ASSET_COLLECTIONS.approvals).findOne({projectId});
 assert.equal(first.revision,1);
 assert.equal((await api('approveCut',await foreignCredential(),{cutId:'cut-a',expectedRevision:1})).status,403);
 const stale=await api('withdrawApproval',await ownerCredential(),{expectedRevision:0});
 assert.equal(stale.ok,false);
 assert.deepEqual(await db.collection(CREATIVE_ASSET_COLLECTIONS.approvals).findOne({projectId}),first);
 await action(root,'Render approved cut');
 await action(root,'Private preview');
 const privatePath='/private-film/preview/'+projectId+'/cut-a?digest='+first.cutDigest+'&revision=1';
 assert.equal((await access(privatePath,await foreignCredential())).status,404);
 const film=await access(privatePath,await ownerCredential());
 assert.equal(film.status,200);
 assert.ok((await film.arrayBuffer()).byteLength>100);

 // Preserve the project, collection and private filesystem while
 // replacing the real Express process. Restore in a distinct browser.
 await restart();
 async function verifyRestored(fresh){
  const recovered=workbench(fresh);
  await recovered.getByLabel('Persistent draft ID').fill('draft-a');
  await action(recovered,'Restore persistent draft');
  await action(recovered,'Restore saved draft');
  await recovered.getByLabel('New or existing cut ID').fill('cut-a');
  await action(recovered,'Load cut');
  await action(recovered,'Refresh approval');
  await action(recovered,'Private preview');
  await action(recovered,'Withdraw approval');
  assert.equal((await access(privatePath,await ownerCredential())).status,404);
  await signOutFresh(fresh);
  await fresh.getByRole('status',{name:'Studio authority locked'}).waitFor();
  assert.equal(await recovered.count(),0);
 }
 if(withFreshOwner){
  await withFreshOwner(verifyRestored);
 }else{
  const fresh=await browser.newPage();
  try{
   await fresh.goto(url);
   await fresh.getByRole('button',{name:'Authenticate fresh test session'}).click();
   await fresh.getByRole('button',{name:'Release test credential'}).click();
   await verifyRestored(fresh);
  }finally{await fresh.close();}
 }
 console.log(witness==='genuine'
  ?'GREEN APPLICATION_GENUINE_CLERK_CREATIVE_ASSET_AUTHORITY_RESTART_AND_PRIVATE_MEDIA'
  :'GREEN APPLICATION_CREATIVE_ASSET_MONGO_BROWSER_APPROVAL_RECOVERY_AND_PRIVATE_MEDIA');
}
