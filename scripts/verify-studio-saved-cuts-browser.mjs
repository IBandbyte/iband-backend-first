import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');

async function observePlayback(page,recordSound) {
 await page.evaluate(record=>{
  const play=HTMLMediaElement.prototype.play, start=AudioBufferSourceNode.prototype.start;
  const createUrl=URL.createObjectURL, revokeUrl=URL.revokeObjectURL;
  const decode=AudioContext.prototype.decodeAudioData;
  const blobs=new Map();
  const hash=async bytes=>{
   const sum=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
   return Array.from(sum,value=>value.toString(16).padStart(2,'0')).join('');
  };
  window.savedCutPlayback={video:[],audio:[],decoded:[],recordings:[]};
  URL.createObjectURL=function(data){
   const url=createUrl.call(this,data);
   if(data instanceof Blob)blobs.set(url,data);
   return url;
  };
  URL.revokeObjectURL=function(url){
   blobs.delete(url);
   return revokeUrl.call(this,url);
  };
  HTMLMediaElement.prototype.play=function(){
   if(this.dataset.clipId){
    const {versionId}=this.dataset, muted=this.muted;
    const blob=blobs.get(this.src);
    window.savedCutPlayback.video.push(blob.arrayBuffer().then(async bytes=>[versionId,muted,await hash(bytes)]));
   }
   return play.call(this);
  };
  AudioContext.prototype.decodeAudioData=function(bytes,...args){
   window.savedCutPlayback.decoded.push(hash(bytes));
   return decode.call(this,bytes,...args);
  };
  AudioBufferSourceNode.prototype.start=function(when,offset,duration){
   const audible=this.buffer.getChannelData(0).some(sample=>Math.abs(sample)>.01);
   window.savedCutPlayback.audio.push([offset,duration,audible]);
   return start.call(this,when,offset,duration);
  };
  if(!record)return;
  const connect=AudioNode.prototype.connect, close=AudioContext.prototype.close;
  const taps=new WeakMap();
  AudioNode.prototype.connect=function(target,...args){
   const connection=connect.call(this,target,...args);
   if(target instanceof AudioDestinationNode&&!taps.has(this.context)){
    const tap=this.context.createMediaStreamDestination();
    connect.call(this,tap);
    const recorder=new MediaRecorder(tap.stream,{mimeType:'audio/webm;codecs=opus'});
    const chunks=[],stamp=Date.now()/1000;
    recorder.ondataavailable=event=>{if(event.data.size)chunks.push(event.data);};
    const clip=new Promise(resolve=>{
     recorder.onstop=async()=>{
      const bytes=new Uint8Array(await new Blob(chunks).arrayBuffer());
      const segments=[];
      for(let offset=0;offset<bytes.length;offset+=8192){
       segments.push(String.fromCharCode(...bytes.subarray(offset,offset+8192)));
      }
      resolve({stamp,data:btoa(segments.join(''))});
     };
    });
    recorder.start();
    taps.set(this.context,recorder);
    window.savedCutPlayback.recordings.push(clip);
   }
   return connection;
  };
  AudioContext.prototype.close=function(){
   const tap=taps.get(this);
   if(tap?.state==='recording')tap.stop();
   return close.call(this);
  };
 },recordSound);
}

export async function verifySavedCutsInStudio({page,base,origin,projectId,otherProjectId,token,foreignToken,db,calls,capture}) {
 const workspace=page.getByRole('region',{name:'Creative assets',exact:true});
 const shelf=workspace.getByRole('region',{name:'Saved cuts',exact:true});
 const nameField=label=>workspace.getByLabel(label,{exact:true});
 const review=workspace.getByRole('region',{name:'Scene and shot review',exact:true});
 const carousel=review.getByRole('region',{name:'Shot versions',exact:true});
 const row=id=>shelf.locator(`button[data-cut-id="${id}"]`);
 const original='quick-cut',legacy='first_assembly';
 const rehearsal=process.env.STUDIO_SAVED_CUTS_REHEARSAL_FILES
  ?JSON.parse(process.env.STUDIO_SAVED_CUTS_REHEARSAL_FILES):null;
 assert.ok(!rehearsal||(rehearsal.length===2&&rehearsal.every(path=>path.startsWith('/'))));
 const duration=rehearsal?5000:1600;
 const family=rehearsal?'family-exchange':'forest-courier';
 const dialogue='shared-soundtrack';
 const current='[aria-current="true"]';
 const production=base+'/production/'+projectId+'/';
 const call=(op,body={},credential=token)=>fetch(production+op,{
  method:'POST',headers:{origin,authorization:'Bearer '+credential,
   'content-type':Buffer.isBuffer(body)?'application/octet-stream':'application/json'},
  body:Buffer.isBuffer(body)?body:JSON.stringify(body),
 });
 async function ok(op,body){
  const response=await call(op,body);
  assert.equal(response.status,200,op);
  return response.json();
 }
 const spend=()=>Promise.all(['movie_mentor_inference_spend_reservation','movie_mentor_inference_entitlement']
  .map(name=>db.collection(name).find({}).sort({_id:1}).toArray()));
 const credits=await spend(),initialCalls=calls();
 const temp=await mkdtemp(join(tmpdir(),'studio-saved-cuts-'));
 let screen,finishCapture;
 async function openFilm(id){
  const picker=page.getByRole('combobox',{name:'Your saved movie projects',exact:true});
  await picker.selectOption(id);
  await page.getByRole('button',{name:'Open saved movie',exact:true}).click();
  await page.waitForFunction(film=>document.querySelector('[aria-label="Selected film identity"]')?.textContent===film,id);
 }
 const scroll=locator=>locator.evaluate(node=>node.scrollIntoView({block:'start'}));
 const pace=()=>capture?page.waitForTimeout(850):Promise.resolve();
 async function openCut(id,control=row(id)){
  const [response]=await Promise.all([
   page.waitForResponse(r=>r.url()===production+'readCut'&&r.request().postDataJSON().cutId===id),
   control.click(),
  ]);
  assert.equal(response.status(),200);
  await row(id).and(shelf.locator(current)).waitFor();
  assert.equal(await nameField('New or existing cut ID').inputValue(),id);
 }
 try {
  await page.setViewportSize({width:390,height:844});
  await shelf.getByText('No cuts have been saved for this film yet.',{exact:true}).waitFor();
  const media=new Map();
  async function ingest({versionId,assetId,kind,group,parentVersionId,bytes}){
   const receipt=await ok('ingest/'+kind,bytes);
   const expected=sha256(bytes);
   assert.equal(receipt.sha256,expected);
   media.set(group+'/'+versionId,expected);
   await ok('registerAsset',{assetId,kind,receipt});
   await ok('appendVersion',{assetId,familyId:group,versionId,parentVersionId});
  }
  for(const [versionId,color,x,parentVersionId] of [
   ['Quick-cut','0x29463f',430,null],['Longer-hold-take','0x395949',260,'Quick-cut'],
  ]){
   const file=rehearsal?.[parentVersionId?1:0]??join(temp,versionId+'.mp4'),assetId='asset-'+versionId;
   const font='/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf';
   if(!rehearsal)execFileSync('/usr/bin/ffmpeg',['-hide_banner','-loglevel','error','-f','lavfi',
    '-i',`color=c=${color}:s=640x360:r=25:d=2`,'-vf',[
     ...[29,88,132,234,347,590].map((left,i)=>`drawbox=x=${left}:y=0:w=${12+i*4}:h=${250+i*5}:color=0x1b312b:t=fill`),
     `drawbox=x=${x}:y=156:w=36:h=96:color=0xe2ad68:t=fill`,
     `drawtext=fontfile=${font}:text=LOCAL FOREST REHEARSAL:fontsize=16:fontcolor=white:x=18:y=18`,
     `drawtext=fontfile=${font}:text=${versionId==='Quick-cut'?'Quick cut':'Longer hold'}:fontsize=32:fontcolor=white:x=18:y=300`,
    ].join(','),'-an','-threads','1','-c:v','libx264','-pix_fmt','yuv420p',file]);
   await ingest({versionId,assetId,kind:'video',group:family,parentVersionId,bytes:await readFile(file)});
  }
  const track=join(temp,'shared.wav');
  if(rehearsal){
   const samples=rehearsal.map(file=>execFileSync('/usr/bin/ffmpeg',['-v','error','-i',file,'-map','0:a:0','-f','s16le','-']));
   assert.deepEqual(samples[0],samples[1],'Both edits must carry the same soundtrack');
   execFileSync('/usr/bin/ffmpeg',['-v','error','-i',rehearsal[0],'-map','0:a:0','-c:a','pcm_s16le',track]);
   console.log('Saved cuts media fixture: creator rehearsal. Source soundtracks decode identically.');
  }else{
   execFileSync('/usr/bin/ffmpeg',['-v','error','-f','lavfi','-i','sine=frequency=440:sample_rate=44100',
    '-t','2','-c:a','pcm_s16le',track]);
   console.log('Saved cuts media fixture: labelled local forest footage and synthetic tone.');
  }
  await ingest({versionId:dialogue,assetId:dialogue,kind:'audio',group:dialogue,parentVersionId:null,bytes:await readFile(track)});
  const clips=[
   {clipId:'reaction',familyId:family,versionId:'Quick-cut',track:'video',startMs:0,inMs:0,outMs:duration},
   {clipId:'soundtrack',familyId:dialogue,versionId:dialogue,track:'audio',startMs:0,inMs:0,outMs:duration},
  ];
  async function verifyPlaying(version){
   await workspace.getByRole('button',{name:new RegExp('/'+version+' at 0 ms')}).click();
   await carousel.getByRole('heading',{name:'Viewing · '+version,exact:true}).waitFor();
   await carousel.getByText('Approved · Quick-cut',{exact:true}).waitFor();
   await scroll(carousel);
   await carousel.getByRole('button',{name:'Play in context',exact:true}).click();
   await page.waitForFunction(id=>[...document.querySelectorAll('video[data-version-id]')]
    .some(video=>video.dataset.versionId===id&&!video.paused&&!video.hidden&&video.currentTime>.25),version);
   await carousel.getByRole('button',{name:'Stop context',exact:true}).waitFor({state:'hidden'});
  }
  const quick=await ok('saveCut',{cutId:original,clips});
  await ok('saveCut',{cutId:legacy,clips});
  const approval=await ok('approveCut',{cutId:original,cutDigest:quick.cutDigest,expectedRevision:0});
  await page.getByLabel('Movie title',{exact:true}).fill(rehearsal?'Family exchange rehearsal':'Forest sequence rehearsal');
  await page.getByRole('button',{name:'Save movie title',exact:true}).click();
  await page.getByText('Movie title saved.',{exact:true}).waitFor();
  await shelf.getByRole('button',{name:'Refresh cuts',exact:true}).click();
  await row(original).getByText('Quick cut',{exact:true}).waitFor();
  await row(original).getByText('Approved',{exact:true}).waitFor();
  await row(legacy).getByText('First assembly',{exact:true}).waitFor();
  await openCut(original);
  await observePlayback(page,Boolean(capture));
  if(capture){
   screen=await page.context().newCDPSession(page);
   const frames=[],writes=[];
   screen.on('Page.screencastFrame',event=>{
    if(event.metadata.timestamp){
     const file=String(frames.length).padStart(5,'0')+'.jpg';
     frames.push({file,stamp:event.metadata.timestamp});
     writes.push(writeFile(join(capture,file),Buffer.from(event.data,'base64')));
    }
    void screen.send('Page.screencastFrameAck',{sessionId:event.sessionId}).catch(()=>{});
   });
   await scroll(shelf);
   await screen.send('Page.startScreencast',{format:'jpeg',quality:86,maxWidth:390,maxHeight:844,everyNthFrame:1});
   finishCapture=async()=>{
    const end=Date.now()/1000;
    await screen.send('Page.stopScreencast');
    await Promise.all(writes);
    const clips=await page.evaluate(()=>Promise.all(window.savedCutPlayback.recordings));
    assert.equal(clips.length,2);
    const audio=[];
    for(const [index,{stamp,data}] of clips.entries()){
     const file='playback-'+index+'.webm';
     await writeFile(join(capture,file),Buffer.from(data,'base64'));
     audio.push({file,stamp});
    }
    await writeFile(join(capture,'timeline.json'),JSON.stringify({frames,end,audio}));
   };
  }
  await pace();
  await workspace.getByRole('button',{name:/Quick-cut at 0 ms/}).click();
  await carousel.getByRole('heading',{name:'Viewing · Quick-cut',exact:true}).waitFor();
  await scroll(carousel);
  await carousel.getByRole('button',{name:'Next version',exact:true}).click();
  await carousel.getByRole('heading',{name:'Viewing · Longer-hold-take',exact:true}).waitFor();
  await carousel.getByText('Approved · Quick-cut',{exact:true}).waitFor();
  await pace();
  const cutName=review.getByLabel('Alternative cut name',{exact:true});
  assert.equal(await cutName.inputValue(),'Longer hold take');
  await cutName.fill('Longer hold');
  await pace();
  const [proposed]=await Promise.all([
   page.waitForResponse(r=>r.url()===production+'reviewScene'),
   review.getByRole('button',{name:'Create alternative cut',exact:true}).click(),
  ]);
  const input=proposed.request().postDataJSON();
  assert.match(input.alternativeCutId,/^cut-[0-9a-f-]{36}$/);
  assert.equal(input.displayName,'Longer hold');
  const {proposal}=await proposed.json();
  const confirmed={...input,confirmation:proposal.confirmation};
  assert.equal((await call('saveShotRevision',{...confirmed,displayName:'Changed name'})).status,409);
  const confirm=review.getByRole('button',{name:'Confirm and save alternative cut',exact:true});
  await confirm.scrollIntoViewIfNeeded();
  await pace();
  await confirm.click();
  await review.getByText('“Longer hold” saved to Saved cuts.',{exact:true}).waitFor();
  const alternative=input.alternativeCutId;
  await row(alternative).getByText('Longer hold',{exact:true}).waitFor();
  await scroll(shelf);
  await pace();
  const saved=await ok('readCut',{cutId:alternative});
  assert.equal(saved.displayName,'Longer hold');
  assert.equal(saved.parentCutId,original);
  assert.deepEqual(saved.clips.map(({versionDigest,...clip})=>clip),
   [{...clips[0],versionId:'Longer-hold-take'},clips[1]]);
  assert.deepEqual(await ok('saveShotRevision',confirmed),saved);
  await openFilm(otherProjectId);
  assert.equal(await shelf.getByText('Longer hold',{exact:true}).count(),0);
  await openFilm(projectId);
  await row(alternative).getByText('Longer hold',{exact:true}).waitFor();
  assert.equal(await row(alternative).getByText('Approved',{exact:true}).count(),0);
  assert.equal(await row(alternative).getAttribute('aria-current'),null);
  await scroll(shelf);
  const phone=await row(alternative).boundingBox();
  assert.ok(phone.height>=44&&phone.x>=0&&phone.x+phone.width<=390);
  const beforeViewing=await ok('listCuts');
  await pace();
  await openCut(alternative,shelf.getByRole('button',{name:/^Longer hold /}));
  await workspace.getByRole('button',{name:/Longer-hold-take at 0 ms/}).waitFor();
  await row(alternative).getByText('Open',{exact:true}).waitFor();
  await row(original).getByText('Approved',{exact:true}).waitFor();
  await pace();
  await verifyPlaying('Longer-hold-take');
  await scroll(shelf);
  await openCut(original,shelf.getByRole('button',{name:/^Quick cut /}));
  await workspace.getByRole('button',{name:/Quick-cut at 0 ms/}).waitFor();
  await row(original).getByText('Open',{exact:true}).waitFor();
  await row(original).getByText('Approved',{exact:true}).waitFor();
  await pace();
  await verifyPlaying('Quick-cut');
  await scroll(shelf);
  await pace();
  const playback=await page.evaluate(async()=>({
   video:await Promise.all(window.savedCutPlayback.video),
   audio:window.savedCutPlayback.audio,decoded:await Promise.all(window.savedCutPlayback.decoded),
  }));
  assert.deepEqual(playback.video,['Longer-hold-take','Quick-cut'].map(version=>[version,true,media.get(family+'/'+version)]));
  assert.deepEqual(playback.decoded,Array(2).fill(media.get(dialogue+'/'+dialogue)));
  assert.deepEqual(playback.audio,Array(2).fill([0,duration/1000,true]));
  console.log('GREEN APPLICATION_SAVED_CUTS_REOPENED_EXACT_PICTURE_AND_SHARED_SOUNDTRACK_ONCE');
  await finishCapture?.();
  assert.deepEqual(await ok('listCuts'),beforeViewing);
  assert.deepEqual(await ok('readCut',{cutId:original}),quick);
  assert.deepEqual(await ok('readApproval'),approval);
  console.log('GREEN APPLICATION_SAVED_CUTS_PHONE_NAMING_REOPEN_AND_INDEPENDENT_APPROVAL');

  await ok('saveCut',{cutId:'same-display-name',displayName:'Longer hold',parentCutId:original,clips});
  await shelf.getByRole('button',{name:'Refresh cuts',exact:true}).click();
  for(const id of [alternative,'same-display-name']){
   await row(id).getByText('Longer hold',{exact:true}).waitFor();
   await row(id).getByText(id,{exact:true}).waitFor();
  }
  await openCut('same-display-name');
  await openCut(alternative);
  await openCut(legacy);
  const cutIdInput=nameField('New or existing cut ID');
  await cutIdInput.fill(original);
  await workspace.getByRole('button',{name:'Load cut',exact:true}).click();
  await row(original).and(shelf.locator(current)).waitFor();
  console.log('GREEN APPLICATION_SAVED_CUTS_LEGACY_DUPLICATE_NAMES_AND_LOAD_BY_ID');

  await workspace.getByRole('button',{name:/Quick-cut at 0 ms/}).click();
  await nameField('Source end ms').fill('1200');
  await workspace.getByRole('button',{name:'Update selected clip',exact:true}).click();
  const edited=workspace.getByRole('button',{name:/Quick-cut at 0 ms \(0–1200\)/});
  await edited.waitFor();
  await row(alternative).click();
  await shelf.getByText(/You have unsaved timeline edits/).waitFor();
  assert.equal(await row(original).getAttribute('aria-current'),'true');
  await edited.waitFor();
  await openFilm(otherProjectId);
  assert.equal(await edited.count(),0);
  await openFilm(projectId);
  await edited.waitFor();
  await workspace.getByRole('button',{name:'Restore saved draft',exact:true}).click();
  await workspace.getByRole('button',{name:new RegExp(`Quick-cut at 0 ms \\(0–${duration}\\)`)}).waitFor();
  assert.deepEqual(await ok('readCut',{cutId:original}),quick);
  console.log('GREEN APPLICATION_SAVED_CUTS_DIRTY_CUT_SWITCH_DENIAL_AND_PER_FILM_DRAFT_RECOVERY');

  for(let index=0;index<19;index++)await ok('saveCut',{cutId:'archive-'+String(index).padStart(2,'0'),clips});
  await shelf.getByRole('button',{name:'Refresh cuts',exact:true}).click();
  await row('archive-00').waitFor();
  const firstPage=await ok('listCuts');
  assert.equal(firstPage.cuts.length,20);
  assert.ok(firstPage.next);
  assert.deepEqual(Object.keys(firstPage.cuts[0]).sort(),['cutDigest','cutId','displayName']);
  // A confirmed new cut must surface even if its ID sorts beyond the first page.
  await openCut('archive-00');
  await workspace.getByRole('button',{name:/Quick-cut at 0 ms/}).click();
  await carousel.getByRole('button',{name:'Next version',exact:true}).click();
  await carousel.getByRole('heading',{name:'Viewing · Longer-hold-take',exact:true}).waitFor();
  await review.getByRole('group',{name:'Review a replacement shot'}).getByText('Advanced cut ID',{exact:true}).click();
  await review.getByLabel('New revision cut ID').fill('zz-later-named-cut');
  // Accept the suggested name for this save.
  await review.getByRole('button',{name:'Create alternative cut',exact:true}).click();
  await review.getByRole('button',{name:'Confirm and save alternative cut',exact:true}).click();
  await row('zz-later-named-cut').getByText('Longer hold take',{exact:true}).waitFor();
  assert.ok(!(await ok('listCuts')).cuts.some(cut=>cut.cutId==='zz-later-named-cut'));
  console.log('GREEN APPLICATION_SAVED_CUTS_CONFIRMED_NAME_VISIBLE_BEFORE_NEXT_PAGE');
  await shelf.getByRole('button',{name:'Show more cuts',exact:true}).click();
  await row('same-display-name').waitFor();
  assert.equal(await shelf.locator('button[data-cut-id]').count(),24);
  await row(original).getByText('Approved',{exact:true}).waitFor();
  for(const [op,input] of [['listCuts',{}],['listCuts',{after:firstPage.next}],['readCut',{cutId:alternative}]]){
   assert.equal((await call(op,input,foreignToken)).status,403);
   assert.equal((await call(op,input,'invalid-session')).status,401);
  }
  assert.equal((await call('listCuts',{projectId:otherProjectId})).status,400);
  await page.getByRole('button',{name:'Sign out test session',exact:true}).click();
  await page.getByRole('status',{name:'Studio authority locked'}).waitFor();
  await page.getByRole('button',{name:'Authenticate foreign test session',exact:true}).click();
  await page.getByRole('button',{name:'Release test credential',exact:true}).click();
  await page.getByRole('button',{name:'Open saved movie',exact:true}).waitFor();
  assert.equal(await shelf.count(),0);
  assert.deepEqual(await ok('readApproval'),approval);
  assert.deepEqual(await spend(),credits);
  assert.equal(calls(),initialCalls);
  console.log('GREEN APPLICATION_SAVED_CUTS_PAGED_OWNER_SCOPE_AND_ZERO_SPEND');
 }finally{
  if(screen)await screen.detach().catch(()=>{});
  await rm(temp,{recursive:true,force:true});
 }
}
