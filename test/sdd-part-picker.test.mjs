/**
 * Regression: "开始转写" after picking a Part in the 分P picker must transcribe
 * THAT Part, not fall back to P1.
 *
 * The panel's input box holds a bare cache identity (BV… / BV…_p12) that the
 * Agent prompt needs, but a bare identity carries no Part, so any caller that
 * passes it straight back to /open or /transcribe resolves to P1.
 *
 * Run with: node --test test/sdd-part-picker.test.mjs
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { parsePartFromUrl, cacheKey, pageFromCacheKey } from '../bili.mjs';
import { Service, PROVIDE_CHILD_PROCESS } from '../service.mjs';
import { createRequire } from 'node:module';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

PROVIDE_CHILD_PROCESS(createRequire(import.meta.url)('node:child_process'));

/**
 * Load the browser bundle's pure helpers. `client.js` is a loader-wrapped
 * module (a browser global, not an ES module), so the factory is captured here
 * the same way the Harness loads it. Only pure helpers are touched: no React
 * render happens, so no DOM is needed.
 */
const clientInternals = await (async () => {
  let captured = null;
  globalThis.window = { __ModuleLoader__: { load: (definition) => { captured = definition; } } };
  try {
    await import('../client.js');
  } finally {
    delete globalThis.window;
  }
  return captured.factory(() => ({ createElement: () => null, useState: () => [], useEffect() {}, useRef: () => ({}), useMemo: (fn) => fn(), useCallback: (fn) => fn, useSyncExternalStore: () => null })).internals;
})();
const { partRef } = clientInternals;

const BV = 'BV1PICK00001';

// The real shape of BV1ZRbe6eENh: 13 Parts, numbered P1..P13. What matters
// here is that P12 sits at array position 12, not at position 2.
const PAGES = Array.from({ length: 13 }, (_, index) => ({
  page: index + 1,
  part: `P${index + 1} 第 ${index + 1} 节`,
  duration: 300 + index,
}));

function stubBilibili() {
  globalThis.fetch = async (url) => {
    const text = String(url);
    const cid = Number(new URL(text, 'https://api.bilibili.com').searchParams.get('cid') || 0);
    if (text.includes('/x/web-interface/view')) {
      const total = PAGES.reduce((sum, page) => sum + page.duration, 0);
      return new Response(JSON.stringify({
        code: 0,
        data: {
          bvid: BV, aid: 1, title: '分P测试', owner: { name: 'T' }, pic: '',
          duration: total,
          pages: PAGES.map((page, index) => ({ cid: 900 + index, part: page.part, duration: page.duration })),
        },
      }), { status: 200 });
    }
    if (text.includes('/x/player/wbi/v2')) {
      return new Response(JSON.stringify({ code: 0, data: { subtitle: { subtitles: [] } } }), { status: 200 });
    }
    throw new Error('unexpected fetch ' + text);
  };
}

async function makeService(t) {
  const dir = join(tmpdir(), 'vsp-picker-' + process.pid + '-' + Date.now());
  await mkdir(dir, { recursive: true });
  t.after(() => rm(dir, { recursive: true, force: true }));
  const context = { logger: { warn() {}, info() {}, error() {} }, emit() {}, get: () => undefined };
  return new Service(context, { cacheDir: dir });
}

test('R1 a bare cache identity has no ?p= in its text — which is why the panel builds a reference', () => {
  // SDD-0004 §6: the text itself carries no Part, so the panel must pass
  // partRef() rather than the identity it was handed. Since SDD-0004 §3.3 the
  // service also reads the `_p12` suffix, so the identity is no longer a silent
  // server-side trap; that moved into the service as defence in depth.
  assert.equal(parsePartFromUrl(BV), 1);
  assert.equal(parsePartFromUrl(cacheKey(BV, 12)), 1, 'no ?p= in the text itself');
  assert.equal(pageFromCacheKey(cacheKey(BV, 12)), 12, 'the suffix names the Part');
});

test('R2 partRef rebuilds the Part from a cache identity so P12 stays P12', () => {
  assert.equal(parsePartFromUrl(partRef(BV, 12)), 12);
  assert.equal(parsePartFromUrl(partRef(BV, 1)), 1);
  assert.equal(partRef(BV, 12), BV + '?p=12');
});

test('R3 transcribing what the picker selected targets P12, not P1', async (t) => {
  stubBilibili();
  const service = await makeService(t);
  await service.open(BV, { page: 12 });
  const accepted = await service.startTranscription(partRef(BV, 12));
  assert.equal(accepted.videoId, cacheKey(BV, 12), 'the job must be queued for the Part on screen');
  assert.equal(accepted.page, 12);
});

test('R4 a container identity no longer collapses to P1 (SDD-0004 superseded this contract)', async (t) => {
  // This test used to pin the opposite: the service read `BV…_p12` as P1, and
  // the panel had to work around it. SDD-0004 §3.3 moved that safety into the
  // service as defence in depth, so the assertion is inverted here. The
  // panel-side guarantee (the link box carries ?p=) is SDD-0004 A2.
  stubBilibili();
  const service = await makeService(t);
  await service.open(BV, { page: 12 });
  const accepted = await service.startTranscription(cacheKey(BV, 12));
  assert.equal(accepted.videoId, cacheKey(BV, 12), 'the suffix names the Part');
  assert.equal(accepted.page, 12);
});
