/**
 * Executable specification for SDD-0005: tool payloads must be lossless JSON.
 *
 * The field report (BV1ZRbe6eENh?p=8) showed `vsp_transcript` failing with
 * "value is not lossless JSON" for every transcript state. The rule the Harness
 * applies is `snapshotJsonValue`: own enumerable keys must be JSON, and a key
 * holding `undefined` fails the whole value.
 *
 * Bilibili HTTP is stubbed, so this file needs no network, ffmpeg or model.
 * Run with `node --test test/sdd-lossless-tool-output.test.mjs`.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { Service, PROVIDE_CHILD_PROCESS, formatTranscriptText } from '../service.mjs';
import { jsonSafe, registerTools, loadHarnessModule } from '../tools.mjs';
import { parsePages } from '../bili.mjs';

PROVIDE_CHILD_PROCESS(createRequire(import.meta.url)('node:child_process'));

/**
 * A faithful copy of what the Harness rejects: `undefined` keys.
 * Used when the Harness package cannot be located on this machine.
 */
function hasUndefinedKey(value) {
  if (value === undefined) return true;
  if (value === null || typeof value !== 'object') return false;
  for (const key of Object.keys(value)) if (hasUndefinedKey(value[key])) return true;
  return false;
}

/**
 * The Harness's own rule, so the test cannot drift from what enforces it.
 *
 * Located through the plugin's own discovery (SDD-0009), never a fixed path: a
 * Harness installed anywhere else still yields the authoritative predicate.
 * When it cannot be found, the file falls back to the local copy above and
 * says so — an environment reason must not read as a plugin defect.
 */
function loadIsJsonValue() {
  const module = loadHarnessModule('@deepseek-ai/dsh-util-values');
  if (typeof module?.isJsonValue === 'function') return { isJsonValue: module.isJsonValue, source: 'harness' };
  return { isJsonValue: null, source: 'local' };
}
const harnessRule = loadIsJsonValue();
const isJsonValue = harnessRule.isJsonValue ?? hasUndefinedKey;

const BV = 'BV1LOSS00001';

// The field video's shape: 13 Parts, numbered 1..13. P8 is the Part the report
// used (`BV1ZRbe6eENh?p=8`, 247 s).
const PAGES = Array.from({ length: 13 }, (_, index) => ({
  page: index + 1,
  part: index === 7 ? 'P8 再次打开' : 'P' + (index + 1) + ' 第 ' + (index + 1) + ' 节',
  duration: index === 7 ? 247 : 626,
}));

function stubBilibili() {
  globalThis.fetch = async (url) => {
    const text = String(url);
    if (text.includes('/x/web-interface/view')) {
      return new Response(
        JSON.stringify({
          code: 0,
          data: {
            bvid: BV,
            aid: 1,
            title: '无损测试',
            owner: { name: 'T' },
            pic: '',
            duration: PAGES.reduce((sum, page) => sum + page.duration, 0),
            pages: PAGES.map((page, index) => ({ cid: 900 + index, part: page.part, duration: page.duration })),
          },
        }),
        { status: 200 },
      );
    }
    if (text.includes('/x/player/wbi/v2')) {
      return new Response(JSON.stringify({ code: 0, data: { subtitle: { subtitles: [] } } }), { status: 200 });
    }
    throw new Error('unexpected fetch ' + text);
  };
}

async function makeService(t) {
  const dir = join(tmpdir(), 'vsp-lossless-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2));
  await mkdir(dir, { recursive: true });
  t.after(() => rm(dir, { recursive: true, force: true }));
  const context = { logger: { warn() {}, info() {}, error() {} }, emit() {}, get: () => undefined };
  return new Service(context, { cacheDir: dir });
}

/** The value `vsp_transcript` builds from a `transcriptText` frame. */
function toolValue(view) {
  return jsonSafe({ ...view.result, text: view.text });
}

/* -------------------------------------------------------------------------- */
/* A1 — every transcript state is lossless JSON                               */
/* -------------------------------------------------------------------------- */

test('A1 a fully transcribed Part returns a lossless JSON value', async (t) => {
  stubBilibili();
  const service = await makeService(t);
  await service.open(BV, { page: 8 });
  await service.writeTranscript(SERVICE_KEY(8), [{ start: 0.34, end: 3, text: '第一句。' }], 'asr');
  const value = toolValue(await service.transcriptText(BV, { page: 8 }));
  assert.equal(hasUndefinedKey(value), false, 'no undefined-valued key may survive');
  if (isJsonValue) assert.equal(isJsonValue(value), true, 'the Harness would accept this');
});

test('A1 a transcript cut by maxCues returns a lossless JSON value', async (t) => {
  stubBilibili();
  const service = await makeService(t);
  await service.open(BV, { page: 8 });
  const cues = Array.from({ length: 5 }, (_, index) => ({ start: index, end: index + 0.9, text: '第 ' + index + ' 句。' }));
  await service.writeTranscript(SERVICE_KEY(8), cues, 'asr');
  const value = toolValue(await service.transcriptText(BV, { page: 8, maxCues: 2 }));
  assert.equal(value.nextStart, 2, 'the cursor survives sanitization');
  assert.equal(hasUndefinedKey(value), false);
  if (isJsonValue) assert.equal(isJsonValue(value), true);
});

test('A1 a Part with no transcript yet returns a lossless JSON value', async (t) => {
  stubBilibili();
  const service = await makeService(t);
  await service.open(BV, { page: 8 });
  const value = toolValue(await service.transcriptText(BV, { page: 8, transcribe: false }));
  assert.match(value.note, /No transcript yet/);
  assert.equal(hasUndefinedKey(value), false);
  if (isJsonValue) assert.equal(isJsonValue(value), true);
});

/* -------------------------------------------------------------------------- */
/* A2 — nextStart is absent, never undefined                                  */
/* -------------------------------------------------------------------------- */

test('A2 no next page leaves nextStart out of the object entirely', async (t) => {
  stubBilibili();
  const service = await makeService(t);
  await service.open(BV, { page: 8 });
  await service.writeTranscript(SERVICE_KEY(8), [{ start: 0, end: 2, text: '只有一句。' }], 'asr');
  const view = await service.transcriptText(BV, { page: 8 });
  assert.equal(Object.hasOwn(view.result, 'nextStart'), false, 'the service must not add an undefined cursor');
  const value = toolValue(view);
  assert.equal(Object.hasOwn(value, 'nextStart'), false);
});

/* -------------------------------------------------------------------------- */
/* A3 — the rendered text does not change                                     */
/* -------------------------------------------------------------------------- */

test('A3 the text the model reads is unchanged by sanitization', async (t) => {
  stubBilibili();
  const service = await makeService(t);
  await service.open(BV, { page: 8 });
  await service.writeTranscript(SERVICE_KEY(8), [{ start: 0, end: 2, text: '第一句。' }], 'asr');
  const view = await service.transcriptText(BV, { page: 8 });
  const value = toolValue(view);
  assert.equal(value.text, formatTranscriptText(view.result));
  assert.match(value.text, /^# 无损测试 — T/);
  assert.match(value.text, /Part 8\/13 «P8 再次打开»/, 'the Part line still leads (SDD-0003 G1)');
  assert.match(value.text, /nextStart: none/, 'the sentinel is still rendered for the model');
  assert.match(value.text, /\[00:00\] 第一句。/, 'cue lines keep their clock prefix');
});

/* -------------------------------------------------------------------------- */
/* A4 — jsonSafe semantics                                                    */
/* -------------------------------------------------------------------------- */

test('A4 jsonSafe drops undefined keys at any depth and keeps a JSON value identical', () => {
  const input = { a: 1, b: undefined, nested: { c: undefined, d: [1, undefined, 3], e: { f: undefined } }, list: [] };
  const safe = jsonSafe(input);
  assert.deepEqual(safe, { a: 1, nested: { d: [1, null, 3], e: {} }, list: [] });
  assert.equal(hasUndefinedKey(safe), false);
  assert.equal(safe.nested.d.length, 3, 'array positions are preserved');

  const already = { x: 'y', n: 12.5, o: { p: [true, false, null] } };
  assert.deepEqual(jsonSafe(already), already);
});

/* -------------------------------------------------------------------------- */
/* A5 — every tool result goes through the sanitizer                          */
/* -------------------------------------------------------------------------- */

test('A5 every registered tool applies the sanitizer to its result', async () => {
  // Register against a stub registry so the inventory reflects a real
  // registration pass, not an earlier test's side effect.
  const registered = [];
  const ctx = {
    get: () => ({ register: (definition) => registered.push(definition) }),
    effect: (factory) => {
      for (const step of factory()) void step;
    },
  };
  const service = {
    status: async () => ({ pythonReady: true, undefinedField: undefined }),
    transcriptText: async () => ({ result: { cues: [], gap: undefined }, text: 'rendered' }),
    open: async () => ({ meta: { videoId: BV, title: 't' } }),
    saveSummary: async () => ({ chapters: [], points: [] }),
    askWithAgent: async () => 'prompt',
  };
  registerTools(ctx, service);
  assert.deepEqual(
    registered.map((definition) => definition.name).sort(),
    ['vsp_ask', 'vsp_save_summary', 'vsp_status', 'vsp_transcript'],
  );
  for (const definition of registered) {
    // Every body runs through the wrapper: a service that leaks an undefined
    // field must still produce a value the Harness accepts.
    const value = await definition.execute({ input: BV, overview: 'o', question: 'q' });
    assert.equal(hasUndefinedKey(value), false, definition.name + ' must not leak an undefined key');
    if (isJsonValue) assert.equal(isJsonValue(value), true, definition.name + ' must return lossless JSON');
  }
});

/* -------------------------------------------------------------------------- */
/* A6 — the Harness accepts a sanitized dirty value                           */
/* -------------------------------------------------------------------------- */

test('A6 a value with undefined and NaN is accepted by the Harness rule once sanitized', () => {
  const dirty = { a: undefined, b: Number.NaN, c: { d: undefined } };
  assert.equal(hasUndefinedKey(dirty), true, 'the fixture must reproduce the defect');
  const clean = jsonSafe(dirty);
  assert.equal(hasUndefinedKey(clean), false);
  if (isJsonValue) assert.equal(isJsonValue(clean), true);
});

test('A7 jsonSafe also closes the non-undefined holes the Harness rejects (-0, sparse arrays, BigInt)', () => {
  // SDD-0005 §3.1 promises a JSON-safe copy, so every shape `snapshotJsonValue`
  // rejects must already be cleaned here — not just `undefined`-valued keys.
  // `-0` and a sparse array survive a naive copy; a BigInt throws on stringify.
  const sparse = [1, , 3];
  const cases = {
    negativeZero: { v: -0 },
    sparseArray: sparse,
    bigint: { v: 1n },
    nestedNegativeZero: { a: [{ b: -0 }] },
    bigintArray: [1n, 2n],
  };
  for (const [label, input] of Object.entries(cases)) {
    const safe = jsonSafe(input);
    assert.doesNotThrow(() => JSON.stringify(safe), `${label} must be stringifiable`);
    if (isJsonValue) assert.equal(isJsonValue(safe), true, `${label} must satisfy the Harness rule`);
  }
  // Values, not just legality: -0 becomes 0, a hole becomes null.
  assert.equal(Object.is(jsonSafe(-0), 0), true, '-0 must become 0, not stay negative zero');
  assert.deepEqual(jsonSafe(sparse), [1, null, 3], 'a hole becomes null so positions are preserved');
  assert.deepEqual(jsonSafe({ v: 1n }), { v: '1' }, 'a BigInt becomes its decimal string');
});

/* -------------------------------------------------------------------------- */
/* helpers                                                                    */
/* -------------------------------------------------------------------------- */

/** The cache key for one Part of the fixture video. */
function SERVICE_KEY(page) {
  return page === 1 ? BV : BV + '_p' + page;
}

// The fixture must describe its Parts the way the service will read them.
assert.deepEqual(parsePages({ pages: PAGES }), PAGES.map((entry) => ({ ...entry, part: entry.part })));
