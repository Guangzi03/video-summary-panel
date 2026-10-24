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
  points: { type: 'array', items: { type: 'string' }, description: '5-12 self-contained key points, most important first.' },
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
 * Register the tools.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {import('./service.mjs').Service} service
 */
export function registerTools(ctx, service) {
  const tools = ctx.get?.('tools') ?? ctx.tools;
  if (!tools || typeof tools.register !== 'function') throw new Error('vsp: the tools service is unavailable');

  const defineTool = resolveDefineTool();
  return ctx.effect(function* () {
    yield tools.register(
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
    );

    yield tools.register(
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
    );

    yield tools.register(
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
            chapters: (args.chapters ?? [])
              .map((chapter) => ({
                start: Math.max(0, Math.round(Number(chapter.start) || 0)),
                title: String(chapter.title || ''),
                summary: String(chapter.summary || ''),
              }))
              .sort((a, b) => a.start - b.start),
            model: 'agent',
            createdAt: Date.now(),
          });
          return { ok: true, videoId: video.meta.videoId, title: video.meta.title, chapters: record.chapters.length, points: record.points.length };
        },
      }),
    );

    yield tools.register(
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
    );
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
