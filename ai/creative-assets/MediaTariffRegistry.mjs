import { createHash } from 'node:crypto';
import { mediaEvidenceProvenance, mediaModelIdentity, normalizeMediaProfiles } from './MediaProviderCapabilityRegistry.mjs';

const units = Object.freeze({
  request: 'request', output: 'output', duration: 'millisecond', reference: 'reference',
  input: 'byte', transfer: 'byte', storage: 'byte-hour', other: 'request',
});
const identifier = /^[a-z0-9][a-z0-9-]{0,47}$/;
const count = value => Number.isSafeInteger(value) && value >= 0;
const uint = value => typeof value === 'string' && /^(0|[1-9][0-9]{0,17})$/.test(value);
const keys = (value, expected) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === expected.length && expected.every(key => Object.hasOwn(value, key));
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function check(condition, code) {
  if (!condition) throw Error(code);
}

export function validateTariffMarket({ currency, region, serviceTier }) {
  // The protected acceptance budget is USD. A different currency needs separate verified FX authority.
  check(currency === 'USD' && typeof region === 'string' && identifier.test(region) &&
    typeof serviceTier === 'string' && identifier.test(serviceTier), 'MEDIA_TARIFF_MARKET_INVALID');
  return { currency, region, serviceTier };
}

function normalize(record) {
  const identity = mediaModelIdentity({ provider: record.provider, model: record.model });
  const market = validateTariffMarket(record);
  const environment = record.environment;
  check(['live', 'synthetic'].includes(environment) &&
    keys(record.profile, ['kind', 'width', 'height', 'durationMs', 'referenceKind']), 'MEDIA_TARIFF_PROFILE_INVALID');
  const referenceKind = record.profile.referenceKind;
  const [profile] = normalizeMediaProfiles([{ ...record.profile, referenceKinds: [referenceKind] }]);
  delete profile.referenceKinds;
  const provenance = mediaEvidenceProvenance(record.provenance, environment);
  check(keys(record.components, Object.keys(units)), 'MEDIA_TARIFF_INCOMPLETE');
  const fixed = { request: 1, output: 1, duration: profile.durationMs ?? 0, reference: referenceKind === null ? 0 : 1, other: 1 };
  const components = Object.entries(units).map(([component, unit]) => {
    const rate = record.components[component];
    // An explicit reviewed nonbillable entry is required even for excluded classes.
    if (rate === null) return { component, unit, billable: false };
    const metered = !Object.hasOwn(fixed, component);
    const expected = metered ? rate?.expectedUnits : fixed[component];
    const maximum = metered ? rate?.maximumUnits : fixed[component];
    const fields = ['unit', 'micros', 'perUnits', ...(metered ? ['expectedUnits', 'maximumUnits'] : [])];
    check(keys(rate, fields) && rate.unit === unit && uint(rate.micros) && count(rate.perUnits) && rate.perUnits > 0 &&
      count(expected) && count(maximum) && expected <= maximum && maximum > 0, 'MEDIA_TARIFF_BILLING_COMPONENT_INVALID');
    return { component, unit, billable: true, micros: rate.micros, perUnits: rate.perUnits, expectedUnits: expected, maximumUnits: maximum };
  });
  const pricing = record.creatorPricing;
  check(keys(pricing, ['creditUnits', 'microsPerCredit', 'provenance']) && count(pricing.creditUnits) && uint(pricing.microsPerCredit),
    'MEDIA_CREATOR_PRICE_UNVERIFIED');
  const creatorPricing = { creditUnits: pricing.creditUnits, microsPerCredit: pricing.microsPerCredit,
    provenance: mediaEvidenceProvenance(pricing.provenance, environment) };
  const tariff = { ...identity, ...market, environment, profile: { ...profile, referenceKind }, provenance, components, creatorPricing };
  return { ...tariff, tariffDigest: hash(['media-tariff-review-v1', tariff]) };
}

const fresh = (proof, at) => proof.verifiedAt <= at && at < proof.expiresAt;
const roundComponent = (component, quantity) => {
  const base = BigInt(component.perUnits);
  return (BigInt(component.micros) * BigInt(quantity) + base - 1n) / base;
};

function estimate(tariff) {
  let expected = 0n;
  let upper = 0n;
  const components = tariff.components.map(component => {
    if (!component.billable) return component;
    const estimated = roundComponent(component, component.expectedUnits);
    const ceiling = roundComponent(component, component.maximumUnits);
    expected += estimated;
    upper += ceiling;
    return { ...component, estimatedMicros: String(estimated), reviewedUpperMicros: String(ceiling) };
  });
  const { creditUnits, microsPerCredit } = tariff.creatorPricing;
  return {
    ...tariff, components,
    estimatedProviderMicros: String(expected),
    reviewedProviderUpperMicros: String(upper),
    enforceableProviderMaximumMicros: null,
    creditUnits, creatorEquivalentMicros: String(BigInt(creditUnits) * BigInt(microsPerCredit)),
  };
}

export function createMediaTariffRegistry({ records = [] } = {}) {
  const entries = new Map();
  for (const record of records) {
    const tariff = normalize(record);
    const { provider, model, currency, region, serviceTier, profile } = tariff;
    const key = JSON.stringify([provider, model, currency, region, serviceTier, profile]);
    check(!entries.has(key), 'MEDIA_TARIFF_DUPLICATE');
    entries.set(key, tariff);
  }
  return Object.freeze({
    estimatesFor({ market, output, referenceKind, draftBytes, at }) {
      const { currency, region, serviceTier } = validateTariffMarket(market);
      check(count(draftBytes), 'MEDIA_TARIFF_DRAFT_MEASUREMENT_REQUIRED');
      return [...entries.values()].filter(tariff => tariff.currency === currency && tariff.region === region &&
        tariff.serviceTier === serviceTier && fresh(tariff.provenance, at) && fresh(tariff.creatorPricing.provenance, at) &&
        ['kind', 'width', 'height', 'durationMs'].every(key => tariff.profile[key] === output[key]) &&
        tariff.components.every(row => row.component !== 'input' || !row.billable || row.expectedUnits >= draftBytes) &&
        tariff.profile.referenceKind === referenceKind).map(tariff => estimate(structuredClone(tariff)));
    },
  });
}

export const mediaTariffs = createMediaTariffRegistry();
