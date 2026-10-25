#!/usr/bin/env node
/**
 * Is the plugin live in the running Host, and is the on-disk cache intact?
 * (SDD-0010)
 *
 * Four surfaces can independently be wrong after a restart, and they fail in
 * different ways: the HTTP generation reaches 404 while the disk is fine, the
 * agent tool list belongs to a session started before the restart, the sidebar
 * tab comes from `package.json` injection, and the cache can be damaged
 * separately from all of them. This script checks one surface per line and
 * exits 1 if any of them fails.
 *
 * Usage:
 *   node tools/selfcheck.mjs            # or: npm run selfcheck
 *
 * Environment:
 *   VSP_SELFCHECK_BASE  override the plugin's route base
 *   VSP_CACHE_DIR       override the cache root
 *   DSH_PROFILE_DIR     profile directory to inspect (also read from ~/.dsh)
 */

import { access, readFile, readdir } from 'node:fs/promises';
import { constants } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');

const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh');
const BASE = (process.env.VSP_SELFCHECK_BASE || 'http://127.0.0.1:3080/dsh-bili-summary').replace(/\/+$/, '');
const CACHE_ROOT = process.env.VSP_CACHE_DIR || join(dshHome, 'bili-summary-panel');
const PROFILE_DIR = process.env.DSH_PROFILE_DIR || join(dshHome, 'profiles', 'web');
const PROBE_VIDEO = process.env.VSP_SELFCHECK_VIDEO || 'BV1ZRbe6eENh';
const PROBE_PARTS = Number(process.env.VSP_SELFCHECK_PARTS || 13);

/** Collect results instead of throwing, so every surface is reported. */
const results = [];
const record = (surface, ok, detail) => results.push({ surface, ok, detail });

const exists = async (path) => {
  try {
    await access(path, constants.F_OK);
    return true;
  } catch {
    return false;
  }
};

/** S1 — the Host generation: the route answers 200 and reports the whole course. */
async function checkHostGeneration() {
  const url = `${BASE}/status?input=${encodeURIComponent(PROBE_VIDEO)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  let response;
  try {
    response = await fetch(url, { signal: controller.signal });
  } catch (error) {
    clearTimeout(timer);
    const aborted = error?.name === 'AbortError';
    record('S1 Host generation', false, aborted ? `timeout after 8 s at ${BASE}` : `Host not running (${error?.cause?.code || error?.message}) — start DSH web`);
    return;
  }
  clearTimeout(timer);

  if (response.status === 404) {
    record('S1 Host generation', false, `404 at ${url} — the running Host is an OLD generation (does not carry this plugin). Restart DSH; do not debug the plugin.`);
    return;
  }
  if (!response.ok) {
    record('S1 Host generation', false, `HTTP ${response.status} at ${url}`);
    return;
  }
  let body;
  try {
    body = await response.json();
  } catch {
    record('S1 Host generation', false, 'the route answered 200 but not with JSON');
    return;
  }
  const observed = body?.totalPages;
  if (observed === PROBE_PARTS) {
    record('S1 Host generation', true, `/status answers 200 for ${PROBE_VIDEO} (totalPages ${observed})`);
  } else {
    record('S1 Host generation', false, `/status answered totalPages ${observed}, expected ${PROBE_PARTS} — the route is live but the probe video changed (VSP_SELFCHECK_PARTS)`);
  }
}

/** S2 — the agent tools: the bundle row is enabled and TOOL_NAMES is intact. */
async function checkAgentTools() {
  const patchPath = join(PROFILE_DIR, 'cordis.patch.yml');
  let names;
  try {
    const toolsSource = await readFile(join(ROOT, 'tools.mjs'), 'utf8');
    const match = /export const TOOL_NAMES = \[([^\]]*)\]/.exec(toolsSource);
    names = match ? [...match[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]) : [];
  } catch (error) {
    record('S2 Agent tools', false, `cannot read tools.mjs: ${error.message}`);
    return;
  }
  if (names.length !== 4) {
    record('S2 Agent tools', false, `TOOL_NAMES has ${names.length} entries (${names.join(', ')}), expected 4`);
    return;
  }

  if (!(await exists(patchPath))) {
    record('S2 Agent tools', false, `no bundle row: ${patchPath} does not exist (install the bundle into ${PROFILE_DIR})`);
    return;
  }
  const patch = await readFile(patchPath, 'utf8');
  const row = /- id: bili-video-summary-panel\n((?:[ \t]+.*\n)*)/.exec(patch + '\n');
  if (!row) {
    record('S2 Agent tools', false, `no "bili-video-summary-panel" row in ${patchPath} — install the bundle`);
    return;
  }
  if (/disabled:\s*true/.test(row[1])) {
    record('S2 Agent tools', false, `the bundle row in ${patchPath} is disabled: true — enable it, then restart`);
    return;
  }
  // Say what was actually proved. S2 reads files; it never asks the Host which
  // tools are bound, so claiming "registers …" would report configuration as if
  // it were a live registration — the exact false positive this script exists to
  // prevent. S1 is the only surface that talks to the running Host.
  record(
    'S2 Agent tools',
    true,
    `bundle row is enabled and TOOL_NAMES declares ${names.join(', ')} — configuration only; ` +
      'whether the running Host actually binds them is proven by S1 plus a fresh session',
  );
}

/** S3 — the sidebar tab: the client injection is intact. */
async function checkSidebarTab() {
  try {
    const pkg = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'));
    const inject = pkg?.dsh?.client?.inject ?? [];
    const missing = ['@deepseek-ai/dsh-client-ui-sidebar-right', '@deepseek-ai/dsh-client-ui-conversation'].filter((name) => !inject.includes(name));
    if (missing.length > 0) {
      record('S3 Sidebar tab', false, `package.json dsh.client.inject is missing ${missing.join(', ')}`);
      return;
    }
    record('S3 Sidebar tab', true, 'dsh.client.inject names both sidebar packages');
  } catch (error) {
    record('S3 Sidebar tab', false, `cannot read package.json: ${error.message}`);
  }
}

/** S4 — the cache: the root exists and every stored summary parses. */
async function checkCache() {
  if (!(await exists(CACHE_ROOT))) {
    record('S4 Cache', false, `cache root does not exist: ${CACHE_ROOT}`);
    return;
  }
  let entries;
  try {
    entries = await readdir(join(CACHE_ROOT, 'videos'));
  } catch (error) {
    record('S4 Cache', false, `cannot list ${join(CACHE_ROOT, 'videos')}: ${error.code || error.message}`);
    return;
  }
  let checked = 0;
  const broken = [];
  for (const entry of entries) {
    const summaryPath = join(CACHE_ROOT, 'videos', entry, 'summary.json');
    if (!(await exists(summaryPath))) continue;
    checked += 1;
    try {
      JSON.parse(await readFile(summaryPath, 'utf8'));
    } catch {
      broken.push(entry);
    }
  }
  if (broken.length > 0) {
    record('S4 Cache', false, `${broken.length} unreadable summary.json: ${broken.slice(0, 5).join(', ')}`);
    return;
  }
  record('S4 Cache', true, `${checked} summary.json parse under ${CACHE_ROOT}`);
}

export async function runSelfcheck() {
  results.length = 0;
  await checkHostGeneration();
  await checkAgentTools();
  await checkSidebarTab();
  await checkCache();
  return results.slice();
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const lines = await runSelfcheck();
  for (const { surface, ok, detail } of lines) {
    process.stdout.write(`${ok ? 'PASS' : 'FAIL'}  ${surface}  —  ${detail}\n`);
  }
  const failed = lines.filter((line) => !line.ok);
  process.stdout.write(`\n${lines.length - failed.length}/${lines.length} surfaces OK${failed.length ? ' — restart DSH, then start a fresh session' : ' — the plugin is live; start a fresh session to use the vsp_* tools'}\n`);
  process.exit(failed.length > 0 ? 1 : 0);
}
