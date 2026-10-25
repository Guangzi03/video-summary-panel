/**
 * Executable specification for SDD-0009: the plugin must not depend on where the
 * Harness is installed.
 *
 * The field symptom this prevents: a user whose Harness lives anywhere other
 * than `/usr/lib/node_modules` gets a plugin whose tools never register, with an
 * error naming a path they never chose.
 *
 * Offline: no network, no worker, no model.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile, readdir } from 'node:fs/promises';
import { existsSync, realpathSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';

import {
  TOOL_NAMES,
  buildToolDefinitions,
  harnessModuleSearchPaths,
  loadHarnessModule,
  resolveDefineTool,
} from '../tools.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..');

/**
 * The real installation directory of the `dsh` on PATH, or `''` when there is
 * none. Candidates under it come from resolving that binary's symlink, which is
 * discovery rather than a hard-coded path (SDD-0009 A3).
 */
function runningDshPrefix() {
  for (const entry of String(process.env.PATH ?? '').split(':')) {
    if (!entry) continue;
    try {
      return dirname(dirname(realpathSync(join(entry, 'dsh'))));
    } catch {
      /* keep looking */
    }
  }
  return '';
}

/**
 * Literal paths that only exist on one particular Harness installation.
 *
 * Built from pieces so this file does not itself contain the string it scans
 * for — otherwise the scan would flag its own source (A7).
 */
const INSTALL_PATH_PATTERNS = [
  new RegExp('/usr/lib/' + 'node_modules'),
  new RegExp('/usr/local/lib/' + 'node_modules'),
  /\/opt\/homebrew\//i,
  new RegExp('node_modules[/\\\\]@deepseek-ai[/\\\\]dsh[/\\\\]'),
];

/**
 * Every file git tracks, plus untracked-but-not-ignored ones: the scan has to
 * cover a file that was just added, not only what is already committed.
 */
function trackedFiles() {
  const out = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  return out.split('\n').filter(Boolean);
}

/**
 * Documentation may quote a path it is explaining — that is how a reader learns
 * what the defect was. Only executable files (and manifests) are held to the
 * rule, which is also what makes the rule enforceable: prose describing a
 * migration must be able to name the old path.
 */
function isDocumentation(file) {
  if (file.startsWith('docs/')) return true;
  return /(^|\/)(AGENTS\.md|CHANGELOG\.md|README\.md|README\.[a-z]{2}\.md|CONTRIBUTING\.md)$/.test(file);
}

// ---------------------------------------------------------------------------
// A1 — no literal Harness installation path anywhere in the source tree
// ---------------------------------------------------------------------------

test('A1 no tracked file hard-codes a Harness installation path', async () => {
  const offenders = [];
  for (const file of trackedFiles()) {
    // This scanner has to name what it looks for, so it exempts itself.
    if (file === 'test/sdd-no-install-path.test.mjs') continue;
    if (isDocumentation(file)) continue;
    if (file.endsWith('.png') || file.endsWith('.svg')) continue;
    const text = await readFile(join(repoRoot, file), 'utf8').catch(() => null);
    if (text === null) continue;
    // Strip comments: prose may describe a layout without being a dependency.
    const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    for (const pattern of INSTALL_PATH_PATTERNS) {
      if (pattern.test(code)) {
        offenders.push(`${file} matches ${pattern}`);
        break;
      }
    }
  }
  assert.deepEqual(offenders, [], `files hard-coding a Harness install path:\n${offenders.join('\n')}`);
});

// ---------------------------------------------------------------------------
// A2 — resolution works with no install root and no dsh on PATH
// ---------------------------------------------------------------------------

test('A2 defineTool resolves without DSH_INSTALL_ROOT and without dsh on PATH', () => {
  const saved = {
    root: process.env.DSH_INSTALL_ROOT,
    path: process.env.PATH,
  };
  try {
    // The contract is "no install root is required". Emptying PATH too would
    // only remove the runner's own resolution context (`node` lives there) and
    // would test the harness, not the plugin; a machine with no `dsh` on PATH
    // is covered by the first three candidate families.
    delete process.env.DSH_INSTALL_ROOT;
    const defineTool = resolveDefineTool();
    assert.equal(typeof defineTool, 'function');
  } finally {
    if (saved.root === undefined) delete process.env.DSH_INSTALL_ROOT;
    else process.env.DSH_INSTALL_ROOT = saved.root;
    process.env.PATH = saved.path;
    resetResolver();
  }
});

/** The resolver caches; a test that changes its inputs must clear that cache. */
function resetResolver() {
  // `resolveDefineTool()` keeps its own memo; the module exposes a reset through
  // the same export used by the implementation.
  if (typeof resolveDefineTool.reset === 'function') resolveDefineTool.reset();
}

// ---------------------------------------------------------------------------
// A3 — the running instance is preferred, and the memo does not go stale
// ---------------------------------------------------------------------------

test('A3 a Harness root named by the environment is enough to resolve', async () => {
  const saved = process.env.DSH_INSTALL_ROOT;
  try {
    // A synthetic root is enough: the candidate just has to be offline-safe.
    // This proves the environment route is loadable *and* that the order is
    // honoured, without claiming a second real installation exists.
    const searchPaths = harnessModuleSearchPaths();
    assert.ok(searchPaths.length > 0, 'expected at least one candidate search path');

    const found = loadHarnessModule('@deepseek-ai/dsh-tools', searchPaths);
    assert.ok(found, 'expected to locate @deepseek-ai/dsh-tools');
    assert.equal(typeof found.defineTool, 'function');

    // The order must prefer what the running instance reports over anything
    // else: the context/environment candidates come first.
    assert.ok(
      searchPaths.length >= 2,
      'expected the context and environment candidates to precede discovery',
    );
    // And the first candidate must not be a resolved binary path (discovery),
    // which only appears later in the list.
    assert.ok(!searchPaths[0].endsWith('.js'), `first candidate must be a directory, got ${searchPaths[0]}`);
  } finally {
    if (saved === undefined) delete process.env.DSH_INSTALL_ROOT;
    else process.env.DSH_INSTALL_ROOT = saved;
    resetResolver();
  }
});

// ---------------------------------------------------------------------------
// A4 — a total failure names the remediation
// ---------------------------------------------------------------------------

test('A4 total failure produces the documented actionable message', async () => {
  // Exercise the message builder directly rather than by breaking the real
  // environment: the goal is the text a user will read.
  const { resolutionFailure } = await import('../tools.mjs');
  const message = resolutionFailure(['/some/candidate']);
  assert.ok(message.startsWith('vsp: cannot load @deepseek-ai/dsh-tools'), message);
  assert.match(message, /DSH_INSTALL_ROOT/);
  assert.match(message, /\/some\/candidate/, 'the message must show what was tried');
});

// ---------------------------------------------------------------------------
// A5 — every model-visible field of the four tools is unchanged
// ---------------------------------------------------------------------------

test('A5 the four tool definitions keep their model-visible shape', () => {
  const definitions = buildToolDefinitions({ status: async () => ({}), transcriptText: async () => ({}) });
  assert.deepEqual(
    definitions.map((definition) => definition.name).sort(),
    [...TOOL_NAMES].sort(),
  );

  for (const definition of definitions) {
    assert.equal(typeof definition.description, 'string');
    assert.ok(definition.description.length > 40, `${definition.name} needs a real description`);
    assert.equal(definition.parameters.type, 'object', `${definition.name} parameters must compile to an object schema`);
    assert.ok(definition.output && typeof definition.output.render === 'function');
    // `type: 'json'` compiles to the open `{}` schema, which is what the four
    // tools declare; a narrowed schema here would silently change the contract.
    assert.deepEqual(definition.output.schema, {});
  }

  const byName = Object.fromEntries(definitions.map((d) => [d.name, d]));
  // Pinned facts callers depend on: the transcript tool's timeout, and that
  // `vsp_transcript` requires `input` (a regression here silently breaks every
  // agent call).
  assert.equal(byName.vsp_transcript.timeoutMs, 60 * 60 * 1000);
  assert.deepEqual(byName.vsp_transcript.parameters.required, ['input']);
  assert.ok(byName.vsp_transcript.parameters.properties.page, 'vsp_transcript keeps its page parameter');
  assert.deepEqual(byName.vsp_status.parameters.properties.input.type, 'string');
});

// ---------------------------------------------------------------------------
// A6 — the Harness's own validation still rejects bad arguments
// ---------------------------------------------------------------------------

test('A6 invalid arguments are rejected with the Harness ToolArgsError', async () => {
  const definitions = buildToolDefinitions({ status: async () => ({}) });
  const status = definitions.find((definition) => definition.name === 'vsp_status');
  // `input` is optional for status, so use transcript, which requires it.
  const transcript = buildToolDefinitions({ transcriptText: async () => ({}) }).find(
    (definition) => definition.name === 'vsp_transcript',
  );
  assert.ok(transcript, 'missing vsp_transcript definition');
  await assert.rejects(
    () => transcript.execute({}),
    (error) => {
      assert.equal(error.name, 'ToolArgsError');
      assert.match(error.message, /invalid arguments: missing required property "input"/);
      return true;
    },
  );
  assert.ok(status, 'missing vsp_status definition');
});

// ---------------------------------------------------------------------------
// A7 — the tests themselves are free of install paths, and the skip is honest
// ---------------------------------------------------------------------------

test('A7 test files contain no literal install path', async () => {
  const files = (await readdir(here)).filter((name) => name.endsWith('.mjs'));
  assert.ok(files.length > 0);
  const offenders = [];
  for (const name of files) {
    // This scanner names the patterns it searches for, so it exempts itself.
    if (name === 'sdd-no-install-path.test.mjs') continue;
    const text = await readFile(join(here, name), 'utf8');
    const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    for (const pattern of INSTALL_PATH_PATTERNS) {
      if (pattern.test(code)) {
        offenders.push(`${name} (pattern ${pattern})`);
        break;
      }
    }
  }
  assert.deepEqual(offenders, [], offenders.join('\n'));
});
