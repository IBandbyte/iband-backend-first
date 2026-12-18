import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';

const cutId='forest-context-fixture';
const singleId='forest-single-shot-fixture';
const family='forest-courier';
const first='Oak arrival',middle='Key reveal',last='Footsteps';
const short='reaction-original',hold='reaction-hold',moving='reaction-moving';
const stamp='SYNTHETIC FOREST REHEARSAL';

export async function verifyShotCarouselInStudio({page,base,origin,projectId,token,foreignToken,db,calls,captures}) {
 const temp=await mkdtemp(join(tmpdir(),'studio-forest-carousel-'));
 const path='/production/'+projectId+'/';
 const bearer=token=>token?{authorization:'Bearer '+token}:{};
 const request=(name,body,actor=token)=>fetch(base+path+name,{method:'POST',headers:{origin,...bearer(actor),
  'content-type':Buffer.isBuffer(body)?'application/octet-stream':'application/json'},
  body:Buffer.isBuffer(body)?body:JSON.stringify(body)});
 async function ok(name,body){
  const response=await request(name,body);
  assert.equal(response.status,200,name);
  return response.json();
 }
 async function fixture(versionId,label,detail,color,accent,x,parentVersionId=null,kind='video'){
  const file=join(temp,versionId+(kind==='audio'?'.wav':'.mp4'));
  const font='/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf';
  const args=kind==='audio'?['-i','sine=frequency=440:sample_rate=48000','-t','6','-c:a','pcm_s16le']:
   ['-i',`color=c=${color}:s=640x360:r=25:d=3`,'-vf',[
    'drawbox=x=0:y=248:w=iw:h=ih-248:color=0x101f1b:t=fill',
    'drawbox=x=0:y=270:w=iw:h=25:color=0x6d6855@0.55:t=fill',
    ...[28,87,130,230,348,590].map((left,index)=>`drawbox=x=${left}:y=0:w=${15+index*3}:h=${252+index*4}:color=0x141e1c@0.8:t=fill`),
    `drawbox=x=${x}:y=182:w=30:h=68:color=${accent}:t=fill`,
    `drawbox=x=${x+6}:y=164:w=18:h=18:color=0xeddcbe:t=fill`,
    `drawtext=fontfile=${font}:text=${stamp}:fontsize=14:fontcolor=0xcad8c1:x=24:y=22`,
    `drawtext=fontfile=${font}:text=${label}:fontsize=36:fontcolor=white:x=24:y=294`,
    `drawtext=fontfile=${font}:text=${detail}:fontsize=15:fontcolor=0xe2f4e2:x=26:y=336`,
   ].join(','),'-an','-threads','1','-c:v','libx264','-pix_fmt','yuv420p'];
  execFileSync('/usr/bin/ffmpeg',['-hide_banner','-loglevel','error','-f','lavfi',...args,file]);
  const bytes=await readFile(file);
  const receipt=await ok('ingest/'+kind,bytes);
  assert.equal(receipt.sha256,createHash('sha256').update(bytes).digest('hex'));
  const assetId='forest-'+versionId;
  await ok('registerAsset',{assetId,kind,receipt});
  await ok('appendVersion',{assetId,familyId:family,versionId,parentVersionId});
 }
 const approval=await ok('readApproval',{});
 try{
  await fixture('oak-arrival',first,'Courier reaches the oak','0x315a4b','0xe0a666',397);
  await fixture(short,middle,'Original reaction','0x39453d','0xd2ad62',433);
  await fixture(hold,middle,'Longer reaction before the reveal','0x28554f','0x93dfbd',482,short);
  await fixture(moving,middle,'Quick reaction and reveal','0x34404e','0xf6b06d',356,short);
  await fixture('footsteps',last,'A sound beyond the path','0x3d4e63','0xb5c3dd',455);
  await fixture('forest-room-tone','','','','',0,null,'audio');
  const clip=(clipId,versionId,startMs,inMs,outMs,track='video')=>({clipId,familyId:family,versionId,startMs,inMs,outMs,track});
  const cuts=[
   clip('reaction',short,2000,200,2200),clip('oak','oak-arrival',0,400,2400),
   clip('steps','footsteps',4000,200,2200),clip('bed','forest-room-tone',800,200,4800,'audio'),
  ];
  const cut=await ok('saveCut',{cutId,clips:cuts});
  await ok('saveCut',{cutId:singleId,clips:[clip('single','oak-arrival',0,400,2400)]});
  const approved=await ok('approveCut',{cutId,cutDigest:cut.cutDigest,expectedRevision:approval.revision});
  const baseInput={cutId,cutDigest:cut.cutDigest,clipId:'reaction'};
  const scoped=await ok('listShotVersions',baseInput);
  assert.deepEqual(scoped.versions,[hold,moving]);
  assert.equal(scoped.approvedVersionId,short);
  for(const name of ['listShotVersions','planShotPlayback']){
   assert.equal((await request(name,baseInput,foreignToken)).status,403);
   assert.equal((await request(name,baseInput,'invalid-session')).status,401);
  }
  assert.equal((await request('planShotPlayback',{...baseInput,viewVersionId:'oak-arrival',viewInMs:0})).status,409);
  const context=await ok('planShotPlayback',{...baseInput,viewVersionId:hold,viewInMs:0});
  assert.deepEqual(context.video.map(p=>[p.versionId,p.startMs,p.inMs,p.outMs]),[
   ['oak-arrival',1000,1400,2400],[hold,2000,0,2000],['footsteps',4000,200,1200],
  ]);
  assert.deepEqual(context.audio.map(p=>[p.versionId,p.startMs,p.inMs,p.outMs]),
   [['forest-room-tone',1000,400,4400]]);
  const collections=(await db.listCollections().toArray()).map(x=>x.name).filter(name=>
   name==='projects'||name.startsWith('movie_mentor_production_')||name.startsWith('movie_mentor_inference_')).sort();
  const snapshot=async()=>Promise.all(collections.map(name=>db.collection(name).find({}).sort({_id:1}).toArray()));
  const intact=await snapshot(),posts=calls();
  await page.evaluate(()=>{
   const old=HTMLMediaElement.prototype.play;
   const start=AudioBufferSourceNode.prototype.start;
   const stop=AudioBufferSourceNode.prototype.stop;
   window.shotPlaybackTrace={video:[],audio:[],stopped:0,timeline:[],visual:[]};
   HTMLMediaElement.prototype.play=function(){
    if(this.dataset.clipId)window.shotPlaybackTrace.video.push([this.dataset.versionId,this.currentTime]);
    return old.call(this);
   };
   AudioBufferSourceNode.prototype.start=function(when,offset,seconds){
    window.shotPlaybackTrace.audio.push([offset,seconds,this.buffer.getChannelData(0).some(x=>Math.abs(x)>0.01)]);
    return start.call(this,when,offset,seconds);
   };
   AudioBufferSourceNode.prototype.stop=function(...args){
    window.shotPlaybackTrace.stopped++;
    return stop.apply(this,args);
   };
   new MutationObserver(records=>{
    for(const {target,attributeName} of records)if(attributeName==='data-shot-context-active'&&target.dataset.shotContextActive==='true'){
     window.shotPlaybackTrace.timeline.push(target.dataset.shotClip);
    }
    const playing=document.querySelector('[data-timeline-shot][data-playing="true"]');
    if(playing&&window.shotPlaybackTrace.visual.at(-1)?.[0]!==playing.dataset.timelineShot){
     const selected=document.querySelector('[data-timeline-shot][aria-pressed="true"]');
     window.shotPlaybackTrace.visual.push([playing.dataset.timelineShot,selected?.dataset.timelineShot]);
    }
   }).observe(document.body,{subtree:true,attributes:true,attributeFilter:['data-shot-context-active','data-playing']});
  });
  const review=page.getByRole('region',{name:'Scene and shot review'});
  const carousel=review.getByRole('region',{name:'Shot versions'});
  const viewing=version=>carousel.getByRole('heading',{name:'Viewing · '+version,exact:true});
  const play=()=>carousel.getByRole('button',{name:'Play in context',exact:true}).click();
  const direction=review.getByRole('combobox',{name:'Pacing intent'});
  const choose=version=>page.getByRole('button',{name:new RegExp('/'+version+' at ')}).click();
  const load=async id=>{
   await page.getByLabel('New or existing cut ID',{exact:true}).fill(id);
   const [response]=await Promise.all([
    page.waitForResponse(r=>r.url()===base+path+'readCut'&&r.request().postDataJSON().cutId===id),
    page.getByRole('button',{name:'Load cut',exact:true}).click(),
   ]);
   assert.equal(response.status(),200);
  };
  await load(cutId);
  const storyOrder=await page.locator('[data-shot-clip]').evaluateAll(rows=>rows
   .map(row=>row.dataset.shotClip).filter(id=>id!=='bed'));
  assert.deepEqual(storyOrder,['oak','reaction','steps']);
  const visual=page.getByRole('region',{name:'Visual shot timeline',exact:true});
  assert.deepEqual(await visual.locator('[data-timeline-shot]').evaluateAll(rows=>rows.map(row=>row.dataset.timelineShot)),storyOrder);
  await visual.getByRole('button',{name:'Reaction original, 2 s to 4 s',exact:true}).click();
  await viewing(short).waitFor();
  assert.equal(await carousel.evaluate(section=>section===document.activeElement),true);
  await carousel.getByText('Approved · '+short,{exact:true}).waitFor();
  await direction.selectOption('hold-reaction');
  await carousel.getByRole('button',{name:'Next version'}).click();
  await viewing(hold).waitFor();
  assert.equal(await direction.inputValue(),'hold-reaction');
  await review.getByRole('button',{name:'Review selected shot'}).click();
  await review.getByText('Video '+hold+' sampled at',{exact:false}).waitFor();
  await review.getByText('Hold on a reaction',{exact:true}).last().waitFor();
  await page.waitForFunction(()=>document.querySelector('[aria-label="Selected version preview"]')?.readyState>=3);
  await carousel.screenshot({path:join(captures,'desktop.png'),animations:'disabled'});
  await play();
  await page.waitForFunction(()=>window.shotPlaybackTrace.video.length===3,null,{timeout:12000});
  const trace=await page.evaluate(()=>structuredClone(window.shotPlaybackTrace));
  assert.deepEqual(trace.video.map(x=>x[0]),['oak-arrival',hold,'footsteps']);
  for(const [idx,seconds] of [1.4,0,0.2].entries())assert.ok(Math.abs(trace.video[idx][1]-seconds)<.15);
  assert.deepEqual(trace.audio,[[.4,4,true]]);
  assert.deepEqual(trace.timeline,['oak','reaction','steps']);
  assert.deepEqual(trace.visual,[['oak','reaction'],['reaction','reaction'],['steps','reaction']]);
  await carousel.getByRole('button',{name:'Stop context'}).waitFor({state:'hidden'});
  console.log('GREEN APPLICATION_SHOT_CONTEXT_PLAYS_FOREST_TRIMS_AND_CONTINUOUS_TIMELINE_AUDIO');
  console.log('GREEN APPLICATION_VISUAL_TIMELINE_OPENS_VERSION_REVIEW_AND_TRACKS_PLAYBACK_SEPARATELY');

  const rail=carousel.getByRole('group',{name:'Browse shot versions'});
  await rail.focus();
  await page.keyboard.press('ArrowRight');
  await viewing(moving).waitFor();
  await page.setViewportSize({width:390,height:844});
  await page.waitForFunction(()=>document.querySelector('[aria-label="Selected version preview"]')?.readyState>=3);
  const cdp=await page.context().newCDPSession(page);
  await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
  await rail.scrollIntoViewIfNeeded();
  const area=await rail.boundingBox(), x=area.x+area.width*.25,y=area.y+area.height*.5;
  await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
  await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:x+55,y}]});
  await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  await viewing(hold).waitFor();
  await cdp.detach();
  await page.waitForFunction(()=>document.querySelector('[aria-label="Selected version preview"]')?.readyState>=3);
  await carousel.screenshot({path:join(captures,'phone.png'),animations:'disabled'});
  const railRect=await rail.boundingBox();
  for(const name of [short+', approved',moving]){
   const tile=await rail.getByRole('button',{name,exact:true}).boundingBox();
   const shown=Math.min(tile.x+tile.width,railRect.x+railRect.width)-Math.max(tile.x,railRect.x);
   assert.ok(shown>12&&shown<tile.width,'the adjacent card should peek on a phone');
  }

  const unavailable=base+path+'assetPreview/'+family+'/'+moving;
  await page.route(unavailable,route=>route.abort());
  await carousel.getByRole('button',{name:'Next version'}).click();
  await viewing(moving).waitFor();
  await carousel.getByText('Version '+moving+' could not be loaded.',{exact:true}).waitFor();
  assert.equal(await carousel.getByRole('button',{name:'Play in context'}).isEnabled(),false);
  await page.unroute(unavailable);
  await carousel.getByRole('button',{name:'Retry version',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('[aria-label="Selected version preview"]')?.readyState>=3);
  await viewing(moving).waitFor();

  for(const [version,order] of [['oak-arrival',['oak-arrival',short]],['footsteps',[short,'footsteps']]]){
   await choose(version);
   await viewing(version).waitFor();
   await page.evaluate(()=>{window.shotPlaybackTrace.video=[];});
   await play();
   await page.waitForFunction(()=>window.shotPlaybackTrace.video.length===2,null,{timeout:12000});
   assert.deepEqual(await page.evaluate(()=>window.shotPlaybackTrace.video.map(x=>x[0])),order);
   await carousel.getByRole('button',{name:'Stop context'}).click();
  }
  await load(singleId);
  await choose('oak-arrival');
  assert.equal(await carousel.getByRole('button',{name:'Next version'}).isVisible(),false);
  await page.evaluate(()=>{window.shotPlaybackTrace.video=[];});
  await play();
  await page.waitForFunction(()=>window.shotPlaybackTrace.video.length===1);
  await carousel.getByRole('button',{name:'Stop context'}).waitFor({state:'hidden'});
  assert.deepEqual(await page.evaluate(()=>window.shotPlaybackTrace.video.map(x=>x[0])),['oak-arrival']);
  await load(cutId);
  await choose(short);
  await carousel.getByRole('button',{name:'Next version'}).click();
  await play();
  await carousel.getByRole('button',{name:'Stop context'}).waitFor();
  const stops=await page.evaluate(()=>window.shotPlaybackTrace.stopped);
  await page.waitForFunction(()=>document.querySelector('[data-shot-context-active="true"]'));
  await carousel.getByRole('button',{name:'Next version'}).click();
  await viewing(moving).waitFor();
  assert.equal(await page.evaluate(()=>document.querySelectorAll('[data-shot-context-active="true"]').length),0);
  assert.ok(await page.evaluate(()=>window.shotPlaybackTrace.stopped)>stops);
  await play();
  await page.waitForFunction(()=>document.querySelector('[data-shot-context-active="true"]'));
  const shotStops=await page.evaluate(()=>window.shotPlaybackTrace.stopped);
  await choose('footsteps');
  await viewing('footsteps').waitFor();
  assert.equal(await page.locator('[data-shot-context-active="true"]').count(),0);
  assert.ok(await page.evaluate(()=>window.shotPlaybackTrace.stopped)>shotStops);
  await choose(short);
  assert.deepEqual(await snapshot(),intact);
  assert.equal(calls(),posts);
  console.log('GREEN APPLICATION_SHOT_CAROUSEL_SWIPE_KEYS_EDGE_CASES_AND_INTERRUPTION_WITHOUT_WRITES');

  await carousel.getByRole('button',{name:'Next version'}).click();
  await viewing(hold).waitFor();
  await review.getByText('Advanced cut ID',{exact:true}).click();
  await review.getByLabel('New revision cut ID').fill('forest-hold-alternative');
  const [proposed]=await Promise.all([
   page.waitForResponse(r=>r.url()===base+path+'reviewScene'),
   review.getByRole('button',{name:'Create alternative cut',exact:true}).click(),
  ]);
  const proposal=(await proposed.json()).proposal;
  assert.ok(proposal);
  const reviewed=proposed.request().postDataJSON();
  assert.equal(reviewed.pacingIntent,'hold-reaction');
  assert.equal(reviewed.replacementVersionId,hold);
  assert.equal((await request('saveShotRevision',{...reviewed,confirmation:proposal.confirmation,pacingIntent:'sustain-motion'})).status,409);
  assert.equal((await request('saveShotRevision',{...reviewed,confirmation:proposal.confirmation},foreignToken)).status,403);
  assert.equal((await request('saveShotRevision',{...reviewed,confirmation:proposal.confirmation},'invalid-session')).status,401);
  await review.getByRole('button',{name:'Confirm and save alternative cut',exact:true}).click();
  await review.getByText('“Reaction hold” saved to Saved cuts.',{exact:false}).waitFor();
  const alternative=await ok('readCut',{cutId:'forest-hold-alternative'});
  const changed=alternative.clips.find(clip=>clip.clipId==='reaction');
  const prior=cut.clips.find(clip=>clip.clipId==='reaction');
  assert.equal(changed.versionId,hold);
  assert.deepEqual(alternative.clips.map(clip=>clip.clipId===changed.clipId?
   {...clip,versionId:short,versionDigest:prior.versionDigest,inMs:200,outMs:2200}:clip),cut.clips);
  assert.equal(alternative.parentCutId,cutId);
  assert.deepEqual(await ok('readCut',{cutId}),cut);
  assert.deepEqual(await ok('readApproval',{}),approved);
  assert.equal(calls(),posts);
  console.log('GREEN APPLICATION_SHOT_CAROUSEL_BINDS_SELECTED_VERSION_DIRECTION_AND_CREATOR_CONFIRMATION');
 }finally{
  await rm(temp,{recursive:true,force:true});
 }
}
