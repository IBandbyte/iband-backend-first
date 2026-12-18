import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {chromium} from 'playwright';

export async function verifySceneRevision({root,base,media,owner,film,family,post,ok,snapshotDb,snapshotMedia,snapshotSpend}) {
  async function importVersion(versionId,kind,source,parentVersionId=null) {
    const assetId='asset-'+versionId;
    const file=join(root,assetId+(kind==='video'?'.mp4':'.wav'));
    execFileSync('/usr/bin/ffmpeg',['-hide_banner','-loglevel','error','-f','lavfi','-i',source,'-t','1',
      ...(kind==='video'?['-c:v','libx264','-threads','1','-pix_fmt','yuv420p']:['-c:a','pcm_s16le']),file]);
    const receipt=await ok('ingest/'+kind,await readFile(file),{binary:true});
    await ok('registerAsset',{assetId,kind,receipt});
    await ok('appendVersion',{assetId,familyId:family,versionId,parentVersionId});
  }

  const original='original-black-shot', replacement='revised-motion-shot', audio='quiet-track';
  await importVersion(original,'video','color=c=black:s=160x120:r=25');
  await importVersion(replacement,'video','testsrc2=size=320x240:rate=25',original);
  await importVersion(audio,'audio','anullsrc=r=48000:cl=stereo');
  const clip=(clipId,versionId,startMs,track='video')=>({clipId,familyId:family,versionId,track,startMs,inMs:0,outMs:800});
  const cut=await ok('saveCut',{cutId:'scene-original',clips:[
    clip('opening-shot','earlier-version',0),clip('revision-shot',original,800),
    clip('neighbor-shot','earlier-version',1600),clip('sound-bed',audio,800,'audio'),
  ]});
  const approval=await ok('readApproval',{});
  const approved=await ok('approveCut',{cutId:cut.cutId,cutDigest:cut.cutDigest,expectedRevision:approval.revision});
  const request={cutId:cut.cutId,cutDigest:cut.cutDigest,clipId:'revision-shot'};
  const before=await snapshotDb();
  const beforeMedia=await snapshotMedia();
  const spend=await snapshotSpend();
  const scene=await ok('reviewScene',request);
  assert.equal(scene.generationAuthorized,false);
  assert.equal(scene.proposal,null);
  assert.deepEqual(scene.video.sample,{startMs:800,endMs:1600});
  assert.deepEqual(scene.video.signals,{dark:true,still:true});
  assert.deepEqual(scene.neighbors.map(clip=>clip.clipId),['opening-shot','neighbor-shot']);
  assert.equal(scene.neighbors[0].gapMs,0);
  assert.deepEqual(scene.audio[0].signals,{silence:true});
  assert.ok(scene.findings.some(text=>text.includes('room tone')));
  for (const [body, options, status] of [
    [request,{actor:'synthetic-other-creator'},403],[request,{actor:null},401],
    [request,{project:'synthetic-foreign-film'},403],[{...request,cutDigest:'0'.repeat(64)},{},409],
  ]) assert.equal((await post('reviewScene',body,options)).status,status);
  assert.deepEqual(await snapshotDb(),before);
  assert.deepEqual(await snapshotMedia(),beforeMedia);
  console.log('GREEN SCENE_REVIEW_PHYSICAL_BOUNDED_DARK_STILL_SILENCE_AND_OWNER_SCOPE');

  const revision={...request,replacementVersionId:replacement,replacementInMs:160,alternativeCutId:'scene-revision'};
  for(const change of [{replacementInMs:240},{replacementVersionId:'earlier-version'},{replacementInMs:5}]) {
    assert.equal((await post('reviewScene',{...revision,...change})).status,409);
  }
  const proposed=await ok('reviewScene',revision);
  assert.deepEqual(proposed.proposal.replacement.sample,{startMs:800,endMs:1600});
  assert.ok(proposed.findings.some(text=>text.includes('framing and motion')));
  const directed=await ok('reviewScene',{...revision,pacingIntent:'hold-reaction'});
  assert.deepEqual(directed.video,proposed.video);
  assert.match(directed.pacingAdvice,/Keep the hold/);
  assert.match(directed.proposal.pacingAdvice,/expression to register/);
  assert.equal((await post('reviewScene',{...request,pacingIntent:'guess'})).status,409);
  for(const direction of [{},{pacingIntent:'sustain-motion'}]){
    assert.equal((await post('saveShotRevision',{...revision,...direction,confirmation:directed.proposal.confirmation})).status,409);
  }
  const confirmed={...revision,confirmation:proposed.proposal.confirmation};
  for(const [body,options,status] of [
    [revision,{},409],[{...confirmed,alternativeCutId:'retargeted-cut'},{},409],
    [confirmed,{actor:'synthetic-rotated-owner-session'},409],
    [confirmed,{actor:'synthetic-other-creator'},403],[confirmed,{actor:null},401],
  ]) assert.equal((await post('saveShotRevision',body,options)).status,status);
  const asset=await ok('readAsset',{assetId:'asset-'+replacement});
  const replacementFile=join(media,owner,film,asset.kind,asset.objectId);
  const untouched=await readFile(replacementFile);
  const altered=Buffer.from(untouched);
  altered[altered.length-1]^=1;
  try {
    await writeFile(replacementFile,altered);
    assert.equal((await post('saveShotRevision',confirmed)).status,409);
  } finally {
    await writeFile(replacementFile,untouched);
  }
  assert.deepEqual(await snapshotDb(),before);
  assert.deepEqual(await snapshotMedia(),beforeMedia);
  const unchangedApproval=await ok('approveCut',{cutId:cut.cutId,cutDigest:cut.cutDigest,expectedRevision:approved.revision});
  assert.equal((await post('saveShotRevision',confirmed)).status,409);
  assert.equal((await post('readCut',{cutId:revision.alternativeCutId})).status,409);

  const browser=await chromium.launch({headless:true,executablePath:process.env.STUDIO_BROWSER_EXECUTABLE||'/usr/bin/chromium'});
  try{
    const page=await browser.newPage();
    const outside=[];
    await page.route('**/*',route=>{
      if(new URL(route.request().url()).origin===base)return route.continue();
      outside.push(new URL(route.request().url()).origin);
      return route.abort();
    });
    await page.goto(base+'/synthetic-quote-workbench');
    const cutField=page.getByLabel('New or existing cut ID',{exact:true});
    await cutField.fill(cut.cutId);
    await page.getByRole('button',{name:'Load cut',exact:true}).click();
    await page.getByRole('button',{name:new RegExp(original+' at 800 ms')}).click();
    const review=page.getByRole('region',{name:'Scene and shot review'});
    await review.getByRole('button',{name:'Review selected shot',exact:true}).click();
    await review.getByText(/Dark frames detected/).waitFor();
    await review.getByText(/quiet interval/).waitFor();
    await review.getByLabel('Replacement version ID').fill(replacement);
    await review.getByLabel('Replacement source start (ms)').fill('160');
    await review.getByText('Advanced cut ID',{exact:true}).click();
    await review.getByLabel('New revision cut ID').fill(revision.alternativeCutId);
    await review.getByRole('button',{name:'Create alternative cut'}).click();
    const confirm=review.getByRole('button',{name:'Confirm and save alternative cut'});
    await confirm.waitFor();
    const pacing=review.getByLabel('Pacing intent');
    await pacing.selectOption('hold-reaction');
    assert.equal(await confirm.count(),0);
    await review.getByRole('button',{name:'Create alternative cut'}).click();
    await review.getByText(/Keep the hold if the expression/).waitFor();
    await review.getByText(/long enough for the expression to register/).waitFor();
    await page.getByRole('button',{name:/earlier-version at 0 ms/}).click();
    assert.equal(await pacing.inputValue(),'');
    await page.getByRole('button',{name:new RegExp(original+' at 800 ms')}).click();
    assert.equal(await pacing.inputValue(),'hold-reaction');
    await pacing.selectOption('sustain-motion');
    await review.getByRole('button',{name:'Create alternative cut'}).click();
    await review.getByText(/If the action loses momentum/).waitFor();
    await confirm.waitFor();
    assert.equal((await post('readCut',{cutId:revision.alternativeCutId})).status,409);
    await review.getByLabel('Replacement source start (ms)').fill('120');
    assert.equal(await confirm.count(),0);
    await review.getByLabel('Replacement source start (ms)').fill('160');
    await review.getByRole('button',{name:'Create alternative cut'}).click();
    const [written]=await Promise.all([
      page.waitForResponse(response=>response.url().endsWith('/saveShotRevision')),confirm.click(),
    ]);
    assert.equal(written.status(),200);
    const alternative=await written.json();
    await review.getByText(`“${alternative.displayName}” saved to Saved cuts.`,{exact:true}).waitFor();
    assert.deepEqual(await ok('saveShotRevision',written.request().postDataJSON()),alternative);
    assert.equal(alternative.parentCutId,cut.cutId);
    const protectedClips=clips=>clips.filter(clip=>clip.clipId!=='revision-shot');
    assert.deepEqual(protectedClips(alternative.clips),protectedClips(cut.clips));
    const alternateShot=alternative.clips.find(clip=>clip.clipId==='revision-shot');
    assert.deepEqual([alternateShot.clipId,alternateShot.startMs,alternateShot.inMs,alternateShot.outMs,alternateShot.versionId],
      ['revision-shot',800,160,960,replacement]);
    assert.deepEqual(await ok('readCut',{cutId:cut.cutId}),cut);
    assert.deepEqual(await ok('readApproval',{}),unchangedApproval);
    assert.equal((await post('render',{cutId:alternative.cutId,cutDigest:alternative.cutDigest,expectedRevision:unchangedApproval.revision})).status,409);
    assert.deepEqual(await snapshotMedia(),beforeMedia);
    assert.deepEqual(await snapshotSpend(),spend);
    assert.deepEqual(outside,[]);
    console.log('GREEN SCENE_PACING_INTENT_DISTINCT_ADVICE_SHOT_SCOPE_AND_BOUND_CONFIRMATION');
    console.log('GREEN SHOT_REVISION_CHROMIUM_EXPLICIT_CONFIRMATION_PRESERVES_SOURCE_AUDIO_AND_APPROVAL');
    await cutField.fill(alternative.cutId);
    await page.getByRole('button',{name:'Load cut',exact:true}).click();
    await page.getByRole('button',{name:'Refresh approval',exact:true}).click();
    await page.getByRole('button',{name:'Approve saved cut',exact:true}).click();
    await page.getByText('Completed: Approve saved cut',{exact:true}).waitFor();
    assert.equal((await ok('readApproval',{})).cutDigest,alternative.cutDigest);
    assert.deepEqual(await ok('readCut',{cutId:cut.cutId}),cut);
    assert.deepEqual(await snapshotMedia(),beforeMedia);
    assert.deepEqual(await snapshotSpend(),spend);
    console.log('GREEN SHOT_REVISION_PHYSICAL_STALE_REVIEW_DENIED_AND_SEPARATE_CREATOR_CUT_APPROVAL');
  }finally{
    await browser.close();
  }
}
