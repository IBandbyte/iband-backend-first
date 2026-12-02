import {createHash, randomUUID} from 'node:crypto';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const validId = value => typeof value === 'string' && /^[\w-]{1,128}$/.test(value);
const validText = (value, limit) => typeof value === 'string' && value.length <= limit && !value.includes('\0');
export const developmentStages = ['Story', 'Characters', 'Plot', 'Scene organisation', 'Script', 'Review'];

export function applyFilmDevelopmentEdit(content, edit) {
 const development = content.development ?? {};
 switch (edit?.type) {
  case 'scene': {
   if (typeof edit.id !== 'string' || !validText(edit.text, 12000) || !edit.text.trim()) return null;
   const existing = content.scenes.find(scene => scene.id === edit.id);
   if (edit.create === true) {
    if (!validId(edit.id) || existing || content.scenes.length >= 200) return null;
    return {...content, scenes: [...content.scenes, {id: edit.id, text: edit.text}]};
   }
   if (!existing || edit.create !== false) return null;
   return {...content, scenes: content.scenes.map(scene => scene.id === edit.id ? {...scene, text: edit.text} : scene)};
  }
  case 'order': {
   const scenesById = new Map(content.scenes.map(scene => [scene.id, scene]));
   if (!Array.isArray(edit.ids) || edit.ids.length !== content.scenes.length ||
       new Set(edit.ids).size !== scenesById.size || edit.ids.some(id => !scenesById.has(id))) return null;
   return {...content, scenes: edit.ids.map(id => scenesById.get(id))};
  }
  case 'script':
   if (!validText(edit.text, 100000)) return null;
   return {...content, development: {...development, script: edit.text}};
  case 'approval': {
   if (!validId(edit.id) || !validText(edit.text, 4000) || !edit.text.trim()) return null;
   const approvals = development.approvals ?? [];
   if (approvals.length >= 200 || approvals.some(decision => decision.id === edit.id)) return null;
   return {...content, development: {...development, approvals: [...approvals, {id: edit.id, text: edit.text}]}};
  }
  case 'withdraw-approval': {
   const approvals = development.approvals ?? [];
   if (!approvals.some(decision => decision.id === edit.id && !decision.withdrawn)) return null;
   return {...content, development: {...development, approvals: approvals.map(decision =>
    decision.id === edit.id ? {...decision, withdrawn: true} : decision)}};
  }
  case 'stage':
   if (!developmentStages.includes(edit.stage)) return null;
   return {...content, development: {...development, stage: edit.stage}};
  default:
   return null;
 }
}

export async function readPublishedStudioFilm({gate, project, canonical, session}) {
 if (!project || !canonical || project.revision !== canonical.revision ||
     digest(project.state) !== digest(canonical.state.content)) return false;
 return verifyStudioPublication({gate, canonical, session});
}

export async function verifyStudioPublication({gate, canonical, session}) {
 const outbox = canonical.state.durablePublicationOutbox;
 if (!Array.isArray(outbox) || !outbox.length) return false;
 const records = await gate.ledger.find({
  projectId: canonical.projectId, ownerId: canonical.ownerId, ownershipRevision: canonical.ownershipRevision
 }, {session}).sort({revision: 1}).toArray();
 return records.length === outbox.length && records.every((record, index) => digest(record.entry) === digest(outbox[index])) &&
  records.at(-1).stateDigest === digest(canonical.state) && records.at(-1).fullOutboxDigest === digest(outbox);
}

export function createStudioFilmDevelopment({client, gate, projects, vault, ownershipAuthority}) {
 return async function save({token, projectId, expectedRevision, edit}) {
  const denied = {ok: false};
  const ownerId = await gate.authenticateOwner(token);
  if (!ownerId || typeof projectId !== 'string' || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) return denied;
  const selected = await vault.resolve({token});
  if (!selected.ok) return denied;
  const ownership = await ownershipAuthority.authorizeProject({principal: {authenticated: true, principalId: ownerId}, projectId});
  if (!ownership?.authorized) return denied;

  const session = client.startSession();
  try {
   return await session.withTransaction(async () => {
    const selection = await gate.states.findOne({
     projectId: selected.vaultId, ownerId, revoked: false, 'state.content.activeProjectId': projectId
    }, {session});
    const canonical = await gate.states.findOne({
     projectId, ownerId, revoked: false, revision: expectedRevision, ownershipRevision: ownership.ownershipRevision,
     activeWriterFence: {$exists: false}, activeAdoptionGrant: {$exists: false}, strictCanonicalConversation: true
    }, {session});
    const project = await projects.findOne({_id: projectId, ownerId, revision: expectedRevision}, {session});
    if (!selection || !await verifyStudioPublication({gate, canonical: selection, session}) ||
        !await readPublishedStudioFilm({gate, project, canonical, session})) return denied;
    const content = applyFilmDevelopmentEdit(project.state, edit);
    if (!content) return denied;

    const revision = expectedRevision + 1;
    const outbox = canonical.state.durablePublicationOutbox;
    const entry = {id: randomUUID(), status: 'pending', committedStateVersion: outbox.length + 1,
     snapshotDigest: digest({content, revision})};
    const next = {...canonical.state, content, durablePublicationOutbox: [...outbox, entry]};
    const fenced = await gate.states.updateOne({_id: selection._id, revision: selection.revision, revoked: false},
     {$inc: {filmDevelopmentFence: 1}}, {session});
    const p = await projects.updateOne({_id: projectId, ownerId, revision: expectedRevision},
     {$set: {state: content, revision}}, {session});
    const c = await gate.states.updateOne({_id: canonical._id, revision: expectedRevision, revoked: false},
     {$set: {state: next, revision}}, {session});
    if ([fenced, p, c].some(result => result.modifiedCount !== 1)) throw Error('film-development-revision-conflict');
    await gate.ledger.insertOne({
     projectId, ownerId, ownershipRevision: canonical.ownershipRevision, revision, operationId: 'development:' + entry.id,
     entry, stateDigest: digest(next), fullOutboxDigest: digest(next.durablePublicationOutbox)
    }, {session});
    return {ok: true, projectId, revision};
   }, {readConcern: {level: 'snapshot'}, writeConcern: {w: 'majority'}});
  } finally {
   await session.endSession();
  }
 };
}
