/**
 * Documentation checks: every relative link and anchor resolves, and the README
 * pair keeps an identical heading structure.
 *
 * Prose drifts silently — a renamed section, a deleted file, a moved spec. These
 * two checks take a second and have caught real drift in this project (stale
 * test counts, a stale Parts list, a link to a file that moved).
 *
 * Run with `npm run check:docs` or `node --test test/` is not needed for it.
 */

import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Documents whose links must resolve. */
const DOCS = [
  'README.md',
  'README.zh.md',
  'docs/HANDOVER.md',
  'docs/sdd/README.md',
  'docs/adr/README.md',
  'CHANGELOG.md',
  'AGENTS.md',
  'CONTRIBUTING.md',
];

/** GitHub's heading-to-anchor rule, close enough for our own headings. */
function slug(heading) {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-');
}

/** @returns {Promise<{ checked: number, problems: string[] }>} */
export async function checkLinks() {
  const problems = [];
  let checked = 0;
  for (const file of DOCS) {
    const path = resolve(ROOT, file);
    if (!existsSync(path)) {
      problems.push(`missing document: ${file}`);
      continue;
    }
    const text = await readFile(path, 'utf8');
    for (const match of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      const target = match[1];
      if (/^https?:|^mailto:|^#/.test(target)) continue;
      checked += 1;
      const [rel, anchor] = target.split('#');
      const abs = resolve(dirname(path), rel || '.');
      if (!existsSync(abs)) {
        problems.push(`${file}: broken link → ${target}`);
        continue;
      }
      if (anchor && rel.endsWith('.md')) {
        const body = await readFile(abs, 'utf8');
        const anchors = new Set([...body.matchAll(/^#{1,6}\s+(.+)$/gm)].map((m) => slug(m[1])));
        if (!anchors.has(anchor.toLowerCase())) problems.push(`${file}: anchor not found → ${target}`);
      }
    }
  }
  return { checked, problems };
}

/**
 * The two READMEs must describe the same document: same heading levels in the
 * same order. Titles differ by language, so only the shape is compared.
 * @returns {Promise<{ ok: boolean, headings: number, problems: string[] }>}
 */
export async function checkReadmeParity() {
  const levels = (text) => [...text.matchAll(/^(#{1,6})\s+/gm)].map((m) => m[1].length);
  const en = levels(await readFile(resolve(ROOT, 'README.md'), 'utf8'));
  const zh = levels(await readFile(resolve(ROOT, 'README.zh.md'), 'utf8'));
  const problems = [];
  if (en.length !== zh.length) {
    problems.push(`heading count differs: README.md ${en.length}, README.zh.md ${zh.length}`);
  } else if (JSON.stringify(en) !== JSON.stringify(zh)) {
    const at = en.findIndex((level, index) => level !== zh[index]);
    problems.push(`heading levels diverge at heading #${at + 1}: ${en[at]} vs ${zh[at]}`);
  }
  return { ok: problems.length === 0, headings: en.length, problems };
}

// CLI entry point: `node tools/check-docs.mjs`
if (process.argv[1] && process.argv[1].endsWith('check-docs.mjs')) {
  const links = await checkLinks();
  const parity = await checkReadmeParity();
  for (const problem of [...links.problems, ...parity.problems]) console.log('✖', problem);
  console.log(`links: ${links.checked} checked, ${links.problems.length} broken`);
  console.log(`README parity: ${parity.ok ? 'ok' : 'MISMATCH'} (${parity.headings} headings)`);
  process.exit(links.problems.length || parity.problems.length ? 1 : 0);
}
