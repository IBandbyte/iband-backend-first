import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {verifyStudioCreateFilm} from './verify-studio-create-film-witness.mjs';
import {CREATIVE_ASSET_COLLECTIONS as media} from '../ai/creative-assets/MovieMentorCreativeAssetIngress.mjs';

const run=promisify(execFile);
const fixture=fileURLToPath(new URL('./studio-first-film-fixture.py',import.meta.url));
const filenames=['01 Landscape wide.mp4','02 Rotated reaction.mov','03 Synthetic soundtrack.wav'];
const frames=[['landscape-fit',640,360],['portrait-fit',360,640]];
const title='Synthetic first film';
const cutName='First wide to reaction';
const level=25;
const workspaceName='Canonical Movie Mentor workspace';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const snapshot=async db=>Promise.all((await db.listCollections().toArray()).map(({name})=>name)
 .filter(name=>!name.startsWith('system.')).sort()
 .map(async name=>[name,await db.collection(name).find({}).sort({_id:1}).toArray()]));

function workspace(page){
 const studio=page.getByRole('region',{name:workspaceName,exact:true});
 const flow=studio.getByRole('region',{name:'Make a cut',exact:true});
 const saved=studio.getByRole('region',{name:'Saved cuts',exact:true})
  .getByRole('button',{name:new RegExp('^'+cutName+' ')});
 const button=name=>flow.getByRole('button',{name,exact:true});
 const action=async(name,completion='Completed: '+name)=>{
  await button(name).click();
  await button(name).locator('xpath=self::button[not(@disabled)]').waitFor();
  const status=await flow.getByRole('status').allTextContents();
  assert.ok(status.includes(completion),name+' did not complete: '+status.join(' | '));
 };
 return {studio,flow,saved,button,action,
  profile:flow.getByLabel('Local export profile',{exact:true}),
  gain:flow.getByRole('slider',{name:'Soundtrack level',exact:true})};
}

async function download(page,view){
 const ready=page.waitForEvent('download');
 await view.button('Download film').click();
 return readFile(await (await ready).path());
}

export async function verifyStudioFirstFilm({page,base,origin,db,ownerId,providerCalls,onStage=()=>{}}){
 const input=await mkdtemp(join(tmpdir(),'studio-first-film-media-'));
 try{
  onStage('first-film-synthetic-fixtures');
  await run('python3',[fixture,input],{timeout:30000});
  const fixtureBytes=await Promise.all(filenames.map(name=>readFile(join(input,name))));
  await page.setViewportSize({width:390,height:844});
  const view=workspace(page);
  await view.studio.getByText('No saved movies yet.',{exact:true}).waitFor();
  for(const collection of ['projects',media.assets,media.cuts,media.approvals,media.jobs]){
   assert.equal(await db.collection(collection).countDocuments(),0,collection);
  }
  const financeNames=['movie_mentor_inference_entitlement','movie_mentor_inference_spend_reservation'];
  const balances=()=>Promise.all(financeNames.map(name=>db.collection(name).find({}).sort({_id:1}).toArray()));
  const funds=await balances(),calls=await providerCalls();
  assert.equal(calls,0);
  async function freeOfSpend(){
   assert.deepEqual(await balances(),funds);
   assert.equal(await providerCalls(),calls);
  }
  const projectId=await verifyStudioCreateFilm({page,base,db,ownerId,onStage});
  onStage('first-film-title-and-file-picker');
  await view.studio.getByLabel('Movie title',{exact:true}).fill(title);
  await view.studio.getByRole('button',{name:'Save movie title',exact:true}).click();
  await view.studio.getByText('Movie title saved.',{exact:true}).waitFor();
  assert.equal(await view.studio.getByLabel('Selected movie title',{exact:true}).textContent(),title);
  for(const [index,name] of filenames.entries()){
   onStage('first-film-import-'+(index+1));
   await view.flow.getByLabel('Creator media file',{exact:true}).setInputFiles(join(input,name));
   await view.action('Add file to cut');
  }
  await view.gain.press('Home');
  for(let step=0;step<level;step++)await view.gain.press('ArrowRight');
  assert.equal(await view.flow.getByLabel('Current soundtrack level').textContent(),level+'%');
  assert.equal(await db.collection('projects').countDocuments({_id:projectId,ownerId}),1);
  const scope={projectId};
  for(const [collection,expected] of [[media.assets,3],[media.versions,3],[media.cuts,0],[media.approvals,0],[media.jobs,0]]){
   assert.equal(await db.collection(collection).countDocuments(scope),expected,collection);
  }
  const beforePreview=await snapshot(db);
  onStage('first-film-preview-two-draft-shapes');
  for(const [profile,width,height] of frames){
   await view.profile.selectOption(profile);
   const pending=page.waitForResponse(response=>response.url()===base+'/production/'+projectId+'/planDraftPlayback'
    &&response.request().method()==='POST');
   await view.button('Play timeline draft').click();
   const response=await pending;
   assert.equal(response.status(),200);
   const plan=await response.json();
   assert.equal(plan.draft,true);
   assert.deepEqual(plan.video.map(({startMs})=>startMs),[0,2000]);
   assert.equal(plan.audio.length,3);
   assert.equal(plan.audio.filter(({gainPercent})=>gainPercent===level).length,1);
   const stage=view.flow.getByLabel('Saved timeline player',{exact:true});
   for(const part of plan.video){
    await stage.locator('video[data-clip-id="'+part.clipId+'"]').waitFor({state:'visible'});
    assert.equal(await stage.evaluate(node=>getComputedStyle(node).aspectRatio),width+' / '+height);
   }
   await view.button('Stop timeline').waitFor({state:'hidden'});
  }
  assert.deepEqual(await snapshot(db),beforePreview);
  await freeOfSpend();

  onStage('first-film-save-and-single-approval');
  await view.flow.getByLabel('Cut name',{exact:true}).fill(cutName);
  await view.action('Save named cut');
  await view.saved.getByText('Open',{exact:true}).waitFor();
  assert.equal(await db.collection(media.cuts).countDocuments(scope),1);
  const cut=await db.collection(media.cuts).findOne({...scope,displayName:cutName},{projection:{_id:0}});
  assert.deepEqual(cut.clips.map(({track,startMs,inMs,outMs})=>[track,startMs,inMs,outMs]),
   [['video',0,0,2000],['video',2000,0,2000],['audio',0,0,4000]]);
  assert.deepEqual(cut.clips.filter(clip=>clip.track==='audio').map(clip=>clip.gainPercent),[level]);
  assert.equal(await db.collection(media.approvals).countDocuments(scope),0);
  assert.equal(await db.collection(media.jobs).countDocuments(scope),0);
  await view.action('Approve saved cut');
  await view.saved.getByText('Approved',{exact:true}).waitFor();
  assert.equal(await db.collection(media.approvals).countDocuments(scope),1);
  const approval=await db.collection(media.approvals).findOne(scope);
  assert.equal(approval.revision,1);
  assert.equal(approval.cutId,cut.cutId);
  assert.equal(approval.cutDigest,cut.cutDigest);

  const prefix='/production/'+projectId+'/';
  const exportPath=(mode,profile)=>'/private-film/'+mode+'/'+projectId+'/'+cut.cutId+
   '?digest='+cut.cutDigest+'&revision='+approval.revision+'&profile='+profile;
  const exports=new Map();
  onStage('first-film-separate-profile-renders');
  for(const [profile,width,height] of frames){
   await view.profile.selectOption(profile);
   await view.action('Check output size');
   assert.equal(await view.flow.getByLabel('Intended output dimensions').textContent(),'Output · '+width+' × '+height);
   await view.action('Check rendering status','Completed: Check rendering status — not-started');
   assert.equal(await db.collection(media.jobs).countDocuments(scope),exports.size);
   await view.action('Render approved cut','Completed: Render approved cut — complete');
   const bytes=await download(page,view);
   assert.ok(bytes.length>100);
   exports.set(profile,{bytes:bytes.length,sha256:sha(bytes)});
  }
  assert.notEqual(exports.get('landscape-fit').sha256,exports.get('portrait-fit').sha256);
  const rendered=await db.collection(media.jobs).find(scope).sort({profile:1}).toArray();
  assert.deepEqual(rendered.map(({profile,cutId,cutDigest,approvalRevision,state})=>
   [profile,cutId,cutDigest,approvalRevision,state]),frames.map(([profile])=>
    [profile,cut.cutId,cut.cutDigest,approval.revision,'complete']));
  const {lastRenderAdmission,lastRenderCompletion,...afterApproval}=await db.collection(media.approvals).findOne(scope);
  assert.ok(lastRenderAdmission&&lastRenderCompletion);
  assert.deepEqual(afterApproval,approval);
  await freeOfSpend();
  const completed=await snapshot(db);

  async function unchanged(){
   assert.deepEqual(await snapshot(db),completed);
   await freeOfSpend();
  }

  async function reopen(fresh){
   await fresh.setViewportSize({width:390,height:844});
   const reopened=workspace(fresh);
   await reopened.studio.getByRole('option',{name:title,exact:true}).waitFor({state:'attached'});
   await reopened.studio.getByRole('combobox',{name:'Your saved movie projects'}).selectOption({label:title});
   await reopened.studio.getByRole('button',{name:'Open saved movie',exact:true}).click();
   await reopened.saved.getByText('Approved',{exact:true}).waitFor();
   await reopened.saved.click();
   await reopened.saved.getByText('Open',{exact:true}).waitFor();
   assert.equal(await reopened.studio.getByLabel('Selected film identity',{exact:true}).textContent(),projectId);
   assert.equal(await reopened.gain.inputValue(),String(level));
   for(const [profile] of frames){
    await reopened.profile.selectOption(profile);
    await reopened.action('Check rendering status','Completed: Check rendering status — complete');
    const bytes=await download(fresh,reopened);
    assert.deepEqual({bytes:bytes.length,sha256:sha(bytes)},exports.get(profile));
   }
   await unchanged();
  }

  async function checkAccess(credential,expected){
   const access=(path,body)=>fetch(base+path,{
    method:body===undefined?'GET':'POST',
    headers:{origin,...(body===undefined?{}:{'content-type':'application/json'}),
     ...(credential?{authorization:'Bearer '+credential}:{})},
    ...(body===undefined?{}:{body:JSON.stringify(body)}),
   });
   for(const [op,body] of [['listCuts',{}],['readCut',{cutId:cut.cutId}],['planCutPlayback',{cutId:cut.cutId,cutDigest:cut.cutDigest}]]){
    const response=await access(prefix+op,body);
    assert.equal(response.status,expected,op);
    const content=await response.json();
    if(expected===200&&op==='listCuts')assert.deepEqual(content.approval,{cutId:cut.cutId,cutDigest:cut.cutDigest});
    if(expected===200&&op==='readCut')assert.deepEqual(content,cut);
   }
   for(const [index,clip] of cut.clips.entries()){
    const response=await access(prefix+'assetPreview/'+clip.familyId+'/'+clip.versionId);
    assert.equal(response.status,expected,'first-film private source');
    const bytes=Buffer.from(await response.arrayBuffer());
    if(expected===200)assert.equal(sha(bytes),sha(fixtureBytes[index]));
   }
   for(const [profile] of frames){
    for(const mode of ['preview','download']){
     const response=await access(exportPath(mode,profile));
     assert.equal(response.status,expected===403?404:expected,'first-film private '+mode);
     const bytes=Buffer.from(await response.arrayBuffer());
     if(expected===200)assert.deepEqual({bytes:bytes.length,sha256:sha(bytes)},exports.get(profile));
    }
   }
  }
  console.log('EVIDENCE first-film writes '+JSON.stringify({
   projects:1,importedAssetsAndVersions:3,cuts:1,approvalRevision:approval.revision,
   renders:Object.fromEntries(exports),soundtrackPercent:level,previewWrites:0,providerCalls:0,reservations:0,charges:0,
  }));
  return {projectId,reopen,checkAccess,unchanged};
 }finally{
  await rm(input,{recursive:true,force:true});
 }
}
