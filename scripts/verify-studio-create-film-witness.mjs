import assert from 'node:assert/strict';

const intentPath = '/studio/native-registration-intent';
const registerPath = '/studio/native-film-register';
const completionPath = '/studio/native-registration-complete';
const nativeId = /^movie-project-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function verifyStudioCreateFilm({page, base, db, ownerId, onStage = () => {}, onBeforeClick = () => {}, onClickReturned = () => {}}) {
  const create = page.getByRole('button', {name: 'Create film', exact: true});
  const workspace = page.getByRole('region', {name: 'Canonical Movie Mentor workspace'});
  const session = page.getByLabel('Creator browser session identity', {exact: true});
  const selected = page.getByLabel('Selected film identity', {exact: true});
  const pending = db.collection('studio_registration_intents');
  const completed = db.collection('studio_registration_completions');
  const projects = db.collection('projects');
  const calls = [];
  const payload = request => {
    try { return request.postDataJSON(); } catch { return null; }
  };
  const observe = request => {
    if (request.method() !== 'POST') return;
    const {origin, pathname} = new URL(request.url());
    const projectId = payload(request)?.projectId;
    if (origin === base && [intentPath, registerPath, completionPath].includes(pathname) && projectId) {
      calls.push({pathname, projectId});
    }
  };
  const responseFor = pathname => response => response.url() === base + pathname
    && response.request().method() === 'POST' && Boolean(payload(response.request())?.projectId);

  onStage('create-film-guard-admission');
  await create.locator('xpath=self::button[not(@disabled)]').waitFor({state: 'visible'});
  const sessionBefore = await session.textContent();
  const prior = await selected.count() ? await selected.textContent() : null;
  assert.equal(await pending.countDocuments({ownerId}), 0);
  const priorCompleted = await completed.countDocuments({ownerId});
  page.on('request', observe);
  try {
    onStage('create-film-explicit-intent-post');
    onBeforeClick(sessionBefore);
    const [intent] = await Promise.all([
      page.waitForResponse(responseFor(intentPath)),
      create.click().then(() => onClickReturned()),
    ]);
    const projectId = payload(intent.request()).projectId;
    assert.match(projectId, nativeId);
    assert.notEqual(projectId, prior);
    assert.equal(intent.status(), 200);
    assert.deepEqual(await intent.json(), {ok: true, enabled: true, projectId});

    onStage('create-film-workspace-identity');
    await page.waitForFunction(id =>
      document.querySelector('[aria-label="Selected film identity"]')?.textContent === id,
    projectId);
    assert.equal(await workspace.count(), 1);
    assert.equal(await session.textContent(), sessionBefore);

    onStage('create-film-running-guard-release');
    await create.locator('xpath=self::button[not(@disabled)]').waitFor({state: 'visible'});

    onStage('create-film-durable-registration-journal');
    assert.equal(await pending.countDocuments({ownerId}), 0);
    assert.equal(await completed.countDocuments({ownerId, projectId}), 1);
    assert.equal(await completed.countDocuments({ownerId}), priorCompleted + 1);
    assert.equal(await projects.countDocuments({_id: projectId, ownerId}), 1);

    onStage('create-film-no-duplicate-registration');
    assert.deepEqual(calls, [intentPath, registerPath, completionPath]
      .map(pathname => ({pathname, projectId})));
    return projectId;
  } finally {
    page.off('request', observe);
  }
}
