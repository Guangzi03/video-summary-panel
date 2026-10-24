/**
 * Executable specification for SDD-0004: Part identity must survive every
 * round trip.
 *
 * Bilibili HTTP is stubbed; the browser bundle is loaded through a captured
 * module loader so its pure helpers can be exercised without a DOM.
 *
 * Run with `node --test test/sdd-part-identity.test.mjs`.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { Service, PROVIDE_CHILD_PROCESS } from '../service.mjs';
import { cacheKey, parsePartFromUrl, pageFromCacheKey } from '../bili.mjs';

PROVIDE_CHILD_PROCESS(createRequire(import.meta.url)('node:child_process'));

/**
 * Load the browser bundle's pure helpers. `client.js` is a loader-wrapped
 * module, not an ES module, so its factory is captured the same way the Harness
 * loads it. Only pure helpers are used: no React render, no DOM.
 */
const internals = await (async () => {
  let captured = null;
  globalThis.window = {
    __ModuleLoader__: {
      load: (definition) => {
        captured = definition;
      },
    },
  };
  try {
    await import('../client.js');
  } finally {
    delete globalThis.window;
  }
  const stub = () => ({
    createElement: () => null,
    useState: () => [],
    useEffect() {},
    useRef: () => ({}),
    useMemo: (fn) => fn(),
    useCallback: (fn) => fn,
    useSyncExternalStore: () => null,
  });
  return captured.factory(stub).internals;
})();

const BV = 'BV1PARTID001';

/** The real shape of the field video: 13 Parts numbered P1..P13. */
const PAGES = Array.from({ length: 13 }, (_, index) => ({
  page: index + 1,
  part: `${index + 1}. 第 ${index + 1} 节`,
  duration: 300 + index,
}));

function stubBilibili() {
  globalThis.fetch = async (url) => {
    const text = String(url);
    const target = new URL(text, 'https://api.bilibili.com');
    const cid = Number(target.searchParams.get('cid') || 0);
    const json = (payload) => new Response(JSON.stringify(payload), { status: 200 });
    if (text.includes('/x/web-interface/view')) {
      return json({
        code: 0,
        data: {
          bvid: BV,
          aid: 1,
          title: '分P身份测试',
          owner: { name: 'T' },
          pic: '',
          duration: PAGES.reduce((sum, page) => sum + page.duration, 0),
          pages: PAGES.map((page, index) => ({ cid: 900 + index, part: page.part, duration: page.duration })),
        },
      });
    }
    if (text.includes('/x/player/wbi/v2')) {
      const index = cid - 900;
      return json({
        code: 0,
        data: {
          subtitle: {
            subtitles: [{ lan: 'zh-CN', lan_doc: '中文', subtitle_url: `//sub.example.com/${cid}.json` }],
          },
        },
      });
    }
    if (text.includes('sub.example.com')) {
      const encoded = Number((text.match(/sub\.example\.com\/(\d+)\.json/) || [])[1] || 0);
      const page = encoded - 900 + 1;
      return json({ body: [{ from: 1, to: 4, content: `这是第 ${page} P 的字幕。` }] });
    }
    throw new Error(`unexpected fetch ${text}`);
  };
}

async function makeService(t) {
  const dir = join(tmpdir(), `vsp-partid-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  await mkdir(dir, { recursive: true });
  t.after(() => rm(dir, { recursive: true, force: true }));
  return new Service({ logger: { warn() {}, info() {}, error() {} }, emit() {}, get: () => undefined }, { model: 'small', cacheDir: dir });
}

/* -------------------------------------------------------------------------- */
/* A1 — the helper round-trips                                                 */
/* -------------------------------------------------------------------------- */

test('A1 partRef round-trips through the Host’s own Part parser', () => {
  const { partRef } = internals;
  assert.equal(parsePartFromUrl(partRef(BV, 12)), 12);
  assert.equal(parsePartFromUrl(partRef(BV, 1)), 1);
  assert.equal(partRef(BV, 12), `${BV}?p=12`);
  assert.equal(partRef(cacheKey(BV, 12), 12), `${BV}?p=12`, 'a container identity is accepted as the base');
  assert.equal(partRef('', 3), '');
});

/* -------------------------------------------------------------------------- */
/* A2 — a reload keeps the Part the box names                                 */
/* -------------------------------------------------------------------------- */

test('A2 reloading what the link box holds keeps the selected Part', async (t) => {
  stubBilibili();
  const service = await makeService(t);
  const { partRef, referenceFor } = internals;
  // `switchPart` sets the box; `loadVideo` then reloads from it. Both must
  // describe P12, so the second open may not fall back to P1.
  const boxAfterSwitch = partRef(cacheKey(BV, 12), 12);
  const reopened = await service.open(boxAfterSwitch);
  assert.equal(reopened.meta.page, 12);
  assert.equal(reopened.meta.videoId, cacheKey(BV, 12));

  // The rule `loadVideo` must follow, in one place.
  assert.equal(referenceFor({ videoId: cacheKey(BV, 12), page: 12 }), `${BV}?p=12`);
  assert.equal(referenceFor({ videoId: BV, page: 1 }), BV);
  assert.equal(referenceFor(null), '');
});

/* -------------------------------------------------------------------------- */
/* A3 — the summarise prompt names the Part on screen                         */
/* -------------------------------------------------------------------------- */

test('A3 the summary prompt names the Part the user is looking at', async (t) => {
  stubBilibili();
  const service = await makeService(t);
  const { summarizePrompt } = internals;
  const meta = { videoId: cacheKey(BV, 12), bvid: BV, page: 12, title: '分P身份测试' };
  const prompt = summarizePrompt(meta);
  assert.match(prompt, /\?p=12/, 'the agent must be told P12, not a bare identity');
  // The reference ends at the "。" or at the parenthesised Part note after it.
  const reference = (prompt.match(/视频：([^\s。（]+)/) || [])[1];
  assert.ok(reference, `the prompt must contain the reference; got: ${prompt}`);
  assert.equal((await service.open(reference)).meta.page, 12);
});

/* -------------------------------------------------------------------------- */
/* A4/A5 — the service resolves a container identity to its own Part          */
/* -------------------------------------------------------------------------- */

test('A4 a container identity opens its own Part', async (t) => {
  stubBilibili();
  const service = await makeService(t);
  const opened = await service.open(cacheKey(BV, 12));
  assert.equal(opened.meta.page, 12);
  assert.equal(opened.meta.videoId, cacheKey(BV, 12));
  assert.equal(opened.meta.cid, 911, 'P12’s cid, not P1’s');
  assert.equal(opened.meta.pageDuration, PAGES[11].duration);
});

test('A5 a container identity reads its own transcript, and an explicit page still wins', async (t) => {
  stubBilibili();
  const service = await makeService(t);
  const p12 = await service.open(BV, { page: 12 });
  assert.ok(p12.meta, 'metadata for P12 exists');

  // Give P12 a transcript directly: the subtitle pipeline is covered elsewhere.
  await service.writeTranscript(cacheKey(BV, 12), [{ start: 1, end: 4, text: '这是第 12 P 的字幕。' }], 'subtitle', {
    page: 12,
    pages: PAGES,
  });
  const view = await service.transcriptText(cacheKey(BV, 12), { transcribe: false });
  assert.equal(view.page, 12);
  assert.equal(view.result.cues.length, 1);
  assert.match(view.text, /Part 12\/13/);

  const forced = await service.transcriptText(cacheKey(BV, 12), { page: 3, transcribe: false });
  assert.equal(forced.page, 3, 'an explicit page wins over the suffix');
});

/* -------------------------------------------------------------------------- */
/* A6 — every reference form agrees                                           */
/* -------------------------------------------------------------------------- */

test('A6 every accepted reference form resolves to the same Part', async (t) => {
  stubBilibili();
  const service = await makeService(t);
  const forms = [cacheKey(BV, 12), `${BV}?p=12`, `https://www.bilibili.com/video/${BV}?p=12`, `https://www.bilibili.com/video/${BV}?spm=1&p=12`];
  const pages = [];
  for (const form of forms) pages.push((await service.open(form)).meta.page);
  assert.deepEqual(pages, [12, 12, 12, 12], `forms disagreed: ${JSON.stringify(pages)}`);

  // pageFromCacheKey is the parser the suffix resolution relies on.
  assert.equal(pageFromCacheKey(cacheKey(BV, 12)), 12);
  assert.equal(pageFromCacheKey(BV), 1);
  assert.equal(pageFromCacheKey('BV1ZRbe6eENh_p0'), 1, 'a nonsense suffix falls back to P1 rather than 0');
});

/* -------------------------------------------------------------------------- */
/* A7 — the picker label composes in both locales                             */
/* -------------------------------------------------------------------------- */

test('A7 the Part picker label reads correctly in both locales', () => {
  const { partOptionLabel } = internals;
  const zh = partOptionLabel('zh', 2, 13, '2. 第 2 节', '2:35');
  const en = partOptionLabel('en', 2, 13, '2. 第 2 节', '2:35');
  assert.match(zh, /^分P 2\/13/);
  assert.match(en, /^Part 2\/13/);
  // No dangling prefix: the old copy produced "第 2/13" and "Part 2/13".
  assert.doesNotMatch(zh, /^第 /);
  assert.equal(zh, '分P 2/13 · 2. 第 2 节 · 2:35');
  assert.equal(en, 'Part 2/13 · 2. 第 2 节 · 2:35');
});
