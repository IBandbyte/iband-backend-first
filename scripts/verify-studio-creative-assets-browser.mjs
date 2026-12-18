import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {lstat,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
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

async function verifyRegenerationReview({root,api,ownerCredential,foreignCredential,db,projectId,approval,setReviewSessionActive,mediaRoot}){
 const review=root.getByRole('region',{name:'Regeneration impact review'});
 const refresh=()=>review.getByRole('button',{name:'Review regeneration impact'}).click();
 const owner=await ownerCredential();
 const authorizations=db.collection(CREATIVE_ASSET_COLLECTIONS.approvals);
 const snapshot=async()=>Object.fromEntries(await Promise.all(Object.entries(CREATIVE_ASSET_COLLECTIONS).map(async([kind,name])=>
  [kind,await db.collection(name).find({projectId}).sort({_id:1}).toArray()])));
 const contents=async version=>review.getByText('Selected source version: '+version,{exact:true}).waitFor();
 // Leave a real unsaved edit in the timeline while reading and refreshing the review.
 await root.getByLabel('Asset version',{exact:true}).fill('version-a');
 await root.getByLabel('Timeline start ms').fill('1200');
 await action(root,'Add clip');
 const edit=root.getByRole('button',{name:/version-a at 1200 ms/});
 const before=await snapshot();
 await review.waitFor({timeout:3000});
 await refresh();
 await contents('version-a');
 await review.getByRole('list',{name:'Affected approved segments'}).getByText(/version-a/).waitFor();
 await review.getByRole('list',{name:'Other family versions in the approved cut'}).getByText(/version-b/).waitFor();
 await review.getByText('Pricing is unverified. Generation is disabled.').waitFor();
 assert.equal(await review.getByRole('button',{name:'Review regeneration impact',exact:true}).count(),1);
 const generation=process.env.STUDIO_GENERATION_PREPARATION_PHYSICAL==='true';
 const prep=root.getByRole('region',{name:'Generation preparation'});
 const prepare=()=>prep.getByRole('button',{name:'Review preparation'}).click();
 if(generation){
  await prep.waitFor({timeout:3000});
  const financial=async()=>Promise.all(['movie_mentor_inference_entitlement','movie_mentor_inference_spend_reservation',
   'movie_mentor_inference_execution','movie_mentor_provider_operation_reality'].map(name=>db.collection(name).find().sort({_id:1}).toArray()));
  const beforeFinancial=await financial();
  await prepare();
  await prep.getByText('Missing: Creator intent',{exact:true}).waitFor();
  await prep.getByText('Missing: Generation prompt',{exact:true}).waitFor();
  await prep.getByText('Missing: Character reference',{exact:true}).waitFor();
  await prep.getByText('Selected source bytes verified for this review.',{exact:true}).waitFor();
  await prep.getByLabel('Creator intent',{exact:true}).fill('Hold the station reveal until the final shot');
  await prep.getByLabel('Generation prompt',{exact:true}).fill('Preserve the unlit station sign.');
  await prep.getByLabel('Character identity',{exact:true}).fill('Station keeper');
  await prep.getByLabel('Character reference family ID',{exact:true}).fill('family-a');
  await prep.getByLabel('Character reference version',{exact:true}).fill('version-b');
  await prep.getByLabel('Output kind',{exact:true}).selectOption('image');
  await prep.getByLabel('Output duration in milliseconds',{exact:true}).fill('2000');
  await prepare();
  await prep.getByText('Character reference version: version-b — exact saved bytes verified.',{exact:true}).waitFor();
  await prep.getByText('Conflict: Output duration',{exact:true}).waitFor();
  await prep.getByRole('button',{name:'Mark findings reviewed'}).click();
  await prep.getByText('Findings reviewed for this draft.',{exact:true}).waitFor();
  assert.equal(await prep.getByLabel('Generation prompt',{exact:true}).inputValue(),'Preserve the unlit station sign.');
  if(process.env.STUDIO_GENERATION_DIAGNOSIS_PHYSICAL==='true'){
   const diagnosis=root.getByRole('region',{name:'Failure and model review'});
   await diagnosis.getByText('Add a result observation or attempt ID',{exact:true}).click();
   await diagnosis.getByLabel('Result observation',{exact:true}).selectOption('rejected-result');
   await diagnosis.getByLabel('Observed result family ID',{exact:true}).fill('family-a');
   await diagnosis.getByLabel('Observed result version ID',{exact:true}).fill('version-b');
   await diagnosis.getByLabel('What you observed',{exact:true}).fill('The sign appears too early.');
   await diagnosis.getByLabel('Provider ID',{exact:true}).fill('synthetic-unlisted');
   await diagnosis.getByLabel('Exact model ID',{exact:true}).fill('synthetic-unlisted-model');
   await diagnosis.getByLabel('Quality priority',{exact:true}).selectOption('scene-continuity');
   await diagnosis.getByLabel('Recorded attempt ID',{exact:true}).fill('synthetic-unrecorded-attempt');
   await diagnosis.getByRole('button',{name:'Review failure and model fit'}).click();
   await diagnosis.getByText('Creator rejected the result',{exact:true}).waitFor();
   await diagnosis.getByText('Creator report',{exact:true}).waitFor();
   await diagnosis.getByText('family-a/version-b',{exact:true}).waitFor();
   await diagnosis.getByText('Invalid or incomplete requirements',{exact:true}).waitFor();
   await diagnosis.getByText('Insufficient evidence',{exact:true}).waitFor();
   await diagnosis.getByText('No verified capability record for this exact provider and model.',{exact:true}).waitFor();
   assert.equal(await diagnosis.getByText('Technical provider failure',{exact:true}).count(),0);
   assert.equal(await prep.getByLabel('Generation prompt',{exact:true}).inputValue(),'Preserve the unlit station sign.');
   assert.deepEqual(await financial(),beforeFinancial);
   console.log('GREEN APPLICATION_GENERATION_DIAGNOSIS_EXPLICIT_CREATOR_REJECTION_UNKNOWN_MODEL_NO_CHARGE');
  }
  const impactRequest={familyId:'family-a',baseVersionId:'version-a',expectedSelectionRevision:1,expectedApprovalRevision:approval.revision};
  const impact=await (await api('analyzeRegeneration',owner,impactRequest)).json();
  const draft={intent:'Owner test',prompt:'Owner prompt',sceneId:'',requirements:{},reference:null,
   output:{kind:'',width:null,height:null,durationMs:null}};
  const input={impact:{...impactRequest,expectedAnalysisDigest:impact.analysisDigest},draft};
  assert.equal((await api('reviewGenerationPreparation',await foreignCredential(),input)).status,403);
  assert.equal((await api('reviewGenerationPreparation',owner,{...input,generationAuthorized:true})).status,409);
  assert.equal((await api('reviewGenerationPreparation',owner,{...input,impact:{...input.impact,expectedAnalysisDigest:'0'.repeat(64)}})).status,409);
  const asset=await db.collection(CREATIVE_ASSET_COLLECTIONS.assets).findOne({projectId,assetId:'asset-a'});
  const object=join(mediaRoot,asset.ownerId,projectId,asset.kind,asset.objectId);
  const original=await readFile(object);
  const changed=Buffer.from(original);
  changed[changed.length-1]^=1;
  try{
   await writeFile(object,changed);
   await prep.getByText('Preparation expired. Review it again using the current film and source.',{exact:true}).waitFor();
   if(process.env.STUDIO_GENERATION_DIAGNOSIS_PHYSICAL==='true'){
    const diagnosis=root.getByRole('region',{name:'Failure and model review'});
    assert.equal(await diagnosis.getByRole('list',{name:'Failure classifications'}).count(),0);
    assert.equal(await diagnosis.getByRole('button',{name:'Review failure and model fit'}).isDisabled(),true);
    console.log('GREEN APPLICATION_GENERATION_DIAGNOSIS_CLEARS_WHEN_PREPARATION_SOURCE_EXPIRES');
   }
   await prepare();
   await prep.getByText('Check failed: Source integrity',{exact:true}).waitFor();
   assert.equal(await prep.getByText('Selected source bytes verified for this review.',{exact:true}).count(),0);
  }finally{await writeFile(object,original);}
  assert.deepEqual(await financial(),beforeFinancial);
  console.log('GREEN APPLICATION_GENERATION_PREPARATION_MISSING_CONFLICTS_EXACT_REFERENCE_AND_ZERO_FINANCIAL_MUTATION');
 }
 assert.deepEqual(await snapshot(),before);
 const denied=await api('analyzeRegeneration',await foreignCredential(),{
  familyId:'family-a',baseVersionId:'version-a',expectedSelectionRevision:1,expectedApprovalRevision:approval.revision
 });
 assert.equal(denied.status,403);

 // Change the selection and approval through a second independent HTTP caller.
 assert.equal((await api('selectVersion',owner,{familyId:'family-a',versionId:'version-b',expectedRevision:1})).status,200);
 await review.getByText('Review expired. Review again using the current selection and approval.').waitFor();
 if(generation){
  assert.equal(await prep.getByRole('button',{name:'Mark findings reviewed'}).count(),0);
  assert.equal(await prep.getByLabel('Generation prompt',{exact:true}).inputValue(),'Preserve the unlit station sign.');
 }
 assert.equal(await review.getByText('Selected source version: version-a',{exact:true}).count(),0);
 await refresh();
 await contents('version-b');
 if(generation){await prepare();await prep.getByRole('button',{name:'Mark findings reviewed'}).waitFor();}
 assert.equal((await api('withdrawApproval',owner,{expectedRevision:approval.revision})).status,200);
 await review.getByText('Review expired. Review again using the current selection and approval.').waitFor();
 if(generation)assert.equal(await prep.getByRole('button',{name:'Mark findings reviewed'}).count(),0);
 await refresh();
 await contents('version-b');
 await review.getByText('There is no active approved cut.').waitFor();
 if(generation){await prepare();await prep.getByRole('button',{name:'Mark findings reviewed'}).waitFor();}
 await edit.waitFor();
 const after=await snapshot();
 for(const kind of ['assets','versions','cuts','jobs','drafts'])assert.deepEqual(after[kind],before[kind]);
 console.log('GREEN APPLICATION_REGENERATION_REVIEW_OWNER_SCOPE_RESELECTION_WITHDRAWAL_AND_UNSAVED_EDIT');

 setReviewSessionActive(false);
 try{
  await review.getByText('Sign in with access to this film, then review again.').waitFor();
  assert.equal(await review.getByText('Selected source version: version-b',{exact:true}).count(),0);
  if(generation)assert.equal(await prep.getByRole('button',{name:'Mark findings reviewed'}).count(),0);
  await edit.waitFor();
 }finally{setReviewSessionActive(true);}
 await refresh();
 await contents('version-b');
 if(generation){
  await prepare();
  await prep.getByRole('button',{name:'Mark findings reviewed'}).waitFor();
  console.log('GREEN APPLICATION_GENERATION_PREPARATION_RESELECTION_WITHDRAWAL_REVOCATION_AND_DRAFT_RECOVERY');
 }
 console.log('GREEN APPLICATION_REGENERATION_REVIEW_REMOTE_SESSION_DENIAL_AND_RECOVERY');

 await root.getByLabel('Asset version',{exact:true}).fill('version-a');
 assert.equal(await review.getByText('Selected source version: version-b',{exact:true}).count(),0);
 await action(root,'Restore saved draft');
 assert.equal((await api('approveCut',owner,{cutId:approval.cutId,cutDigest:approval.cutDigest,
  expectedRevision:approval.revision+1})).status,200);
 await action(root,'Refresh approval');
 await action(root,'Refresh selection');
 const current=await authorizations.findOne({projectId});
 assert.equal(current.revision,approval.revision+2);
 return current;
}

export async function verifyCreativeAssetsInBrowser({
 page,browser,base,url,projectId,token,foreignToken,db,restart,
 ownerCredential=()=>token,foreignCredential=()=>foreignToken,withFreshOwner,
 signOutFresh=fresh=>fresh.getByRole('button',{name:'Sign out test session'}).click(),witness='controlled',setReviewSessionActive,mediaRoot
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
 const regeneration=witness==='controlled'&&process.env.STUDIO_REGENERATION_REVIEW_PHYSICAL==='true';
 if(regeneration){
  await root.getByLabel('New asset ID').fill('asset-b');
  await root.getByLabel('Asset version',{exact:true}).fill('version-b');
  await root.getByLabel('Parent asset version').fill('version-a');
  await action(root,'Import media and register version');
  await root.getByLabel('Timeline start ms').fill('480');
  await action(root,'Add clip');
 }
 await root.getByLabel('New or existing cut ID').fill('cut-a');
 await action(root,'Save cut');
 assert.equal(await db.collection(CREATIVE_ASSET_COLLECTIONS.approvals).countDocuments({projectId}),0);
 await root.getByLabel('Cut open for approval',{exact:true}).filter({hasText:'Cut a'}).waitFor();
 await action(root,'Approve saved cut');
 let first=await db.collection(CREATIVE_ASSET_COLLECTIONS.approvals).findOne({projectId});
 assert.equal(first.revision,1);
 assert.equal((await api('approveCut',await foreignCredential(),{cutId:'cut-a',expectedRevision:1})).status,403);
 const stale=await api('withdrawApproval',await ownerCredential(),{expectedRevision:0});
 assert.equal(stale.ok,false);
 assert.deepEqual(await db.collection(CREATIVE_ASSET_COLLECTIONS.approvals).findOne({projectId}),first);
 if(regeneration)first=await verifyRegenerationReview({root,api,ownerCredential,foreignCredential,db,projectId,approval:first,setReviewSessionActive,mediaRoot});
 await action(root,'Render approved cut');
 await action(root,'Private preview');
 const privatePath='/private-film/preview/'+projectId+'/cut-a?digest='+first.cutDigest+'&revision='+first.revision;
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
  assert.equal(await recovered.getByLabel('Rendering approval revision',{exact:true}).inputValue(),String(first.revision));
  await action(recovered,'Check rendering status');
  await recovered.getByText('Completed: Check rendering status — complete',{exact:true}).waitFor();
  console.log('GREEN APPLICATION_CREATIVE_RENDER_STATUS_RESTORES_EXACT_APPROVAL_REVISION');
  if(regeneration){
   const selector=recovered.getByLabel('Local export profile',{exact:true});
   await selector.selectOption('source-detail');
   await action(recovered,'Check output size');
   await recovered.getByText('Output · 160 × 120',{exact:true}).waitFor();
   await action(recovered,'Check rendering status');
   await recovered.getByText('Completed: Check rendering status — not-started',{exact:true}).waitFor();
   await action(recovered,'Render approved cut');
   await action(recovered,'Private preview');
   const source=await access(privatePath+'&profile=source-detail',await ownerCredential());
   assert.equal(source.status,200);
   const jobs=await db.collection(CREATIVE_ASSET_COLLECTIONS.jobs).find({projectId,cutId:'cut-a'}).toArray();
   assert.ok(jobs.some(job=>job.profile==='source-detail'&&job.profileRevision===2&&job.state==='complete'));
   assert.ok(jobs.some(job=>job.profile===undefined&&job.state==='complete'));
   await selector.selectOption('compact');
   console.log('GREEN APPLICATION_CREATIVE_SOURCE_DETAIL_COMPATIBLE_TIMELINE_RENDERS_AT_NATIVE_SIZE');
  }
  await action(recovered,'Private preview');
  await action(recovered,'Withdraw approval');
  assert.equal((await access(privatePath,await ownerCredential())).status,404);
  if(regeneration){
   const review=recovered.getByRole('region',{name:'Regeneration impact review'});
   await recovered.getByLabel('Asset family').fill('family-a');
   await review.getByRole('button',{name:'Review regeneration impact'}).click();
   await review.getByText('Selected source version: version-b',{exact:true}).waitFor();
  }
  await signOutFresh(fresh);
  await fresh.getByRole('status',{name:'Studio authority locked'}).waitFor();
  assert.equal(await recovered.count(),0);
  if(regeneration)console.log('GREEN APPLICATION_REGENERATION_REVIEW_SIGNOUT_CLEARS_PRIVATE_RESULTS');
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
