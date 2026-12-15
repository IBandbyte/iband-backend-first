import { createHash } from 'node:crypto';

const id = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const fields = (value, names) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).every(key => names.includes(key));
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const measures = ['credits', 'creatorEquivalentMicros', 'providerEstimateMicros', 'providerUpperMicros'];
const mapMoney = fn => Object.fromEntries(measures.map(key => [key, String(fn(key))]));
const deniedAuthorities = Object.freeze({ generationAuthorized: false, reservationAuthorized: false, chargeAuthorized: false });

function check(condition, code) {
  if (!condition) throw Error(code);
}

function plan(input) {
  check(Number.isSafeInteger(input.expectedRevision) && input.expectedRevision >= 0 &&
    Number.isSafeInteger(input.contingencyBps) && input.contingencyBps >= 0 && input.contingencyBps <= 10000 &&
    Array.isArray(input.lines) && input.lines.length <= 24, 'BUDGET_PLAN_INVALID');
  const lines = new Map();
  for (const line of input.lines) {
    check(fields(line, ['id', 'sceneId', 'label', 'quote']) && id(line.id) && id(line.sceneId) &&
      typeof line.label === 'string' && line.label.trim() && line.label.length <= 120, 'BUDGET_OUTPUT_INVALID');
    let quote = null;
    if (line.quote !== null) {
      check(fields(line.quote, ['request', 'pin']) && typeof line.quote.pin === 'string' && line.quote.pin.length <= 590 &&
        fields(line.quote.request, ['preparation', 'market', 'preference', 'manualModel', 'qualityPriority']),
      'BUDGET_LINE_EVIDENCE_INVALID');
      quote = { request: line.quote.request, pin: line.quote.pin };
    }
    const normalized = { id: line.id, sceneId: line.sceneId, label: line.label, quote };
    check(!lines.has(line.id) || hash(lines.get(line.id)) === hash(normalized), 'BUDGET_OUTPUT_ID_CONFLICT');
    lines.set(line.id, normalized);
  }
  return { expectedRevision: input.expectedRevision, contingencyBps: input.contingencyBps,
    lines: [...lines.values()].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0) };
}

function requireScope(scope) {
  check(scope && Number.isSafeInteger(scope.revision) && scope.revision >= 0 &&
    Array.isArray(scope.history) && scope.history.length === scope.revision && Array.isArray(scope.scenes), 'BUDGET_SCOPE_UNAVAILABLE');
  return scope;
}

function amounts(quote) {
  return {
    credits: String(quote.creditUnits), creatorEquivalentMicros: quote.creatorEquivalentMicros,
    providerEstimateMicros: quote.estimatedProviderMicros, providerUpperMicros: quote.modeledProviderUpperMicros,
  };
}

function summarize(lines) {
  const current = lines.filter(line => line.status === 'current');
  return {
    quotedCount: current.length, outputCount: lines.length, complete: lines.length > 0 && lines.length === current.length,
    knownSubtotal: mapMoney(key => current.reduce((sum, line) => sum + BigInt(line.amounts[key]), 0n)),
  };
}

function comparison(previous, forecast) {
  const oldLines = new Map((previous?.forecast.lines ?? []).map(line => [line.id, line]));
  const displayed = line => line && ({ sceneId: line.sceneId, label: line.label, status: line.status, amounts: line.amounts ?? null,
    model: line.quote?.model ?? null, provider: line.quote?.provider ?? null, tariffDigest: line.quote?.tariffDigest ?? null,
    preparationDigest: line.quote?.preparationDigest ?? null, source: line.quote?.source?.versionDigest ?? null });
  const changes = [];
  for (const line of forecast.lines) {
    const before = displayed(oldLines.get(line.id));
    const after = displayed(line);
    if (!before || hash(before) !== hash(after)) changes.push({ id: line.id, before: before ?? null, after });
    oldLines.delete(line.id);
  }
  for (const line of oldLines.values()) changes.push({ id: line.id, before: displayed(line), after: null });
  const previousTotal = previous?.forecast.total ?? null;
  return { previousTotal, proposedTotal: forecast.total,
    delta: previousTotal && forecast.total ? mapMoney(key => BigInt(forecast.total[key]) - BigInt(previousTotal[key])) : null,
    previousContingencyBps: previous?.forecast.contingencyBps ?? null, changes };
}

export function createProductionBudget({ store, quotes, readBalance, now = () => new Date() }) {
  async function evaluate(scope, normalized, request) {
    const { actor, projectId, sessionBinding } = request;
    const tariffEpoch = quotes.pricingEpoch();
    const scenes = new Map(scope.scenes.map(scene => [scene.id, scene.text.split('\n')[0].slice(0, 100)]));
    const lines = [];
    for (const item of normalized.lines) {
      const { quote: evidence, ...line } = item;
      const review = !scenes.has(line.sceneId) ? { status: 'scene-unavailable' }
        : !evidence ? { status: 'missing' }
          : await quotes.inspectPlanningLine({ actor, projectId, sessionBinding, sceneId: line.sceneId, evidence });
      lines.push({ ...line, ...review, ...(review.quote ? { amounts: amounts(review.quote) } : {}),
        ...(review.current ? { candidateAmounts: amounts(review.current) } : {}) });
    }
    const balance = await readBalance(actor);
    check(quotes.pricingEpoch() === tariffEpoch, 'BUDGET_TARIFFS_CHANGED_DURING_REVIEW');
    const active = balance?.principalId === actor && balance.status === 'active' &&
      Number.isSafeInteger(balance.remainingUnits) && balance.remainingUnits >= 0 && Number.isSafeInteger(balance.entitlementRevision);
    const summary = summarize(lines);
    const subtotal = summary.knownSubtotal;
    const contingency = mapMoney(key => (BigInt(subtotal[key]) * BigInt(normalized.contingencyBps) + 9999n) / 10000n);
    const total = summary.complete ? mapMoney(key => BigInt(subtotal[key]) + BigInt(contingency[key])) : null;
    const remaining = total && active ? BigInt(balance.remainingUnits) - BigInt(total.credits) : null;
    const forecast = {
      ...summary, lines, scenes: [...scenes].map(([id, label]) => ({
        id, label, ...summarize(lines.filter(line => line.sceneId === id)),
      })),
      contingencyBps: normalized.contingencyBps, contingency, total,
      availableCredits: active ? String(balance.remainingUnits) : null,
      projectedBalance: remaining === null ? null : String(remaining),
      shortfall: remaining !== null && remaining < 0n ? String(-remaining) : null,
      enforceableProviderMaximumMicros: null,
    };
    const expiresAt = Math.min(...lines.filter(line => line.quote).map(line => Date.parse(line.quote.expiresAt)));
    const forecastDigest = hash(['production-planning-v1', projectId, scope.project.revision, normalized, forecast,
      active ? balance.entitlementRevision : null]);
    return { forecast, forecastDigest, expiresAt, tariffEpoch, balanceRevision: active ? balance.entitlementRevision : null,
      eligible: Boolean(total && active && now().getTime() < expiresAt) };
  }

  const sealScope = (request, revision) => [request.actor, request.projectId, request.sessionBinding, revision];

  async function read({ actor, projectId }) {
    const scope = requireScope(await store.read(actor, projectId));
    return { revision: scope.revision,
      scenes: scope.scenes.map(({ id, text }) => ({ id, label: text.split('\n')[0].slice(0, 100) })),
      history: scope.history.map(({ intentDigest, ...revision }) => revision), ...deniedAuthorities };
  }

  async function preview(request) {
    check(fields(request, ['actor', 'projectId', 'sessionBinding', 'expectedRevision', 'contingencyBps', 'lines']), 'BUDGET_PREVIEW_INVALID');
    const normalized = plan(request);
    const scope = requireScope(await store.read(request.actor, request.projectId));
    check(scope.revision === normalized.expectedRevision, 'BUDGET_REVISION_CONFLICT');
    const result = await evaluate(scope, normalized, request);
    const current = requireScope(await store.read(request.actor, request.projectId));
    check(current.revision === scope.revision && current.project.revision === scope.project.revision, 'BUDGET_PREVIEW_CHANGED');
    return {
      revision: scope.revision, forecast: result.forecast,
      comparison: comparison(scope.history.at(-1), result.forecast),
      proposalToken: result.eligible
        ? quotes.sealBudget(sealScope(request, scope.revision), result.forecastDigest, result.expiresAt) : null,
      ...deniedAuthorities,
    };
  }

  async function approve(request, authenticate) {
    check(fields(request, ['actor', 'projectId', 'sessionBinding', 'expectedRevision', 'contingencyBps', 'lines', 'proposalToken', 'decisionId']) &&
      id(request.decisionId) && typeof request.proposalToken === 'string' && request.proposalToken.length <= 590, 'BUDGET_DECISION_INVALID');
    const normalized = plan(request);
    const intentDigest = hash([request.projectId, normalized, request.proposalToken]);
    let current;
    const approved = await store.approve({ actor: request.actor, projectId: request.projectId,
      expectedRevision: normalized.expectedRevision, decisionId: request.decisionId, intentDigest, authenticate, async assertCurrent() {
        const balance = await readBalance(request.actor);
        check(balance?.status === 'active' && balance.entitlementRevision === current.balanceRevision &&
          String(balance.remainingUnits) === current.forecast.availableCredits && quotes.pricingEpoch() === current.tariffEpoch &&
          now().getTime() < current.expiresAt, 'BUDGET_APPROVAL_STALE');
      }, async build(scope) {
        requireScope(scope);
        const signature = quotes.readBudgetSeal(sealScope(request, scope.revision), request.proposalToken);
        const fresh = await evaluate(scope, normalized, request);
        check(fresh.eligible && signature.proposalDigest === fresh.forecastDigest &&
          now().getTime() < signature.expiresAt, 'BUDGET_APPROVAL_STALE');
        current = { ...fresh, expiresAt: Math.min(fresh.expiresAt, signature.expiresAt) };
        return {
          revision: scope.revision + 1, decisionId: request.decisionId, intentDigest,
          approvedAt: now().toISOString(), plan: normalized, forecast: fresh.forecast, balanceRevision: fresh.balanceRevision,
          ...deniedAuthorities,
        };
      } });
    const { intentDigest: _, ...visible } = approved;
    return { approved: visible, ...deniedAuthorities };
  }

  return Object.freeze({ read, preview, approve });
}
