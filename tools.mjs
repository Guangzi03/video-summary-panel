/**
 * Agent tools over the same service the panel uses.
 *
 * `vsp_transcript` returns the timed transcript, `vsp_save_summary` stores a
 * summary where the panel renders it, `vsp_status` reports readiness, and
 * `vsp_ask` answers a question about one stretch of the video (the panel's
 * "ask about this cue" action runs the same code through a small Agent child).
 */

import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { realpathSync, statSync } from 'node:fs';

/** The package whose `defineTool` this plugin authors its tools with. */
const HARNESS_TOOLS_PACKAGE = '@deepseek-ai/dsh-tools';

/** Memo for the resolved `defineTool`; see {@link resolveDefineTool}. */
let defineToolFn;

/**
 * Paths a Cordis `Context` can contribute as resolution anchors.
 *
 * Inside `apply` virtually every Context property is guarded: with a declared
 * `inject`, reading `ctx.baseDir` or `ctx.app` throws
 * `cannot get property "<name>" without inject`, and `ctx.fiber.baseDir` is
 * undefined. Only `ctx.root` is reachable without a service grant, so this
 * returns whatever it can read and nothing more.
 *
 * Every access is guarded. This runs during activation, and a plugin must never
 * fail to load because a discovery step made assumptions about the Context
 * (SDD-0009; the 2025-10-25 field failure was exactly this).
 * @param {object} [ctx]
 * @returns {string[]} readable path anchors, possibly empty
 */
function contextAnchors(ctx) {
  const anchors = [];
  const add = (value) => {
    if (typeof value === 'string' && value.length > 0 && !anchors.includes(value)) anchors.push(value);
  };
  try {
    const root = ctx?.root;
    if (root) {
      for (const key of ['baseDir', 'baseUrl']) {
        try {
          add(root[key]);
        } catch {
          /* guarded, or simply absent */
        }
      }
    }
  } catch {
    /* `root` is not reachable; the environment routes below do not need it */
  }
  return anchors;
}

/**
 * Directories a Harness module may be resolved *from*, most specific first.
 *
 * This is the whole point of SDD-0009: a profile-installed bundle is not a
 * dependent of the Harness packages, so the bare specifier does not resolve
 * from the plugin's own directory, and the plugin must not guess where the
 * Harness lives. Instead it asks the running instance — the Cordis `Context`
 * carries the plugin's `baseDir`, and `createRequire` walks up from there — and
 * falls back to the environment the Harness itself sets.
 *
 * Order:
 * 1. whatever the `Context` can contribute (usually little — see
 *    `contextAnchors`; this step is best-effort and never load-bearing);
 * 2. `DSH_INSTALL_ROOT`, when a launcher names the installation explicitly;
 * 3. `DSH_PROFILE_DIR` and its `node_modules`, which a profile always exports;
 * 4. the plugin's own directory, for a source checkout that links the Harness;
 * 5. the running entry point's directory;
 * 6. the `dsh` executable on `PATH`, derived from `process.execPath`-agnostic
 *    lookups so a non-standard npm prefix still works.
 *
 * Every step is derived, never literal: `test/sdd-no-install-path.test.mjs` A1
 * fails the build if a hard-coded installation path appears in the source.
 * @param {object} [ctx] the Cordis context, when one is available
 * @returns {string[]} candidate directories, in resolution order
 */
export function harnessModuleSearchPaths(ctx) {
  const candidates = [];
  const push = (value) => {
    if (typeof value !== 'string' || value.length === 0) return;
    if (!candidates.includes(value)) candidates.push(value);
  };

  // 1. Whatever the running instance itself can offer. Often nothing: see
  //    contextAnchors. Resolving must not depend on this step succeeding.
  for (const anchor of contextAnchors(ctx)) push(anchor);

  // 2-3. What the Harness told the process about itself.
  const envRoot = process.env.DSH_INSTALL_ROOT;
  if (typeof envRoot === 'string' && envRoot.length > 0) {
    push(envRoot);
    push(join(envRoot, 'node_modules'));
  }
  const profileDir = process.env.DSH_PROFILE_DIR;
  if (typeof profileDir === 'string' && profileDir.length > 0) {
    push(profileDir);
    push(join(profileDir, 'node_modules'));
  }

  // 4-5. The plugin, then the running entry point.
  const here = dirname(fileURLToPath(import.meta.url));
  push(here);
  if (process.argv[1]) push(dirname(process.argv[1]));

  // 6. The `dsh` executable on PATH, which is how a shell-launched Harness is
  //    found. It is usually a symlink into the real installation, so resolve it
  //    and walk up from the package it points at.
  for (const candidate of dshBinariesOnPath()) {
    push(candidate);
    for (const ancestor of ancestorsOf(candidate)) push(ancestor);
  }

  return candidates;
}

/**
 * Resolve each `dsh` executable found on `PATH` to the real file.
 *
 * `/usr/bin/dsh` is typically a symlink to
 * `<prefix>/lib/node_modules/@deepseek-ai/dsh/lib/bin.js`; only the resolved
 * target tells us where the Harness actually is.
 * @returns {string[]} resolved paths of `dsh` executables
 */
function dshBinariesOnPath() {
  const found = [];
  const separator = process.platform === 'win32' ? ';' : ':';
  const names = process.platform === 'win32' ? ['dsh.cmd', 'dsh.exe', 'dsh'] : ['dsh'];
  for (const entry of String(process.env.PATH ?? '').split(separator)) {
    if (!entry) continue;
    for (const name of names) {
      const full = join(entry, name);
      try {
        const resolved = realpathSync(full);
        if (!found.includes(resolved)) found.push(resolved);
      } catch {
        /* not here */
      }
    }
  }
  return found;
}

/**
 * Every directory from `file` up to the filesystem root, nearest first.
 *
 * `createRequire` walks up for `node_modules`, so starting the walk at a
 * resolved `dsh` binary finds the installation that owns it without the plugin
 * knowing any particular prefix.
 * @param {string} file a path to walk upward from
 * @returns {string[]} ancestor directories, excluding the filesystem root
 */
export function ancestorsOf(file) {
  const ancestors = [];
  let current = dirname(file);
  while (current && current !== dirname(current)) {
    ancestors.push(current);
    current = dirname(current);
  }
  return ancestors;
}

/**
 * Load a Harness package from the first candidate directory that has it.
 * @param {string} specifier package specifier, e.g. `@deepseek-ai/dsh-tools`
 * @param {string[]} [searchPaths] candidates; defaults to {@link harnessModuleSearchPaths}
 * @returns {any|null} the module, or `null` when no candidate carries it
 */
export function loadHarnessModule(specifier, searchPaths) {
  const candidates = searchPaths ?? harnessModuleSearchPaths();
  for (const candidate of candidates) {
    try {
      const anchor = join(candidate, 'package.json');
      // A bare directory is not a valid `createRequire` anchor on every
      // platform; anchor on a file inside it instead.
      const hasAnchor = (() => {
        try {
          return statSync(anchor).isFile();
        } catch {
          return false;
        }
      })();
      const module = createRequire(hasAnchor ? anchor : join(candidate, 'index.js'))(specifier);
      if (module) return module;
    } catch {
      /* try the next candidate */
    }
  }
  return null;
}

/**
 * Build the message a user sees when the Harness cannot be located at all.
 *
 * It must name the remediation, not a path the plugin guessed (SDD-0009 A4).
 * @param {string[]} [tried] the candidate directories that were searched
 * @returns {string}
 */
export function resolutionFailure(tried = []) {
  const locations = tried.length > 0 ? `Tried: ${tried.join(', ')}.` : 'No candidate directories were found.';
  return (
    `vsp: cannot load ${HARNESS_TOOLS_PACKAGE}: the Harness installation could not be located. ` +
    `${locations} Set DSH_INSTALL_ROOT to the Harness installation directory, or reinstall the plugin ` +
    'from the running Harness with the Plugin Manager.'
  );
}

/**
 * Resolve `defineTool` from the running Harness.
 *
 * `ctx.tools` exposes only `register(definition)`, so a plugin that authors
 * tools obtains `defineTool` from the Harness package. Re-implementing it is
 * forbidden: its argument validation and schema compilation are Harness-owned
 * behaviour (SDD-0009 G4), so this returns the real one or throws.
 * @param {object} [ctx] the Cordis context, preferred when available
 * @returns {Function}
 */
export function resolveDefineTool(ctx) {
  if (defineToolFn) return defineToolFn;
  const searchPaths = harnessModuleSearchPaths(ctx);
  const module = loadHarnessModule(HARNESS_TOOLS_PACKAGE, searchPaths);
  if (typeof module?.defineTool !== 'function') throw new Error(resolutionFailure(searchPaths));
  defineToolFn = module.defineTool;
  return defineToolFn;
}

/**
 * Forget the memoised `defineTool`, so a test can exercise resolution again.
 * Production code never needs this: the Harness does not move at run time.
 */
resolveDefineTool.reset = () => {
  defineToolFn = undefined;
};

/**
 * Tool names in registration order.
 * @type {readonly string[]}
 */
export const TOOL_NAMES = ['vsp_status', 'vsp_transcript', 'vsp_save_summary', 'vsp_ask'];

const inputArg = {
  input: {
    type: 'string',
    required: true,
    description: 'Bilibili video link, BV number, or b23.tv short link. A link with ?p=N opens that Part.',
  },
};

const pageArg = {
  type: 'number',
  description: 'Which Part of a multi-Part video to read (1-based). Defaults to the Part named in the link, else 1.',
};

const transcriptParameters = {
  ...inputArg,
  page: pageArg,
  transcribe: {
    type: 'boolean',
    description: 'Start local transcription when no transcript is cached yet. Defaults to true.',
  },
  start: { type: 'number', description: 'Earliest second of transcript to return. Defaults to 0.' },
  end: { type: 'number', description: 'Latest second of transcript to return. Defaults to the end of the Part.' },
  maxCues: {
    type: 'number',
    description:
      'Maximum cues returned by this call (default 400, hard cap 2000). When more remain the result ends with nextStart: <seconds>; call again with start set to that value to continue.',
  },
};

const summaryParameters = {
  ...inputArg,
  page: pageArg,
  overview: {
    type: 'string',
    required: true,
    description: 'One-paragraph conclusion that leads with the answer, in the video language.',
  },
  points: {
    type: 'array',
    items: { type: 'string' },
    description:
      'Self-contained key points, most important first. There is no fixed count: choose as many as the video actually needs — a dense 30-minute talk may justify more than a short clip — but do not drop important content to hit a number.',
  },
  chapters: {
    type: 'array',
    items: {
      type: 'object',
      additionalProperties: false,
      properties: {
        start: { type: 'number', required: true, description: 'Chapter start in seconds.' },
        title: { type: 'string', required: true, description: 'Short chapter title.' },
        summary: { type: 'string', description: 'Two or three sentences for this chapter.' },
      },
    },
    description: 'Chapters in timeline order, with start seconds that exist in the transcript.',
  },
};

const askParameters = {
  ...inputArg,
  question: { type: 'string', required: true, description: 'What to ask about the video or the selected stretch.' },
  quote: { type: 'string', description: 'The transcript line the user selected, if any.' },
  start: { type: 'number', description: 'Selected stretch start in seconds.' },
  end: { type: 'number', description: 'Selected stretch end in seconds.' },
};

const jsonOutput = { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }] };

/**
 * Copy a value into something the Harness will accept as tool output.
 *
 * The Harness validates every successful tool body with `snapshotJsonValue`
 * (SDD-0005 §1.1), which rejects an own property whose value is `undefined` —
 * a state `JSON.stringify` silently hides, so a cached file can look fine while
 * the tool call fails. Tool bodies therefore never hand a raw service result to
 * the Harness: every value passes through here first.
 *
 * Rules (SDD-0005 §3.1):
 * - an `undefined`-valued object property is dropped (JSON has no `undefined`);
 * - an `undefined` array item, or a hole, becomes `null` so positions are kept;
 * - a non-finite number (`NaN`, `±Infinity`) becomes `null`, its JSON form;
 * - `-0` becomes `0`, because `snapshotJsonValue` rejects negative zero;
 * - a `BigInt` becomes its decimal string, since JSON cannot carry one;
 * - every other value is copied unchanged.
 *
 * The last three are not defensive noise: `snapshotJsonValue` rejects `-0`
 * outright and throws on a BigInt, so a naive copy would reproduce the very
 * failure this function exists to prevent (SDD-0005 A7).
 * @param {unknown} value any value a tool body wants to return
 * @returns {unknown} a JSON-safe deep copy
 */
export function jsonSafe(value) {
  if (value === undefined) return null;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    return Object.is(value, -0) ? 0 : value;
  }
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    // `map` keeps holes as holes; indexing makes them explicit `null` items.
    return Array.from({ length: value.length }, (_, index) => jsonSafe(value[index]));
  }
  if (value instanceof Date) return value.toISOString();
  const copy = {};
  for (const [key, item] of Object.entries(value)) {
    if (item === undefined) continue;
    copy[key] = jsonSafe(item);
  }
  return copy;
}

/**
 * Wrap one tool definition so its body's value is always lossless JSON
 * (SDD-0005 §3.1, A5). Wrapping at registration keeps the rule in one place,
 * so a tool added later cannot bypass it.
 * @param {{ name: string, execute: Function }} definition
 * @returns {any} the definition with a sanitized `execute`
 */
function sanitized(definition) {
  return {
    ...definition,
    execute: async (...args) => jsonSafe(await definition.execute(...args)),
  };
}

/**
 * Build the four tool definitions over a service.
 *
 * Kept separate from {@link registerTools} so a test can inspect exactly what
 * the model will see — name, description, compiled schema, `timeoutMs` — without
 * needing a live tools service (SDD-0009 A5). The bodies are wrapped with
 * {@link sanitized} here, so no caller can bypass the lossless-JSON rule.
 * @param {import('./service.mjs').Service} service
 * @returns {any[]} registry-ready definitions, in registration order
 */
export function buildToolDefinitions(service) {
  const defineTool = resolveDefineTool();
  return [
    defineTool({
        name: 'vsp_status',
        description:
          'Report the Bilibili video-summary panel status: whether the local faster-whisper environment is ready, the cache directory, and the configured Whisper model. Pass `input` to also get the Part list of one video and which Parts are already transcribed.',
        parameters: {
          input: {
            type: 'string',
            description: 'Optional Bilibili video link or BV number to describe (Part list, transcribed Parts).',
          },
        },
        output: jsonOutput,
        execute: async (args) => service.status({ input: args?.input }),
      }),

    defineTool({
        name: 'vsp_transcript',
        description:
          'Open a Bilibili video and return its timed transcript for summarising. Uses the uploader subtitle track when present; otherwise downloads the audio and transcribes it locally with faster-whisper (the first run installs the environment and Whisper model, which can take several minutes). Works one Part at a time: for a multi-Part video the first line states "Part n/N", the length of that Part and the collection total, and `page` selects another Part (each Part caches separately). The result is bounded: at most `maxCues` cues (default 400) plus `nextStart` when more remain — continue with start: nextStart. Read the cues, then call vsp_save_summary so the panel shows the summary.',
        parameters: transcriptParameters,
        output: {
          schema: { type: 'json' },
          render: (_args, value) => [{ type: 'text', text: formatTranscript(value) }],
        },
        timeoutMs: 60 * 60 * 1000,
        execute: async (args) => {
          const view = await service.transcriptText(args.input, {
            page: args.page,
            transcribe: args.transcribe !== false,
            start: args.start,
            end: args.end,
            maxCues: args.maxCues,
          });
          // The rendered text travels with the JSON so the tool's own renderer
          // has the service's Part line (SDD-0003 G1) rather than a second copy.
          return { ...view.result, text: view.text };
        },
      }),

    defineTool({
        name: 'vsp_save_summary',
        description:
          'Store the summary of a Bilibili video in the video-summary panel, replacing any previous summary. Call it after reading the transcript from vsp_transcript. For a multi-Part video the summary describes the Part you read: pass the same `page`. Every chapter start must be a time that appears in the transcript.',
        parameters: summaryParameters,
        output: jsonOutput,
        execute: async (args) => {
          const video = await service.open(args.input, { page: args.page });
          const record = await service.saveSummary(video.meta.videoId, {
            overview: args.overview,
            points: Array.isArray(args.points) ? args.points : [],
            chapters: (args.chapters ?? []).map((chapter) => ({
              // Pass the time through: the service owns normalisation, so the
              // agent's cue-precision value is what gets stored (SDD-0006 G2).
              start: chapter.start,
              title: String(chapter.title || ''),
              summary: String(chapter.summary || ''),
            })),
            model: 'agent',
            createdAt: Date.now(),
          });
          return { ok: true, videoId: video.meta.videoId, title: video.meta.title, chapters: record.chapters.length, points: record.points.length };
        },
      }),

    defineTool({
        name: 'vsp_ask',
        description:
          'Answer a question about a Bilibili video (optionally scoped to one selected transcript line or time range) using the cached transcript. Useful when the user asks about a specific passage of a video they opened in the panel.',
        parameters: askParameters,
        output: {
          schema: { type: 'json' },
          render: (_args, value) => [{ type: 'text', text: String(value.prompt ?? '') }],
        },
        execute: async (args) => ({ prompt: await service.askWithAgent(args, async (prompt) => prompt) }),
      }),
  ].map(sanitized);
}

/**
 * Register the tools.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {import('./service.mjs').Service} service
 */
export function registerTools(ctx, service) {
  // `ctx.tools` is an injected service; touch it under a guard so an activation
  // ordering problem reports as a clear message instead of a trap error.
  let tools;
  try {
    tools = ctx.get?.('tools') ?? ctx.tools;
  } catch (error) {
    throw new Error(`vsp: the tools service is not available yet (${error.message})`);
  }
  if (!tools || typeof tools.register !== 'function') throw new Error('vsp: the tools service is unavailable');

  // Resolve through the running instance, not a guessed installation path
  // (SDD-0009): `ctx` carries the Harness's own view of where it lives.
  const definitions = buildToolDefinitionsFor(ctx, service);
  return ctx.effect(function* () {
    for (const definition of definitions) yield tools.register(definition);
  }, 'vsp.tools');
}

/**
 * {@link buildToolDefinitions} with `defineTool` resolved from `ctx`.
 * @param {unknown} ctx
 * @param {import('./service.mjs').Service} service
 * @returns {any[]}
 */
function buildToolDefinitionsFor(ctx, service) {
  resolveDefineTool(ctx);
  return buildToolDefinitions(service);
}

/**
 * Render a transcript result as the text the model reads.
 *
 * The service owns the rendering (SDD-0003 G1: the Part line belongs to every
 * surface), so this forwards it and falls back to JSON for any other value.
 */
function formatTranscript(value) {
  if (!value || typeof value !== 'object') return String(value);
  if (typeof value.text === 'string') return value.text;
  return JSON.stringify(value, null, 2);
}
