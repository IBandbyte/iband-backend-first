import {createHmac, randomBytes, timingSafeEqual} from 'node:crypto';

const id = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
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

  async function replacementFor(input, shot) {
    const {actor,projectId,replacementVersionId,replacementInMs,alternativeCutId} = input;
    check(id(alternativeCutId) && alternativeCutId !== input.cutId && id(replacementVersionId) &&
      replacementVersionId !== shot.versionId && Number.isSafeInteger(replacementInMs) && replacementInMs >= 0 &&
      replacementInMs + end(shot) - shot.startMs <= 86400000, 'SHOT_REVISION_INPUT');
    check([shot.startMs,shot.inMs,shot.outMs,replacementInMs].every(ms=>ms%40===0), 'SHOT_REVISION_FRAME_ALIGNMENT');
    const version = await versions.read({actor,projectId,familyId:shot.familyId,versionId:replacementVersionId});
    check(version.kind === 'video' && version.parentVersionId === shot.versionId, 'SHOT_REVISION_PARENT_REQUIRED');
    return version;
  }

  function signature(input, state, replacement, expiry) {
    check(hash(input.sessionBinding), 'SHOT_REVISION_SESSION_REQUIRED');
    return createHmac('sha256',signingKey).update(JSON.stringify([
      input.actor,input.projectId,input.sessionBinding,state.cut.cutId,state.cut.cutDigest,state.shot.clipId,
      input.alternativeCutId,replacement.digest,input.replacementInMs,state.approval.revision,expiry,input.pacingIntent,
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
      const video = report(shot,await examine(shot,{inMs:shot.inMs,outMs:shot.outMs}));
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
      if (video.signals.still) findings.push(input.pacingIntent ? 'A still interval was detected in the original sample.' : 'A still interval was detected. Check whether the hold is intentional.');
      if (!layers.length) findings.push('No separate audio clip covers this sample. Add or extend a timeline audio clip if sound is intended.');
      else {
        let covered=video.sample.startMs;
        let gap=false;
        for (const clip of [...layers].sort((a,b)=>a.startMs-b.startMs)) {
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
        proposal = {alternativeCutId:input.alternativeCutId,replacement:candidate,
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
    return cuts.save({actor:input.actor,projectId:input.projectId,cutId:input.alternativeCutId,parentCutId:cut.cutId,clips});
  }

  return Object.freeze({review,save});
}
