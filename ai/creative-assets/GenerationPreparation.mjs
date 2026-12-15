import { createHash } from 'node:crypto';
import { buildContinuityConsequenceEnvelope, createDerivedContinuityConstraint } from '../MovieMentorContinuityConsequenceAuthority.js';

const requirements = {
  story: 'Story beat',
  character: 'Character identity',
  wardrobe: 'Wardrobe',
  props: 'Props',
  location: 'Location',
  lighting: 'Lighting',
  sceneContinuity: 'Scene continuity',
};
const inputKeys = new Set(['actor', 'projectId', 'impact', 'draft', 'expectedPreparationDigest']);
const impactKeys = ['familyId', 'baseVersionId', 'expectedSelectionRevision', 'expectedApprovalRevision', 'expectedAnalysisDigest'];
const draftKeys = ['intent', 'prompt', 'sceneId', 'requirements', 'reference', 'output'];
const verificationStates = [[true, false], [true, true], [false, false], [false, true]];
const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const validDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const keys = (value, allowed) => object(value) && Object.keys(value).every(key => allowed.includes(key));
const text = (value, limit) => typeof value === 'string' && value.length <= limit && !value.includes('\0');
const positive = value => Number.isSafeInteger(value) && value > 0;
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function check(condition, code) {
  if (!condition) throw new Error(code);
}

function normalizeDraft(draft) {
  check(keys(draft, draftKeys) && text(draft.intent, 4000) && text(draft.prompt, 12000) &&
    (draft.sceneId === '' || validId(draft.sceneId)) && keys(draft.requirements, Object.keys(requirements)),
  'PREPARATION_DRAFT_INVALID');
  const fields = Object.fromEntries(Object.keys(requirements).map(key => {
    const item = draft.requirements[key] ?? { value: '', notApplicable: false, decisionId: '' };
    check(keys(item, ['value', 'notApplicable', 'decisionId']) && text(item.value, 4000) &&
      typeof item.notApplicable === 'boolean' && (item.decisionId === '' || validId(item.decisionId)),
    'PREPARATION_REQUIREMENT_INVALID');
    return [key, { value: item.value, notApplicable: item.notApplicable, decisionId: item.decisionId }];
  }));
  const reference = draft.reference;
  check(reference === null || (keys(reference, ['familyId', 'versionId']) &&
    validId(reference.familyId) && validId(reference.versionId)), 'PREPARATION_REFERENCE_INVALID');
  const output = draft.output;
  check(keys(output, ['kind', 'width', 'height', 'durationMs']) &&
    ['', 'image', 'video', 'audio'].includes(output.kind) &&
    [output.width, output.height, output.durationMs].every(value => value === null || positive(value)),
  'PREPARATION_OUTPUT_INVALID');
  return { intent: draft.intent, prompt: draft.prompt, sceneId: draft.sceneId, requirements: fields,
    reference: reference && { familyId: reference.familyId, versionId: reference.versionId },
    output: { kind: output.kind, width: output.width, height: output.height, durationMs: output.durationMs } };
}

function reviewDraft(draft, context, referenceVersion) {
  const findings = [];
  const conflicts = [];
  const unresolvedQuestions = [];
  const constraints = [];
  const missing = (label, recommendation) => findings.push({ type: 'missing', label, recommendation });
  const conflict = (label, recommendation, code) => findings.push({ type: 'conflict', label, recommendation, ...(code ? { code } : {}) });
  const scene = context.scenes.find(item => item.id === draft.sceneId);
  if (!draft.intent.trim()) missing('Creator intent', 'Describe what this shot should accomplish.');
  if (!draft.prompt.trim()) missing('Generation prompt', 'Describe the desired output in your own words.');
  if (!draft.sceneId) missing('Saved scene', 'Select a scene from the saved film.');
  else if (!scene) conflict('Saved scene', 'This scene is absent from the current film. Choose a current scene.');
  for (const [key, label] of Object.entries(requirements)) {
    const item = draft.requirements[key];
    if (item.notApplicable && (item.value.trim() || item.decisionId || key === 'story')) {
      conflict(label, 'Resolve the conflicting entries. A story beat is required for every shot.');
    } else if (!item.notApplicable && !item.value.trim()) {
      missing(label, key === 'story' ? 'Specify the story beat.' : 'Enter a requirement or explicitly mark it not applicable.');
    }
    if (!item.notApplicable && !item.decisionId) {
      unresolvedQuestions.push({ key });
    }
    if (!item.decisionId) continue;
    const decision = context.creatorTruth.find(item => item.decisionId === draft.requirements[key].decisionId);
    if (decision && typeof decision.value === 'string' && decision.value.trim() === item.value.trim() && !item.notApplicable) {
      constraints.push(createDerivedContinuityConstraint({ category: key, key: decision.key,
        value: decision.value, dependencies: [{ key: decision.key, value: decision.value }] }, context.creatorTruth));
    } else {
      conflicts.push({ key, requiresCreatorDecision: true });
      conflict(label, 'The linked current creator decision does not match this requirement. Compare them and decide which to keep.', 'saved-decision-mismatch');
    }
  }
  if (!draft.requirements.character.notApplicable && !referenceVersion) {
    if (draft.reference) conflict('Character reference', 'The reference version was not found in this film. Choose an existing image or video version.');
    else missing('Character reference', 'Choose the exact saved image or video version for this character.');
  }
  if (referenceVersion && (draft.requirements.character.notApplicable || !['image', 'video'].includes(referenceVersion.kind))) {
    conflict('Character reference', 'Choose an image or video for the named character, or remove the reference if no character applies.');
  }
  const beforeOutputChecks = findings.length;
  const { kind, width, height, durationMs } = draft.output;
  if (!kind) missing('Output kind', 'Choose image, video or audio.');
  if (['image', 'video'].includes(kind) && (!width || !height)) missing('Output dimensions', 'Enter width and height in pixels.');
  if (width && height && !Number.isSafeInteger(width * height)) conflict('Output dimensions', 'The total pixel count cannot be represented safely. Check the dimensions.');
  if (['audio', 'video'].includes(kind) && !durationMs) missing('Output duration', 'Enter a duration in milliseconds.');
  if (kind === 'audio' && (width || height)) conflict('Output dimensions', 'Remove image dimensions from an audio output.');
  if (kind === 'image' && durationMs) conflict('Output duration', 'Remove the duration from a still-image output.');
  const continuity = buildContinuityConsequenceEnvelope({ creatorConfirmedContext: context.creatorTruth,
    constraints, conflicts, unresolvedQuestions });
  return { findings, continuity, scene, outputComplete: findings.length === beforeOutputChecks };
}

export function createGenerationPreparation({ readContext, regeneration, versions, verifySource }) {
  async function prepare(input, includeCurrentFindings = false) {
    const { actor, projectId, impact, expectedPreparationDigest } = input;
    check(Object.keys(input).every(key => inputKeys.has(key)) && keys(impact, impactKeys) &&
      validDigest(impact.expectedAnalysisDigest) &&
      (expectedPreparationDigest === undefined || validDigest(expectedPreparationDigest)), 'PREPARATION_INPUT_INVALID');
    const draft = normalizeDraft(input.draft);
    const context = await readContext(actor, projectId);
    check(context, 'PREPARATION_FILM_STATE_UNAVAILABLE');
    const { expectedAnalysisDigest, ...impactRequest } = impact;
    const sourceScope = { actor, projectId, ...impactRequest };
    const source = await regeneration.analyze(sourceScope);
    check(source.analysisDigest === expectedAnalysisDigest, 'PREPARATION_IMPACT_CHANGED');

    const referenceVersion = draft.reference && await versions.read({ actor, projectId, ...draft.reference }).catch(error => {
      if (error.code !== 'VERSION_NOT_FOUND') throw error;
      return null;
    });
    const reference = referenceVersion && { familyId: referenceVersion.familyId, versionId: referenceVersion.versionId,
      kind: referenceVersion.kind, versionDigest: referenceVersion.digest };
    const evidence = ['movie-mentor-generation-preparation-v1', actor, projectId,
      context.stamp, draft, source.analysisDigest, reference];
    if (expectedPreparationDigest !== undefined) {
      // Reject stale scope before reading media bytes. Check the actual evidence again below.
      check(verificationStates.some(flags => hash([...evidence, ...flags]) === expectedPreparationDigest), 'PREPARATION_STALE');
    }
    let sourceVerified = false;
    let referenceVerified = false;
    try {
      sourceVerified = (await regeneration.checkSource({ ...sourceScope, expectedAnalysisDigest })).sourceVerified;
    } catch {
      // Recheck scope below before reporting an unavailable physical source.
    }
    if (referenceVersion) {
      try {
        referenceVerified = await verifySource({ actor, projectId, version: referenceVersion });
      } catch {
        // A failed storage check yields a diagnosis, never a substitute reference.
      }
    }
    const latestSource = await regeneration.analyze(sourceScope);
    check(latestSource.analysisDigest === expectedAnalysisDigest &&
      hash((await readContext(actor, projectId))?.stamp ?? null) === hash(context.stamp), 'PREPARATION_CHANGED_DURING_CHECK');
    const preparationDigest = hash([...evidence, sourceVerified, referenceVerified]);
    if (expectedPreparationDigest !== undefined) {
      check(preparationDigest === expectedPreparationDigest, 'PREPARATION_SOURCE_EVIDENCE_CHANGED');
      if (!includeCurrentFindings) return { projectId, preparationDigest, current: true };
    }

    const { findings, continuity, scene, outputComplete } = reviewDraft(draft, context, referenceVersion);
    if (!sourceVerified) findings.push({ type: 'verification', label: 'Source integrity',
      recommendation: 'The selected source could not be verified. Check its exact version and private asset before using it.' });
    if (referenceVersion && !referenceVerified) findings.push({ type: 'verification', label: 'Character reference integrity',
      recommendation: 'Inspect the exact saved reference or explicitly choose another version.' });

    return {
      projectId, preparationDigest, source: source.source, sourceVerified, reference, referenceVerified,
      approval: { cutId: source.approval.cutId, revision: source.approval.revision },
      scenes: context.scenes.map(item => ({ id: item.id, label: item.text.split('\n')[0].slice(0, 100) })),
      selectedScene: scene ?? null, hasSavedBrief: Boolean(context.brief?.trim()),
      hasSavedScript: Boolean(context.script.trim()), approvedDecisionCount: context.approvals.length,
      decisions: context.creatorTruth.filter(item => typeof item.value === 'string')
        .map(item => ({ id: item.decisionId, key: item.decisionKey, value: item.value })),
      findings, continuity: { status: continuity.status, matchedRequirements: continuity.constraints.map(item => item.category),
        unresolvedRequirements: continuity.unresolvedQuestions.map(item => item.key) },
      technicalRequirements: { output: draft.output, complete: outputComplete && (!draft.reference || referenceVerified),
        draftBytes: Buffer.byteLength(JSON.stringify(draft), 'utf8') },
      technicalFeasibility: 'provider-unverified', pricing: 'unverified', generationAuthorized: false,
    };
  }
  return Object.freeze({ prepare: input => prepare(input), reviewAtDigest(input) {
    check(validDigest(input.expectedPreparationDigest), 'PREPARATION_DIGEST_REQUIRED');
    return prepare(input, true);
  } });
}
