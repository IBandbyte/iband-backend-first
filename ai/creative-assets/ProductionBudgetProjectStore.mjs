import mongoose from 'mongoose';

// The continuity revision stays unchanged. Existing project writers $set creative state and revision.
export function createProductionBudgetProjectStore({ client, projects, readScope }) {
  const read = (actor, projectId) => readScope(actor, projectId);

  async function approve({ actor, projectId, expectedRevision, decisionId, intentDigest, build, authenticate, assertCurrent }) {
    const session = client.startSession();
    try {
      return await session.withTransaction(async () => {
        const scope = await readScope(actor, projectId, session);
        if (!scope || !await authenticate()) throw Error('BUDGET_ACCESS_DENIED');
        const prior = scope.history.find(revision => revision.decisionId === decisionId);
        if (prior) {
          if (prior.intentDigest !== intentDigest) throw Error('BUDGET_DECISION_CONFLICT');
          return prior;
        }
        if (scope.revision !== expectedRevision) throw Error('BUDGET_REVISION_CONFLICT');
        await scope.fence?.(session);
        const approved = await build(scope);
        if (!await authenticate()) throw Error('BUDGET_ACCESS_DENIED');
        await assertCurrent();
        const next = { revision: approved.revision, history: [...scope.history, approved] };
        // Preserve all history. Leave space for the rest of the existing project document.
        if (mongoose.mongo.BSON.calculateObjectSize(next) > 4 * 1024 * 1024 ||
            mongoose.mongo.BSON.calculateObjectSize({ ...scope.project, productionBudget: next }) > 15 * 1024 * 1024) {
          throw Error('BUDGET_PROJECT_STORAGE_LIMIT');
        }
        const filter = { _id: projectId, ownerId: actor, revision: scope.project.revision,
          ...(scope.revision === 0 ? { productionBudget: { $exists: false } } : { 'productionBudget.revision': scope.revision }) };
        const update = await projects.updateOne(filter, { $set: { productionBudget: next } }, { session });
        if (update.modifiedCount !== 1) throw Error('BUDGET_REVISION_CONFLICT');
        return approved;
      }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } });
    } finally {
      await session.endSession();
    }
  }

  return Object.freeze({ read, approve });
}
