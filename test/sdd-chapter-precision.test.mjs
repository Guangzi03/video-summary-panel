/**
 * Executable specification for SDD-0006: chapter times keep the transcript's
 * precision.
 *
 * The defect shows up as a chapter start that no longer equals any cue start
 * after saving. Bilibili HTTP is stubbed; the component under test is the
 * summary store and the tool body that feeds it.
 *
 * Run with `node --test test/sdd-chapter-precision.test.mjs`.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { Service, PROVIDE_CHILD_PROCESS } from '../service.mjs';
import { registerTools } from '../tools.mjs';

PROVIDE_CHILD_PROCESS(createRequire(import.meta.url)('node:child_process'));

const BV = 'BV1CHAP00001';

/** Cue starts taken from the real P8 transcript: every one has a fraction. */
const CUE_STARTS = [0.34, 7.22, 14.98, 24.22, 33.66, 41.9, 50.54, 54.66, 60.86, 68.54, 106.98, 177.7, 186.12, 196.72, 242.43];

function stubBilibili() {
  const pages = [{ page: 1, part: 'P1', duration: 300 }];
  globalThis.fetch = async (url) => {
    const text = String(url);
    const json = (payload) => new Response(JSON.stringify(payload), { status: 200 });
    if (text.includes('/x/web-interface/view')) {
      return json({
        code: 0,
        data: { bvid: BV, aid: 1, title: '章节精度测试', owner: { name: 'T' }, pic: '', duration: 300, pages: [{ cid: 900, part: 'P1', duration: 300 }] },
      });
    }
    if (text.includes('/x/player/wbi/v2')) return json({ code: 0, data: { subtitle: { subtitles: [] } } });
    throw new Error(`unexpected fetch ${text}`);
  };
  return pages;
}

async function makeService(t) {
  const dir = join(tmpdir(), `vsp-chap-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  await mkdir(dir, { recursive: true });
  t.after(() => rm(dir, { recursive: true, force: true }));
  return new Service({ logger: { warn() {}, info() {}, error() {} }, emit() {}, get: () => undefined }, { model: 'small', cacheDir: dir });
}

/** Register the tools against a stub registry and return them by name. */
function registeredTools(service) {
  const registered = [];
  const ctx = {
    get: () => ({ register: (definition) => registered.push(definition) }),
    effect: (factory) => {
      for (const step of factory()) void step;
    },
  };
  registerTools(ctx, service);
  return registered;
}

/* -------------------------------------------------------------------------- */
/* A1 — a cue-precision start is stored unchanged                             */
/* -------------------------------------------------------------------------- */

test('A1 saveSummary stores a cue-precision start unchanged', async (t) => {
  stubBilibili();
  const service = await makeService(t);
  await service.open(BV);
  const saved = await service.saveSummary(BV, {
    overview: 'o',
    points: [],
    chapters: [{ start: 186.12, title: '最后一章', summary: 's' }],
  });
  assert.equal(saved.chapters[0].start, 186.12, '186.12 must not become 186');
});

/* -------------------------------------------------------------------------- */
/* A2 — a stored chapter start still equals a real cue start                  */
/* -------------------------------------------------------------------------- */

test('A2 every stored chapter start equals a cue start of the transcript', async (t) => {
  stubBilibili();
  const service = await makeService(t);
  await service.open(BV);
  const cues = CUE_STARTS.map((start, index) => ({ start, end: start + 5, text: `第 ${index + 1} 句。` }));
  await service.writeTranscript(BV, cues, 'asr', { page: 1, pages: [{ page: 1, part: 'P1', duration: 300 }] });

  const saved = await service.saveSummary(BV, {
    overview: 'o',
    points: [],
    chapters: CUE_STARTS.map((start, index) => ({ start, title: `章 ${index + 1}` })),
  });
  const cueStarts = new Set(cues.map((cue) => cue.start));
  const missing = saved.chapters.filter((chapter) => !cueStarts.has(chapter.start)).map((chapter) => chapter.start);
  assert.deepEqual(missing, [], `these chapter starts drifted off their cue: ${missing.join(', ')}`);
});

/* -------------------------------------------------------------------------- */
/* A3 — noise is removed, negatives are clamped                              */
/* -------------------------------------------------------------------------- */

test('A3 floating-point noise is removed and negative input is clamped', async (t) => {
  stubBilibili();
  const service = await makeService(t);
  await service.open(BV);
  const saved = await service.saveSummary(BV, {
    overview: 'o',
    points: [],
    chapters: [
      { start: 0.1 + 0.2, title: 'noise' },
      { start: -5, title: 'negative' },
      { start: 0.34000000000000002, title: 'cue noise' },
    ],
  });
  const byTitle = Object.fromEntries(saved.chapters.map((chapter) => [chapter.title, chapter.start]));
  assert.equal(byTitle.noise, 0.3, '0.30000000000000004 becomes 0.3');
  assert.equal(byTitle.negative, 0, 'a negative start is clamped to 0');
  assert.equal(byTitle['cue noise'], 0.34);
});

/* -------------------------------------------------------------------------- */
/* A4 — sorting is unchanged                                                 */
/* -------------------------------------------------------------------------- */

test('A4 chapters stay sorted by start after normalisation', async (t) => {
  stubBilibili();
  const service = await makeService(t);
  await service.open(BV);
  const saved = await service.saveSummary(BV, {
    overview: 'o',
    points: [],
    chapters: [
      { start: 186.12, title: 'c' },
      { start: 0.34, title: 'a' },
      { start: 33.66, title: 'b' },
    ],
  });
  assert.deepEqual(saved.chapters.map((chapter) => chapter.title), ['a', 'b', 'c']);
  assert.deepEqual(saved.chapters.map((chapter) => chapter.start), [0.34, 33.66, 186.12]);
});

/* -------------------------------------------------------------------------- */
/* A5 — the tool does not round before the service sees the value            */
/* -------------------------------------------------------------------------- */

test('A5 the vsp_save_summary tool passes the agent’s times through unrounded', async (t) => {
  stubBilibili();
  const service = await makeService(t);
  await service.open(BV);

  // The service is the authority (ADR-0005); observe what the tool hands it.
  const seen = [];
  const original = service.saveSummary.bind(service);
  service.saveSummary = async (videoId, summary) => {
    seen.push(...summary.chapters.map((chapter) => chapter.start));
    return original(videoId, summary);
  };

  const tool = registeredTools(service).find((definition) => definition.name === 'vsp_save_summary');
  assert.ok(tool, 'vsp_save_summary must be registered');
  await tool.execute({ input: BV, overview: 'o', points: [], chapters: [{ start: 186.12, title: '最后一章' }] });
  assert.deepEqual(seen, [186.12], 'the tool must not round 186.12 to 186 before the service sees it');
});

/* -------------------------------------------------------------------------- */
/* A6 — the export deep link keeps the fraction                              */
/* -------------------------------------------------------------------------- */

test('A6 exportMarkdown emits a ?t= link carrying the fractional start', async (t) => {
  stubBilibili();
  const service = await makeService(t);
  await service.open(BV);
  await service.saveSummary(BV, { overview: 'o', points: [], chapters: [{ start: 186.12, title: '最后一章' }] });
  const markdown = await service.exportMarkdown(BV);
  assert.match(markdown, /\?t=186\.12/, 'the deep link must point at the cue, not at whole seconds');
});
