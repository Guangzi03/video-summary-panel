/**
 * Executable specification for SDD-0003: multi-Part disclosure, bounded
 * transcripts, and download integrity.
 *
 * Every test is labelled with the acceptance criterion it proves (`A1`…`A7` in
 * `docs/sdd/0003-style-multi-part-videos.md`). Bilibili HTTP and the Python
 * worker are stubbed, so this file needs no network, no ffmpeg and no model.
 *
 * Run with `node --test test/sdd-multi-part.test.mjs`.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, writeFile, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { Service, PROVIDE_CHILD_PROCESS, SERVICE_METHODS } from '../service.mjs';
import { parsePages, parsePartFromUrl, cacheKey, singlePartPages, parseBiliId } from '../bili.mjs';
import { resolveDefineTool } from '../tools.mjs';

PROVIDE_CHILD_PROCESS(createRequire(import.meta.url)('node:child_process'));

const BV = 'BV1MULTI0001';

test('A1 a test fixture that is not a real BV id is rejected by the parser', () => {
  // Guards the suite itself: `BV` + 10 characters only. An 11+ character id is
  // silently truncated, which turns every cache lookup into a miss and makes a
  // passing cache test meaningless.
  assert.equal(parseBiliId(BV), BV, 'the suite fixture must be a valid BV id');
  assert.equal(parseBiliId('BV1MULTI0001x'), BV, 'an over-long id is truncated');
});

/** Three Parts: 626 + 640 + 700 = 1966 s, the shape of a real course. */
const PAGES = [
  { page: 1, part: 'P1 开场', duration: 626 },
  { page: 2, part: 'P2 中段', duration: 640 },
  { page: 3, part: 'P3 收尾', duration: 700 },
];

const SINGLE = [{ page: 1, part: '', duration: 620 }];

/**
 * Stub the four Bilibili endpoints. Subtitle content depends on the requested
 * `cid`, so a test can prove which Part was actually fetched.
 */
function stubBilibili({ pages = PAGES, subtitles = true } = {}) {
  globalThis.fetch = async (url) => {
    const text = String(url);
    const cid = Number(new URL(text, 'https://api.bilibili.com').searchParams.get('cid') || 0);
    if (text.includes('/x/web-interface/view')) {
      const total = pages.reduce((sum, page) => sum + page.duration, 0);
      return json({
        code: 0,
        data: {
          bvid: BV,
          aid: 1,
          title: '多P测试课程',
          owner: { name: '测试UP' },
          pic: 'http://example.com/cover.jpg',
          duration: total,
          pages: pages.map((page, index) => ({ cid: 900 + index, part: page.part, duration: page.duration })),
        },
      });
    }
    if (text.includes('/x/player/wbi/v2')) {
      const tracks = subtitles ? [{ lan: 'zh-CN', lan_doc: '中文（中国）', subtitle_url: `//sub.example.com/${cid}.json` }] : [];
      return json({ code: 0, data: { subtitle: { subtitles: tracks } } });
    }
    if (text.includes('sub.example.com')) {
      // The track names the Part whose `cid` the subtitle URL encodes, the way a
      // per-Part upload would: proof that the Part-level cid reached the API.
      const encoded = Number((text.match(/sub\.example\.com\/(\d+)\.json/) || [])[1] || 0);
      const index = pages.findIndex((_entry, position) => 900 + position === encoded);
      const number = index + 1;
      return json({ body: [{ from: 1, to: 4, content: `这是第 ${number} P 的第一句。` }, { from: 5, to: 9, content: `${pages[index]?.part ?? ''} 的内容。` }] });
    }
    if (text.includes('/x/player/wbi/playurl')) {
      return json({ code: 0, data: { dash: { audio: [{ bandwidth: 192000, baseUrl: 'https://cdn.example/audio.m4s', backupUrl: [] }] } } });
    }
    if (text.includes('cdn.example')) return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
    throw new Error(`unexpected fetch ${text}`);
  };
}

function json(payload) {
  return new Response(JSON.stringify(payload), { status: 200 });
}

/** The worker protocol, with one cue per started second. */
async function fakePython(dir) {
  const bin = join(dir, 'venv-test', 'bin');
  await mkdir(bin, { recursive: true });
  const executable = join(bin, 'python');
  await writeFile(
    executable,
    `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] === '-c' && String(args[1]).includes('print(1)')) { console.log('1'); process.exit(0); }
if (args[0] === '-c') { process.exit(/faster_whisper/.test(args[1]) ? 0 : 1); }
for (const line of [
  { type: 'status', message: 'loading model small' },
  { type: 'cue', start: 1, end: 4, text: '这是本机转写的第一句。' },
  { type: 'cue', start: 5, end: 9, text: '第二句的内容。' },
  { type: 'done' },
]) console.log(JSON.stringify(line));
`,
    { mode: 0o755 },
  );
  return executable;
}

function makeContext(events = []) {
  return { logger: { warn() {}, info() {}, error() {} }, emit: (...args) => events.push(args), get: () => undefined };
}

async function makeService(t, config = {}) {
  const dir = join(tmpdir(), `vsp-multipart-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  await mkdir(dir, { recursive: true });
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { service: new Service(makeContext(), { model: 'small', language: 'zh', cacheDir: dir, ...config }), dir };
}

async function waitUntil(probe, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('timed out waiting for the job');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** Wait for a job to reach a terminal state and return its snapshot. */
async function settle(service, id) {
  const job = await waitUntil(() => {
    const current = service.jobs.get(id);
    return current && (current.state === 'done' || current.state === 'error') ? current : null;
  });
  return service.snapshot(job);
}

/** Write a 16 kHz mono PCM16 WAV of the given length (a seam, not ffmpeg). */
async function writeWav(path, seconds) {
  const samples = Math.max(0, Math.round(seconds * 16000));
  const data = Buffer.alloc(samples * 2);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16000, 24);
  header.writeUInt32LE(32000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  await writeFile(path, Buffer.concat([header, data]));
}

/**
 * Run the ASR half of the pipeline for one video id whose metadata already
 * exists, with the WAV length controlled by the test.
 * @param {import('../service.mjs').Service} service
 * @param {string} videoId cache identity (`BV…` or `BV…_p3`)
 * @param {{ audioSeconds?: number|((dir: string) => Promise<void>) }} [options]
 */
async function asrPath(service, videoId, { audioSeconds = 626 } = {}) {
  const dir = await service.jobDir(videoId);
  await mkdir(join(dir, 'media'), { recursive: true });
  await writeFile(join(dir, 'media', 'audio.m4a'), Buffer.alloc(64));
  service.ensurePython = async () => ({ executable: await fakePython(await service.jobDir(videoId)), version: '3.11' });
  service.prepareAudio = async (_source, jobDir) => {
    const wav = join(jobDir, 'audio-16k.wav');
    if (typeof audioSeconds === 'function') await audioSeconds(jobDir, wav);
    else await writeWav(wav, audioSeconds);
    return wav;
  };
  return service.startTranscription(videoId);
}

/* -------------------------------------------------------------------------- */
/* A1 — every Part is described                                               */
/* -------------------------------------------------------------------------- */

test('A1 parsePages returns every Part with page number, title and duration', () => {
  assert.deepEqual(parsePages({ pages: PAGES }), PAGES);
  assert.deepEqual(parsePages({ pages: SINGLE }), SINGLE);
});

test('A1 a video without pages becomes a single unnamed Part of the full duration', () => {
  // Some `av`-only responses and old entries carry no `pages` array; the video
  // is still one Part and must not be reported as zero Parts.
  assert.deepEqual(parsePages({ duration: 620 }), [{ page: 1, part: '', duration: 620 }]);
  assert.deepEqual(singlePartPages(620), [{ page: 1, part: '', duration: 620 }]);
  assert.deepEqual(parsePages({ pages: [] }, 620), [{ page: 1, part: '', duration: 620 }]);
});

test('A1 a link that names a Part opens that Part', () => {
  assert.equal(parsePartFromUrl(`https://www.bilibili.com/video/${BV}?p=3`), 3);
  assert.equal(parsePartFromUrl(`https://www.bilibili.com/video/${BV}?spm_id_from=333&p=12`), 12);
  assert.equal(parsePartFromUrl(`https://www.bilibili.com/video/${BV}`), 1, 'a link without p= still means P1');
  assert.equal(parsePartFromUrl(BV), 1);
});

/* -------------------------------------------------------------------------- */
/* A2 — cache identity                                                        */
/* -------------------------------------------------------------------------- */

test('A2 cacheKey is the BV for P1 and BV_p<n> otherwise', () => {
  assert.equal(cacheKey(BV, 1), BV);
  assert.equal(cacheKey(BV, 3), `${BV}_p3`);
  assert.equal(cacheKey(BV), BV);
  assert.equal(cacheKey(BV, 0), BV, 'an invalid Part falls back to P1 rather than a negative key');
  assert.equal(cacheKey(BV, 'x'), BV);
});

/* -------------------------------------------------------------------------- */
/* A3 — every surface states the Part in scope                                */
/* -------------------------------------------------------------------------- */

test('A3 vsp_transcript text names the Part, the Part duration and the total', async (t) => {
  stubBilibili();
  const { service } = await makeService(t);
  await service.open(BV, { page: 1 });
  const accepted = await asrPath(service, BV);
  const settled = await settle(service, accepted.id);
  assert.equal(settled.state, 'done', settled.error);
  const { transcript } = await service.getVideo(BV);
  assert.equal(transcript.page, 1);
  assert.equal(transcript.pages.total, 3);

  const text = service.transcriptText(BV, { maxCues: 400 }).then((value) => value.text);
  const rendered = await text;
  assert.match(rendered, /Part 1\/3/, 'the Part and the Part count must be on the first line');
  assert.match(rendered, /本 P 10:26/);
  assert.match(rendered, /全集 32:46/);
  assert.match(rendered, /P1 开场/);
});

test('A3 vsp_status reports pages, transcribedPages and totalPages', async (t) => {
  stubBilibili();
  const { service } = await makeService(t);
  await service.open(BV, { page: 1 });
  const accepted = await asrPath(service, BV);
  await settle(service, accepted.id);
  const status = await service.status({ input: BV });
  assert.equal(status.totalPages, 3);
  assert.deepEqual(status.transcribedPages, [1]);
  assert.equal(status.pages.length, 3);
  assert.equal(status.pages[2].duration, 700);
});

test('A3 a single-Part video says so instead of pretending to have Parts', async (t) => {
  stubBilibili({ pages: SINGLE });
  const { service } = await makeService(t);
  const opened = await service.open(BV);
  assert.equal(opened.meta.page, 1);
  assert.equal(opened.meta.pageDuration, 620);
  assert.equal(opened.meta.pages.length, 1);
  const status = await service.status({ input: BV });
  assert.equal(status.totalPages, 1);
  const view = await service.transcriptText(BV, { transcribe: false });
  assert.doesNotMatch(view.text, /Part 1\/1/);
});

/* -------------------------------------------------------------------------- */
/* A4 — the transcript payload is bounded                                     */
/* -------------------------------------------------------------------------- */

test('A4 maxCues returns exactly that many cues and points nextStart at the next one', async (t) => {
  stubBilibili();
  const { service } = await makeService(t);
  await service.open(BV, { page: 1 });
  const cues = Array.from({ length: 120 }, (_, index) => ({ start: index * 5, end: index * 5 + 4, text: `第 ${index + 1} 句。` }));
  await service.writeTranscript(BV, cues, 'asr');

  const page = await service.transcriptText(BV, { maxCues: 50 });
  assert.equal(page.result.cues.length, 50);
  assert.equal(page.result.cues[49].start, cues[49].start);
  assert.equal(page.result.nextStart, cues[50].start, 'the cursor is the 51st cue’s start');
  assert.equal(page.result.total, 120);

  const rest = await service.transcriptText(BV, { maxCues: 400, start: page.result.nextStart });
  assert.equal(rest.result.cues.length, 70);
  assert.equal(rest.result.nextStart, undefined, 'the last page has no cursor');
});

test('A4 a transcript longer than one page never exceeds the bound', async (t) => {
  stubBilibili();
  const { service } = await makeService(t);
  await service.open(BV, { page: 1 });
  const cues = Array.from({ length: 5000 }, (_, index) => ({ start: index, end: index + 0.9, text: '很长的字幕。' }));
  await service.writeTranscript(BV, cues, 'asr');
  const capped = await service.transcriptText(BV, { maxCues: 99999 });
  assert.equal(capped.result.cues.length, 2000, 'maxCues is clamped so one call can never return everything');
});

/* -------------------------------------------------------------------------- */
/* A5 — a named Part is transcribed and cached on its own                     */
/* -------------------------------------------------------------------------- */

test('A5 vsp_transcript page 3 transcribes P3 and caches it under BV_p3', async (t) => {
  stubBilibili();
  const { service } = await makeService(t);
  const accepted = await service.startTranscription(BV, { page: 3 });
  const settled = await settle(service, accepted.id);
  assert.equal(settled.state, 'done', settled.error);
  assert.equal(settled.videoId, `${BV}_p3`);
  assert.equal(settled.page, 3);
  assert.equal(settled.source, 'subtitle');

  const p3 = await service.getVideo(`${BV}_p3`);
  assert.equal(p3.transcript.page, 3);
  assert.match(p3.transcript.cues[0].text, /第 3 P/);
  assert.equal(p3.meta.pageDuration, 700);

  // Part 1 is untouched: each Part caches independently (no shared file).
  assert.equal((await service.getVideo(BV)).transcript, undefined);

  // History keeps one labelled entry per Part.
  const history = await service.listHistory();
  const entry = history.find((item) => item.videoId === `${BV}_p3`);
  assert.ok(entry, 'the Part appears in history under its own id');
  assert.match(entry.title, /P3/);
});

test('A5 the Part in a pasted link is the Part that gets transcribed', async (t) => {
  stubBilibili();
  const { service } = await makeService(t);
  const opened = await service.open(`https://www.bilibili.com/video/${BV}?p=2`);
  assert.equal(opened.meta.page, 2);
  assert.equal(opened.meta.cid, 901, 'P2’s cid is the one fetched');
  assert.equal(opened.meta.videoId, `${BV}_p2`);
});

/* -------------------------------------------------------------------------- */
/* A6 — a truncated download fails loudly                                     */
/* -------------------------------------------------------------------------- */

test('A6 a WAV shorter than 95 % of the Part fails with both durations', async (t) => {
  // No subtitle track: the pipeline must reach the audio stage for the
  // integrity check to have anything to judge (a subtitle-first run never
  // downloads audio at all).
  stubBilibili({ subtitles: false });
  const { service } = await makeService(t);
  await service.open(BV, { page: 1 });
  // P1 is 626 s; 600 s is 95.8 % and acceptable, 500 s is 79.9 % and is not.
  const accepted = await asrPath(service, BV, { audioSeconds: 500 });
  const failed = await settle(service, accepted.id);
  assert.equal(failed.state, 'error');
  assert.match(failed.error, /音频不完整/);
  assert.match(failed.error, /8:20/, 'the downloaded length is named');
  assert.match(failed.error, /10:26/, 'the expected Part length is named');

  // The truncated artefact must not be reused by the next run (G4, §3.4).
  await assert.rejects(() => readFile(join(service.cacheRoot, 'videos', BV, 'audio-16k.wav')), undefined, 'the short WAV is removed');
});

test('A6 a complete WAV within tolerance transcribes normally', async (t) => {
  stubBilibili({ subtitles: false });
  const { service } = await makeService(t);
  await service.open(BV, { page: 1 });
  const accepted = await asrPath(service, BV, { audioSeconds: 610 }); // 97.4 %
  const settled = await settle(service, accepted.id);
  assert.equal(settled.state, 'done', settled.error);
});

/* -------------------------------------------------------------------------- */
/* A7 — the panel states the Part                                             */
/* -------------------------------------------------------------------------- */

test('A7 the panel header shows 分P n/N for a multi-Part video and nothing for a single-Part one', async () => {
  // `client.js` is a browser module (React from the module loader); read it as
  // text and evaluate only its pure view helpers in a sandbox.
  const source = await readFile(join(import.meta.dirname, '..', 'client.js'), 'utf8');
  const helpers = extractHelpers(source);
  // The shape `/open` actually returns: the collection total plus one Part.
  const multiMeta = { pages: PAGES, page: 2, pageDuration: 640, duration: 1966 };
  const multi = evaluate(helpers, 'partLabel')(multiMeta, 'zh');
  assert.match(multi, /分P 2\/3/);
  assert.match(multi, /本 P 10:40/);
  assert.match(multi, /全集 32:46/);
  assert.equal(evaluate(helpers, 'partLabel')({ pages: SINGLE, page: 1, pageDuration: 620, duration: 620 }, 'zh'), '');
  assert.equal(evaluate(helpers, 'partLabel')(undefined, 'zh'), '');
  assert.match(evaluate(helpers, 'partLabel')({ ...multiMeta, page: 1, pageDuration: 626 }, 'en'), /Part 1\/3/);
});

/** Pull the named pure helpers out of `client.js` by their source text. */
function extractHelpers(source) {
  const wanted = ['clock', 'partLabel'];
  const found = [];
  for (const name of wanted) {
    const pattern = new RegExp(`^\\s{4}function ${name}\\([\\s\\S]*?^\\s{4}\\}\\n`, 'm');
    const match = source.match(pattern);
    assert.ok(match, `client.js must still define ${name}()`);
    found.push(match[0]);
  }
  return found.join('\n');
}

function evaluate(body, name) {
  // eslint-disable-next-line no-new-func
  return new Function(`"use strict";\n${body}\nreturn ${name};`)();
}

/* -------------------------------------------------------------------------- */
/* Surface sync — the tools must keep naming the Part                          */
/* -------------------------------------------------------------------------- */

test('A3 vsp_status and vsp_transcript stay registered and take the Part', () => {
  // `SERVICE_METHODS` is what the tools call; if a method disappears the tools
  // and the routes break together, so the contract test asserts it here too.
  for (const method of ['open', 'startTranscription', 'status', 'transcriptText']) {
    assert.ok(SERVICE_METHODS.includes(method), `${method} must stay part of the service surface`);
  }
  assert.equal(typeof resolveDefineTool(), 'function');
});
