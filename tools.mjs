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
    description: 'Bilibili video link, BV number, or b23.tv short link.',
  },
};

const transcriptParameters = {
  ...inputArg,
  transcribe: {
    type: 'boolean',
    description: 'Start local transcription when no transcript is cached yet. Defaults to true.',
  },
  start: { type: 'number', description: 'Earliest second of transcript to return. Defaults to 0.' },
  end: { type: 'number', description: 'Latest second of transcript to return. Defaults to the video duration.' },
};

const summaryParameters = {
  ...inputArg,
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
          'Report the Bilibili video-summary panel status: whether the local faster-whisper environment is ready, the cache directory, and the configured Whisper model.',
        parameters: {},
        output: jsonOutput,
        execute: async () => service.status(),
      }),
    );

    yield tools.register(
      defineTool({
        name: 'vsp_transcript',
        description:
          'Open a Bilibili video and return its timed transcript for summarising. Uses the uploader subtitle track when present; otherwise downloads the audio and transcribes it locally with faster-whisper (the first run installs the environment and Whisper model, which can take several minutes). Returns metadata, Bilibili chapters, and cues as [mm:ss] text. Read the cues, then call vsp_save_summary so the panel shows the summary.',
        parameters: transcriptParameters,
        output: {
          schema: { type: 'json' },
          render: (_args, value) => [{ type: 'text', text: formatTranscript(value) }],
        },
        timeoutMs: 60 * 60 * 1000,
        execute: async (args, exec) => {
          const video = await service.open(args.input);
          let transcript = video.transcript;
          if (!transcript && args.transcribe !== false) {
            const job = await service.startTranscription(args.input);
            if (job.id) transcript = await waitForJob(service, job.videoId, exec.signal);
            else if (job.cached) transcript = (await service.getVideo(video.meta.videoId)).transcript;
          }
          const start = typeof args.start === 'number' ? args.start : 0;
          const end = typeof args.end === 'number' ? args.end : Number.MAX_SAFE_INTEGER;
          const cues = (transcript?.cues ?? []).filter((cue) => cue.end >= start && cue.start <= end);
          return {
            videoId: video.meta.videoId,
            title: video.meta.title,
            owner: video.meta.owner,
            url: `https://www.bilibili.com/video/${video.meta.bvid}`,
            duration: video.meta.duration,
            source: transcript?.source ?? (cues.length ? 'cached' : 'none'),
            chapters: video.meta.chapters ?? [],
            cues,
            existingSummary: video.summary ?? null,
            note: transcript === undefined ? 'No transcript yet; call again with transcribe: true and wait for the local model.' : undefined,
          };
        },
      }),
    );

    yield tools.register(
      defineTool({
        name: 'vsp_save_summary',
        description:
          'Store the summary of a Bilibili video in the video-summary panel, replacing any previous summary. Call it after reading the transcript from vsp_transcript. Every chapter start must be a time that appears in the transcript.',
        parameters: summaryParameters,
        output: jsonOutput,
        execute: async (args) => {
          const video = await service.open(args.input);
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

/** Poll the service until a queued job settles. */
async function waitForJob(service, videoId, signal) {
  const deadline = Date.now() + 60 * 60 * 1000;
  for (;;) {
    if (signal?.aborted) throw new Error('转写已取消');
    const snapshot = service.jobByVideo(videoId);
    if (snapshot?.state === 'done') return (await service.getVideo(videoId)).transcript;
    if (snapshot?.state === 'error') throw new Error(`转写失败：${snapshot.error}`);
    if (Date.now() > deadline) throw new Error('转写超时（60 分钟）');
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
}

/** Render a transcript value as text the model reads directly. */
function formatTranscript(value) {
  if (!value || typeof value !== 'object') return String(value);
  const lines = [`# ${value.title} — ${value.owner}`, `videoId: ${value.videoId}  duration: ${value.duration}s  source: ${value.source}`, ''];
  if (value.chapters?.length) {
    lines.push('## Bilibili chapters', ...value.chapters.map((chapter) => `- ${clock(chapter.start)} ${chapter.title}`), '');
  }
  lines.push('## Transcript', '');
  for (const cue of value.cues ?? []) lines.push(`[${clock(cue.start)}] ${cue.text}`);
  if (value.existingSummary) lines.push('', '## Existing summary (already in the panel)', JSON.stringify(value.existingSummary, null, 2));
  if (value.note) lines.push('', value.note);
  return lines.join('\n');
}

function clock(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (value) => String(value).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}
