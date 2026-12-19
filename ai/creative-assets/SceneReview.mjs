import {describeRenderTimeline} from './RenderProfiles.mjs';
import {attachedSound} from './TimelineSourceAudio.mjs';
import {normalizeCutDisplayName} from './FilmCutAuthority.mjs';
import {createHmac, randomBytes, timingSafeEqual} from 'node:crypto';

const id = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const contextEdgeMs = 1000;
const maxContextAudio = 8;
const maxAudioSourceMs = 120000;
const end = clip => clip.startMs + clip.outMs - clip.inMs;
const check = (ok, code) => { if (!ok) throw Error(code); };
const versionIdentity = clip => ({
  clipId: clip.clipId, familyId: clip.familyId, versionId: clip.versionId,
  startMs: clip.startMs, inMs: clip.inMs, outMs: clip.outMs,
});

function pacingAdvice(intent, sample) {
  if (!intent) return null;
  if (intent === 'hold-reaction') {
    return sample.signals.still
      ? 'Play through the reaction into the next beat. Keep the hold if the expression carries it. Check for frozen motion during the pause.'
      : 'Watch the reaction through to the next beat. Keep the shot long enough for the expression to register.';
  }
  return sample.signals.still
    ? 'Play across the still interval. If the action loses momentum, try a tighter trim or a moving replacement.'
    : 'Play across the cut and check whether the action carries smoothly into the next beat.';
}

export function createSceneReview({cuts, versions, approvals, inspection, verifySource}) {
  const signingKey = randomBytes(32);
  let reviewing = false;

  async function context(input) {
    check(input.pacingIntent === undefined || ['hold-reaction','sustain-motion'].includes(input.pacingIntent),
        'SCENE_REVIEW_INVALID_PACING_INTENT');
    const {actor,projectId,cutId,cutDigest,clipId} = input;
    check(id(clipId) && hash(cutDigest), 'SCENE_REVIEW_IDENTITY_REQUIRED');
    const cut = await cuts.read({actor,projectId,cutId});
    check(cut.cutDigest === cutDigest, 'SCENE_REVIEW_CUT_CHANGED');
    const shots = cut.clips.filter(clip => clip.track === 'video').sort((a,b) => a.startMs-b.startMs);
    const index = shots.findIndex(clip => clip.clipId === clipId);
    check(index >= 0, 'SCENE_REVIEW_VIDEO_SHOT_REQUIRED');
    const approval = await approvals.read({actor,projectId});
    return {cut, shot:shots[index], neighbors:[shots[index-1]??null,shots[index+1]??null], approval};
  }

  async function source(input, clip) {
    const {actor,projectId} = input;
    const version = await versions.read({actor,projectId,familyId:clip.familyId,versionId:clip.versionId});
    check(version.digest === clip.versionDigest && version.kind === clip.track, 'SCENE_REVIEW_VERSION_CHANGED');
    return version;
  }

  async function childVersion(input, shot, versionId) {
    const {actor,projectId} = input;
    check(id(versionId)&&versionId!==shot.versionId,'SHOT_REVISION_INPUT');
    const version=await versions.read({actor,projectId,familyId:shot.familyId,versionId});
    check(version.kind==='video'&&version.parentVersionId===shot.versionId,'SHOT_REVISION_PARENT_REQUIRED');
    return version;
  }

  function replacementRange(shot, inMs) {
    const outMs=inMs+end(shot)-shot.startMs;
    check(Number.isSafeInteger(inMs)&&inMs>=0&&outMs<=86400000,'SHOT_REVISION_INPUT');
    check([shot.startMs,shot.inMs,shot.outMs,inMs].every(ms=>ms%40===0),'SHOT_REVISION_FRAME_ALIGNMENT');
    return {inMs,outMs};
  }

  async function replacementFor(input, shot) {
    check(id(input.alternativeCutId)&&input.alternativeCutId!==input.cutId,'SHOT_REVISION_INPUT');
    replacementRange(shot,input.replacementInMs);
    return childVersion(input,shot,input.replacementVersionId);
  }

  async function viewedShot(input, shot) {
    if(input.viewVersionId===undefined||input.viewVersionId===shot.versionId) {
      check(input.viewInMs===undefined||input.viewInMs===shot.inMs,'SCENE_REVIEW_SOURCE_RANGE');
      return shot;
    }
    const version=await childVersion(input,shot,input.viewVersionId);
    return {...shot,versionId:version.versionId,versionDigest:version.digest,...replacementRange(shot,input.viewInMs)};
  }

  async function catalog(input) {
    const {shot,approval}=await context(input);
    await source(input,shot);
    const {actor,projectId}=input;
    const page=await versions.children({actor,projectId,familyId:shot.familyId,parentVersionId:shot.versionId,after:input.after});
    let approvedVersionId=null;
    if(approval.cutId) {
      const approved=await cuts.read({actor,projectId,cutId:approval.cutId});
      check(approved.cutDigest===approval.cutDigest,'SCENE_REVIEW_APPROVAL_CHANGED');
      const approvedShot=approved.clips.find(clip=>clip.clipId===shot.clipId&&clip.familyId===shot.familyId&&clip.track==='video');
      approvedVersionId=approvedShot?.versionId??null;
    }
    check((await approvals.read(input)).revision===approval.revision,'SCENE_REVIEW_APPROVAL_CHANGED');
    return {projectId,cutId:input.cutId,cutDigest:input.cutDigest,shot:versionIdentity(shot),approvedVersionId,...page};
  }

  function slice(clip, startMs, endMs) {
    const first=Math.max(startMs,clip.startMs),last=Math.min(endMs,end(clip));
    const inMs=clip.inMs+first-clip.startMs;
    return {...versionIdentity(clip),startMs:first,inMs,outMs:inMs+last-first};
  }

  async function playbackParts(input, cut, from, to, picture) {
    const {actor,projectId}=input;
    const video=[],audio=[];
    const soundtrack=cut.clips.filter(clip=>clip.track==='audio'&&clip.startMs<to&&end(clip)>from);
    check(soundtrack.length<=maxContextAudio,'SCENE_CONTEXT_AUDIO_LIMIT');
    for(const segment of picture) {
      const version=await source(input,segment);
      const {role,...clip}=segment;
      const part=slice(clip,from,to);
      video.push({role,...part});
      if(clip.sourceAudio!==true)continue;
      const media=await inspection.inspect({actor,projectId,version});
      const sound=attachedSound({...part,sourceAudio:true},media);
      if(sound){
        check(audio.length+soundtrack.length<maxContextAudio,'SCENE_CONTEXT_AUDIO_LIMIT');
        check(media.embeddedAudio.durationMs<=maxAudioSourceMs,'SCENE_CONTEXT_AUDIO_RANGE');
        audio.push(versionIdentity(sound));
      }
    }
    for(const clip of soundtrack){
      const version=await source(input,clip);
      const media=await inspection.inspect({actor,projectId,version});
      const segment=slice(clip,from,to);
      check(segment.outMs<=media.durationMs&&media.durationMs<=maxAudioSourceMs,'SCENE_CONTEXT_AUDIO_RANGE');
      audio.push({...segment,...(clip.gainPercent===undefined?{}:{gainPercent:clip.gainPercent})});
    }
    return {projectId,cutId:cut.cutId,cutDigest:cut.cutDigest,from,to,video,audio};
  }

  async function playback(input) {
    const {cut,shot,neighbors}=await context(input);
    const selected=await viewedShot(input,shot);
    const [previous,following]=neighbors;
    const from=previous?Math.max(previous.startMs,end(previous)-contextEdgeMs):shot.startMs;
    const to=following?Math.min(end(following),following.startMs+contextEdgeMs):end(shot);
    check(to-from<=122000,'SCENE_CONTEXT_DURATION_LIMIT');
    const sources=[['before',previous],['selected',selected],['after',following]];
    const picture=sources.filter(([,clip])=>clip).map(([role,clip])=>({...clip,role}));
    return {...await playbackParts(input,cut,from,to,picture),clipId:shot.clipId};
  }

  async function playCut(input) {
    const cut=await cuts.read(input);
    check(cut.cutDigest===input.cutDigest,'SCENE_REVIEW_CUT_CHANGED');
    return playTimeline(input,cut);
  }

  async function playDraft(input) {
    check(Object.keys(input).every(key=>['actor','projectId','clips'].includes(key)),'DRAFT_PLAYBACK_SCOPE');
    return {draft:true,...await playTimeline(input,await cuts.preview(input))};
  }

  async function playTimeline(input,cut) {
    const timeline=describeRenderTimeline(cut.clips);
    check(!timeline.error&&timeline.picture.length<=8,'CUT_PLAYBACK_LIMIT');
    const picture=timeline.picture.map(({clip})=>({...clip,role:'selected'}));
    return playbackParts(input,cut,0,timeline.durationMs,picture);
  }

  function signature(input, state, replacement, expiry) {
    check(hash(input.sessionBinding), 'SHOT_REVISION_SESSION_REQUIRED');
    return createHmac('sha256',signingKey).update(JSON.stringify([
      input.actor,input.projectId,input.sessionBinding,state.cut.cutId,state.cut.cutDigest,state.shot.clipId,
      input.alternativeCutId,normalizeCutDisplayName(input.displayName),replacement.digest,input.replacementInMs,state.approval.revision,expiry,input.pacingIntent,
    ])).digest();
  }

  function report(clip, media) {
    return {...versionIdentity(clip), profile:media.profile, sample:{
      startMs:clip.startMs + media.sample.inMs-clip.inMs,
      endMs:clip.startMs + media.sample.outMs-clip.inMs,
    }, signals:media.signals};
  }

  async function review(input) {
    check(!reviewing, 'SCENE_REVIEW_BUSY');
    reviewing = true;
    try {
      const state = await context(input);
      const {cut,shot,neighbors,approval} = state;
      const {actor,projectId} = input;
      const examine = async (clip,range) => inspection.review({actor,projectId,version:await source(input,clip),...range});
      check(input.viewVersionId===undefined||input.replacementVersionId===undefined,'SCENE_REVIEW_SCOPE');
      const viewed=await viewedShot(input,shot);
      const video = report(viewed,await examine(viewed,{inMs:viewed.inMs,outMs:viewed.outMs}));
      const layers = cut.clips.filter(clip => clip.track === 'audio' &&
        clip.startMs < video.sample.endMs && end(clip) > video.sample.startMs);
      const audio = [];
      for (const clip of layers.slice(0,2)) {
        const inMs = clip.inMs + Math.max(video.sample.startMs-clip.startMs,0);
        const outMs = clip.inMs + Math.min(end(clip),video.sample.endMs)-clip.startMs;
        audio.push(report(clip,await examine(clip,{inMs,outMs})));
      }
      const sides = [];
      for (const [index,neighbor] of neighbors.entries()) {
        if (!neighbor) continue;
        const media = await examine(neighbor,{metadataOnly:true});
        sides.push({side:index===0?'before':'after',...versionIdentity(neighbor),profile:media.profile,
          gapMs:index===0?shot.startMs-end(neighbor):neighbor.startMs-end(shot)});
      }

      const findings = [];
      if (video.signals.dark) findings.push('Dark frames detected. Check the intended exposure or trim the dark section.');
      if (video.signals.still) findings.push(input.pacingIntent ? 'A still interval was detected in the reviewed sample.' : 'A still interval was detected. Check whether the hold is intentional.');
      const originalAudio=viewed.sourceAudio===true
        ? (await inspection.inspect({actor,projectId,version:await source(input,viewed)})).embeddedAudio:null;
      if(originalAudio?.unsupported) findings.push('The original audio format is unsupported. Mute it or use a separate soundtrack.');
      const embeddedCoverage=originalAudio&&!originalAudio.unsupported&&originalAudio.durationMs>viewed.inMs
        ? [{startMs:viewed.startMs,inMs:viewed.inMs,outMs:Math.min(viewed.outMs,originalAudio.durationMs)}]:[];
      const audibleLayers=[...layers,...embeddedCoverage];
      if (!audibleLayers.length) findings.push('No separate audio clip covers this sample. Add or extend a timeline audio clip if sound is intended.');
      else {
        let covered=video.sample.startMs;
        let gap=false;
        for (const clip of audibleLayers.sort((a,b)=>a.startMs-b.startMs)) {
          if(clip.startMs>covered)gap=true;
          covered=Math.max(covered,end(clip));
        }
        if(gap||covered<video.sample.endMs) findings.push('Part of the sample has no timeline audio. Check the sound handoff or add room tone.');
      }
      for (const layer of audio) {
        if (layer.signals.silence) findings.push(`Audio ${layer.familyId}/${layer.versionId} has a quiet interval. Check its level, trim or room tone.`);
      }
      if (layers.length>audio.length) findings.push('Only the first two overlapping audio clips were sampled. Listen to the full mix.');
      for (const neighbor of sides) {
        if (neighbor.gapMs) findings.push(`There is a ${neighbor.gapMs} ms timeline gap ${neighbor.side} the shot. Check the cut boundary.`);
        if (JSON.stringify(neighbor.profile)!==JSON.stringify(video.profile)) {
          findings.push(`The ${neighbor.side==='before'?'previous':'next'} shot has a different frame size or rate. Check framing and motion at the edit.`);
        }
      }

      let proposal = null;
      if (input.replacementVersionId!==undefined) {
        const version = await replacementFor(input,shot);
        const changed = {...shot,versionId:version.versionId,inMs:input.replacementInMs,
          outMs:input.replacementInMs+shot.outMs-shot.inMs};
        const candidate = report(changed,await inspection.review({actor,projectId,version,inMs:changed.inMs,outMs:changed.outMs}));
        if (candidate.signals.dark || candidate.signals.still) findings.push('The replacement sample contains dark or still frames. Check them against the original and adjoining shots.');
        if ([video,...sides].some(row=>JSON.stringify(row.profile)!==JSON.stringify(candidate.profile))) {
          findings.push('The replacement frame size or rate differs from the original or adjoining shot. Preview the framing and motion across both edits.');
        }
        const expiry=Date.now()+300000;
        proposal = {alternativeCutId:input.alternativeCutId,displayName:normalizeCutDisplayName(input.displayName),replacement:candidate,
          pacingAdvice:pacingAdvice(input.pacingIntent,candidate),
          confirmation:expiry+'.'+signature(input,state,version,expiry).toString('hex')};
      }
      check((await approvals.read(input)).revision===approval.revision,'SCENE_REVIEW_APPROVAL_CHANGED');
      return {pacingIntent:input.pacingIntent ?? null,pacingAdvice:pacingAdvice(input.pacingIntent,video),
        projectId,cutId:cut.cutId,cutDigest:cut.cutDigest,video,audio,neighbors:sides,findings,proposal,
        approval:{revision:approval.revision,cutId:approval.cutId},generationAuthorized:false};
    } finally {
      reviewing = false;
    }
  }

  async function save(input, authenticate) {
    const state = await context(input);
    const {cut,shot,approval} = state;
    const version = await replacementFor(input,shot);
    const match = /^(\d{13})\.([a-f0-9]{64})$/.exec(input.confirmation??'');
    const expiry=Number(match?.[1]);
    check(match && Date.now()<expiry && timingSafeEqual(Buffer.from(match[2],'hex'),signature(input,state,version,expiry)),
      'SHOT_REVISION_REVIEW_REQUIRED');
    for (const row of [await source(input,shot),version]) {
      check(await verifySource({actor:input.actor,projectId:input.projectId,version:row}),'SHOT_REVISION_BYTES_CHANGED');
    }
    check((await approvals.read(input)).revision===approval.revision && Date.now()<expiry && await authenticate(),
      'SHOT_REVISION_REVIEW_STALE');
    const clips=cut.clips.map(clip => clip.clipId===shot.clipId ? {...clip,versionId:version.versionId,
      inMs:input.replacementInMs,outMs:input.replacementInMs+shot.outMs-shot.inMs} : clip);
    // The existing immutable cut store also makes retries with the same ID idempotent.
    return cuts.save({actor:input.actor,projectId:input.projectId,cutId:input.alternativeCutId,parentCutId:cut.cutId,displayName:input.displayName,clips});
  }

  return Object.freeze({catalog,playback,playCut,playDraft,review,save});
}
