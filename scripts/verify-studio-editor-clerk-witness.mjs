import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const cutId = 'synthetic-editor-cut';
const cutName = 'Synthetic editor three shot';
const profile = 'source-detail';
const familyId = 'synthetic-editor-picture';
const audioFamilyId = 'synthetic-editor-sound';
const versions = ['Synthetic-opening', 'Synthetic-reaction', 'Synthetic-return'];
const clipIds = ['opening', 'reaction', 'return'];
const windows = [
  ['opening', 1440, 1440, 2440],
  ['reaction', 2440, 2440, 3840],
  ['return', 3840, 3840, 4840],
];
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const span = ({ clipId, startMs, inMs, outMs }) => [clipId, startMs, inMs, outMs];
async function generate(extension, args) {
  const directory = await mkdtemp(join(tmpdir(), 'studio-synthetic-editor-'));
  try {
    const file = join(directory, 'synthetic-editor.' + extension);
    execFileSync('/usr/bin/ffmpeg', ['-nostdin', '-v', 'error', ...args, file], { timeout: 10000 });
    return await readFile(file);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function seedEditorWitness({ base, origin, projectId, db, credential }) {
  assert.ok(['studio_genuine_application', 'studio_browser_acceptance'].includes(db.databaseName));
  const prefix = '/production/' + projectId + '/';
  const access = (path, token, body) => fetch(base + path, {
    redirect: 'error',
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      origin,
      ...(token ? { authorization: 'Bearer ' + token } : {}),
      ...(body === undefined ? {} : { 'content-type': Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json' }),
    },
    body: Buffer.isBuffer(body) ? body : JSON.stringify(body),
  });
  async function call(op, body) {
    const response = await access(prefix + op, credential, body);
    assert.equal(response.status, 200, 'synthetic editor setup: ' + op);
    return response.json();
  }
  async function importMedia(id, familyId, kind, bytes) {
    const receipt = await call('ingest/' + kind, bytes);
    assert.equal(receipt.sha256, sha256(bytes));
    await call('registerAsset', { assetId: id, kind, receipt });
    await call('appendVersion', { assetId: id, familyId, versionId: id, parentVersionId: null });
    return receipt.sha256;
  }

  // Solid-colour generated picture and a single sine-wave track. No input files.
  const pictureHashes = [];
  for (const [index, colour] of ['navy', 'darkgreen', 'maroon'].entries()) {
    const video = await generate('mp4', ['-f', 'lavfi', '-i', 'color=c=' + colour + ':s=352x198:r=25:d=5',
      '-an', '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', '-movflags', '+faststart']);
    pictureHashes.push(await importMedia(versions[index], familyId, 'video', video));
  }
  const wav = await generate('wav', ['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=5',
    '-c:a', 'pcm_s16le']);
  await importMedia(audioFamilyId, audioFamilyId, 'audio', wav);

  const cuts = [0, 2440, 3840, 5000];
  const clips = clipIds.map((clipId, index) => ({
    clipId, familyId, versionId: versions[index], track: 'video', startMs: cuts[index],
    inMs: cuts[index], outMs: cuts[index + 1],
  }));
  clips.push({ clipId: 'sound', familyId: audioFamilyId, versionId: audioFamilyId, track: 'audio',
    startMs: 0, inMs: 0, outMs: 5000 });
  const cut = await call('saveCut', { cutId, displayName: cutName, clips });
  const previous = await call('readApproval', {});
  const approved = await call('approveCut', { cutId, cutDigest: cut.cutDigest, expectedRevision: previous.revision });
  const identity = { cutId, cutDigest: cut.cutDigest, expectedRevision: approved.revision, profile };
  const dimensions = await call('describeRender', identity);
  assert.notEqual(dimensions.output.renderable, false);
  assert.deepEqual([dimensions.output.width, dimensions.output.height, dimensions.output.reason], [352, 198, null]);
  const status = await call('render', identity);
  assert.deepEqual([status.state, status.cutId, status.cutDigest, status.approvalRevision, status.profile],
    ['complete', cutId, cut.cutDigest, approved.revision, profile]);

  const shot = { cutId, cutDigest: cut.cutDigest, clipId: 'reaction' };
  const exportPath = (mode, revision = approved.revision, quality = profile) =>
    '/private-film/' + mode + '/' + projectId + '/' + cutId
      + '?digest=' + cut.cutDigest + '&revision=' + revision + '&profile=' + quality;
  const exportResponse = await access(exportPath('preview'), credential);
  assert.equal(exportResponse.status, 200);
  const exportBytes = Buffer.from(await exportResponse.arrayBuffer());
  assert.ok(exportBytes.length > 100);

  async function checkAccess(token, expected) {
    for (const [op, body] of [['listCuts', {}], ['readCut', { cutId }], ['listShotVersions', shot], ['planShotPlayback', shot]]) {
      const response = await access(prefix + op, token, body);
      assert.equal(response.status, expected, op);
      const result = await response.json();
      if (expected === 200 && op === 'listCuts') assert.deepEqual(result.approval, { cutId, cutDigest: cut.cutDigest });
      if (expected === 200 && op === 'readCut') assert.deepEqual(result, cut);
      if (expected === 200 && op === 'listShotVersions') assert.equal(result.approvedVersionId, versions[1]);
      if (expected === 200 && op === 'planShotPlayback') assert.deepEqual(result.video.map(span), windows);
    }
    const image = await access(prefix + 'assetPreview/' + familyId + '/' + versions[1], token);
    assert.equal(image.status, expected, 'timeline media access');
    if (expected === 200) assert.equal(sha256(Buffer.from(await image.arrayBuffer())), pictureHashes[1]);
    else await image.arrayBuffer();
    for (const mode of ['preview', 'download']) {
      const response = await access(exportPath(mode), token);
      assert.equal(response.status, expected === 403 ? 404 : expected, 'private export ' + mode);
      const bytes = Buffer.from(await response.arrayBuffer());
      if (expected === 200) assert.equal(sha256(bytes), sha256(exportBytes));
    }
  }
  return { base, prefix, cut, approved, identity, exportPath, access, checkAccess, exportHash: sha256(exportBytes) };
}

async function observeEditorPlayback(page) {
  await page.evaluate(() => {
    const seen = { picture: [], audio: [], timeline: [] };
    window.studioEditorWitness = seen;
    document.addEventListener('playing', event => {
      const video = event.target;
      if (video instanceof HTMLVideoElement && video.dataset.clipId) {
        seen.picture.push([video.dataset.clipId, video.dataset.versionId, video.muted]);
      }
    }, true);
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function(when, offset, duration) {
      seen.audio.push([offset, duration, this.buffer.getChannelData(0).some(value => Math.abs(value) > 0.01)]);
      return start.call(this, when, offset, duration);
    };
    new MutationObserver(() => {
      const playing = document.querySelector('[data-timeline-shot][data-playing=true]')?.dataset.timelineShot;
      const selected = document.querySelector('[data-timeline-shot][aria-pressed=true]')?.dataset.timelineShot;
      if (playing && playing !== seen.timeline.at(-1)?.[0]) seen.timeline.push([playing, selected]);
    }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-playing', 'aria-pressed'] });
  });
}

export async function verifyReopenedEditor({ page, credential, fixture, onStage = () => {} }) {
  const { base, prefix, cut, approved, identity, exportPath, access } = fixture;
  await page.setViewportSize({ width: 390, height: 844 });
  const editor = page.getByRole('region', { name: 'Creative assets', exact: true });
  const shelf = editor.getByRole('region', { name: 'Saved cuts', exact: true });
  const saved = shelf.getByRole('button', { name: /^Synthetic editor three shot\b/ });
  const timeline = editor.getByRole('region', { name: 'Visual shot timeline', exact: true });
  const carousel = editor.getByRole('region', { name: 'Shot versions', exact: true });
  onStage('reopen-named-approved-cut');
  await saved.getByText('Approved', { exact: true }).waitFor();
  await saved.click();
  await saved.getByText('Open', { exact: true }).waitFor();
  const cards = timeline.getByRole('group', { name: 'Picture shots', exact: true });
  assert.deepEqual(await cards.getByRole('button').evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label'))), [
    'Synthetic opening, 0 s to 2.44 s', 'Synthetic reaction, 2.44 s to 3.84 s', 'Synthetic return, 3.84 s to 5 s',
  ]);
  const middle = cards.locator('[data-timeline-shot=reaction]');
  await middle.locator('img').waitFor();
  assert.ok(await middle.locator('img').evaluate(async img => { await img.decode(); return img.naturalWidth > 0; }));
  await middle.click();
  await carousel.getByRole('heading', { name: 'Viewing · Synthetic-reaction', exact: true }).waitFor();
  onStage('play-context-across-both-joins');
  await observeEditorPlayback(page);
  const [planned] = await Promise.all([
    page.waitForResponse(response => response.url() === base + prefix + 'planShotPlayback'
      && response.request().method() === 'POST'),
    carousel.getByRole('button', { name: 'Play in context', exact: true }).click(),
  ]);
  assert.equal(planned.status(), 200);
  const plan = await planned.json();
  assert.deepEqual(plan.video.map(span), windows);
  assert.deepEqual(plan.audio.map(span), [['sound', 1440, 1440, 4840]]);
  const stop = carousel.getByRole('button', { name: 'Stop context', exact: true });
  await stop.waitFor();
  await stop.waitFor({ state: 'hidden' });
  assert.deepEqual(await page.evaluate(() => window.studioEditorWitness), {
    picture: clipIds.map((id, index) => [id, versions[index], true]),
    audio: [[1.44, 3.4, true]],
    timeline: clipIds.map(id => [id, 'reaction']),
  });
  assert.equal(await middle.getAttribute('aria-pressed'), 'true');
  await saved.getByText('Approved', { exact: true }).waitFor();
  assert.deepEqual(await (await access(prefix + 'readApproval', credential, {})).json(), approved);
  assert.deepEqual(await (await access(prefix + 'readCut', credential, { cutId })).json(), cut);

  onStage('reopen-exact-private-export');
  await editor.getByRole('button', { name: 'Refresh approval', exact: true }).click();
  await editor.getByText('Completed: Refresh approval', { exact: true }).waitFor();
  await editor.getByLabel('Local export profile', { exact: true }).selectOption(profile);
  await editor.getByRole('button', { name: 'Check rendering status', exact: true }).click();
  await editor.getByText('Completed: Check rendering status — complete', { exact: true }).waitFor();
  assert.equal(await editor.getByLabel('Rendering approval revision', { exact: true }).inputValue(), String(identity.expectedRevision));
  const [preview] = await Promise.all([
    page.waitForResponse(response => response.url() === base + exportPath('preview')
      && response.request().method() === 'GET'),
    editor.getByRole('button', { name: 'Private preview', exact: true }).click(),
  ]);
  assert.equal(preview.status(), 200);
  await editor.getByText('Completed: Private preview', { exact: true }).waitFor();
  const video = editor.locator(':scope > div > video[src^="blob:"]');
  await video.waitFor();
  const handle = await video.elementHandle();
  await page.waitForFunction(element => element.readyState >= 1, handle);
  const [width, height, duration] = await video.evaluate(element =>
    [element.videoWidth, element.videoHeight, element.duration]);
  assert.deepEqual([width, height], [352, 198]);
  assert.ok(Math.abs(duration - 5) <= 0.04);
  const deliveredHash = await video.evaluate(async element => {
    const bytes = await (await fetch(element.src)).arrayBuffer();
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
  });
  assert.equal(deliveredHash, fixture.exportHash);
  for (const path of [exportPath('preview', approved.revision + 1), exportPath('preview', approved.revision, 'compact')]) {
    const denied = await access(path, credential);
    assert.equal(denied.status, 404, 'wrong render revision or profile');
    await denied.arrayBuffer();
  }
}
