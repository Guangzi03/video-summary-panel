/**
 * Plugin-owned configuration: the provisioning proxy and the model endpoint.
 *
 * This module reads and writes `<cacheRoot>/config.json` only. It never edits
 * the Harness `cordis` configuration and never installs a global dispatcher, so
 * Bilibili traffic stays direct (ADR-0002); the proxy reaches `pip` (as an
 * argument) and the transcription worker (through its environment).
 *
 * Specification: docs/sdd/0001-style-provisioning-proxy.md
 */

import { chmod, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createRequire } from 'node:module';

/** Default model download root; replaced by `modelEndpoint` when configured. */
export const DEFAULT_MODEL_ENDPOINT = 'https://hf-mirror.com';

/** Addresses the reachability probe may target (the package index the installer uses). */
const PROBE_URL = 'https://pypi.org/pypi/faster-whisper/json';

/** Environment variables read after the file, in this order. */
const ENV_KEYS = ['VSP_PROXY', 'HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy'];

/**
 * Validate and normalise a proxy entry.
 *
 * Accepts `host:port`, `http://host:port`, and `http://user:pass@host:port`.
 * An empty value is a valid "direct connection", reported as `empty`.
 * @param {string} text
 * @returns {{ ok: true, url: string } | { ok: false, reason: 'empty' | 'no-port' | 'bad-port' | 'bad-host' | 'scheme' }}
 */
export function parseProxy(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return { ok: false, reason: 'empty' };
  const schemeMatch = raw.match(/^([a-z][a-z0-9+.-]*):\/\//i);
  if (schemeMatch && !/^https?$/i.test(schemeMatch[1])) return { ok: false, reason: 'scheme' };
  const rest = schemeMatch ? raw.slice(schemeMatch[0].length) : raw;
  const slash = rest.search(/[/?#]/);
  const authority = slash < 0 ? rest : rest.slice(0, slash);
  if (!authority) return { ok: false, reason: 'bad-host' };
  const credentials = authority.includes('@') ? authority.slice(0, authority.lastIndexOf('@') + 1) : '';
  const hostPort = authority.slice(credentials.length);
  if (!hostPort) return { ok: false, reason: 'bad-host' };
  const colon = hostPort.lastIndexOf(':');
  if (colon < 0 || hostPort.slice(0, colon).endsWith(']')) return { ok: false, reason: 'no-port' };
  const host = hostPort.slice(0, colon);
  const port = hostPort.slice(colon + 1);
  if (!host || host === '[]') return { ok: false, reason: 'bad-host' };
  if (!/^\d{1,5}$/.test(port)) return { ok: false, reason: 'bad-port' };
  const portNumber = Number(port);
  if (portNumber < 1 || portNumber > 65535) return { ok: false, reason: 'bad-port' };
  return { ok: true, url: `http://${credentials}${host}:${portNumber}` };
}

/**
 * Hide credentials from any displayed proxy value.
 * @param {string} url
 * @returns {string}
 */
export function maskProxy(url) {
  const text = String(url ?? '');
  if (!text) return '';
  return text.replace(/^(https?:\/\/)([^@/]+)@/i, (_match, scheme, credentials) => {
    const user = credentials.split(':')[0];
    return `${scheme}${user}:***@`;
  });
}

/**
 * Read the plugin's configuration file, or an empty object.
 * @param {string} cacheRoot
 * @returns {Promise<Record<string, any>>}
 */
export async function readConfig(cacheRoot) {
  try {
    const text = await readFile(join(cacheRoot, 'config.json'), 'utf8');
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Merge a patch into the configuration file atomically, keeping unknown keys.
 *
 * `proxy: ""` clears the stored proxy. Invalid input rejects before anything is
 * written.
 * @param {string} cacheRoot
 * @param {{ proxy?: string, modelEndpoint?: string, [key: string]: unknown }} patch
 * @returns {Promise<Record<string, any>>} the saved document
 */
export async function writeConfig(cacheRoot, patch) {
  const current = await readConfig(cacheRoot);
  const next = { ...current };
  if (Object.prototype.hasOwnProperty.call(patch, 'proxy')) {
    const text = String(patch.proxy ?? '').trim();
    if (!text) {
      delete next.proxy;
    } else {
      const result = parseProxy(text);
      if (!result.ok) throw new Error(`代理地址无效（${result.reason}）：${text}`);
      next.proxy = { ...(current.proxy ?? {}), url: result.url };
    }
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'modelEndpoint')) {
    const endpoint = String(patch.modelEndpoint ?? '').trim();
    if (!endpoint) delete next.modelEndpoint;
    else if (!/^https?:\/\//i.test(endpoint)) throw new Error(`模型端点必须以 http(s):// 开头：${endpoint}`);
    else next.modelEndpoint = endpoint.replace(/\/+$/, '');
  }
  const path = join(cacheRoot, 'config.json');
  const temp = `${path}.${process.pid}.tmp`;
  await writeFile(temp, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 });
  await rename(temp, path);
  await chmod(path, 0o600).catch(() => {});
  return next;
}

/**
 * Resolve the effective proxy (§3.2 precedence).
 * @param {string} cacheRoot
 * @param {{ modelEndpoint?: string }} defaults
 * @param {Record<string, string | undefined>} [env]
 * @returns {Promise<{ url: string, source: string, masked: string, fileUrl?: string, invalid?: { value: string, reason: string }, modelEndpoint: string }>}
 */
export async function loadProxyPrefs(cacheRoot, defaults = {}, env = process.env) {
  const config = await readConfig(cacheRoot);
  const fileRaw = typeof config.proxy?.url === 'string' ? config.proxy.url : '';
  const fileParsed = fileRaw ? parseProxy(fileRaw) : { ok: false, reason: 'empty' };
  const fileUrl = fileParsed.ok ? fileParsed.url : '';
  const invalid = !fileParsed.ok && fileRaw ? { value: fileRaw, reason: fileParsed.reason } : undefined;
  const modelEndpoint = typeof config.modelEndpoint === 'string' && config.modelEndpoint
    ? config.modelEndpoint
    : defaults.modelEndpoint || DEFAULT_MODEL_ENDPOINT;

  const resolved = (url, source) => ({ url, source, masked: maskProxy(url), fileUrl, invalid, modelEndpoint });
  if (env.VSP_PROXY) {
    const parsed = parseProxy(env.VSP_PROXY);
    if (parsed.ok) return resolved(parsed.url, 'env-var');
  }
  if (fileUrl) return resolved(fileUrl, 'file');
  for (const key of ENV_KEYS) {
    const value = env[key];
    if (!value) continue;
    const parsed = parseProxy(value);
    if (parsed.ok) return resolved(parsed.url, 'env');
  }
  return resolved('', 'direct');
}

/**
 * Panel-facing summary of the resolved configuration.
 * @param {Awaited<ReturnType<typeof loadProxyPrefs>>} prefs
 */
export function describePrefs(prefs) {
  return {
    proxy: {
      url: prefs.url,
      source: prefs.source,
      masked: prefs.masked ?? maskProxy(prefs.url),
      editable: prefs.source !== 'env-var',
      fileUrl: maskProxy(prefs.fileUrl ?? ''),
    },
    modelEndpoint: prefs.modelEndpoint,
    ...(prefs.invalid ? { invalid: prefs.invalid } : {}),
  };
}

/**
 * Append the proxy to a pip invocation.
 * @param {string[]} args existing pip arguments (without the executable)
 * @param {string} proxy empty for a direct connection
 * @returns {string[]}
 */
export function pipArgsWithProxy(args, proxy) {
  return proxy ? [...args, '--proxy', proxy] : [...args];
}

/**
 * Split a configured requirement string into pip arguments.
 *
 * pip reads `"av<19"` inside a requirement as a version specifier once the
 * argument reaches it as a single argv entry, so `faster-whisper "av<19"`
 * becomes `faster-whisper`, `av<19` without a shell being involved.
 * @param {string | string[]} requirements
 * @returns {string[]}
 */
export function pipRequirementArgs(requirements) {
  const items = Array.isArray(requirements) ? requirements : String(requirements ?? '').split(/\s+(?=[^"']+$|')/);
  const args = [];
  for (const item of items) {
    const text = String(item).trim();
    const pinned = text.match(/^(\S+)\s+["']([^"']+)["']$/);
    if (pinned) args.push(pinned[1], pinned[2]);
    else if (text) args.push(text.replace(/^["']|["']$/g, ''));
  }
  return args;
}

/**
 * Environment for the transcription worker.
 *
 * Besides the model endpoint and the proxy (SDD-0001), this isolates every
 * HuggingFace write under the plugin's cache root and disables the `hf-xet`
 * transfer, whose reconstruction endpoint is a separate host that mirrors and
 * proxies do not serve (SDD-0002).
 * @param {Record<string, string | undefined>} base
 * @param {{ url?: string, modelEndpoint?: string, cacheRoot?: string }} prefs
 * @returns {Record<string, string | undefined>}
 */
export function workerEnv(base, prefs) {
  const env = {
    ...base,
    HF_ENDPOINT: prefs.modelEndpoint || DEFAULT_MODEL_ENDPOINT,
    HF_HUB_DISABLE_XET: '1',
    PYTHONUNBUFFERED: '1',
    PYTHONIOENCODING: 'utf-8',
    // Whisper on CPU: let CTranslate2 use the cores. Unset, it may take a single
    // thread and turn a long video into an apparently frozen job (SDD-0002).
    OMP_NUM_THREADS: String(Math.min(8, Math.max(2, Math.floor((globalThis.navigator?.hardwareConcurrency ?? 4) / 2)))),
  };
  if (prefs.cacheRoot) {
    env.HF_HOME = `${prefs.cacheRoot}/huggingface`;
    env.HF_HUB_CACHE = `${prefs.cacheRoot}/models`;
  }
  if (prefs.url) {
    env.HTTPS_PROXY = prefs.url;
    env.HTTP_PROXY = prefs.url;
    env.ALL_PROXY = prefs.url;
  }
  return env;
}

/**
 * Resolve `undici` from the Harness installation.
 *
 * The bundle has no `undici` dependency of its own; the Harness ships one, and
 * its `ProxyAgent` is what makes `fetch` honour a proxy. Without it a probe
 * would silently connect directly.
 * @returns {undefined | { ProxyAgent: new (url: string) => any }}
 */
export function resolveUndici() {
  const roots = [process.env.DSH_INSTALL_ROOT, '/usr/lib/node_modules/@deepseek-ai/dsh'].filter(Boolean);
  for (const root of roots) {
    try {
      const module = createRequire(`${root}/package.json`)('undici');
      if (module?.ProxyAgent) return module;
    } catch {
      /* try the next root */
    }
  }
  return undefined;
}

/**
 * Reach the package index through a candidate proxy (§3.5).
 *
 * With a proxy the request carries an undici `ProxyAgent` dispatcher, so a
 * proxy that refuses or black-holes the connection fails instead of being
 * bypassed. When `undici` cannot be resolved the result is an explicit failure
 * rather than a direct request that would look like a working proxy.
 * @param {{ proxy?: string }} options an unsaved candidate wins over the saved value
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<{ ok: boolean, reached: boolean, ms: number, error?: string }>}
 */
export async function testProxy(options, fetchImpl = fetch) {
  const started = Date.now();
  const proxy = String(options?.proxy ?? '');
  let init = { signal: AbortSignal.timeout(5000) };
  if (proxy) {
    const undici = resolveUndici();
    if (!undici) {
      return { ok: false, reached: false, ms: 0, error: '找不到 undici，无法经代理探测（该结果不代表代理不可用）' };
    }
    init = { ...init, dispatcher: new undici.ProxyAgent(proxy) };
  }
  try {
    const response = await fetchImpl(PROBE_URL, init);
    const ms = Date.now() - started;
    if (!response.ok) return { ok: false, reached: true, ms, error: `HTTP ${response.status}` };
    return { ok: true, reached: true, ms };
  } catch (error) {
    const cause = error && error.cause ? `（${error.cause.code ?? error.cause.message}）` : '';
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, reached: false, ms: Date.now() - started, error: `${message}${cause}` };
  }
}

/**
 * One log line describing the proxy used by an attempt (§3.7).
 * @param {{ url?: string, source?: string }} prefs
 */
export function proxyLogLine(prefs) {
  if (!prefs.url) return '网络：直连（未配置代理）';
  return `网络：经代理 ${maskProxy(prefs.url)}（来源 ${prefs.source ?? 'file'}）`;
}
