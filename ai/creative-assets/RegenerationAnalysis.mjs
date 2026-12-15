import { createHash } from 'node:crypto';

const inputKeys = new Set([
  'actor', 'projectId', 'familyId', 'baseVersionId', 'expectedSelectionRevision', 'expectedApprovalRevision',
]);
const selectionKeys = ['ownerId', 'projectId', 'familyId', 'versionId', 'versionDigest', 'revision'];
const approvalKeys = ['ownerId', 'projectId', 'cutId', 'cutDigest', 'revision'];
const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const validDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const validRevision = value => Number.isSafeInteger(value) && value >= 0;
const same = (first, second, keys) => second && keys.every(key => first[key] === second[key]);

function requireAnalysis(condition, code) {
  if (!condition) throw new Error(code);
}

export function createRegenerationAnalysis({ authorize, selections, versions, approvals, verifySource }) {
  async function analyze(input, expectedAnalysisDigest = null) {
    const { actor, projectId, familyId, baseVersionId, expectedSelectionRevision, expectedApprovalRevision } = input;
    requireAnalysis(Object.keys(input).every(key => inputKeys.has(key)) &&
      [actor, projectId, familyId, baseVersionId].every(validId) &&
      validRevision(expectedSelectionRevision) && expectedSelectionRevision > 0 &&
      validRevision(expectedApprovalRevision), 'REGENERATION_INPUT_INVALID');
    requireAnalysis(await authorize(actor, projectId) === true, 'REGENERATION_ACCESS_DENIED');

    const project = { actor, projectId };
    const family = { ...project, familyId };
    const selection = await selections.read(family);
    requireAnalysis(selection?.ownerId === actor && selection.projectId === projectId &&
      selection.familyId === familyId && selection.versionId === baseVersionId &&
      selection.revision === expectedSelectionRevision && validDigest(selection.versionDigest),
    'REGENERATION_SELECTION_CHANGED');
    const approval = await approvals.read(project);
    requireAnalysis(approval.ownerId === actor && approval.projectId === projectId &&
      approval.revision === expectedApprovalRevision &&
      ((approval.cutId === null && approval.cutDigest === null) ||
        (validId(approval.cutId) && validDigest(approval.cutDigest))), 'REGENERATION_APPROVAL_CHANGED');

    const version = await versions.read({ ...family, versionId: baseVersionId });
    requireAnalysis(version.digest === selection.versionDigest, 'REGENERATION_SOURCE_CHANGED');
    const sourceSegments = [];
    const otherFamilyVersionSegments = [];
    if (approval.cutId !== null) {
      const cut = await approvals.assertApproved({
        ...project, cutId: approval.cutId, cutDigest: approval.cutDigest, expectedRevision: approval.revision,
      });
      for (const clip of cut.clips) {
        if (clip.familyId !== familyId) continue;
        const { clipId, versionId, versionDigest, track, startMs, inMs, outMs } = clip;
        const segment = { clipId, versionId, versionDigest, track, startMs, inMs, outMs };
        if (versionId === baseVersionId) {
          requireAnalysis(versionDigest === version.digest, 'REGENERATION_SOURCE_CHANGED');
          sourceSegments.push(segment);
        } else {
          otherFamilyVersionSegments.push(segment);
        }
      }
    }

    const analysis = {
      scope: 'selected-source-and-active-approved-cut',
      projectId,
      source: { familyId, versionId: baseVersionId, versionDigest: version.digest,
        assetDigest: version.assetDigest, parentVersionId: version.parentVersionId, kind: version.kind },
      selectionRevision: selection.revision,
      approval: { revision: approval.revision, cutId: approval.cutId, cutDigest: approval.cutDigest,
        sourceSegments, otherFamilyVersionSegments },
      generationAuthorized: false,
      pricing: 'unverified',
    };
    const analysisDigest = createHash('sha256').update('movie-mentor-regeneration-impact-v1\n')
      .update(JSON.stringify({ ownerId: actor, ...analysis })).digest('hex');
    if (expectedAnalysisDigest !== null) {
      requireAnalysis(analysisDigest === expectedAnalysisDigest, 'REGENERATION_REVIEW_CHANGED');
      requireAnalysis(await verifySource({ ...project, version }) === true, 'REGENERATION_SOURCE_UNVERIFIED');
    }

    // Recheck mutable pointers after any physical verification. The result confers no authority for a later write.
    requireAnalysis(same(approval, await approvals.read(project), approvalKeys), 'REGENERATION_APPROVAL_CHANGED');
    requireAnalysis(same(selection, await selections.read(family), selectionKeys), 'REGENERATION_SELECTION_CHANGED');
    return { ...analysis, analysisDigest };
  }

  async function checkSource({ expectedAnalysisDigest, ...input }) {
    requireAnalysis(validDigest(expectedAnalysisDigest), 'REGENERATION_REVIEW_REQUIRED');
    const impact = await analyze(input, expectedAnalysisDigest);
    return { projectId: impact.projectId, analysisDigest: impact.analysisDigest,
      versionDigest: impact.source.versionDigest, sourceVerified: true,
      generationAuthorized: impact.generationAuthorized, pricing: impact.pricing };
  }

  return Object.freeze({ analyze: input => analyze(input), checkSource });
}
