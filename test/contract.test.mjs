/**
 * Offline contract test for the Bilibili video-summary panel.
 *
 * Stubs Bilibili HTTP and the Python worker so every code path that does not
 * need a real network or a real Whisper model is exercised: metadata caching,
 * the subtitle-first pipeline, the ASR pipeline, cue shaping, the summary and
 * note stores, and Markdown export.
 *
 * Run with `node --test test/contract.test.mjs` (no network, no ffmpeg, no Python).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { Service, PROVIDE_CHILD_PROCESS, shapeCues } from '../service.mjs';
import { resolveDefineTool } from '../tools.mjs';

PROVIDE_CHILD_PROCESS(createRequire(import.meta.url)('node:child_process'));

const BV = 'BV1TEST00001';

/** The subtitle fixture Bilibili returns for the stubbed video. */
const SUBTITLE_BODY = [
  { from: 0.5, to: 4.2, content: '大家好，这期我们聊聊视频总结。' },
  { from: 4.3, to: 9.9, content: '先看第一部分，为什么长视频需要总结。' },
  { from: 300, to: 305.5, content: '第二部分讲本机转写的取舍。' },
  { from: 600, to: 606, content: '最后总结一下今天的结论。' },
];

/** Replace `fetch` with the four endpoints this plugin uses. */
function stubBilibili({ subtitles = true } = {}) {
  globalThis.fetch = async (url) => {
    const text = String(url);
    if (text.includes('/x/web-interface/view')) {
      return json({
        code: 0,
        data: {
          bvid: BV,
          aid: 1,
          title: '测试视频',
          owner: { name: '测试UP' },
          pic: 'http://example.com/cover.jpg',
          duration: 620,
          pages: [{ cid: 42 }],
        },
      });
    }
    if (text.includes('/x/player/wbi/v2')) {
      const tracks = subtitles ? [{ lan: 'zh-CN', lan_doc: '中文（中国）', subtitle_url: '//sub.example.com/test.json' }] : [];
      return json({ code: 0, data: { subtitle: { subtitles: tracks } } });
    }
    if (text.includes('sub.example.com')) return json({ body: SUBTITLE_BODY });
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

/** A stand-in for the provisioned Python: answers the probe and speaks the worker protocol. */
async function fakePython(dir) {
  const bin = join(dir, 'venv-test', 'bin');
  await mkdir(bin, { recursive: true });
  const executable = join(bin, 'python');
  await writeFile(
    executable,
    `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] === '-c' && String(args[1]).includes('version_info')) { console.log('3 11 /fake/python'); process.exit(0); }
if (args[0] === '-c') { process.exit(/faster_whisper/.test(args[1]) ? 0 : 1); }
for (const line of [
  { type: 'status', message: 'loading model small' },
  { type: 'cue', start: 0.5, end: 4, text: '大家好，这期我们聊聊' },
  { type: 'cue', start: 4, end: 9, text: '视频总结这件事。' },
  { type: 'progress', fraction: 0.5 },
  { type: 'cue', start: 300, end: 305, text: '第二部分讲本机转写的取舍。' },
  { type: 'done' },
]) console.log(JSON.stringify(line));
`,
    { mode: 0o755 },
  );
  return executable;
}

/** Minimal Cordis-like context: a logger and an event sink. */
function makeContext(events = []) {
  return {
    logger: { warn() {}, info() {}, error() {} },
    emit: (...args) => events.push(args),
    get: () => undefined,
  };
}

async function makeService(t) {
  const dir = join(tmpdir(), `vsp-test-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  await mkdir(dir, { recursive: true });
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { service: new Service(makeContext(), { model: 'small', language: 'zh', cacheDir: dir }), dir };
}

/** Wait until the probe returns a truthy value. */
async function waitUntil(probe, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('timed out waiting for the job');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

test('a link resolves to cached metadata and history', async (t) => {
  stubBilibili();
  const { service } = await makeService(t);
  const opened = await service.open(`https://www.bilibili.com/video/${BV}/?p=1`);
  assert.equal(opened.meta.videoId, BV);
  assert.equal(opened.meta.title, '测试视频');
  assert.equal(opened.meta.subtitles.length, 1);
  const history = await service.listHistory();
  assert.equal(history[0].videoId, BV);
});

test('transcription prefers the uploader subtitle track', async (t) => {
  stubBilibili();
  const { service } = await makeService(t);
  const accepted = await service.startTranscription(BV);
  const settled = await waitUntil(() => {
    const job = service.jobs.get(accepted.id);
    return job && (job.state === 'done' || job.state === 'error') ? service.snapshot(job) : null;
  });
  assert.equal(settled.state, 'done', settled.error);
  assert.equal(settled.source, 'subtitle');
  const { transcript } = await service.getVideo(BV);
  assert.equal(transcript.cues.length, 4);
  assert.equal(transcript.cues[3].text, '最后总结一下今天的结论。');
});

test('a second request reuses the cached transcript', async (t) => {
  stubBilibili();
  const { service } = await makeService(t);
  const accepted = await service.startTranscription(BV);
  await waitUntil(() => {
    const job = service.jobs.get(accepted.id);
    return job?.state === 'done';
  });
  const again = await service.startTranscription(BV);
  assert.equal(again.cached, true);
  assert.equal(again.source, 'subtitle');
});

test('without subtitles the worker output becomes shaped cues', async (t) => {
  stubBilibili({ subtitles: false });
  const { service, dir } = await makeService(t);
  // A worker that fails instantly would leave the pipeline before the test can
  // look at it; this stub always succeeds. The cached-WAV shortcut removes the
  // ffmpeg transfer so no real `ffmpeg` process competes for the job's pipes.
  service.ensurePython = async () => ({ executable: await fakePython(dir), version: '3.11' });
  service.prepareAudio = async (source, jobDir) => join(jobDir, 'audio-16k.wav');
  const accepted = await service.startTranscription(BV);
  const videoDir = join(dir, 'videos', BV);
  // Pretend a previous run already produced the WAV the worker reads.
  await waitUntil(async () => (await import('node:fs/promises')).stat(join(videoDir, 'media')).then(() => true, () => false));
  await writeFile(join(videoDir, 'audio-16k.wav'), Buffer.alloc(44));
  service.python = { executable: await fakePython(dir), version: '3.11' };
  // Wait for a terminal state only: seeing `stage === 'asr'` is a race, because
  // a fast stub worker can finish before the watcher is scheduled.
  await waitUntil(() => {
    const job = service.jobs.get(accepted.id);
    return job?.state === 'done' || job?.state === 'error';
  });
  const snapshot = service.snapshot(service.jobs.get(accepted.id));
  assert.equal(snapshot.state, 'done', snapshot.error);
  assert.equal(snapshot.source, 'asr');
  const { transcript } = await service.getVideo(BV);
  assert.ok(transcript.cues.length >= 2);
  // Neighbouring slices are merged into one readable line.
  assert.equal(transcript.cues[0].text, '大家好，这期我们聊聊视频总结这件事。');
});

test('summaries are normalised, sorted, and exportable as Markdown', async (t) => {
  stubBilibili();
  const { service } = await makeService(t);
  await service.open(BV);
  const saved = await service.saveSummary(BV, {
    overview: '讲了总结的必要性与本机转写的取舍。',
    points: ['长视频需要总结', '本机转写可离线'],
    chapters: [
      { start: 300.4, title: '本机转写', summary: '取舍与成本。' },
      { start: -5, title: '为什么总结', summary: '动机。' },
    ],
  });
  // SDD-0006: a chapter start keeps the transcript's precision. This assertion
  // used to read `[0, 300]`, because normalisation rounded 300.4 — which is
  // exactly the drift that moved every chapter off the cue it describes.
  assert.deepEqual(saved.chapters.map((chapter) => chapter.start), [0, 300.4]);
  const markdown = await service.exportMarkdown(BV);
  assert.match(markdown, /^---\ntitle: "测试视频"/);
  assert.match(markdown, /## 一句话总结/);
  assert.match(markdown, /\?t=300\.4/);
  // The label still floors to whole seconds for reading.
  assert.match(markdown, /### \[5:00\]\(.*\?t=300\.4\) 本机转写/);
});

test('notes attach to a cue and disappear on delete', async (t) => {
  stubBilibili();
  const { service } = await makeService(t);
  await service.open(BV);
  const note = await service.addNote(BV, { start: 4.3, end: 9.9, quote: '先看第一部分', question: '结论？', answer: '需要总结。' });
  assert.equal((await service.listNotes(BV)).length, 1);
  await service.deleteNote(BV, note.id);
  assert.equal((await service.listNotes(BV)).length, 0);
});

test('shapeCues splits long segments on sentence ends and keeps time order', () => {
  // Longer than the limit and past a sentence end: split there, and keep the
  // trailing fragment as its own line instead of gluing it back.
  const text = '把一段很长的口播先按照句子拆开。第二句也要在这里结束。剩下的部分继续说完';
  const cues = shapeCues([{ start: 0, end: 20, text }], 10);
  assert.deepEqual(
    cues.map((cue) => cue.text),
    ['把一段很长的口播先按照句子拆开。', '第二句也要在这里结束。', '剩下的部分继续说完'],
  );
  assert.equal(cues[0].start, 0);
  assert.equal(cues[cues.length - 1].end, 20);
  assert.equal(cues.reduce((sum, cue) => sum + cue.text.length, 0), text.length);
  for (const cue of cues) assert.ok(cue.end >= cue.start);
});

test('shapeCues merges adjacent fragments across separate segments', () => {
  const cues = shapeCues([
    { start: 0, end: 4, text: '大家好，这期我们聊聊' },
    { start: 4, end: 9, text: '视频总结这件事。' },
  ]);
  assert.deepEqual(cues, [{ start: 0, end: 9, text: '大家好，这期我们聊聊视频总结这件事。' }]);
});

test('a non-bilibili input is rejected with an actionable message', async (t) => {
  const { service } = await makeService(t);
  await assert.rejects(() => service.open('https://example.com/whatever'), /无法识别 B站 视频/);
});

test('defineTool resolves from the Harness installation', () => {
  assert.equal(typeof resolveDefineTool(), 'function');
});

/* Job visibility — a just-created job must survive a transcript-less open */
test('a running job stays visible through a transcript-less open of the same video', async (t) => {
  stubBilibili();
  const { service } = await makeService(t);
  const accepted = await service.startTranscription(BV);
  // Whatever the refresh does, jobByVideo must keep reporting the same job.
  const opened = await service.open(BV);
  const visible = service.jobByVideo(opened.meta.videoId);
  assert.ok(visible, 'the polled job endpoint must return the job');
  assert.ok(['queued', 'running', 'done', 'error'].includes(visible.state), `unexpected state ${visible.state}`);
  assert.equal(visible.id, accepted.id);
  await waitUntil(() => {
    const job = service.jobs.get(accepted.id);
    return job?.state === 'done' || job?.state === 'error';
  });
});

test('a first-run install is reported as provisioning even before Python is known', async (t) => {
  stubBilibili({ subtitles: true });
  const { service } = await makeService(t);
  // A worker that never answers stands in for a slow install/model download.
  service.ensurePython = () => new Promise(() => {});
  // The transient status contract: an install in flight is its own state.
  service.provisioning = new Promise(() => {});
  const status = await service.status();
  assert.equal(status.provisioning, true);
  assert.equal(status.pythonReady, false, 'a first run must not claim readiness');
  service.provisioning = null;
});
