import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { creativityPriorities, mediaModelIdentity, mediaProviderCapabilities } from './MediaProviderCapabilityRegistry.mjs';
import { mediaTariffs, validateTariffMarket } from './MediaTariffRegistry.mjs';

const lifetimeMs = 5 * 60 * 1000;
const quoteReviewCeilingMicros = 1000000n;
const digest = /^[a-f0-9]{64}$/;
const preferences = ['economy', 'balanced', 'quality', 'manual'];
const compare = (left, right) => left < right ? -1 : left > right ? 1 : 0;
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fields = (value, permitted) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).every(key => permitted.includes(key));
const money = quote => BigInt(quote.providerCosts.reviewedUpperMicros);
const qualityCount = quote => quote.qualifiedCriteria.length;

const descriptions = {
  economy: 'Economy prefers fewer creator credits among qualified options, then lower provider exposure and broader quality evidence.',
  balanced: 'Balanced avoids the weakest rank across creator credits, provider exposure, and qualified evidence before comparing overall rank.',
  quality: 'Quality prefers broader qualified evidence, then fewer creator credits and lower provider exposure.',
  manual: 'Manual checks your exact selected provider and model against the requested profile, quality evidence, and price.',
};

function check(condition, code) {
  if (!condition) throw Error(code);
}

function ordered(candidates, preference) {
  const costs = ['creditUnits', 'upper', 'quality'].map(key => {
    const values = candidates.map(item => key === 'creditUnits' ? item.creditUnits : key === 'upper' ? money(item) : -qualityCount(item));
    return [...new Set(values)].sort(compare);
  });
  const ranks = item => [costs[0].indexOf(item.creditUnits), costs[1].indexOf(money(item)), costs[2].indexOf(-qualityCount(item))];
  return [...candidates].sort((a, b) => {
    const economy = compare(a.creditUnits, b.creditUnits) || compare(money(a), money(b));
    const quality = compare(qualityCount(b), qualityCount(a));
    const left = ranks(a), right = ranks(b);
    const balanced = compare(Math.max(...left), Math.max(...right)) ||
      compare(left.reduce((total, rank) => total + rank, 0), right.reduce((total, rank) => total + rank, 0));
    const primary = preference === 'economy' ? economy || quality : preference === 'quality' ? quality || economy
      : balanced || quality || economy;
    return primary || compare(a.provider, b.provider) || compare(a.model, b.model);
  });
}

function classifyBalances(row, actor) {
  if (!row) return null;
  check(row.principalId === actor && ['active', 'suspended'].includes(row.status) &&
    Number.isSafeInteger(row.remainingUnits) && row.remainingUnits >= 0 &&
    Number.isSafeInteger(row.entitlementRevision) && row.entitlementRevision > 0, 'QUOTE_ENTITLEMENT_INVALID');
  return { status: row.status, remainingUnits: row.remainingUnits, revision: row.entitlementRevision };
}

export function createGenerationQuoteReview({ preparation, readBalance, capabilities = mediaProviderCapabilities,
  readTariffs = () => mediaTariffs, now = () => new Date() }) {
  // This process-only key authenticates presentation receipts. Restart retires every outstanding receipt.
  const key = randomBytes(32);
  function mac(payload, scope) {
    return createHmac('sha256', key).update(JSON.stringify([payload, scope])).digest();
  }

  function verifyToken(token, scope, at) {
    check(typeof token === 'string' && /^[A-Za-z0-9_-]{1,520}\.[a-f0-9]{64}$/.test(token), 'QUOTE_TOKEN_INVALID');
    const [payload, signature] = token.split('.');
    check(timingSafeEqual(mac(payload, scope), Buffer.from(signature, 'hex')), 'QUOTE_TOKEN_FORGED');
    const claim = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    check(Number.isSafeInteger(claim.expiresAt) && at < claim.expiresAt && digest.test(claim.proposalDigest), 'QUOTE_EXPIRED');
    return claim;
  }

  function sealPlanning(scope, proposalDigest, expiresAt) {
    const payload = Buffer.from(JSON.stringify({ expiresAt, proposalDigest })).toString('base64url');
    return payload + '.' + mac(payload, scope).toString('hex');
  }

  async function review(input) {
    const { actor, projectId, sessionBinding, preparation: draft, market, preference = 'balanced',
      manualModel = null, qualityPriority = null, reviewToken } = input;
    check(fields(input, ['actor', 'projectId', 'sessionBinding', 'preparation', 'market', 'preference', 'manualModel', 'qualityPriority', 'reviewToken']) &&
      fields(draft, ['impact', 'draft', 'expectedPreparationDigest']) && digest.test(draft.expectedPreparationDigest) &&
      fields(market, ['currency', 'region', 'serviceTier']) && digest.test(sessionBinding) &&
      preferences.includes(preference) && (qualityPriority === null || creativityPriorities.includes(qualityPriority)) &&
      (preference === 'manual' ? manualModel !== null : manualModel === null), 'QUOTE_INPUT_INVALID');
    const where = validateTariffMarket(market);
    const manual = manualModel && mediaModelIdentity(manualModel);
    const scope = [actor, projectId, sessionBinding, draft.expectedPreparationDigest, where, preference, manual, qualityPriority];
    const claim = reviewToken === undefined ? null : verifyToken(reviewToken, scope, now().getTime());
    const prepared = await preparation.reviewAtDigest({ actor, projectId, ...draft });
    const result = {
      projectId, preparationDigest: prepared.preparationDigest, market: where, preference, qualityPriority,
      explanation: descriptions[preference], options: [], quote: null, reviewToken: null, reviewed: false,
      generationAuthorized: false, reservationAuthorized: false, chargeAuthorized: false,
    };

    if (!prepared.sourceVerified || !prepared.technicalRequirements.complete || prepared.findings.length) {
      check(!claim, 'QUOTE_PREPARATION_CHANGED');
      return { ...result, status: 'preparation-incomplete' };
    }
    const at = now();
    const referenceKind = prepared.reference?.kind ?? null;
    const catalogue = readTariffs();
    const estimates = catalogue.estimatesFor({ market: where, ...prepared.technicalRequirements,
      referenceKind, at: at.toISOString() });
    const options = estimates.filter(tariff => !manual || (tariff.provider === manual.provider && tariff.model === manual.model))
      .flatMap(tariff => {
        const { provider, model } = tariff;
        const capability = capabilities.describe({ provider, model }, {
          ...prepared.technicalRequirements, referenceKind, qualityPriority,
        });
        if (capability.status !== 'qualified' || capability.environment !== tariff.environment || !capability.qualifiedCriteria.length ||
            (qualityPriority && capability.quality !== 'criterion-qualified') ||
            BigInt(tariff.reviewedProviderUpperMicros) > quoteReviewCeilingMicros) return [];
        const { documentation, qualification, qualifiedCriteria } = capability;
        const validUntil = [documentation.expiresAt, qualification.expiresAt, tariff.provenance.expiresAt,
          tariff.creatorPricing.provenance.expiresAt].sort()[0];
        return [{
          provider, model, environment: tariff.environment, expectedOutput: tariff.profile, qualifiedCriteria,
          capabilityDigest: hash([provider, model, tariff.profile, documentation, qualification, qualifiedCriteria]),
          capabilityDocumentationDigest: documentation.digest, qualificationDigest: qualification.digest,
          tariffDigest: tariff.tariffDigest, creatorPriceDigest: tariff.creatorPricing.provenance.digest, validUntil,
          providerCosts: { estimatedMicros: tariff.estimatedProviderMicros, reviewedUpperMicros: tariff.reviewedProviderUpperMicros,
            enforceableMaximumMicros: null, components: tariff.components },
          creditUnits: tariff.creditUnits, creatorEquivalentMicros: tariff.creatorEquivalentMicros,
          scope: 'one-request-one-output', // Projection suitable for a later whole-film budget. No units are held.
        }];
      });
    if (!options.length) {
      check(!claim, 'QUOTE_CAPABILITY_OR_TARIFF_CHANGED');
      return { ...result, status: 'no-qualified-tariff' };
    }

    const balance = classifyBalances(await readBalance(actor), actor);
    check(readTariffs() === catalogue, 'QUOTE_TARIFF_CHANGED_DURING_REVIEW');
    const ranked = ordered(options, preference).map(option => {
      const affordable = balance?.status === 'active' && balance.remainingUnits >= option.creditUnits;
      return { ...option, affordable, explanation: option.qualifiedCriteria.length +
        ' independently qualified quality criteria. Review the exact output, credits and provider exposure.' };
    });
    const selected = ranked.find(option => option.affordable) ?? ranked[0];
    const status = !balance || balance.status !== 'active' ? 'balance-unavailable' : selected.affordable ? 'reviewable' : 'insufficient-balance';
    const latest = now().getTime();
    const expiresAt = claim?.expiresAt ?? Math.min(at.getTime() + lifetimeMs, Date.parse(selected.validUntil));
    check(latest < expiresAt && expiresAt <= Date.parse(selected.validUntil), 'QUOTE_EXPIRED');
    const quote = {
      projectId, preparationDigest: prepared.preparationDigest, ...selected, market: where, preference, qualityPriority,
      remainingCredits: balance?.remainingUnits ?? null,
      projectedRemainingCredits: selected.affordable ? balance.remainingUnits - selected.creditUnits : null,
      expiresAt: new Date(expiresAt).toISOString(),
    };
    const proposalDigest = hash(['generation-quote-v1', quote, balance]);
    const planning = {
      sceneId: prepared.selectedScene?.id, preparationDigest: prepared.preparationDigest,
      source: prepared.source, reference: prepared.reference, provider: selected.provider, model: selected.model,
      output: selected.expectedOutput, market: where, environment: selected.environment,
      capabilityDigest: selected.capabilityDigest, tariffDigest: selected.tariffDigest,
      creatorPriceDigest: selected.creatorPriceDigest, creditUnits: selected.creditUnits,
      creatorEquivalentMicros: selected.creatorEquivalentMicros, estimatedProviderMicros: selected.providerCosts.estimatedMicros,
      modeledProviderUpperMicros: selected.providerCosts.reviewedUpperMicros,
    };
    const planningDigest = hash(planning);
    result.planningQuote = { ...planning, expiresAt: quote.expiresAt,
      pin: sealPlanning(['budget-line', actor, projectId], planningDigest, expiresAt) };
    if (claim) {
      check(status === 'reviewable' && claim.proposalDigest === proposalDigest, 'QUOTE_CHANGED');
      return { ...result, status, options: ranked, quote, reviewed: true };
    }
    if (status !== 'reviewable') return { ...result, status, options: ranked, quote };
    const payload = Buffer.from(JSON.stringify({ expiresAt, proposalDigest })).toString('base64url');
    return { ...result, status, options: ranked, quote, reviewToken: payload + '.' + mac(payload, scope).toString('hex') };
  }

  async function inspectPlanningLine({ actor, projectId, sessionBinding, sceneId, evidence }) {
    let claim;
    try {
      claim = verifyToken(evidence.pin, ['budget-line', actor, projectId], now().getTime());
    } catch (error) {
      return { status: error.message === 'QUOTE_EXPIRED' ? 'expired' : 'refresh-required' };
    }
    let fresh;
    try {
      fresh = await review({ ...evidence.request, actor, projectId, sessionBinding });
    } catch {
      return { status: 'preparation-changed' };
    }
    if (!fresh.planningQuote) return { status: fresh.status === 'no-qualified-tariff' ? 'unsupported' : 'preparation-changed' };
    const { expiresAt, pin, ...planning } = fresh.planningQuote;
    if (sceneId !== planning.sceneId || hash(planning) !== claim.proposalDigest) {
      return { status: 'changed', current: { ...planning, expiresAt } };
    }
    if (claim.expiresAt <= now().getTime()) return { status: 'expired' };
    return { status: 'current', quote: { ...planning, expiresAt: new Date(claim.expiresAt).toISOString() } };
  }

  return Object.freeze({ review, inspectPlanningLine, pricingEpoch: readTariffs,
    sealBudget: (scope, forecastDigest, expiresAt) => sealPlanning(['budget-proposal', ...scope], forecastDigest, expiresAt),
    readBudgetSeal: (scope, token) => verifyToken(token, ['budget-proposal', ...scope], now().getTime()),
  });
}
