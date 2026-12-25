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

/**
 * DSH bundle display contract: patch declaration, exported resources, localized
 * display metadata, a 36x36 icon and a complete `files` list. Plugin Manager
 * reads these without activating the plugin, so a missing export or locale
 * silently degrades the row to its package name and default artwork.
 *
 * @returns {Promise<{ checked: number, problems: string[] }>}
 */
export async function checkManifest() {
  const problems = [];
  let checked = 0;
  const pkg = JSON.parse(await readFile(resolve(ROOT, 'package.json'), 'utf8'));
  const exportsMap = pkg.exports ?? {};
  check('dsh.bundle.patch', pkg.dsh?.bundle?.patch === './cordis.patch.yml');
  check('cordis.patch.yml exists', existsSync(resolve(ROOT, 'cordis.patch.yml')));
  for (const key of ['.', './client', './cordis.patch.yml', './locale/*.json', './icon', './package.json']) {
    check(`exports["${key}"]`, typeof exportsMap[key] === 'string' && existsSync(resolve(ROOT, exportsMap[key].replace(/\*/g, 'en'))));
  }
  for (const locale of ['en', 'zh']) {
    const file = `locale/${locale}.json`;
    const path = resolve(ROOT, file);
    check(`${file} exists`, existsSync(path));
    if (!existsSync(path)) continue;
    const meta = JSON.parse(await readFile(path, 'utf8'))?.meta ?? {};
    check(`${file} meta.title`, typeof meta.title === 'string' && meta.title.trim().length > 0);
    check(`${file} meta.description`, typeof meta.description === 'string' && meta.description.trim().length > 0);
  }
  const icon = resolve(ROOT, pkg.icon ?? exportsMap['./icon'] ?? '');
  check('icon.svg exists', existsSync(icon));
  if (existsSync(icon)) {
    const svg = await readFile(icon, 'utf8');
    check('icon is 36x36 with viewBox 0 0 36 36',
      /width="36"/.test(svg) && /height="36"/.test(svg) && /viewBox="0 0 36 36"/.test(svg));
    check('icon is self-contained SVG', /<svg\b/.test(svg) && !/<(script|style|image|foreignObject)\b|on\w+=/i.test(svg));
  }
  const files = new Set(pkg.files ?? []);
  for (const entry of ['cordis.patch.yml', 'icon.svg', 'locale/*.json', 'docs', 'LICENSE', 'index.mjs', 'client.js']) {
    check(`files includes ${entry}`, files.has(entry));
  }
  return { checked, problems };

  function check(label, ok) {
    checked += 1;
    if (!ok) problems.push(`manifest: ${label}`);
  }
}

// CLI entry point: `node tools/check-docs.mjs`
if (process.argv[1] && process.argv[1].endsWith('check-docs.mjs')) {
  const links = await checkLinks();
  const parity = await checkReadmeParity();
  const manifest = await checkManifest();
  for (const problem of [...links.problems, ...parity.problems, ...manifest.problems]) console.log('✖', problem);
  console.log(`links: ${links.checked} checked, ${links.problems.length} broken`);
  console.log(`README parity: ${parity.ok ? 'ok' : 'MISMATCH'} (${parity.headings} headings)`);
  console.log(`DSH bundle manifest: ${manifest.checked} checked, ${manifest.problems.length} problems`);
  process.exit(links.problems.length || parity.problems.length || manifest.problems.length ? 1 : 0);
}
