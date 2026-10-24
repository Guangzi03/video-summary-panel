/**
 * Executable specification for SDD-0007: provisioning must actually run.
 *
 * The defect was `pipArgsWithProxy is not defined` — `python.mjs` called a
 * helper it never imported, so every first-run install died in seconds. The
 * existing proxy tests import that helper from `proxy.mjs` and assert the argv
 * it builds; none of them ever executed `installVenv()` itself, which is why a
 * green suite coexisted with a dead provisioning path.
 *
 * These tests run the real `installVenv()` with a fake `python3` first on PATH,
 * so no network or real interpreter is touched: the fake creates the venv and
 * records the pip argv it was handed.
 *
 * Run with: node --test test/sdd-provisioning.test.mjs
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, rm, writeFile, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { installVenv } from '../python.mjs';

const HERE = import.meta.dirname;
const PROXY = 'http://127.0.0.1:7897';

/**
 * Build a fake `python3` that behaves like `python3 -m venv <dir>` (creates
 * `bin/python`) and, when the created `python` runs `pip install`, appends its
 * argv to a record file. Returns the record path and a PATH prefix.
 */
async function fakePython(t, { dir }) {
  const bin = join(dir, 'fakebin');
  await mkdir(bin, { recursive: true });
  const record = join(dir, 'pip-args.txt');
  const script = join(bin, 'python3');
  // The same binary is used as `python3` (to create the venv) and as the venv's
  // `bin/python` (to run pip / the version probe); `$1` tells the cases apart.
  await writeFile(
    script,
    `#!/bin/sh
RECORD="${record}"
if [ "$1" = "-m" ] && [ "$2" = "venv" ]; then
  mkdir -p "$3/bin"
  cp "$0" "$3/bin/python"
  chmod +x "$3/bin/python"
  exit 0
fi
if [ "$1" = "-m" ] && [ "$2" = "pip" ]; then
  shift 2
  printf '%s\\n' "$@" > "$RECORD"
  exit 0
fi
# Version probe used by probePython.
printf '%s\\n' "3 11 $0"
exit 0
`,
    'utf8',
  );
  await chmod(script, 0o755);
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { bin, record };
}

/** Run installVenv with the fake python on PATH; return the pip argv it saw. */
async function installAndRecordPip(t, { proxy, pip }) {
  const dir = join(tmpdir(), `vsp-prov-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  await mkdir(dir, { recursive: true });
  const { bin, record } = await fakePython(t, { dir });
  const originalPath = process.env.PATH;
  process.env.PATH = `${bin}:${originalPath}`;
  const logs = [];
  try {
    await installVenv({
      dir: join(dir, 'cache'),
      venvName: 'venv-proxytest',
      modules: ['faster_whisper'],
      proxy,
      pip: pip ?? ['faster-whisper', 'av<19'],
      onLog: (line) => logs.push(line),
    });
    const raw = await readFile(record, 'utf8').catch(() => '');
    return { argv: raw.split('\n').filter(Boolean), logs };
  } finally {
    process.env.PATH = originalPath;
  }
}

/* -------------------------------------------------------------------------- */
/* A1 — the binding exists                                                    */
/* -------------------------------------------------------------------------- */

test('A1 python.mjs imports pipArgsWithProxy from proxy.mjs', async () => {
  const source = await readFile(join(HERE, '..', 'python.mjs'), 'utf8');
  assert.match(
    source,
    /import \{[^}]*pipArgsWithProxy[^}]*\} from '\.\/proxy\.mjs'/,
    'installVenv and installMicromamba call pipArgsWithProxy, so it must be imported',
  );
});

/* -------------------------------------------------------------------------- */
/* A5 — no identifier is called without a binding                            */
/* -------------------------------------------------------------------------- */

test('A5 every helper called in python.mjs is imported or declared in it', async () => {
  const raw = await readFile(join(HERE, '..', 'python.mjs'), 'utf8');

  // Strip comments and string/template literals first: `print(` inside a Python
  // snippet and `already (` in prose are not JavaScript calls. Lines are kept
  // so a failure can still be located.
  const source = raw
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/^\s*\/\/.*$/gm, ' ')
    .replace(/(['"`])(?:\\.|(?!\1)[^\\])*\1/g, '""');

  const bound = new Set();
  for (const match of source.matchAll(/^import \{([^}]*)\} from/gm)) {
    for (const part of match[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop();
      if (name) bound.add(name.trim());
    }
  }
  // Declared functions, including `export async function`, plus destructured or
  // plain const/let/var bindings (covers `const feed = ...` and callbacks).
  for (const match of source.matchAll(/(?:^|\s)(?:export\s+)?(?:async\s+)?function\s+(\w+)/g)) bound.add(match[1]);
  for (const match of source.matchAll(/(?:const|let|var)\s+(\w+)/g)) bound.add(match[1]);
  for (const match of source.matchAll(/(?:const|let|var)\s*\{([^}]*)\}\s*=/g)) {
    for (const part of match[1].split(',')) {
      const name = part.split(':').pop().trim();
      if (name) bound.add(name);
    }
  }

  const notOurs = new Set([
    'if', 'for', 'while', 'switch', 'catch', 'return', 'typeof', 'await', 'function',
    'new', 'String', 'Number', 'Boolean', 'Array', 'Object', 'JSON', 'Math', 'Error',
    'Promise', 'Set', 'Map', 'Date', 'RegExp', 'AbortSignal', 'URL', 'fetch',
    'setTimeout', 'clearTimeout', 'parseInt', 'decodeURIComponent', 'encodeURIComponent',
    // Promise executor parameters: bound by the promise implementation.
    'resolve', 'reject',
  ]);
  const called = new Set();
  for (const match of source.matchAll(/(?<![.\w])([a-z_$][\w$]*)\s*\(/g)) called.add(match[1]);

  const undeclared = [...called].filter((name) => !bound.has(name) && !notOurs.has(name));
  assert.deepEqual(undeclared, [], `called but never imported or declared: ${undeclared.join(', ')}`);
});

/* -------------------------------------------------------------------------- */
/* A2/A4 — installVenv really runs; the proxy and the pin reach pip          */
/* -------------------------------------------------------------------------- */

test('A2 installVenv reaches pip and passes --proxy only when one is configured', async (t) => {
  const withProxy = await installAndRecordPip(t, { proxy: PROXY });
  const at = withProxy.argv.indexOf('--proxy');
  assert.ok(at >= 0, `a configured proxy must reach pip; argv was: ${withProxy.argv.join(' ')}`);
  assert.equal(withProxy.argv[at + 1], PROXY);
  assert.ok(withProxy.logs.some((line) => /代理/.test(line)), 'the proxy in effect must be logged');

  const withoutProxy = await installAndRecordPip(t, { proxy: undefined });
  assert.equal(withoutProxy.argv.includes('--proxy'), false, 'no proxy configured means no --proxy');
  assert.equal(withoutProxy.argv.includes('install'), true, 'pip install still runs');
});

test('A4 installVenv asks pip for the av<19 pin', async (t) => {
  const { argv } = await installAndRecordPip(t, { proxy: PROXY });
  assert.ok(argv.includes('av<19'), `argv was: ${argv.join(' ')}`);
  assert.ok(argv.includes('faster-whisper'));
});

/* -------------------------------------------------------------------------- */
/* A3 — installMicromamba builds its argv through the imported helper        */
/* -------------------------------------------------------------------------- */

test('A3 installMicromamba references no undeclared identifier', async () => {
  const source = await readFile(join(HERE, '..', 'python.mjs'), 'utf8');
  const start = source.indexOf('export async function installMicromamba');
  assert.ok(start > 0, 'installMicromamba must still exist');
  const body = source.slice(start);
  assert.match(body, /pipArgsWithProxy\(/, 'it builds pip args through the shared helper');
  assert.match(source, /import \{[^}]*pipArgsWithProxy[^}]*\}/, 'and that helper must be imported');
});
