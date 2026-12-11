import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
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
  await db.collection(CREATIVE_ASSET_COLLECTIONS[name]).createIndex(key,{unique:true});
 }
}

const workbench=page=>page.getByRole('region',{name:'Creative assets'});
const action=async(root,label)=>{
 await root.getByRole('button',{name:label,exact:true}).click();
 await root.getByText(new RegExp('^Completed: '+label)).waitFor({timeout:12000})
  .catch(async error=>{throw Error(label+': '+await root.getByRole('status').textContent(),{cause:error});});
};

export async function verifyCreativeAssetsInBrowser({page,browser,base,url,projectId,token,foreignToken,db,restart}){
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
 const ownerMedia=await access(preview,token);
 assert.equal(ownerMedia.status,200);
 assert.deepEqual(Buffer.from(await ownerMedia.arrayBuffer()),clip);
 assert.equal((await access(preview,foreignToken)).status,403);
 assert.equal((await access(preview,null)).status,401);
 assert.equal((await access(preview,token,{headers:{origin:'https://foreign.example'}})).status,403);
 await root.getByLabel('Source end ms').fill('480');
 await action(root,'Add inspected asset to timeline');
 await root.getByLabel('Persistent draft ID').fill('draft-a');
 await action(root,'Save unfinished draft');
 await root.getByLabel('New or existing cut ID').fill('cut-a');
 await action(root,'Save cut');
 assert.equal(await db.collection(CREATIVE_ASSET_COLLECTIONS.approvals).countDocuments({projectId}),0);
 await action(root,'Approve saved cut');
 const first=await db.collection(CREATIVE_ASSET_COLLECTIONS.approvals).findOne({projectId});
 assert.equal(first.revision,1);
 assert.equal((await api('approveCut',foreignToken,{cutId:'cut-a',expectedRevision:1})).status,403);
 const stale=await api('withdrawApproval',token,{expectedRevision:0});
 assert.equal(stale.ok,false);
 assert.deepEqual(await db.collection(CREATIVE_ASSET_COLLECTIONS.approvals).findOne({projectId}),first);
 await action(root,'Render approved cut');
 await action(root,'Private preview');
 const privatePath='/private-film/preview/'+projectId+'/cut-a?digest='+first.cutDigest+'&revision=1';
 assert.equal((await access(privatePath,foreignToken)).status,404);
 const film=await access(privatePath,token);
 assert.equal(film.status,200);
 assert.ok((await film.arrayBuffer()).byteLength>100);

 // Preserve the project, collection and private filesystem while
 // replacing the real Express process. Restore in a distinct browser.
 await restart();
 const fresh=await browser.newPage();
 try{
  await fresh.goto(url);
  await fresh.getByRole('button',{name:'Authenticate fresh test session'}).click();
  await fresh.getByRole('button',{name:'Release test credential'}).click();
  const recovered=workbench(fresh);
  await recovered.getByLabel('Persistent draft ID').fill('draft-a');
  await action(recovered,'Restore persistent draft');
  await action(recovered,'Restore saved draft');
  await recovered.getByLabel('New or existing cut ID').fill('cut-a');
  await action(recovered,'Load cut');
  await action(recovered,'Refresh approval');
  await action(recovered,'Private preview');
  await action(recovered,'Withdraw approval');
  assert.equal((await access(privatePath,token)).status,404);
  await fresh.getByRole('button',{name:'Sign out test session'}).click();
  await fresh.getByRole('status',{name:'Studio authority locked'}).waitFor();
  assert.equal(await recovered.count(),0);
 }finally{await fresh.close();}
 console.log('GREEN APPLICATION_CREATIVE_ASSET_MONGO_BROWSER_APPROVAL_RECOVERY_AND_PRIVATE_MEDIA');
}
