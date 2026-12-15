import { createHash } from 'node:crypto';
import { mediaModelIdentity, creativityPriorities, mediaProviderCapabilities } from './MediaProviderCapabilityRegistry.mjs';

const id = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const keys = (value, allowed) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).every(key => allowed.includes(key));
const failureCodes = {
  'service-unavailable': 'Check the provider incident and terminal response before considering another attempt.',
  'execution-error': 'Review the terminal provider error and the original validated request before considering another attempt.',
  'provider-rejected-request': 'Compare the terminal response with the exact original request and reviewed provider profile.',
};
const isKnownFailure = value => typeof value === 'string' && Object.hasOwn(failureCodes, value);
const attemptFields = ['domain', 'ownerId', 'projectId', 'attemptId', 'preparationDigest', 'provider', 'model',
  'environment', 'execution', 'billing', 'failureCode', 'receiptDigest'];

export function mediaAttemptEvidenceDigest(row) {
  return createHash('sha256').update(JSON.stringify(attemptFields.map(key => row[key]))).digest('hex');
}

function check(condition, code) {
  if (!condition) throw Error(code);
}

export function createGenerationFailureReview({ preparation, versions, verifySource,
  capabilities = mediaProviderCapabilities, readAttempt }) {
  async function review(input) {
    const { actor, projectId, preparation: draft, attemptId, observation, model, qualityPriority } = input;
    check(keys(input, ['actor', 'projectId', 'preparation', 'attemptId', 'observation', 'model', 'qualityPriority']) &&
      keys(draft, ['impact', 'draft', 'expectedPreparationDigest']) && digest(draft.expectedPreparationDigest) &&
      (attemptId === null || id(attemptId)) &&
      (qualityPriority === null || creativityPriorities.includes(qualityPriority)), 'DIAGNOSIS_INPUT_INVALID');
    const identity = model === null ? null : mediaModelIdentity(model);
    check(!attemptId || identity, 'DIAGNOSIS_ATTEMPT_MODEL_REQUIRED');
    const findings = [];
    const add = (category, basis, recommendation, evidence) => findings.push({ category, basis, recommendation, evidence });

    if (observation !== null) {
      check(keys(observation, ['kind', 'note', 'familyId', 'versionId']) &&
        ['rejected-result', 'continuity-discrepancy'].includes(observation.kind) &&
        typeof observation.note === 'string' && observation.note.trim() && observation.note.length <= 2000 &&
        !observation.note.includes('\0') && id(observation.familyId) && id(observation.versionId), 'DIAGNOSIS_OBSERVATION_INVALID');
      const result = await versions.read({ actor, projectId, familyId: observation.familyId, versionId: observation.versionId });
      check(await verifySource({ actor, projectId, version: result }) === true, 'DIAGNOSIS_OBSERVED_RESULT_UNVERIFIED');
      const rejected = observation.kind === 'rejected-result';
      add(rejected ? 'creator-rejected-result' : 'continuity-discrepancy', 'creator-reported',
        rejected ? 'Compare this saved result with your original intent. State what to keep and what to change.'
          : 'Compare this saved result with the approved scene and references. Confirm the discrepancy before proposing a correction.',
        { kind: observation.kind, familyId: result.familyId, versionId: result.versionId,
          versionDigest: result.digest, note: observation.note });
    }

    const prepared = await preparation.reviewAtDigest({ actor, projectId, ...draft });
    const scope = { actor, projectId, attemptId, preparationDigest: prepared.preparationDigest, ...identity };
    const record = attemptId && typeof readAttempt === 'function' ? await readAttempt(Object.freeze(scope)) : null;
    if (record) check(record.domain === 'movie-mentor-media-generation-attempt-v1' &&
      record.ownerId === actor && record.projectId === projectId && record.attemptId === attemptId &&
      record.preparationDigest === scope.preparationDigest && record.provider === identity.provider &&
      record.model === identity.model && ['live', 'synthetic'].includes(record.environment) &&
      digest(record.receiptDigest) && record.evidenceDigest === mediaAttemptEvidenceDigest(record) &&
      ['terminal-technical-failure', 'terminal-result', 'unknown'].includes(record.execution) &&
      ['recorded', 'unknown', 'not-incurred'].includes(record.billing) &&
      (record.execution === 'terminal-technical-failure' ? isKnownFailure(record.failureCode) : record.failureCode === null),
    'DIAGNOSIS_ATTEMPT_BINDING_INVALID');

    const continuity = prepared.findings.filter(item => item.code === 'saved-decision-mismatch');
    const blockers = prepared.findings.filter(item => !item.code);
    if (continuity.length) add('continuity-discrepancy', 'current-creator-decision',
      'Compare these requirements with the linked saved decisions. Keep the approved version until you choose a correction.',
      continuity);
    if (blockers.length) add('invalid-or-incomplete-requirements', 'current-preparation',
      'Review the listed inputs and source checks. Preserve the original prompt and approved assets while making any corrections.',
      blockers);

    const capability = identity && capabilities.describe(identity, {
      ...prepared.technicalRequirements, referenceKind: prepared.reference?.kind ?? null, qualityPriority,
    });
    if (capability?.status === 'unsupported') add('unsupported-provider-requirements',
      capability.environment === 'synthetic' ? 'synthetic-capability-evidence' : 'reviewed-provider-documentation',
      'Compare another exact model or explicitly revise the requirement. Keep the requested profile intact until you decide.',
      { provider: identity.provider, model: identity.model, evidenceDigest: capability.documentation.digest });

    let outcome = 'no-attempt-supplied';
    if (attemptId) {
      outcome = record ? 'recorded-attempt' : 'insufficient-evidence';
      if (!record) add('insufficient-evidence', 'no-bound-attempt-evidence',
        'Hold any retry until a server-verified record establishes whether this attempt failed or incurred a charge.', null);
      else {
        const basis = record.environment === 'synthetic' ? 'synthetic-attempt-evidence' : 'recorded-attempt-evidence';
        const evidence = { attemptId, provider: record.provider, model: record.model, evidenceDigest: record.evidenceDigest,
          execution: record.execution, billing: record.billing };
        if (record.execution === 'terminal-technical-failure') add('technical-provider-failure', basis,
          failureCodes[record.failureCode], { ...evidence, failureCode: record.failureCode });
        if (record.execution === 'unknown' || record.billing === 'unknown') add('uncertain-execution-or-billing', basis,
          'Hold any retry and reconcile the exact execution and billing outcome first.', evidence);
      }
    }
    if (!findings.length && outcome !== 'recorded-attempt') add('insufficient-evidence', 'no-failure-evidence',
      'Inspect the saved result or locate a server-verified attempt record before assigning a failure cause.', null);
    return {
      projectId, preparationDigest: prepared.preparationDigest, findings, attemptEvidence: outcome, capability,
      selection: { qualityPriority, pricing: 'unverified', recommendationEligible: false },
      generationAuthorized: false, retryAuthorized: false, chargeAuthorized: false,
    };
  }
  return Object.freeze({ review });
}
