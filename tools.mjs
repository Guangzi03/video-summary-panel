/**
 * Agent tools over the same service the panel uses.
 *
 * `vsp_transcript` returns the timed transcript, `vsp_save_summary` stores a
 * summary where the panel renders it, `vsp_status` reports readiness, and
 * `vsp_ask` answers a question about one stretch of the video (the panel's
 * "ask about this cue" action runs the same code through a small Agent child).
 */

import { createRequire } from 'node:module';

let defineToolFn;

/**
 * Resolve `defineTool` from the Harness installation.
 *
 * A profile-installed bundle is not a dependent of the Harness packages, so
 * the package specifier may not resolve from the bundle's directory; resolve it
 * from the Harness installation's own `package.json` instead.
 * @returns {Function}
 */
export function resolveDefineTool() {
  if (defineToolFn) return defineToolFn;
  const specifier = '@deepseek-ai/dsh-tools';
  const roots = [process.env.DSH_INSTALL_ROOT, '/usr/lib/node_modules/@deepseek-ai/dsh'].filter(Boolean);
  let lastError;
  for (const root of roots) {
    try {
      defineToolFn = createRequire(`${root}/package.json`)(specifier).defineTool;
      if (defineToolFn) return defineToolFn;
    } catch (error) {
      lastError = error;
    }
  }
  try {
    defineToolFn = createRequire(import.meta.url)(specifier).defineTool;
  } catch (error) {
    lastError = error;
  }
  if (!defineToolFn) throw new Error(`vsp: cannot load ${specifier}: ${lastError && lastError.message}`);
  return defineToolFn;
}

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
 * Register the tools.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {import('./service.mjs').Service} service
 */
export function registerTools(ctx, service) {
  const tools = ctx.get?.('tools') ?? ctx.tools;
  if (!tools || typeof tools.register !== 'function') throw new Error('vsp: the tools service is unavailable');

  const defineTool = resolveDefineTool();
  return ctx.effect(function* () {
    yield tools.register(sanitized(defineTool({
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
    ));

    yield tools.register(sanitized(defineTool({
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
    ));

    yield tools.register(sanitized(defineTool({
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
    ));

    yield tools.register(sanitized(defineTool({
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
    ));
  }, 'vsp.tools');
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
