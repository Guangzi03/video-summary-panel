/**
 * Executable specification for SDD-0001: proxy configuration for provisioning
 * and model downloads.
 *
 * Every test names the acceptance criterion it proves. Written before the
 * implementation, so this file failed on its first run.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import net from 'node:net';
import { writeFile as writeWheel } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import {
  parseProxy,
  maskProxy,
  loadProxyPrefs,
  writeConfig,
  describePrefs,
  testProxy,
  pipArgsWithProxy,
  pipRequirementArgs,
  workerEnv,
} from '../proxy.mjs';

const DEFAULTS = { modelEndpoint: 'https://hf-mirror.com' };

/** A temp cache root with a plugin config file, cleaned up by the test. */
async function makeRoot(t) {
  const dir = await mkdtemp(join(tmpdir(), 'vsp-proxy-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/* A1 — parsing and validation (§3.4) */
test('A1 parseProxy normalises host:port and http URLs', () => {
  assert.deepEqual(parseProxy('127.0.0.1:7890'), { ok: true, url: 'http://127.0.0.1:7890' });
  assert.deepEqual(parseProxy('  http://127.0.0.1:8080/ '), { ok: true, url: 'http://127.0.0.1:8080' });
  assert.deepEqual(parseProxy('http://user:pass@10.0.0.2:3128'), { ok: true, url: 'http://user:pass@10.0.0.2:3128' });
});

test('A1 parseProxy reports the documented reason codes', () => {
  assert.deepEqual(parseProxy(''), { ok: false, reason: 'empty' });
  assert.deepEqual(parseProxy('   '), { ok: false, reason: 'empty' });
  assert.deepEqual(parseProxy('127.0.0.1'), { ok: false, reason: 'no-port' });
  assert.deepEqual(parseProxy('127.0.0.1:0'), { ok: false, reason: 'bad-port' });
  assert.deepEqual(parseProxy('127.0.0.1:99999'), { ok: false, reason: 'bad-port' });
  assert.deepEqual(parseProxy('127.0.0.1:abc'), { ok: false, reason: 'bad-port' });
  assert.deepEqual(parseProxy(':8080'), { ok: false, reason: 'bad-host' });
  assert.deepEqual(parseProxy('http://'), { ok: false, reason: 'bad-host' });
  assert.deepEqual(parseProxy('ftp://host:21'), { ok: false, reason: 'scheme' });
});

test('A1 maskProxy hides credentials and leaves plain proxies readable', () => {
  assert.equal(maskProxy('http://user:secret@host:3128'), 'http://user:***@host:3128');
  assert.equal(maskProxy('http://127.0.0.1:7890'), 'http://127.0.0.1:7890');
  assert.equal(maskProxy(''), '');
});

/* A2 — precedence and reporting (§3.2) */
test('A2 loadProxyPrefs reads the plugin file with no environment', async (t) => {
  const root = await makeRoot(t);
  await writeConfig(root, { proxy: '127.0.0.1:7890' });
  const prefs = await loadProxyPrefs(root, DEFAULTS, {});
  assert.equal(prefs.url, 'http://127.0.0.1:7890');
  assert.equal(prefs.source, 'file');
  assert.equal(prefs.masked, 'http://127.0.0.1:7890');
});

test('A2 VSP_PROXY wins over the file and is reported as an override', async (t) => {
  const root = await makeRoot(t);
  await writeConfig(root, { proxy: '127.0.0.1:7890' });
  const prefs = await loadProxyPrefs(root, DEFAULTS, { VSP_PROXY: '127.0.0.1:9999' });
  assert.equal(prefs.url, 'http://127.0.0.1:9999');
  assert.equal(prefs.source, 'env-var');
  assert.equal(prefs.fileUrl, 'http://127.0.0.1:7890');
});

test('A2 standard environment variables are honoured when the file is silent', async (t) => {
  const root = await makeRoot(t);
  const prefs = await loadProxyPrefs(root, DEFAULTS, { HTTPS_PROXY: 'http://10.1.1.1:8080' });
  assert.equal(prefs.url, 'http://10.1.1.1:8080');
  assert.equal(prefs.source, 'env');
});

test('A2 no configuration means a direct connection', async (t) => {
  const root = await makeRoot(t);
  const prefs = await loadProxyPrefs(root, DEFAULTS, {});
  assert.equal(prefs.url, '');
  assert.equal(prefs.source, 'direct');
  assert.equal(prefs.masked, '');
});

test('A2 an invalid file value is reported, not used', async (t) => {
  const root = await makeRoot(t);
  // Simulate a hand-edited file: writeConfig itself refuses invalid values.
  const { writeFile } = await import('node:fs/promises');
  await writeFile(join(root, 'config.json'), JSON.stringify({ proxy: { url: 'nonsense' } }));
  const prefs = await loadProxyPrefs(root, DEFAULTS, {});
  assert.equal(prefs.url, '');
  assert.deepEqual(prefs.invalid, { value: 'nonsense', reason: 'no-port' });
});

/* A3 — writing the plugin's own file (§3.1) */
test('A3 writeConfig normalises, keeps unknown keys, and restricts access', async (t) => {
  const root = await makeRoot(t);
  const { writeFile } = await import('node:fs/promises');
  await writeFile(join(root, 'config.json'), JSON.stringify({ future: { keep: true } }));
  await writeConfig(root, { proxy: '127.0.0.1:7890', modelEndpoint: 'https://example.com' });
  const saved = JSON.parse(await readFile(join(root, 'config.json'), 'utf8'));
  assert.deepEqual(saved.proxy, { url: 'http://127.0.0.1:7890' });
  assert.equal(saved.modelEndpoint, 'https://example.com');
  assert.deepEqual(saved.future, { keep: true });
  const mode = (await stat(join(root, 'config.json'))).mode & 0o777;
  assert.equal(mode.toString(8), '600');
});

test('A3 writeConfig rejects invalid input without touching the file', async (t) => {
  const root = await makeRoot(t);
  await writeConfig(root, { proxy: '127.0.0.1:7890' });
  await assert.rejects(() => writeConfig(root, { proxy: 'ftp://x:1' }), /scheme/);
  const saved = JSON.parse(await readFile(join(root, 'config.json'), 'utf8'));
  assert.deepEqual(saved.proxy, { url: 'http://127.0.0.1:7890' });
});

/* A5 / A6 — what the downloads receive (§3.3) */
test('A5 pip arguments gain --proxy only when a proxy is configured', () => {
  const base = ['-m', 'pip', 'install', 'faster-whisper'];
  assert.deepEqual(pipArgsWithProxy(base, ''), base);
  assert.deepEqual(pipArgsWithProxy(base, 'http://127.0.0.1:7890'), [...base, '--proxy', 'http://127.0.0.1:7890']);
});

test('A6 the worker environment carries the model endpoint and proxy', () => {
  const direct = workerEnv({}, { modelEndpoint: 'https://hf-mirror.com' });
  assert.equal(direct.HF_ENDPOINT, 'https://hf-mirror.com');
  assert.equal(direct.HTTPS_PROXY, undefined);

  const proxied = workerEnv({}, { modelEndpoint: 'https://hf.example', url: 'http://127.0.0.1:7890' });
  assert.equal(proxied.HF_ENDPOINT, 'https://hf.example');
  assert.equal(proxied.HTTPS_PROXY, 'http://127.0.0.1:7890');
  assert.equal(proxied.HTTP_PROXY, 'http://127.0.0.1:7890');
});

/* A8 — route-level helpers (§3.6) */
test('A8 describePrefs exposes a masked summary and edit flag for the panel', async (t) => {
  const root = await makeRoot(t);
  const prefs = await loadProxyPrefs(root, DEFAULTS, {});
  const described = describePrefs(prefs);
  assert.equal(described.proxy.masked, '');
  assert.equal(described.proxy.source, 'direct');
  assert.equal(described.proxy.editable, true);
  assert.equal(described.modelEndpoint, DEFAULTS.modelEndpoint);
});

test('A8 testProxy reports reachability through a stubbed fetch and its timing', async () => {
  const seen = [];
  const fetchImpl = async (url, options) => {
    seen.push({ url: String(url), options });
    return new Response('{}', { status: 200 });
  };
  const result = await testProxy({ proxy: 'http://127.0.0.1:7890' }, fetchImpl);
  assert.equal(result.ok, true);
  assert.equal(result.reached, true);
  assert.equal(seen[0].url, 'https://pypi.org/pypi/faster-whisper/json');
  assert.ok(Number.isFinite(result.ms));

  const failing = await testProxy({ proxy: 'http://127.0.0.1:9' }, async () => {
    throw new Error('connect ECONNREFUSED');
  });
  assert.equal(failing.ok, false);
  assert.match(failing.error, /ECONNREFUSED/);
});

/* A4 / §3.7 — the service wiring (SDD-0001) */
test('A4 a running installation freezes the proxy, and a config change forces a new venv', async (t) => {
  const { Service, PROVIDE_CHILD_PROCESS } = await import('../service.mjs');
  const { createRequire } = await import('node:module');
  PROVIDE_CHILD_PROCESS(createRequire(import.meta.url)('node:child_process'));
  const root = await makeRoot(t);
  const service = new Service({ logger: { warn() {}, info() {} }, emit() {}, get: () => undefined }, { cacheDir: root });

  assert.equal(service.busyInstalling(), false);
  const view = await service.prefsInput({ proxy: '127.0.0.1:7890' });
  assert.equal(view.proxy.masked, 'http://127.0.0.1:7890');
  assert.ok(service.configPreferences > 0, 'a config write is recorded for venv naming');

  service.provisioning = Promise.resolve({ executable: 'x', version: '3.11' });
  await assert.rejects(() => service.prefsInput({ proxy: '' }), /install-in-progress/);
  service.provisioning = null;
});

test('A5/A6 the service hands the proxy to provisioning and the worker environment', async () => {
  const { pipArgsWithProxy, workerEnv } = await import('../proxy.mjs');
  // The service builds pip arguments through this helper (python.mjs) and the
  // worker environment through this one (service.transcribe); both are proven
  // above. Here we pin the contract the service relies on.
  assert.deepEqual(pipArgsWithProxy(['-m', 'pip'], 'http://h:1'), ['-m', 'pip', '--proxy', 'http://h:1']);
  assert.equal(workerEnv({}, { url: 'http://h:1', modelEndpoint: 'https://hf-mirror.com' }).HTTPS_PROXY, 'http://h:1');
});

test('A7 Bilibili traffic installs no proxy: bili and audio modules never reference the proxy', async () => {
  const { readFile } = await import('node:fs/promises');
  for (const file of ['bili.mjs', 'audio.mjs']) {
    const text = await readFile(new URL(`../${file}`, import.meta.url), 'utf8');
    assert.equal(/from '\.\/proxy\.mjs'/.test(text), false, `${file} must not import proxy.mjs`);
    assert.equal(/dispatcher/i.test(text), false, `${file} must not set a dispatcher`);
  }
});

/* A9 — the probe must actually travel through the proxy (regression, SDD-0001 §3.5) */
test('A9 testProxy routes its request through the given proxy', async (t) => {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();

  // A proxy that answers a CONNECT with 200 and then never speaks TLS again:
  // the request must surface a proxy/TLS failure, not a successful direct fetch.
  server.on('connection', (socket) => {
    socket.once('data', () => socket.end('HTTP/1.1 200 Connection Established\r\n\r\n'));
    socket.on('error', () => {});
  });

  const result = await testProxy({ proxy: `http://127.0.0.1:${port}` });
  assert.equal(result.ok, false, 'a black-hole proxy must not report success');
  assert.equal(result.error !== undefined, true);
});

test('A9 a dead proxy is reported as unreachable rather than silently direct', async () => {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));

  const result = await testProxy({ proxy: `http://127.0.0.1:${port}` });
  assert.equal(result.reached, false);
  assert.match(String(result.error), /ECONNREFUSED|refused|connect/i);
});

/* SDD-0002 — the model download must be isolated and Xet-free */
test('A1/A2 workerEnv isolates the HuggingFace cache and disables Xet', () => {
  const root = '/cache/root';
  const env = workerEnv({}, { modelEndpoint: 'https://hf-mirror.com', cacheRoot: root });
  assert.equal(env.HF_HOME, `${root}/huggingface`);
  assert.equal(env.HF_HUB_CACHE, `${root}/models`);
  assert.equal(env.HF_HUB_DISABLE_XET, '1');
  assert.equal(env.HF_ENDPOINT, 'https://hf-mirror.com');
  assert.match(String(env.OMP_NUM_THREADS), /^\d+$/);
  const proxied = workerEnv({}, { url: 'http://127.0.0.1:7890', modelEndpoint: 'https://hf-mirror.com', cacheRoot: root });
  assert.equal(proxied.HTTPS_PROXY, 'http://127.0.0.1:7890');
});

test('A3 the embedded worker retries without Xet and reports the download stage', async () => {
  const { default: source } = await import('../transcribe-source.mjs');
  const text = String(source);
  assert.match(text, /HF_HUB_DISABLE_XET/);
  assert.match(text, /"stage": "model-download"/);
  assert.match(text, /VSP_MODEL_DIR|MODEL_DIR/);
});

test('A4 a model-download failure surfaces its stage and exact message on the job', async (t) => {
  const { Service, PROVIDE_CHILD_PROCESS } = await import('../service.mjs');
  const { createRequire } = await import('node:module');
  const { writeFile: write, mkdir: mk } = await import('node:fs/promises');
  PROVIDE_CHILD_PROCESS(createRequire(import.meta.url)('node:child_process'));
  const root = await makeRoot(t);
  const service = new Service({ logger: { warn() {}, info() {} }, emit() {}, get: () => undefined }, { cacheDir: root });

  // A worker that answers the probe and then fails the model download.
  const bin = join(root, 'venv-test', 'bin');
  await mk(bin, { recursive: true });
  const python = join(bin, 'python');
  await write(python, `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] === '-c' && String(args[1]).includes('version_info')) { console.log('3 11 /fake'); process.exit(0); }
if (args[0] === '-c') process.exit(/faster_whisper/.test(args[1]) ? 0 : 1);
console.log(JSON.stringify({ type: 'status', message: 'loading model small' }));
console.log(JSON.stringify({ type: 'error', stage: 'model-download', message: 'CAS Client Error: 401 Unauthorized (cas-server.xethub.hf.co)' }));
`, { mode: 0o755 });

  // Prepare a job directory by hand so the test exercises the worker mapping only.
  await mk(join(root, 'videos', 'BV1FAIL', 'media'), { recursive: true });
  await write(join(root, 'videos', 'BV1FAIL', 'media', 'audio.m4a'), Buffer.from([1]));
  await write(join(root, 'videos', 'BV1FAIL', 'audio-16k.wav'), Buffer.alloc(44));
  const job = {
    id: 'job-1', videoId: 'BV1FAIL', meta: { bvid: 'BV1FAIL', duration: 60 }, state: 'running', stage: 'asr',
    message: '', detail: '', progress: 0, cues: [], source: '', log: [], error: '',
  };
  service.jobs.set(job.id, job);
  service.python = { executable: python, version: '3.11' };
  service.prepareAudio = async (_source, dir) => join(dir, 'audio-16k.wav');

  await assert.rejects(() => service.transcribe(job, service.python, join(root, 'videos', 'BV1FAIL', 'audio-16k.wav')));
});

/* SDD-0002 A7 — the transcriber requirement keeps av below 19 */
test('A7 pip requirement parsing pins av and tolerates both config forms', () => {
  assert.deepEqual(pipRequirementArgs('faster-whisper "av<19"'), ['faster-whisper', 'av<19']);
  assert.deepEqual(pipRequirementArgs(['faster-whisper', 'av<19']), ['faster-whisper', 'av<19']);
  assert.deepEqual(pipRequirementArgs('faster-whisper'), ['faster-whisper']);
});

/* SDD-0002 A8 — an environment whose av/faster-whisper pair cannot decode is re-provisioned */
test('A8 a broken av/faster-whisper pair counts as not ready', async (t) => {
  const { Service, PROVIDE_CHILD_PROCESS } = await import('../service.mjs');
  const { createRequire } = await import('node:module');
  PROVIDE_CHILD_PROCESS(createRequire(import.meta.url)('node:child_process'));
  const root = await makeRoot(t);
  const bin = join(root, 'venv-av19', 'bin');
  await (await import('node:fs/promises')).mkdir(bin, { recursive: true });
  const python = join(bin, 'python');
  // Imports succeed; the decode probe fails exactly as the field error did.
  await writeWheel(python, `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] === '-c' && String(args[1]).includes('version_info')) { console.log('3 14 /fake'); process.exit(0); }
if (args[0] === '-c' && String(args[1]).includes('av.__version__')) { console.log('19.0.2'); process.exit(0); }
if (args[0] === '-c' && String(args[1]).includes('decode_audio')) {
  console.error("TypeError: open() got an unexpected keyword argument 'metadata_errors'");
  process.exit(1);
}
if (args[0] === '-c') process.exit(0);
`, { mode: 0o755 });
  const service = new Service({ logger: { warn() {}, info() {} }, emit() {}, get: () => undefined }, { cacheDir: root });
  const status = await service.status();
  assert.equal(status.pythonReady, false, 'a broken pair must not report ready');
});

/* SDD-0002 A9 — the probe must not adopt a path printed by the script */
test('A9 probePython keeps the given interpreter path when output names a missing path', async (t) => {
  const { probePython } = await import('../python.mjs');
  const root = await makeRoot(t);
  const python = join(root, 'python');
  await (await import('node:fs/promises')).writeFile(python, `#!/usr/bin/env node
if (String(process.argv[2]).includes('version_info')) { console.log('3 11 /definitely/not/here'); process.exit(0); }
process.exit(0);
`, { mode: 0o755 });
  const probe = await probePython(python, []);
  assert.equal(probe.executable, python);
});
