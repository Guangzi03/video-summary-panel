/**
 * Regression test for SDD-0009: discovery must survive a real Cordis Context.
 *
 * The 2025-10-25 field failure: the plugin declared `inject: ['tools',
 * 'webServer']`, and `harnessModuleSearchPaths` read `ctx.app`. Cordis guards
 * service access, so the read threw
 *
 *   cannot get property "app" without inject
 *
 * which aborted `apply`, so the Host half never registered its routes or tools
 * while the Client half loaded normally. Every existing test passed throughout,
 * because they all fed plain object fakes — a fake Context silently accepts
 * property reads the real one rejects.
 *
 * These tests therefore build a real `Context` and declare `inject`, which is
 * the only way to reproduce the guard. The Harness is located through the
 * plugin's own discovery, so the file skips when it cannot be found.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { harnessModuleSearchPaths, loadHarnessModule, resolveDefineTool } from '../tools.mjs';

const here = dirname(fileURLToPath(import.meta.url));

/** Load the real Cordis Context through the plugin's discovery, or null. */
function loadContext() {
  const module = loadHarnessModule('@deepseek-ai/cordis');
  return typeof module?.Context === 'function' ? module.Context : null;
}

const Context = loadContext();
const skip = Context ? false : 'the Harness (and its Cordis) could not be located on this machine';

/**
 * Run `body` inside a real Cordis fiber that declares the plugin's own inject
 * list, which is what arms the property guard.
 * @param {(ctx: object) => unknown} body
 * @returns {Promise<{ ok: boolean, value?: unknown, error?: Error }>}
 */
async function insideRealFiber(body) {
  const { inject } = await import('../index.mjs');
  const ctx = new Context();
  // Provide the declared services so the fiber is allowed to start.
  for (const service of inject) {
    if (service === 'tools' || service === 'webServer') ctx.provide(service);
  }
  let settled;
  ctx.plugin({
    name: 'vsp-regression',
    inject: [...inject],
    apply(c) {
      try {
        settled = { ok: true, value: body(c) };
      } catch (error) {
        settled = { ok: false, error };
      }
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 120));
  return settled ?? { ok: false, error: new Error('the fiber never ran apply') };
}

// ---------------------------------------------------------------------------
// A1 — the exact field failure: reading a context property must not abort us
// ---------------------------------------------------------------------------

test('A1 discovery does not read a guarded Context property', { skip }, async () => {
  const outcome = await insideRealFiber((ctx) => harnessModuleSearchPaths(ctx));
  assert.equal(
    outcome.ok,
    true,
    `harnessModuleSearchPaths threw inside a real fiber: ${outcome.error?.message}`,
  );
  assert.ok(Array.isArray(outcome.value));
});

test('A2 every candidate is a string, and resolution still works in a real fiber', { skip }, async () => {
  const outcome = await insideRealFiber((ctx) => {
    const paths = harnessModuleSearchPaths(ctx);
    return { paths, hasDefineTool: typeof loadHarnessModule('@deepseek-ai/dsh-tools', paths)?.defineTool };
  });
  assert.equal(outcome.ok, true, `threw: ${outcome.error?.message}`);
  for (const candidate of outcome.value.paths) {
    assert.equal(typeof candidate, 'string');
    assert.ok(candidate.length > 0);
  }
  assert.equal(outcome.value.hasDefineTool, 'function');
});

test('A3 resolveDefineTool accepts the real context without throwing', { skip }, async () => {
  resolveDefineTool.reset();
  const outcome = await insideRealFiber((ctx) => typeof resolveDefineTool(ctx));
  assert.equal(outcome.ok, true, `threw: ${outcome.error?.message}`);
  assert.equal(outcome.value, 'function');
  resolveDefineTool.reset();
});

// ---------------------------------------------------------------------------
// A4 — the source must not mention the guarded properties at all
// ---------------------------------------------------------------------------

test('A4 tools.mjs does not reference ctx.app or ctx.baseDir', async () => {
  const source = await readFile(join(here, '..', 'tools.mjs'), 'utf8');
  // Strip block comments: the explanation deliberately names the property.
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  for (const property of ['app', 'baseDir', 'config']) {
    // `ctx.<prop>` / `context.<prop>` outside the guarded helper.
    const pattern = new RegExp(`\\b(ctx|context)\\?\?\\.${property}\\b|\\b(ctx|context)\\.${property}\\b`, 'g');
    const hits = [...code.matchAll(pattern)].map((match) => match[0]);
    // `root.baseDir` inside contextAnchors is read under try/catch and allowed;
    // anything else is the bug returning.
    const offenders = hits.filter((hit) => !hit.startsWith('root.'));
    assert.deepEqual(offenders, [], `unguarded guarded-property reads: ${offenders.join(', ')}`);
  }
});

// ---------------------------------------------------------------------------
// A5 — the tools service is also read under a guard
// ---------------------------------------------------------------------------

test('A5 registerTools reports a clear message when the tools service is guarded', async () => {
  const { registerTools } = await import('../tools.mjs');
  const guarded = {
    get() {
      throw new Error('cannot get property "tools" without inject');
    },
    get tools() {
      throw new Error('cannot get property "tools" without inject');
    },
  };
  assert.throws(
    () => registerTools(guarded, {}),
    /vsp: the tools service is not available yet .*cannot get property "tools"/,
  );
});
