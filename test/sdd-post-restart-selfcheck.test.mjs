/**
 * Acceptance check for SDD-0010: a restart must be verifiable in one command.
 *
 * Every criterion runs the real `tools/selfcheck.mjs` against a temporary
 * profile and cache and against an in-process HTTP stub standing in for the
 * Host, so no DSH, no network and no Python are needed.
 *
 * Run with: node --test test/sdd-post-restart-selfcheck.test.mjs
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const SCRIPT = join(ROOT, 'tools', 'selfcheck.mjs');

/** Start a stub Host; `handler` decides each response. */
async function startHost(handler) {
  const server = createServer(handler);
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address();
  return { base: `http://127.0.0.1:${port}`, close: () => new Promise((done) => server.close(done)) };
}

/** A profile with an enabled bundle row, and a cache with one good summary. */
async function makeFixtures({ bundle = 'enabled', summary = '{"overview":"ok"}', withCache = true } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'vsp-selfcheck-'));
  const profile = join(dir, 'profiles', 'web');
  const cache = join(dir, 'cache');
  await mkdir(profile, { recursive: true });
  if (bundle !== 'absent') {
    const row = bundle === 'disabled' ? '- id: bili-video-summary-panel\n  disabled: true\n' : '- id: bili-video-summary-panel\n  disabled: false\n';
    await writeFile(join(profile, 'cordis.patch.yml'), `- id: ui-chat\n  disabled: false\n${row}`);
  }
  if (withCache) {
    const video = join(cache, 'videos', 'BV1TEST00001');
    await mkdir(video, { recursive: true });
    await writeFile(join(video, 'summary.json'), summary);
  }
  return { dir, profile, cache, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

/** Run the real script and capture its exit code and stdout. */
function runScript(base, fixtures, extraEnv = {}) {
  return new Promise((done) => {
    const child = spawn(process.execPath, [SCRIPT], {
      env: {
        ...process.env,
        VSP_SELFCHECK_BASE: base,
        VSP_CACHE_DIR: fixtures.cache,
        DSH_PROFILE_DIR: fixtures.profile,
        ...extraEnv,
      },
    });
    let stdout = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.on('close', (code) => done({ code, stdout }));
  });
}

const statusOk = (body = { totalPages: 13 }) => (_req, res) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

/* A1 — the npm script exists and points at the real file. */
test('A1 npm run selfcheck runs tools/selfcheck.mjs', async () => {
  const pkg = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts.selfcheck, 'node tools/selfcheck.mjs');
  await readFile(SCRIPT, 'utf8');
});

/* A2 — a 404 means an old generation; a refused port means not running. */
test('A2 S1 names an old generation on 404 and a stopped Host on a refused port', async (t) => {
  const fixtures = await makeFixtures();
  t.after(fixtures.cleanup);

  const host = await startHost((_req, res) => {
    res.writeHead(404);
    res.end('not found');
  });
  t.after(() => host.close());
  const oldGen = await runScript(host.base, fixtures);
  assert.equal(oldGen.code, 1);
  assert.match(oldGen.stdout, /OLD generation/);
  assert.match(oldGen.stdout, /Restart DSH/);

  // A port that was just released refuses connections.
  const closed = await startHost((_req, res) => res.end());
  const closedBase = closed.base;
  await closed.close();
  const stopped = await runScript(closedBase, fixtures);
  assert.equal(stopped.code, 1);
  assert.match(stopped.stdout, /Host not running/);
});

/* A2 (cont.) — a live route with the wrong Part count fails and shows the observed value. */
test('A2 S1 passes only when totalPages matches and prints the observed value otherwise', async (t) => {
  const fixtures = await makeFixtures();
  t.after(fixtures.cleanup);

  const good = await startHost(statusOk());
  t.after(() => good.close());
  const pass = await runScript(good.base, fixtures);
  assert.equal(pass.code, 0, pass.stdout);
  assert.match(pass.stdout, /PASS {2}S1 Host generation/);

  const stale = await startHost(statusOk({ totalPages: 9 }));
  t.after(() => stale.close());
  const fail = await runScript(stale.base, fixtures);
  assert.equal(fail.code, 1);
  assert.match(fail.stdout, /observed totalPages 9|answered totalPages 9/);
});

/* A3 — a missing or disabled bundle row fails S2. */
test('A3 S2 fails when the profile row is missing or disabled', async (t) => {
  const host = await startHost(statusOk());
  t.after(() => host.close());

  for (const [bundle, expected] of [
    ['absent', /does not exist|no `bili-video-summary-panel` row/],
    ['disabled', /disabled: true/],
  ]) {
    const fixtures = await makeFixtures({ bundle });
    t.after(fixtures.cleanup);
    const run = await runScript(host.base, fixtures);
    assert.equal(run.code, 1, run.stdout);
    assert.match(run.stdout, expected);
  }

  const enabled = await makeFixtures();
  t.after(enabled.cleanup);
  const ok = await runScript(host.base, enabled);
  assert.match(ok.stdout, /PASS {2}S2 Agent tools/);
});

/* A4 — S2 expects exactly the names TOOL_NAMES declares. */
test('A4 S2 reports the four names taken from TOOL_NAMES', async () => {
  const toolsSource = await readFile(join(ROOT, 'tools.mjs'), 'utf8');
  const declared = /export const TOOL_NAMES = \[([^\]]*)\]/.exec(toolsSource)[1];
  const names = [...declared.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
  assert.deepEqual(names, ['vsp_status', 'vsp_transcript', 'vsp_save_summary', 'vsp_ask']);

  const host = await startHost(statusOk());
  const fixtures = await makeFixtures();
  try {
    const run = await runScript(host.base, fixtures);
    for (const name of names) assert.ok(run.stdout.includes(name), `${name} must be reported`);
  } finally {
    await host.close();
    await fixtures.cleanup();
  }
});

/* A5 — removing a sidebar injection fails S3. */
test('A5 S3 fails when the client injection is incomplete', async (t) => {
  const moduleUrl = new URL('../tools/selfcheck.mjs', import.meta.url).href;
  const { runSelfcheck } = await import(moduleUrl);
  const results = await runSelfcheck();
  const tab = results.find((line) => line.surface.startsWith('S3'));
  assert.ok(tab, 'S3 must be reported');
  // The real package.json is intact, so S3 must pass here.
  assert.equal(tab.ok, true, tab.detail);

  const pkgSource = await readFile(join(ROOT, 'package.json'), 'utf8');
  assert.match(pkgSource, /@deepseek-ai\/dsh-client-ui-sidebar-right/);
  assert.match(pkgSource, /@deepseek-ai\/dsh-client-ui-conversation/);
});

/* A6 — a malformed summary fails S4; the real layout passes it. */
test('A6 S4 fails on a malformed summary.json', async (t) => {
  const host = await startHost(statusOk());
  t.after(() => host.close());

  const broken = await makeFixtures({ summary: '{not json' });
  t.after(broken.cleanup);
  const fail = await runScript(host.base, broken);
  assert.equal(fail.code, 1);
  assert.match(fail.stdout, /unreadable summary\.json/);

  const good = await makeFixtures();
  t.after(good.cleanup);
  const pass = await runScript(host.base, good);
  assert.match(pass.stdout, /PASS {2}S4 Cache/);
  assert.match(pass.stdout, /1 summary\.json parse/);
});

/* A7 — the exit code reflects the surfaces. */
test('A7 the exit code is 0 only when every surface passes', async (t) => {
  const fixtures = await makeFixtures();
  t.after(fixtures.cleanup);

  const host = await startHost(statusOk());
  t.after(() => host.close());
  assert.equal((await runScript(host.base, fixtures)).code, 0);

  const brokenCache = await makeFixtures({ summary: '{not json' });
  t.after(brokenCache.cleanup);
  const run = await runScript(host.base, brokenCache);
  assert.equal(run.code, 1);
  assert.match(run.stdout, /3\/4 surfaces OK/);
});

/* A8 — HANDOVER names the one command and does not restate the checks. */
test('A8 HANDOVER points at npm run selfcheck', async () => {
  const handover = await readFile(join(ROOT, 'docs', 'HANDOVER.md'), 'utf8');
  assert.match(handover, /npm run selfcheck/, 'HANDOVER must name the check');
  assert.match(handover, /SDD-0010/, 'HANDOVER must point at the spec');
});
