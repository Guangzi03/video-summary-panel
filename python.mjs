/**
 * Local Python acquisition.
 *
 * The panel prefers a Python that provides what the transcriber needs. It
 * tries, in order: `$VSP_PYTHON`, the venv it created earlier, the system
 * `python3`, then a self-contained micromamba from the jsDelivr/micromamba
 * `conda-forge` channel. Installing packages goes through pip or the system
 * package manager, and every failure carries the command that failed so the
 * panel can show a real explanation instead of a timeout.
 */

import { access, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { constants, existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';

// Provisioning builds its pip argv and error text through the proxy helpers
// (SDD-0007). These were called but never imported, so every first-run install
// died with `pipArgsWithProxy is not defined` before creating a venv.
import { maskProxy, pipArgsWithProxy, proxyLogLine } from './proxy.mjs';

const PY_PROBE = ['-c', 'import sys; print(sys.version_info[0], sys.version_info[1], sys.executable)'];

/**
 * Run a command, capturing output.
 * @param {string} command
 * @param {string[]} args
 * @param {{ cwd?: string, env?: Record<string, string>, onLine?: (line: string) => void, timeoutMs?: number, signal?: AbortSignal }} [options]
 * @returns {Promise<{ code: number, stdout: string, stderr: string }>}
 */
export function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      stdio: ['ignore', 'pipe', 'pipe'],
      signal: options.signal,
    });
    let stdout = '';
    let stderr = '';
    let timer;
    if (options.timeoutMs) {
      timer = setTimeout(() => child.kill('SIGKILL'), options.timeoutMs);
    }
    const feed = (chunk, sink) => {
      const text = String(chunk);
      sink === 'out' ? (stdout += text) : (stderr += text);
      if (options.onLine) {
        for (const line of text.split(/\r?\n/)) if (line.trim()) options.onLine(line.trim());
      }
    };
    child.stdout?.on('data', (chunk) => feed(chunk, 'out'));
    child.stderr?.on('data', (chunk) => feed(chunk, 'err'));
    child.once('error', (error) => {
      if (timer) clearTimeout(timer);
      reject(error);
    });
    child.once('close', (code) => {
      if (timer) clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

/**
 * Test a Python executable for the required modules.
 * @param {string} executable
 * @param {string[]} modules module names to import
 * @returns {Promise<{ ok: boolean, version: string, executable: string, missing: string[] }>}
 */
export async function probePython(executable, modules) {
  const version = await run(executable, PY_PROBE, { timeoutMs: 15000 }).catch(() => null);
  if (!version || version.code !== 0) {
    return { ok: false, version: '', executable: '', missing: modules };
  }
  const missing = [];
  for (const name of modules) {
    const probe = await run(executable, ['-c', `import ${name}`], { timeoutMs: 20000 }).catch(() => null);
    if (!probe || probe.code !== 0) missing.push(name);
  }
  const parts = version.stdout.trim().split(/\s+/);
  // The interpreter path comes from our own argument, never from the script's
  // stdout: a wrapper or a stubbed python can print anything there, and using
  // it as an executable path has happened once already (SDD-0002).
  const reported = parts.slice(2).join(' ');
  const executablePath = reported && existsSync(reported) ? reported : executable;
  return {
    ok: missing.length === 0,
    version: `${parts[0]}.${parts[1]}`,
    executable: executablePath,
    missing,
  };
}

/**
 * Find the first Python that satisfies the module list.
 * @param {string[]} modules
 * @param {{ dir: string }} options cache dir holding created venvs
 * @returns {Promise<{ executable: string, version: string, modules: string[] } | null>}
 */
export async function findPython(modules, options) {
  const candidates = [];
  if (process.env.VSP_PYTHON) candidates.push(process.env.VSP_PYTHON);
  for (const entry of await readdirSafe(options.dir)) {
    if (entry.startsWith('venv-')) candidates.push(join(options.dir, entry, 'bin', 'python'));
  }
  candidates.push('python3');
  for (const executable of candidates) {
    const result = await probePython(executable, modules);
    if (result.ok) return { executable: result.executable, version: result.version, modules };
  }
  return null;
}

async function readdirSafe(dir) {
  try {
    return await readdir(dir);
  } catch {
    return [];
  }
}

/**
 * Create a venv with the system Python and install requirements into it.
 * @param {{ dir: string, venvName?: string, modules: string[], pip: string[], proxy?: string, onLog?: (line: string) => void, signal?: AbortSignal }} options
 * @returns {Promise<{ executable: string, version: string, modules: string[] }>}
 */
export async function installVenv(options) {
  await mkdir(options.dir, { recursive: true });
  const venv = join(options.dir, options.venvName || 'venv-py3');
  const python = join(venv, 'bin', 'python');
  options.onLog?.('创建 Python 虚拟环境…');
  let made = await run('python3', ['-m', 'venv', venv], { timeoutMs: 120000, onLine: options.onLog });
  if (!(await exists(python))) {
    throw new Error(
      `无法创建 Python 虚拟环境（python3 -m venv 失败，退出码 ${made.code}）。` +
        `\n常见原因：本机 python3 缺少 venv 模块。Debian/Ubuntu 可执行：sudo apt install python3-venv` +
        `\n（stderr: ${made.stderr.trim().slice(-300)}）`,
    );
  }
  const pipArgs = pipArgsWithProxy(['-m', 'pip', 'install', '--disable-pip-version-check', '--progress-bar', 'off', '-q', ...options.pip], options.proxy);
  if (options.proxy) options.onLog?.(proxyLogLine({ url: options.proxy, source: 'config' }));
  let pip = await run(python, pipArgs, { timeoutMs: 1800000, onLine: options.onLog, signal: options.signal });
  if (pip.code !== 0) {
    options.onLog?.('首次安装失败，改用官方 PyPI 重试…');
    pip = await run(python, [...pipArgs, '--index-url', 'https://pypi.org/simple'], {
      timeoutMs: 1800000,
      onLine: options.onLog,
      signal: options.signal,
    });
  }
  if (pip.code !== 0) {
    throw new Error(
      `pip 安装失败（退出码 ${pip.code}）${options.proxy ? `，已尝试代理 ${maskProxy(options.proxy)}` : '，未配置代理'}：\n${pip.stderr.trim().slice(-800)}`,
    );
  }
  const result = await probePython(python, options.modules);
  if (!result.ok) throw new Error(`安装完成但缺少模块：${result.missing.join(', ')}`);
  return { executable: result.executable, version: result.version, modules: options.modules };
}

const MICROMAMBA_URLS = {
  'linux-amd64': 'https://micro.mamba.pm/api/micromamba/linux-64/latest',
  'darwin-arm64': 'https://micro.mamba.pm/api/micromamba/osx-arm64/latest',
  'darwin-x64': 'https://micro.mamba.pm/api/micromamba/osx-64/latest',
};

/**
 * Provision a self-contained micromamba environment with a workable Python,
 * faster-whisper and a CPU-only PyTorch.
 * @param {{ dir: string, modules: string[], proxy?: string, onLog?: (line: string) => void, signal?: AbortSignal }} options
 */
export async function installMicromamba(options) {
  const key = `${process.platform}-${process.arch}`;
  const url = MICROMAMBA_URLS[key];
  if (!url) throw new Error(`暂不支持自动安装：平台 ${key}`);
  await mkdir(options.dir, { recursive: true });
  const binDir = join(options.dir, 'bin');
  await mkdir(binDir, { recursive: true });
  const mamba = join(binDir, 'micromamba');
  options.onLog?.('下载 micromamba…');
  const archive = join(options.dir, 'micromamba.tar.bz2');
  await downloadFile(url, archive, options.onLog, options.proxy);
  options.onLog?.('解包 micromamba…');
  const untar = await run('tar', ['-xjf', archive, '-C', binDir, 'bin/micromamba'], { timeoutMs: 120000 });
  if (untar.code !== 0) throw new Error(`解包 micromamba 失败：${untar.stderr.slice(-300)}`);
  const root = join(options.dir, 'env');
  const env = { MAMBA_ROOT_PREFIX: root };
  options.onLog?.('创建 Python 3.11 环境（micromamba + conda-forge）…');
  const create = await run(
    mamba,
    ['create', '-y', '-p', join(root, 'py311'), '-c', 'conda-forge', '--override-channels', 'python=3.11', 'pip'],
    { env, timeoutMs: 900000, onLine: options.onLog, signal: options.signal },
  );
  if (create.code !== 0) throw new Error(`micromamba 创建环境失败：\n${create.stderr.slice(-600)}`);
  const python = join(root, 'py311', 'bin', 'python');
  const pipArgs = pipArgsWithProxy(['-m', 'pip', 'install', '--disable-pip-version-check', '--progress-bar', 'off', ...options.pip], options.proxy);
  if (options.proxy) options.onLog?.(proxyLogLine({ url: options.proxy, source: 'config' }));
  options.onLog?.('安装 faster-whisper…');
  const fw = await run(python, [...pipArgs, 'faster-whisper'], { timeoutMs: 1800000, onLine: options.onLog, signal: options.signal });
  if (fw.code !== 0) {
    throw new Error(
      `faster-whisper 安装失败${options.proxy ? `（已尝试代理 ${maskProxy(options.proxy)}）` : '（未配置代理）'}：\n${fw.stderr.slice(-600)}`,
    );
  }
  const result = await probePython(python, options.modules);
  if (!result.ok) throw new Error(`环境创建完成但缺少模块：${result.missing.join(', ')}`);
  return { executable: result.executable, version: result.version, modules: options.modules };
}

/**
 * Download an HTTP file to disk.
 * @param {string} url
 * @param {string} target
 * @param {(line: string) => void} [onLog]
 */
async function downloadFile(url, target, onLog, proxy) {
  if (proxy) onLog?.(`注意：micromamba 本体下载不支持经代理（${maskProxy(proxy)}）；若失败请改用系统 Python + venv 策略。`);
  const res = await fetch(url, { signal: AbortSignal.timeout(600000) });
  if (!res.ok) throw new Error(`下载失败 HTTP ${res.status}: ${url}`);
  const total = Number(res.headers.get('content-length') || 0);
  const reader = res.body.getReader();
  const chunks = [];
  let received = 0;
  let lastReport = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.byteLength;
    if (total && Date.now() - lastReport > 4000) {
      lastReport = Date.now();
      onLog?.(`下载中 ${(received / 1048576).toFixed(1)} / ${(total / 1048576).toFixed(1)} MB`);
    }
  }
  const merged = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  await writeFile(target, merged);
}

/**
 * Read a small text file, or undefined.
 * @param {string} path
 */
export async function readText(path) {
  try {
    return await readFile(path, 'utf8');
  } catch {
    return undefined;
  }
}

/**
 * Whether a path exists.
 * @param {string} path
 */
async function exists(path) {
  try {
    await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}
