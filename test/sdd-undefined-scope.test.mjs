/**
 * Acceptance check for SDD-0008: the undefined rule spans agent code too.
 *
 * SDD-0008 is documentation-only — no plugin behaviour changes. Its criteria
 * are therefore asserted against the documents themselves, so a later edit that
 * drops the distinction fails here instead of being discovered by another
 * confused agent.
 *
 * Run with: node --test test/sdd-undefined-scope.test.mjs
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const read = (file) => readFile(join(ROOT, file), 'utf8');

/* A1 — HANDOVER names both failure sites and their distinguishing strings. */
test('A1 HANDOVER distinguishes a failing tool call from a failing program', async () => {
  const handover = await read('docs/HANDOVER.md');
  assert.match(handover, /program completion/, 'the agent-code failure string must appear');
  assert.match(handover, /value is not lossless JSON/, 'the tool failure string must appear');
  // It must also say which side is at fault in this case.
  assert.match(handover, /agent/i);
});

/* A2 — AGENTS.md carries the same distinction. */
test('A2 AGENTS.md says the rule binds agent-written code as well', async () => {
  const agents = await read('AGENTS.md');
  assert.match(agents, /program completion/, 'AGENTS.md must name the program-completion failure');
});

/* A3 — the points description is guidance, not a hard limit. */
test('A3 the points description does not read as a hard 5-12 limit', async () => {
  const tools = await read('tools.mjs');
  // The description may be on the same line or on the next one; take the whole
  // `points: { … }` block so the assertion does not depend on formatting.
  const start = tools.indexOf('points: {');
  assert.ok(start >= 0, 'the points parameter must still exist');
  const block = tools.slice(start, tools.indexOf('chapters: {', start));
  assert.doesNotMatch(block, /5-12|5–12/, `still reads as a hard limit: ${block.trim().slice(0, 200)}`);
  assert.match(block, /no fixed count|as many|guidance/i, `should read as guidance: ${block.trim().slice(0, 200)}`);
});
