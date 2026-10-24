/**
 * Audio preparation for transcription.
 *
 * Prefers ffmpeg when the Host PATH has it (fast, exact 16 kHz mono PCM).
 * Without ffmpeg it falls back to the bundled pure-JavaScript demuxer
 * (`mediabunny`), so a fresh machine still transcribes.
 */

import { mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Locate the ffmpeg binary on PATH without spawning a shell.
 * @returns {Promise<boolean>}
 */
export async function hasFfmpeg() {
  try {
    const { spawn } = await import('node:child_process');
    await new Promise((resolve, reject) => {
      const child = spawn('ffmpeg', ['-hide_banner', '-version'], { stdio: 'ignore' });
      child.once('error', reject);
      child.once('exit', (code) => (code === 0 ? resolve() : reject(new Error(`exit ${code}`))));
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Download a media URL into the job directory, streaming to disk and
 * reporting progress so a 20–40 minute audio file never looks frozen.
 * @param {string} url
 * @param {string} target file path
 * @param {string[]} backups fallback CDN urls
 * @param {{ onProgress?: (fraction: number, bytes: number) => void, signal?: AbortSignal }} [options]
 * @returns {Promise<number>} bytes written
 */
export async function downloadAudio(url, target, backups = [], options = {}) {
  const { createWriteStream } = await import('node:fs');
  const { pipeline } = await import('node:stream/promises');
  const { Readable } = await import('node:stream');
  let lastError;
  for (const candidate of [url, ...backups]) {
    try {
      const res = await fetch(candidate, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36',
          Referer: 'https://www.bilibili.com/',
          Origin: 'https://www.bilibili.com',
          Range: 'bytes=0-',
        },
        signal: AbortSignal.any([AbortSignal.timeout(600000), ...(options.signal ? [options.signal] : [])]),
      });
      if (!res.ok && res.status !== 206) throw new Error(`HTTP ${res.status}`);
      const total = Number(res.headers.get('content-length') || 0);
      let received = 0;
      if (!res.body) throw new Error('响应没有数据');
      const progress = new TransformStream({
        transform(chunk, controller) {
          received += chunk.byteLength;
          if (total) options.onProgress?.(Math.min(1, received / total), received);
          controller.enqueue(chunk);
        },
      });
      await pipeline(Readable.fromWeb(res.body.pipeThrough(progress)), createWriteStream(target));
      if (!received) throw new Error('下载内容为空');
      options.onProgress?.(1, received);
      return received;
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(`音频下载失败：${lastError?.message ?? '未知错误'}`);
}

/**
 * Convert any audio file into 16 kHz mono PCM16 WAV.
 * @param {string} input
 * @param {string} output
 * @param {(fraction: number) => void} [onProgress]
 */
export async function toWavWithFfmpeg(input, output, onProgress) {
  const { spawn } = await import('node:child_process');
  await new Promise((resolve, reject) => {
    const child = spawn(
      'ffmpeg',
      ['-hide_banner', '-loglevel', 'error', '-y', '-i', input, '-vn', '-ac', '1', '-ar', '16000', '-acodec', 'pcm_s16le', output],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.once('error', reject);
    child.once('exit', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg 转码失败 (${code}): ${stderr.slice(-400)}`))));
    onProgress?.(0.05);
  });
}

/**
 * Pure-JavaScript fallback: demux and decode with mediabunny, then write a
 * 16 kHz mono PCM16 WAV using Node's own WAV writer.
 * @param {string} input
 * @param {string} output path of the WAV to create
 */
export async function toWavWithJs(input, output) {
  const { Input, ALL_FORMATS, BlobSource, AudioBufferSink } = await import('mediabunny');
  const { readFile } = await import('node:fs/promises');
  const bytes = await readFile(input);
  const source = new Input({ formats: ALL_FORMATS, source: new BlobSource(new Blob([bytes])) });
  const track = await source.getPrimaryAudioTrack();
  if (!track) throw new Error('该文件没有音频轨道');
  const sink = new AudioBufferSink(track);
  const pieces = [];
  let total = 0;
  let nativeRate = 0;
  for await (const wrapped of sink.buffers()) {
    const data = wrapped.buffer.getChannelData(0);
    nativeRate ||= wrapped.buffer.sampleRate;
    pieces.push(data);
    total += data.length;
  }
  if (!total) throw new Error('音频解码结果为空');
  const samples = new Float32Array(total);
  let offset = 0;
  for (const piece of pieces) {
    samples.set(piece, offset);
    offset += piece.length;
  }
  // Linear resample to 16 kHz; Whisper is trained on 16 kHz mono speech.
  const rate = nativeRate || 16000;
  const outCount = Math.max(1, Math.round((total * 16000) / rate));
  const pcm = Buffer.alloc(outCount * 2);
  const step = rate / 16000;
  for (let index = 0; index < outCount; index += 1) {
    const position = index * step;
    const left = Math.floor(position);
    const right = Math.min(total - 1, left + 1);
    const mix = position - left;
    const value = Math.max(-1, Math.min(1, samples[left] * (1 - mix) + samples[right] * mix));
    pcm.writeInt16LE(Math.round(value * 32767), index * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16000, 24);
  header.writeUInt32LE(32000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  await writeFile(output, Buffer.concat([header, pcm]));
}

/**
 * Prepare a 16 kHz mono WAV next to the source file.
 * @param {string} sourcePath
 * @param {string} jobDir
 * @param {(fraction: number) => void} [onProgress]
 * @returns {Promise<string>} the WAV path
 */
export async function prepareWav(sourcePath, jobDir, onProgress) {
  await mkdir(jobDir, { recursive: true });
  const wav = join(jobDir, 'audio-16k.wav');
  if (await hasFfmpeg()) {
    await toWavWithFfmpeg(sourcePath, wav, onProgress);
    return wav;
  }
  await toWavWithJs(sourcePath, wav);
  onProgress?.(0.1);
  return wav;
}

/** Remove a directory's contents quietly. */
export async function cleanDir(dir) {
  try {
    await rm(dir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}

/**
 * Length of a PCM WAV in seconds, read from its own header (SDD-0003 §3.4).
 * Returns 0 for anything that is not a readable RIFF/WAVE file, which the
 * caller treats as "could not verify" rather than "truncated".
 * @param {string} path
 * @returns {Promise<number>}
 */
export async function wavDuration(path) {
  const { open } = await import('node:fs/promises');
  let handle;
  try {
    handle = await open(path, 'r');
    const header = Buffer.alloc(44);
    const { bytesRead } = await handle.read(header, 0, 44, 0);
    if (bytesRead < 44) return 0;
    if (header.toString('ascii', 0, 4) !== 'RIFF' || header.toString('ascii', 8, 12) !== 'WAVE') return 0;
    const byteRate = header.readUInt32LE(28);
    // Walk the chunk list instead of trusting a fixed 44-byte header: ffmpeg
    // inserts `LIST` chunks that push `data` further out.
    let offset = 12;
    const size = (await handle.stat()).size;
    while (offset + 8 <= size) {
      const id = Buffer.alloc(4);
      const length = Buffer.alloc(4);
      await handle.read(id, 0, 4, offset);
      await handle.read(length, 0, 4, offset + 4);
      const chunkSize = length.readUInt32LE(0);
      if (id.toString('ascii') === 'data') {
        const dataBytes = chunkSize === 0xffffffff ? size - offset - 8 : Math.min(chunkSize, size - offset - 8);
        return byteRate ? dataBytes / byteRate : 0;
      }
      offset += 8 + chunkSize + (chunkSize % 2);
    }
    return 0;
  } catch {
    return 0;
  } finally {
    await handle?.close().catch(() => {});
  }
}
