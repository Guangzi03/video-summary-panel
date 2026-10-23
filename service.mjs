/**
 * Host half of the Bilibili video-summary panel.
 *
 * One object owns everything that touches the network, disk or a subprocess:
 * metadata and subtitles from Bilibili, audio download and WAV preparation,
 * Python/faster-whisper provisioning, a small job queue, and the JSON routes
 * the panel's tab calls. The agent reaches the same operations through
 * `vsp_*` tools, so the panel and the model share one implementation.
 */

import { mkdir, readFile, writeFile, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

import {
  resolveBiliId,
  fetchVideoMeta,
  listSubtitles,
  fetchSubtitleCues,
  fetchAudioUrl,
  defaultCacheRoot,
} from './bili.mjs';
import { downloadAudio, prepareWav, hasFfmpeg } from './audio.mjs';
import {
  findPython,
  probePython,
  run,
  installVenv,
  installMicromamba,
} from './python.mjs';
import {
  DEFAULT_MODEL_ENDPOINT,
  describePrefs,
  parseProxy,
  pipRequirementArgs,
  loadProxyPrefs,
  readConfig,
  testProxy,
  workerEnv,
  writeConfig,
} from './proxy.mjs';
import TRANSCRIBE_PY from './transcribe-source.mjs';

let childProcess;
/**
 * Provide `node:child_process` to this module without a top-level import,
 * so the file stays loadable where that builtin is unavailable.
 * @param {typeof import('node:child_process')} module
 */
export function PROVIDE_CHILD_PROCESS(module) {
  childProcess = module;
}

/** How long cached Bilibili metadata is trusted before it is read again. */
const META_TTL_MS = Number(process.env.VSP_META_TTL_MS || 6 * 60 * 60 * 1000);

/** Modules both provisioning strategies must deliver before transcription runs. */
const PY_MODULES = ['faster_whisper'];

/**
 * Check that an installed pair actually works.
 *
 * `faster_whisper` imports fine against `av` 19, but transcription then fails on
 * the changed `av.open()` call (SDD-0002). The probe runs the same call the
 * transcriber makes, against a one-second silent clip, so a broken pair is
 * reported as "not ready" and provisioning reinstalls with the pinned range.
 * A Python without `av` support for probing (non-POSIX) is treated as ready.
 * @param {string} executable
 * @returns {Promise<boolean>}
 */
async function avPairWorks(executable) {
  const version = await run(executable, ['-c', 'import av; print(av.__version__)'], { timeoutMs: 30000 }).catch(() => null);
  if (!version || version.code !== 0) return true;
  // `av` 19 changed `av.open()` in a way faster-whisper 1.2.1 cannot call.
  const [major] = String(version.stdout).trim().split('.').map(Number);
  if (major >= 19) return false;
  const script =
    "import array, wave, tempfile, os\n" +
    "from faster_whisper.audio import decode_audio\n" +
    "path = os.path.join(tempfile.mkdtemp(), 'silence.wav')\n" +
    "with wave.open(path, 'wb') as handle:\n" +
    "    handle.setnchannels(1); handle.setsampwidth(2); handle.setframerate(16000)\n" +
    "    handle.writeframes(array.array('h', [0] * 16000).tobytes())\n" +
    "decode_audio(path, sampling_rate=16000)\n";
  const result = await run(executable, ['-c', script], { timeoutMs: 60000 }).catch(() => null);
  if (!result) return true;
  if (result.code === 0) return true;
  // Only an av/open mismatch proves the environment unusable; anything else
  // (for example a missing test file helper) is not our signal to reinstall.
  return !/unexpected keyword argument|av\.open|metadata_errors/i.test(result.stderr + result.stdout);
}

/**
 * Pinned requirement for the transcriber.
 *
 * `av` 19 changed `av.open()` (it gained `metadata_errors`) in a way
 * faster-whisper 1.2.1's audio loader does not use, which surfaced as
 * `TypeError: open() got an unexpected keyword argument 'metadata_errors'`.
 * Pinning `av<19` keeps the pair compatible without pinning the whole stack
 * (SDD-0002).
 */
const DEFAULT_PIP_PACKAGE = 'faster-whisper "av<19"';

/**
 * Split raw faster-whisper segments into readable cues capped at `maxChars`.
 * @param {Array<{ start: number, end: number, text: string }>} raw
 * @param {number} maxChars
 */
export function shapeCues(raw, maxChars = 42) {
  const cues = [];
  for (const item of raw) {
    const text = String(item.text || '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const span = Math.max(0.8, item.end - item.start);
    // Split on Chinese sentence punctuation when a segment is long.
    const pieces = text.length > maxChars ? splitLong(text, maxChars) : [text];
    let cursor = item.start;
    const total = pieces.reduce((sum, piece) => sum + piece.length, 0) || 1;
    for (const piece of pieces) {
      const share = (piece.length / total) * span;
      cues.push({ start: round(cursor, 2), end: round(cursor + share, 2), text: piece });
      cursor += share;
    }
  }
  return mergeShort(cues, maxChars);
}

function splitLong(text, maxChars) {
  const out = [];
  let buffer = '';
  for (const char of text) {
    buffer += char;
    if (buffer.length >= maxChars && /[。！？!?；;，,\s]/.test(char)) {
      out.push(buffer.trim());
      buffer = '';
    }
  }
  if (buffer.trim()) out.push(buffer.trim());
  return out;
}

function mergeShort(cues, maxChars) {
  const merged = [];
  for (const cue of cues) {
    const previous = merged[merged.length - 1];
    if (
      previous &&
      previous.text.length + cue.text.length <= maxChars * 1.4 &&
      cue.start - previous.end < 0.7 &&
      !/[。！？!?]$/.test(previous.text)
    ) {
      previous.text += cue.text;
      previous.end = cue.end;
    } else {
      merged.push({ ...cue });
    }
  }
  return merged;
}

function round(value, digits) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** Atomic JSON write used for the index and transcripts. */
async function writeJson(path, value) {
  const temp = `${path}.${process.pid}.tmp`;
  await writeFile(temp, JSON.stringify(value, null, 2), 'utf8');
  await rename(temp, path);
}

async function readJson(path, fallback) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return fallback;
  }
}

/**
 * Job queue + persistence + provisioning for one Host process.
 */
class Service {
  constructor(ctx, config) {
    this.ctx = ctx;
    this.config = config;
    this.cacheRoot = config.cacheDir || defaultCacheRoot();
    this.uploads = new Map();
    /** @type {Map<string, any>} job id -> job record. */
    this.jobs = new Map();
    this.queue = [];
    this.running = false;
    this.python = null;
    this.provisioning = null;
    this.provisionLog = [];
    /** `config.json` written through `prefsInput`; also invalidates a cached venv (SDD-0001). */
    this.configPreferences = undefined;
  }

  /** Absolute directory for a video's cached artifacts. */
  async jobDir(videoId) {
    const dir = join(this.cacheRoot, 'videos', videoId.replace(/[^0-9A-Za-z_]/g, '_'));
    await mkdir(join(dir, 'media'), { recursive: true });
    return dir;
  }

  async indexPath() {
    await mkdir(this.cacheRoot, { recursive: true });
    return join(this.cacheRoot, 'index.json');
  }

  /** @returns {Promise<any[]>} newest first. */
  async listHistory() {
    const index = await readJson(await this.indexPath(), { videos: [] });
    return (index.videos ?? []).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  }

  async upsertHistory(entry) {
    const path = await this.indexPath();
    const index = await readJson(path, { videos: [] });
    const videos = index.videos ?? [];
    const next = videos.filter((item) => item.videoId !== entry.videoId);
    next.unshift({ ...entry, updatedAt: Date.now() });
    await writeJson(path, { videos: next.slice(0, 500) });
  }

  async getVideo(videoId) {
    const dir = await this.jobDir(videoId);
    return {
      meta: await readJson(join(dir, 'meta.json'), undefined),
      transcript: await readJson(join(dir, 'transcript.json'), undefined),
      summary: await readJson(join(dir, 'summary.json'), undefined),
      notes: await readJson(join(dir, 'notes.json'), []),
    };
  }

  /**
   * Resolve a user reference and return metadata plus existing artifacts.
   * @param {string} input BV id, av id, URL or short link
   */
  async open(input) {
    const videoId = await resolveBiliId(input);
    const cached = await readJson(join(await this.jobDir(videoId), 'meta.json'), undefined);
    if (cached?.fetchedAt && Date.now() - cached.fetchedAt < META_TTL_MS) {
      await this.upsertHistory(historyEntry(cached));
      return this.getVideo(videoId);
    }
    let meta;
    try {
      meta = await fetchVideoMeta(videoId);
    } catch (error) {
      // Offline: cached metadata is still good enough to read the transcript.
      if (!cached) throw error;
      meta = cached;
    }
    if (!meta.cid) throw new Error('该视频没有分P信息，无法获取音频。');
    const dir = await this.jobDir(meta.bvid);
    const subtitles = await listSubtitles(meta.bvid, meta.cid).catch(() => []);
    const record = { ...meta, videoId: meta.bvid, subtitles, fetchedAt: Date.now() };
    await writeJson(join(dir, 'meta.json'), record);
    await this.upsertHistory(historyEntry(record));
    return this.getVideo(meta.bvid);
  }

  /**
   * Queue a transcription job; resolves when it is accepted.
   * @param {string} input
   * @param {{ force?: boolean }} [options]
   */
  async startTranscription(input, options = {}) {
    const opened = await this.open(input);
    const meta = opened.meta;
    const existing = this.findJob(meta.videoId);
    if (existing && ['queued', 'running'].includes(existing.state)) return this.snapshot(existing);
    if (opened.transcript && !options.force) {
      const previous = this.jobByVideo(meta.videoId);
      return { ...(previous ?? {}), state: 'done', videoId: meta.videoId, cached: true, source: opened.transcript.source };
    }
    const job = {
      id: randomUUID(),
      videoId: meta.videoId,
      meta,
      state: 'queued',
      stage: 'queued',
      message: '排队中',
      detail: '',
      progress: 0,
      cues: [],
      source: '',
      startedAt: Date.now(),
      log: [],
      error: '',
    };
    this.jobs.set(job.id, job);
    this.queue.push(job);
    this.pump();
    return this.snapshot(job);
  }

  findJob(videoId) {
    for (const job of this.jobs.values()) {
      if (job.videoId === videoId && ['queued', 'running'].includes(job.state)) return job;
    }
    return undefined;
  }

  snapshot(job) {
    return {
      id: job.id,
      videoId: job.videoId,
      state: job.state,
      stage: job.stage,
      message: job.message,
      detail: job.detail,
      progress: job.progress,
      source: job.source,
      error: job.error,
      cueCount: job.cues.length,
      log: job.log.slice(-40),
    };
  }

  jobByVideo(videoId) {
    for (const job of this.jobs.values()) if (job.videoId === videoId) return this.snapshot(job);
    return undefined;
  }

  /** Drain the queue one job at a time. */
  async pump() {
    if (this.running) return;
    const job = this.queue.shift();
    if (!job) return;
    this.running = true;
    try {
      await this.runJob(job);
    } catch (error) {
      job.state = 'error';
      job.stage = error && error.stage ? error.stage : 'error';
      job.error = error instanceof Error ? error.message : String(error);
      job.message = job.stage === 'model-download' ? '模型下载失败' : '转写失败';
      this.log(job, `失败（${job.stage}）：${job.error}`);
      this.ctx.logger?.warn?.(`vsp job failed: ${job.error}`);
    } finally {
      this.running = false;
      setImmediate(() => this.pump());
    }
  }

  log(job, line) {
    if (job.log.length > 200) job.log.shift();
    job.log.push(line);
    job.detail = line;
  }

  async runJob(job) {
    job.state = 'running';
    const dir = await this.jobDir(job.videoId);
    job.stage = 'meta';
    job.message = '读取视频信息';

    // 1. Official subtitle track first: zero cost and exactly what the uploader said.
    job.stage = 'subtitle';
    job.message = '检查官方字幕';
    const cues = await this.tryOfficialSubtitle(job, dir);
    if (cues) {
      await this.finish(job, dir, cues, 'subtitle');
      return;
    }

    // 2. Download audio and transcribe locally.
    job.stage = 'audio';
    job.message = '获取音频流';
    const audioPath = join(dir, 'media', 'audio.m4a');
    if (!(await fileSize(audioPath))) {
      const stream = await fetchAudioUrl(job.meta.bvid, job.meta.cid).catch((error) => {
        throw new Error(
          `${error.message}\n提示：B站 音频流通常需要登录。把浏览器导出的 cookies.txt（Netscape 格式）放到 ${join(this.cacheRoot, 'cookies.txt')} 后重试。`,
        );
      });
      job.message = '下载音频';
      const expected = Math.max(1, job.meta.duration || 1);
      const bytesPerSecond = 24000; // ~192 kbps; only used for a progress estimate
      const expectedBytes = expected * bytesPerSecond;
      await downloadAudio(stream.url, audioPath, stream.backups, {
        onProgress: (fraction, bytes) => {
          const share = expectedBytes ? Math.min(1, bytes / expectedBytes) : fraction;
          job.progress = 0.02 + share * 0.06;
          job.message = `下载音频 ${(bytes / 1048576).toFixed(1)} MB`;
        },
      });
    }
    job.progress = 0.08;

    job.stage = 'prepare';
    job.message = '转成 16kHz 单声道';
    const wav = join(dir, 'audio-16k.wav');
    if (!(await fileSize(wav))) {
      job.progress = 0.08;
      await this.prepareAudio(audioPath, dir, (fraction) => (job.progress = 0.08 + fraction * 0.1));
    }
    job.progress = 0.18;

    job.stage = 'asr';
    job.message = '加载本地转写环境';
    const python = this.python ?? (await this.ensurePython(job));
    job.message = '本地转写中';
    const outputDir = join(dir, 'out');
    await mkdir(outputDir, { recursive: true });
    await this.transcribe(job, python, wav);
    const raw = job.cues;
    if (!raw.length) throw new Error('转写没有产生任何文字，可能是纯音乐或音频为空。');
    const shaped = shapeCues(raw);
    await this.finish(job, dir, shaped, 'asr');
  }

  /**
   * Convert the downloaded audio to the worker's 16 kHz mono WAV.
   * A seam for tests: the offline contract stubs it instead of running ffmpeg.
   * @param {string} sourcePath
   * @param {string} jobDir
   * @param {(fraction: number) => void} onProgress
   * @returns {Promise<string>}
   */
  async prepareAudio(sourcePath, jobDir, onProgress) {
    return prepareWav(sourcePath, jobDir, onProgress);
  }

  async tryOfficialSubtitle(job, dir) {
    const tracks = job.meta.subtitles ?? [];
    if (!tracks.length) return undefined;
    const preferred =
      tracks.find((track) => /^ai-zh$/i.test(track.lan)) ??
      tracks.find((track) => /^zh/i.test(track.lan)) ??
      tracks[0];
    try {
      this.log(job, `使用官方字幕：${preferred.lan_doc || preferred.lan}`);
      const cues = await fetchSubtitleCues(preferred.url);
      return cues.length ? cues : undefined;
    } catch (error) {
      this.log(job, `官方字幕读取失败，转本地转写：${error.message}`);
      return undefined;
    }
  }

  async finish(job, dir, cues, source) {
    const transcript = {
      videoId: job.videoId,
      source,
      language: 'zh',
      createdAt: Date.now(),
      cues,
    };
    await writeJson(join(dir, 'transcript.json'), transcript);
    await this.upsertHistory({ ...historyEntry(job.meta), hasTranscript: true });
    job.cues = cues;
    job.source = source;
    job.state = 'done';
    job.stage = 'done';
    this.revealed = { videoId: job.videoId, at: Date.now() };
    job.message = source === 'subtitle' ? '已读取官方字幕' : '转写完成';
    job.progress = 1;
  }

  /** Transcribe one WAV, streaming cues from the worker's JSON lines. */
  async transcribe(job, python, wav) {
    job.state = 'running';
    this.ctx.emit?.('vsp/job', { videoId: job.videoId, state: job.state, stage: job.stage, message: job.message });
    const prefs = await this.prefs();
    const modelDir = join(this.cacheRoot, 'models');
    await mkdir(modelDir, { recursive: true });
    const scriptPath = join(this.cacheRoot, 'transcribe.py');
    await writeFile(scriptPath, TRANSCRIBE_PY, 'utf8');
    const payload = JSON.stringify({
      audio: wav,
      language: this.config.language || 'zh',
      model: this.config.model || 'small',
      modelDir,
      initialPrompt: this.config.initialPrompt || undefined,
    });
    await new Promise((resolve, reject) => {
      const env = workerEnv(process.env, { url: prefs.url, modelEndpoint: prefs.modelEndpoint, cacheRoot: this.cacheRoot });
      if (prefs.url) this.log(job, `模型下载经代理 ${prefs.masked}`);
      let heartbeat;
      let lastLog = Date.now();
      const child = spawnWorker(python.executable, [scriptPath, payload], (line) => {
        lastLog = Date.now();
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          this.log(job, line);
          return;
        }
        if (message.type === 'cue') {
          job.cues.push({ start: message.start, end: message.end, text: message.text });
          job.progress = 0.2 + Math.min(0.79, (message.start / Math.max(1, job.meta.duration)) * 0.78);
        } else if (message.type === 'progress') {
          job.progress = 0.2 + Math.min(0.79, (message.fraction || 0) * 0.79);
          job.message = `本地转写中 ${(message.fraction * 100).toFixed(0)}%`;
        } else if (message.type === 'status') {
          this.log(job, message.message);
          if (/加载模型/.test(message.message)) job.message = '加载 Whisper 模型（首次会下载）';
        } else if (message.type === 'error') {
          const error = new Error(message.message);
          error.stage = message.stage || 'asr';
          reject(error);
        } else if (message.type === 'done') {
          resolve(undefined);
        }
      }, env);
      // Whisper produces no output until it finishes a window; a heartbeat keeps
      // the panel honest about a long decode instead of looking stalled.
      heartbeat = setInterval(() => {
        if (Date.now() - lastLog < 15000) return;
        const elapsed = Math.round((Date.now() - job.startedAt) / 1000);
        job.message = `本地转写中（已运行 ${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, '0')}）`;
      }, 5000);
      child.once('error', (error) => {
        clearInterval(heartbeat);
        reject(error);
      });
      child.once('close', (code) => {
        clearInterval(heartbeat);
        if (code === 0) resolve(undefined);
        else reject(new Error(`转写进程退出码 ${code}，详见任务日志`));
      });
    });
  }

  /** Ensure a Python with faster-whisper exists, provisioning when needed. */
  async ensurePython(job) {
    if (this.python) return this.python;
    const found = await findPython(PY_MODULES, { dir: this.cacheRoot });
    if (found && (await avPairWorks(found.executable))) {
      this.python = found;
      this.log(job, `使用 Python ${found.version}（${found.executable}）`);
      return found;
    }
    if (found) this.log(job, '已安装的 faster-whisper 与 av 版本不兼容（av≥19 的 open() 变更），将重新安装带版本约束的环境。');
    if (this.provisioning) return this.provisioning;
    const strategies = [];
    const venv = await probePython('python3', ['sys']).catch(() => ({ version: '' }));
    if (venv.version) strategies.push('venv');
    strategies.push('micromamba');
    this.provisionLog = [];
    const prefs = await this.prefs();
    // A configuration change (new proxy) must not silently reuse an old venv.
    const stamp = this.configPreferences ?? 0;
    const venvName = stamp ? `venv-py3-${stamp}` : 'venv-py3';
    this.log(job, proxyLogLine(prefs));
    this.provisioning = (async () => {
      let lastError;
      for (const strategy of strategies) {
        try {
          this.log(job, `未找到 faster-whisper，开始自动安装（${strategy}）…`);
          const installed =
            strategy === 'venv'
              ? await installVenv({
                  dir: this.cacheRoot,
                  venvName,
                  modules: PY_MODULES,
                  proxy: prefs.url,
                  pip: pipRequirementArgs(this.config.pipPackage || DEFAULT_PIP_PACKAGE),
                  onLog: (line) => {
                    this.provisionLog.push(line);
                    this.log(job, line);
                  },
                })
              : await installMicromamba({
                  dir: join(this.cacheRoot, 'mamba'),
                  modules: PY_MODULES,
                  proxy: prefs.url,
                  pip: pipRequirementArgs(DEFAULT_PIP_PACKAGE),
                  onLog: (line) => {
                    this.provisionLog.push(line);
                    this.log(job, line);
                  },
                });
          this.python = installed;
          return installed;
        } catch (error) {
          lastError = error;
          this.log(job, `自动安装失败（${strategy}）：${error.message}`);
        }
      }
      throw new Error(
        `本地转写环境未就绪。\n${lastError?.message ?? ''}\n\n` +
          `${prefs.url ? `当前代理：${prefs.masked}` : '当前为直连；如果本机需要代理，请在「状态」页填写代理地址后重试。'}\n` +
          `也可以设置环境变量 VSP_PYTHON 指向一个已装 faster-whisper 的 python。`,
      );
    })().finally(() => {
      this.provisioning = null;
    });
    return this.provisioning;
  }

  async status() {
    const config = await this.prefsView().catch(() => undefined);
    let modulesKnown = this.python;
    if (!modulesKnown && !this.provisioning) {
      // After a Host restart the in-memory handle is gone but the venv remains.
      const found = await findPython(PY_MODULES, { dir: this.cacheRoot }).catch(() => null);
      if (found && (await avPairWorks(found.executable))) {
        this.python = found;
        modulesKnown = found;
      }
    }
    const ffmpeg = await hasFfmpeg();
    return {
      pythonReady: Boolean(modulesKnown),
      pythonVersion: modulesKnown?.version ?? '',
      provisioning: Boolean(this.provisioning),
      provisionLog: this.provisionLog.slice(-25),
      ffmpeg,
      model: this.config.model,
      cacheRoot: this.cacheRoot,
      cookies: await fileSize(join(this.cacheRoot, 'cookies.txt')).then(Boolean),
      config,
    };
  }

  /**
   * Resolve the effective proxy preferences (SDD-0001 §3.2).
   * @returns {Promise<Awaited<ReturnType<typeof loadProxyPrefs>>>}
   */
  async prefs() {
    return loadProxyPrefs(this.cacheRoot, { modelEndpoint: DEFAULT_MODEL_ENDPOINT });
  }

  /** Panel-facing configuration summary (SDD-0001 §3.6). */
  async prefsView() {
    return describePrefs(await this.prefs());
  }

  /** Whether an installation is running, which freezes the proxy. */
  busyInstalling() {
    return Boolean(this.provisioning);
  }

  /** Write the plugin's own configuration file (SDD-0001 §3.5). */
  async prefsInput(patch) {
    if (this.busyInstalling()) throw new Error('install-in-progress：安装进行中，代理配置暂时不能修改，请等安装结束后再保存。');
    await writeConfig(this.cacheRoot, patch);
    this.configPreferences = Date.now();
    this.python = null;
    return this.prefsView();
  }

  /**
   * Ask the Host to reach the package index once (SDD-0001 §3.5).
   * @param {string} [candidate] an unsaved proxy value to test instead of the saved one
   */
  async proxyTest(candidate) {
    const prefs = await this.prefs();
    let proxy = prefs.url;
    if (typeof candidate === 'string') {
      const trimmed = candidate.trim();
      if (trimmed) {
        const parsed = parseProxy(trimmed);
        if (!parsed.ok) return { ok: false, reached: false, ms: 0, proxy: trimmed, error: `代理地址无效（${parsed.reason}）` };
        proxy = parsed.url;
      } else {
        proxy = '';
      }
    }
    const result = await testProxy({ proxy });
    return { ...result, proxy };
  }

  /** Save or clear the summary produced by the agent. */
  async saveSummary(videoId, summary) {
    const dir = await this.jobDir(videoId);
    if (summary === null) {
      await rm(join(dir, 'summary.json'), { force: true });
      return { ok: true };
    }
    const record = {
      ...summary,
      videoId,
      chapters: Array.isArray(summary.chapters)
        ? summary.chapters
            .map((chapter) => ({ ...chapter, start: Math.max(0, Math.round(Number(chapter.start) || 0)) }))
            .sort((left, right) => left.start - right.start)
        : [],
      updatedAt: Date.now(),
    };
    await writeJson(join(dir, 'summary.json'), record);
    await this.upsertHistory({ ...(await readJson(join(dir, 'meta.json'), {})), videoId, hasSummary: true });
    return record;
  }

  /** List and mutate the per-video notes attached from the panel. */
  async listNotes(videoId) {
    const dir = await this.jobDir(videoId);
    return readJson(join(dir, 'notes.json'), []);
  }

  async addNote(videoId, note) {
    const dir = await this.jobDir(videoId);
    const notes = await readJson(join(dir, 'notes.json'), []);
    const record = {
      id: randomUUID(),
      createdAt: Date.now(),
      start: note.start,
      end: note.end,
      quote: note.quote,
      text: note.text,
      kind: note.kind || 'question',
      answer: note.answer || '',
      style: note.style || '',
    };
    notes.push(record);
    await writeJson(join(dir, 'notes.json'), notes);
    return record;
  }

  async deleteNote(videoId, noteId) {
    const dir = await this.jobDir(videoId);
    const notes = (await readJson(join(dir, 'notes.json'), [])).filter((note) => note.id !== noteId);
    await writeJson(join(dir, 'notes.json'), notes);
    return { ok: true };
  }

  /**
   * Tell the panel which video the agent wants on screen.
   * @param {string} videoId
   */
  reveal(videoId) {
    this.revealed = { videoId, at: Date.now() };
    this.ctx.emit?.('vsp/reveal', { videoId });
  }

  /**
   * Answer a question about one video, optionally scoped to one cue.
   *
   * The panel and the `vsp_ask` tool both land here. The answer is grounded in
   * the cached transcript window passed to the caller's answering channel, so
   * no separate model call is invented here.
   * @param {{ input: string, question: string, quote?: string, start?: number, end?: number }} args
   * @param {(prompt: string) => Promise<string>} answer channel supplied by the caller
   * @returns {Promise<string>}
   */
  async askWithAgent(args, answer) {
    const video = await this.open(args.input);
    const transcript = video.transcript;
    if (!transcript) throw new Error('还没有转写，请先点击「开始转写」。');
    const start = Number(args.start ?? 0);
    const end = Number(args.end ?? start + 30);
    const window = transcript.cues.filter((cue) => cue.end >= start - 30 && cue.start <= end + 30);
    const excerpt = window.map((cue) => `[${clock(cue.start)}] ${cue.text}`).join('\n');
    const prompt = [
      `你在回答一个关于 B 站视频的问题。视频标题：${video.meta.title}`,
      args.quote ? `用户选中的原话（${clock(start)}）：${args.quote}` : `时间范围：${clock(start)} - ${clock(end)}`,
      '只依据下面这段转写稿作答，用中文，简洁，必要时引用时间点；转写稿没有说的不要编。',
      '',
      excerpt || '（这段没有转写内容）',
      '',
      `问题：${args.question}`,
    ].join('\n');
    if (!answer) throw new Error('当前会话没有可用的回答通道。');
    return answer(prompt);
  }

  /** Render a Markdown note for export; the panel writes it with the File System Access API. */
  async exportMarkdown(videoId) {
    const video = await this.getVideo(videoId);
    const meta = video.meta;
    if (!meta) throw new Error('视频信息不存在，请先转写。');
    const lines = [];
    const chapters = video.summary?.chapters ?? [];
    lines.push(`---`);
    lines.push(`title: "${String(meta.title).replace(/"/g, '\\"')}"`);
    lines.push(`owner: "${meta.owner}"`);
    lines.push(`bvid: ${meta.bvid}`);
    lines.push(`url: https://www.bilibili.com/video/${meta.bvid}`);
    lines.push(`duration: ${formatClock(meta.duration)}`);
    lines.push(`created: ${new Date().toISOString()}`);
    lines.push(`---`, '');
    lines.push(`# ${meta.title}`, '');
    lines.push(`- UP 主：${meta.owner}`);
    lines.push(`- 地址：https://www.bilibili.com/video/${meta.bvid}`);
    lines.push(`- 时长：${formatClock(meta.duration)}`);
    lines.push('');
    if (video.summary?.overview) {
      lines.push(`## 一句话总结`, '', video.summary.overview, '');
    }
    if (video.summary?.points?.length) {
      lines.push(`## 要点`, '');
      for (const point of video.summary.points) lines.push(`- ${point}`);
      lines.push('');
    }
    if (chapters.length || video.summary?.timeline?.length) {
      lines.push(`## 章节`, '');
      for (const chapter of chapters) {
        lines.push(`### [${formatClock(chapter.start)}](https://www.bilibili.com/video/${meta.bvid}?t=${chapter.start}) ${chapter.title}`, '');
        if (chapter.summary) lines.push(chapter.summary, '');
      }
      lines.push('');
    }
    if (video.reading) lines.push('', '> 阅读辅助笔记', '', video.reading, '');
    if (video.notes?.length) {
      lines.push('## 追问与批注', '');
      for (const note of video.notes) {
        lines.push(`### ${formatClock(note.start)} ${note.quote}`, '');
        lines.push(`**问：** ${note.text}`, '');
        if (note.answer) lines.push(`**答：** ${note.answer}`, '');
      }
    }
    return lines.join('\n');
  }
}

function clock(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  const pad = (value) => String(value).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
}

function historyEntry(meta) {
  return {
    videoId: meta.bvid ?? meta.videoId,
    title: meta.title,
    owner: meta.owner,
    cover: meta.cover,
    duration: meta.duration,
  };
}

function formatClock(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (value) => String(value).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

async function fileSize(path) {
  try {
    return (await stat(path)).size;
  } catch {
    return 0;
  }
}

/**
 * Spawn the transcription worker with long-lived pipes.
 *
 * The worker streams JSON lines for many minutes; transferring those handles to
 * an io_uring server throws before `spawn` ever runs, so a worker spawn inside
 * the Harness server's call graph needs `UV_USE_IO_URING=0` in this process.
 */
function spawnWorker(executable, args, onLine, env = process.env) {
  const { spawn } = childProcess;
  if (!spawn) throw new Error('vsp: node:child_process is unavailable');
  let child;
  try {
    child = spawn(executable, args, { stdio: ['ignore', 'pipe', 'pipe'], env });
  } catch (error) {
    if (error && error.code === 'ERR_INVALID_STATE' && String(error.message).includes('io_uring')) {
      throw new Error(
        '启动转写进程失败：Node 的 io_uring 无法把长时间运行子进程的管道交给 HTTP 服务。' +
          '请用环境变量 UV_USE_IO_URING=0 重启 DSH 后再试（这是 Node 运行时限制，不是转写环境的问题）。',
      );
    }
    throw error;
  }
  let buffer = '';
  child.stdout.on('data', (chunk) => {
    buffer += String(chunk);
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (line) onLine(line);
    }
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr = (stderr + String(chunk)).slice(-4000);
  });
  child.once('close', () => {
    if (stderr.trim()) onLine(`stderr: ${stderr.trim().split('\n').slice(-3).join(' | ')}`);
  });
  return child;
}

export { Service };
