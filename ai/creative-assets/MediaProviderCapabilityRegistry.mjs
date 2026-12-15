import { normalizeMovieMentorProviderModel } from '../MovieMentorProviderTargetAuthority.js';

const identifier = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const digest = /^[a-f0-9]{64}$/;
const kinds = ['image', 'video', 'audio'];
export const creativityPriorities = Object.freeze(['reference-fidelity', 'scene-continuity', 'visual-detail', 'audio-clarity']);

const validId = value => typeof value === 'string' && identifier.test(value);
const integer = value => Number.isSafeInteger(value) && value > 0;
const timestamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value))
  && new Date(value).toISOString() === value;

export function mediaModelIdentity(value) {
  if (!value || Object.keys(value).length !== 2 || !validId(value.provider) ||
      value.provider.toLowerCase() !== value.provider || !validId(value.model)) throw Error('MEDIA_MODEL_ID_INVALID');
  return { provider: value.provider, model: normalizeMovieMentorProviderModel(value.model, value) };
}

export function mediaEvidenceProvenance(evidence, environment) {
  if (!evidence || typeof evidence.digest !== 'string' || !digest.test(evidence.digest) ||
      !timestamp(evidence.verifiedAt) || !timestamp(evidence.expiresAt) || evidence.verifiedAt >= evidence.expiresAt) {
    throw Error('MEDIA_CAPABILITY_PROVENANCE_INVALID');
  }
  const source = new URL(evidence.source);
  if (source.username || source.password || source.search || source.hash ||
      source.protocol !== (environment === 'synthetic' ? 'fixture:' : 'https:')) {
    throw Error('MEDIA_CAPABILITY_SOURCE_INVALID');
  }
  return { source: source.href, digest: evidence.digest, verifiedAt: evidence.verifiedAt, expiresAt: evidence.expiresAt };
}

export function normalizeMediaProfiles(profiles) {
  if (!Array.isArray(profiles) || profiles.length === 0 || profiles.length > 50) throw Error('MEDIA_PROFILES_INVALID');
  return profiles.map(profile => {
    const { kind, width, height, durationMs, referenceKinds } = profile;
    const visual = kind === 'image' || kind === 'video';
    const timed = kind === 'audio' || kind === 'video';
    if (!kinds.includes(kind) || (visual ? !integer(width) || !integer(height) || !integer(width * height) : width !== null || height !== null) ||
        (timed ? !integer(durationMs) : durationMs !== null) || !Array.isArray(referenceKinds) || !referenceKinds.length ||
        !referenceKinds.every(value => value === null || kinds.includes(value))) throw Error('MEDIA_PROFILE_INVALID');
    return { kind, width, height, durationMs, referenceKinds: [...new Set(referenceKinds)] };
  });
}

function matches(profiles, { output, referenceKind }) {
  return profiles.some(profile => profile.kind === output.kind && profile.width === output.width &&
    profile.height === output.height && profile.durationMs === output.durationMs &&
    profile.referenceKinds.includes(referenceKind));
}

export function createMediaProviderCapabilityRegistry({ records = [], now = () => new Date() } = {}) {
  const entries = new Map();
  for (const record of records) {
    const identity = mediaModelIdentity({ provider: record.provider, model: record.model });
    const { environment } = record;
    if (!['live', 'synthetic'].includes(environment)) throw Error('MEDIA_CAPABILITY_ENVIRONMENT_INVALID');
    const key = JSON.stringify(identity);
    if (entries.has(key)) throw Error('MEDIA_MODEL_DUPLICATE');
    const documentation = mediaEvidenceProvenance(record.documentation, environment);
    const documentedProfiles = normalizeMediaProfiles(record.documentation.profiles);
    let qualification = null;
    if (record.qualification) {
      const proof = mediaEvidenceProvenance(record.qualification, environment);
      const profiles = normalizeMediaProfiles(record.qualification.profiles);
      const qualities = record.qualification.qualities;
      if (record.qualification.documentationDigest !== documentation.digest || proof.verifiedAt < documentation.verifiedAt ||
          !Array.isArray(qualities) || !qualities.every(item => creativityPriorities.includes(item)) ||
          !profiles.every(({referenceKinds, ...output}) => referenceKinds.every(referenceKind => matches(documentedProfiles, {output, referenceKind})))) {
        throw Error('MEDIA_QUALIFICATION_BINDING_INVALID');
      }
      qualification = { proof, profiles, qualities: [...new Set(qualities)] };
    }
    if (typeof record.closedScope !== 'boolean') throw Error('MEDIA_CAPABILITY_SCOPE_INVALID');
    entries.set(key, { environment, documentation, documentedProfiles, qualification, closedScope: record.closedScope });
  }

  function describe(model, requirements) {
    const identity = mediaModelIdentity(model);
    const entry = entries.get(JSON.stringify(identity));
    if (!entry) return { ...identity, status: 'unknown', generationAuthorized: false };
    const at = now().toISOString();
    const fresh = proof => proof.verifiedAt <= at && at < proof.expiresAt;
    const { environment, documentation, documentedProfiles, qualification, closedScope } = entry;
    const documented = matches(documentedProfiles, requirements);
    const qualified = Boolean(qualification && matches(qualification.profiles, requirements));
    let status;
    if (!fresh(documentation)) status = 'stale';
    else if (!requirements.complete) status = 'requirements-incomplete';
    else if (!documented) status = closedScope ? 'unsupported' : 'unverified-profile';
    else if (qualified && fresh(qualification.proof)) status = 'qualified';
    else status = 'documented';
    return { ...identity, environment, status, documentation: { ...documentation },
      qualification: qualification ? { ...qualification.proof, fresh: fresh(qualification.proof), profileMatches: qualified } : null,
      qualifiedCriteria: status === 'qualified' ? [...qualification.qualities] : [],
      quality: requirements.qualityPriority ? (status === 'qualified' && qualification.qualities.includes(requirements.qualityPriority)
        ? 'criterion-qualified' : 'criterion-unverified') : 'priority-unspecified',
      generationAuthorized: false };
  }
  return Object.freeze({ describe });
}

// Chat inference and checkout capability records confer no media-generation capability.
export const mediaProviderCapabilities = createMediaProviderCapabilityRegistry();
