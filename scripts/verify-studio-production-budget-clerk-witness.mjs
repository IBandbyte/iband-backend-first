import assert from 'node:assert/strict';

const outputLabel = 'Synthetic historical budget output';
const decisionId = 'synthetic-budget-history-revision-1';
const historicalTotal = {
  credits: '2',
  creatorEquivalentMicros: '20000',
  providerEstimateMicros: '6000',
  providerUpperMicros: '8000',
};
const noAuthority = {
  generationAuthorized: false,
  reservationAuthorized: false,
  chargeAuthorized: false,
};
const historicalDisplay = '2 creator credits · USD 0.020000 creator equivalent · ' +
  'USD 0.006000 provider estimate · USD 0.008000 modeled provider upper estimate';

// Import a synthetic historical revision into the disposable test film.
// Pricing stays empty in the real application, including during this setup.
export async function seedHistoricalBudget({ db, projectId, ownerId }) {
  assert.ok(['studio_genuine_application', 'studio_browser_acceptance'].includes(db.databaseName));
  const projects = db.collection('projects');
  const project = await projects.findOne({ _id: projectId, ownerId });
  assert.ok(project?.state.scenes.length);
  const { id: sceneId, text: sceneLabel } = project.state.scenes[0];
  const line = {
    id: 'synthetic-budget-output', sceneId, label: outputLabel,
    quote: { request: {}, pin: 'synthetic-historical-receipt' },
  };
  const plan = { expectedRevision: 0, contingencyBps: 0, lines: [line] };
  const approved = {
    revision: 1, decisionId, intentDigest: '0'.repeat(64),
    approvedAt: '2020-01-01T00:00:00.000Z', plan,
    forecast: {
      complete: true, contingencyBps: 0, availableCredits: '3', total: historicalTotal,
      lines: [{
        ...line, status: 'current', amounts: historicalTotal,
        quote: { provider: 'synthetic-history', model: 'synthetic-model', expiresAt: '2020-01-01T00:05:00.000Z' },
      }],
      scenes: [{ id: sceneId, label: sceneLabel, outputCount: 1, knownSubtotal: historicalTotal }],
    },
    balanceRevision: 1, ...noAuthority,
  };
  const productionBudget = { revision: 1, history: [approved] };
  const result = await projects.updateOne(
    { _id: projectId, ownerId, revision: project.revision, productionBudget: { $exists: false } },
    { $set: { productionBudget } },
  );
  assert.equal(result.modifiedCount, 1);
  assert.deepEqual(await projects.findOne({ _id: projectId, ownerId }), { ...project, productionBudget });
  return { line, total: historicalTotal };
}

export function budgetRequest({ base, origin, projectId }) {
  return (operation, credential, body = {}) => fetch(base + '/production/' + projectId + '/' + operation, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json', ...(credential ? { authorization: 'Bearer ' + credential } : {}) },
    body: JSON.stringify(body),
    redirect: 'error',
  });
}

const planRequest = line => ({ expectedRevision: 1, contingencyBps: 0, lines: [line] });

export async function assertBudgetAuthoritiesDenied(request, credential, status, line) {
  const forecast = planRequest(line);
  for (const [operation, body] of [
    ['readProductionBudget', {}],
    ['forecastProductionBudget', forecast],
    ['approveProductionBudget', { ...forecast, decisionId: 'synthetic-rejected-decision', proposalToken: 'invalid' }],
  ]) {
    const response = await request(operation, credential, body);
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), { error: status === 401 ? 'AUTH_REQUIRED' : 'ACCESS_DENIED' });
  }
}

async function verifyUnavailableGenerationQuote(page, sceneId) {
  const workbench = page.getByRole('region', { name: 'Creative assets' });
  await workbench.getByLabel('Asset family', { exact: true }).fill('family-a');
  const impact = workbench.getByRole('region', { name: 'Regeneration impact review' });
  await impact.getByRole('button', { name: 'Review regeneration impact', exact: true }).click();
  await impact.getByText(/^Selected source version: /).waitFor();
  const preparation = workbench.getByRole('region', { name: 'Generation preparation' });
  const review = preparation.getByRole('button', { name: 'Review preparation', exact: true });
  await review.click();
  await preparation.getByRole('button', { name: 'Mark findings reviewed' }).waitFor();
  await preparation.getByLabel('Saved scene', { exact: true }).selectOption(sceneId);
  for (const [field, value] of Object.entries({
    'Creator intent': 'Keep the saved scene intact',
    'Generation prompt': 'Review a planning-only still of the existing scene',
    'Story beat': 'Preserve the existing beat',
    'Character identity': 'Use the same character',
    'Character reference family ID': 'family-a',
    'Character reference version': 'version-a',
    Wardrobe: 'Keep the existing wardrobe',
    Props: 'Keep the existing props',
    Location: 'Use the saved location',
    Lighting: 'Keep the existing lighting',
    'Scene continuity': 'Preserve the current continuity',
    'Output width in pixels': '1280',
    'Output height in pixels': '720',
  })) await preparation.getByLabel(field, { exact: true }).fill(value);
  await preparation.getByLabel('Output kind', { exact: true }).selectOption('image');
  await review.click();
  await preparation.getByText('No missing or conflicting structured requirements were detected.', { exact: true }).waitFor();
  const quote = workbench.getByRole('region', { name: 'Generation quote review' });
  await quote.getByLabel('Billing region', { exact: true }).fill('synthetic-unqualified-region');
  await quote.getByLabel('Service tier', { exact: true }).fill('synthetic-standard');
  const [response] = await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/reviewGenerationQuote')
      && response.request().method() === 'POST'),
    quote.getByRole('button', { name: 'Check model and quote', exact: true }).click(),
  ]);
  assert.equal(response.status(), 200);
  const result = await response.json();
  assert.equal(result.status, 'no-qualified-tariff');
  assert.deepEqual(result.options, []);
  assert.equal(result.quote, null);
  assert.equal(result.reviewToken, null);
  for (const [name, expected] of Object.entries(noAuthority)) assert.equal(result[name], expected);
  await quote.getByText('No qualified model and current reviewed tariff match these requirements.', { exact: true }).waitFor();
}

export async function verifyReopenedBudget({ page, request, credential, fixture }) {
  const budget = page.getByRole('region', { name: 'Film budget' });
  const history = budget.locator('details').filter({ hasText: 'Approved revision 1' });
  await history.getByText(historicalDisplay, { exact: true }).waitFor();
  await history.getByText('Historical planning figures · 2020-01-01T00:00:00.000Z', { exact: true }).waitFor();
  await budget.getByText('Incomplete forecast · 0 of 1 outputs have current quotes.', { exact: true }).waitFor();
  await budget.getByText(outputLabel + ' · Quote needs refreshing', { exact: true }).waitFor();
  assert.equal(await budget.getByRole('button', { name: 'Approve planning budget', exact: true }).count(), 0);
  assert.equal(await budget.getByText(/^Complete forecast ·/).count(), 0);
  const { line, total } = fixture;
  const read = await request('readProductionBudget', credential);
  assert.equal(read.status, 200);
  const record = await read.json();
  assert.equal(record.revision, 1);
  assert.equal(record.history.length, 1);
  assert.equal(record.history[0].decisionId, decisionId);
  assert.deepEqual(record.history[0].forecast.total, total);
  const proposed = planRequest({ ...line, quote: null });
  const preview = await request('forecastProductionBudget', credential, proposed);
  assert.equal(preview.status, 200);
  const result = await preview.json();
  assert.equal(result.forecast.complete, false);
  assert.equal(result.forecast.total, null);
  assert.equal(result.forecast.lines[0].status, 'missing');
  assert.equal(result.proposalToken, null);
  for (const [name, expected] of Object.entries(noAuthority)) assert.equal(result[name], expected);
  const denied = await request('approveProductionBudget', credential, {
    ...proposed, decisionId: 'synthetic-rejected-decision', proposalToken: 'invalid',
  });
  assert.equal(denied.status, 409);
  assert.deepEqual(await denied.json(), { error: 'OPERATION_DENIED' });
  await verifyUnavailableGenerationQuote(page, line.sceneId);
}
