/**
 * Bilibili REST access: URL parsing, video metadata, chapters, subtitle
 * discovery (with login), and the DASH audio stream URL.
 *
 * Nothing here writes persistent state; every call is a plain HTTPS request
 * against api.bilibili.com / api.bilibili.tv so the panel can work without
 * installing yt-dlp.
 */

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

/** Where cookies.txt and downloaded audio live; never exposed to the browser. */
export const CACHE_ROOT = process.env.VSP_CACHE_DIR || undefined;

/**
 * Persistent cache root. The panel must remember transcripts across Host
 * restarts, so the working directory is only a last resort.
 * @returns {string} an absolute directory path.
 */
export function defaultCacheRoot() {
  if (CACHE_ROOT) return CACHE_ROOT;
  const home = process.env.HOME || process.env.USERPROFILE;
  return home ? `${home}/.dsh/bili-summary-panel` : `${process.cwd()}/.dsh-bili-summary-panel`;
}

const API = 'https://api.bilibili.com';
const TIMEOUT_MS = 20000;

/**
 * Extract a BV/av identifier from any bilibili video URL or bare id.
 * @param {string} input
 * @returns {string | null} normalized id (`BV...` or `aid123`), or null.
 */
export function parseBiliId(input) {
  const text = String(input || '').trim();
  if (!text) return null;
  const bv = text.match(/BV[0-9A-Za-z]{10}/);
  if (bv) return bv[0];
  const av = text.match(/(?:^|[^0-9a-z])av(\d+)/i);
  if (av) return `aid${av[1]}`;
  // Short link: needs a redirect resolution, handled by the caller.
  if (/b23\.tv|bili2233\.cn/i.test(text)) return null;
  return null;
}

/**
 * Resolve b23.tv short links to their full URL.
 * @param {string} url
 * @returns {Promise<string>}
 */
export async function followShortLink(url) {
  const res = await fetch(url, {
    method: 'GET',
    redirect: 'follow',
    headers: { 'User-Agent': UA },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  return res.url || url;
}

/**
 * The Part a link asks for: `?p=3` opens P3, anything else means P1.
 * Read from the text rather than a URL object, because a bare BV id is not one.
 * @param {string} input
 * @returns {number} 1-based Part number, never below 1.
 */
export function parsePartFromUrl(input) {
  const match = String(input || '').match(/[?&]p=(\d+)/);
  const page = match ? Number(match[1]) : 1;
  return Number.isInteger(page) && page >= 1 ? page : 1;
}

/**
 * Cache identity for a Part: the BV for P1, `BV…_p<N>` otherwise, so Parts
 * never share a transcript (SDD-0003 §3.2).
 * @param {string} bvid
 * @param {number} [page]
 * @returns {string}
 */
export function cacheKey(bvid, page = 1) {
  const part = Number(page);
  return !Number.isInteger(part) || part <= 1 ? bvid : `${bvid}_p${part}`;
}

/**
 * The Part a container identity encodes: `BV…_p12` → 12, `BV…` → 1.
 *
 * Container identities are what the panel and the history index hand around, so
 * resolving them server-side is defence in depth for SDD-0004 §3.3: a caller
 * that sends one back still reaches the Part it names instead of P1.
 * @param {string} videoId
 * @returns {number} 1-based Part number, never below 1.
 */
export function pageFromCacheKey(videoId) {
  const match = String(videoId || '').match(/_p(\d+)$/);
  const page = match ? Number(match[1]) : 1;
  return Number.isInteger(page) && page >= 1 ? page : 1;
}

/**
 * Describe a video that has no `pages` array: one unnamed Part covering it all.
 * @param {number} duration
 */
export function singlePartPages(duration) {
  return [{ page: 1, part: '', duration: Number(duration) || 0 }];
}

/**
 * Normalize a `view` payload's Part list (SDD-0003 §3.1, A1).
 * `pages` is authoritative for playback and is what the DASH request accepts;
 * `ugc_season` sections can name Parts differently and are not used here.
 * @param {{ pages?: any[], duration?: number }} data
 * @param {number} [fallbackDuration]
 * @returns {Array<{ page: number, part: string, duration: number }>}
 */
export function parsePages(data, fallbackDuration) {
  const pages = Array.isArray(data?.pages) ? data.pages : [];
  if (!pages.length) return singlePartPages(fallbackDuration ?? data?.duration);
  return pages.map((entry, index) => ({
    page: Number(entry.page) || index + 1,
    part: String(entry.part ?? entry.title ?? ''),
    duration: Number(entry.duration) || 0,
  }));
}

/**
 * Normalize arbitrary user input into a BV/av id, following short links.
 * @param {string} input
 * @returns {Promise<string>} the normalized id.
 * @throws when the input is not a bilibili video reference.
 */
export async function resolveBiliId(input) {
  let id = parseBiliId(input);
  if (id) return id;
  if (/b23\.tv|bili2233\.cn/i.test(String(input))) {
    id = parseBiliId(await followShortLink(String(input).trim()));
    if (id) return id;
  }
  throw new Error('无法识别 B站 视频：请粘贴 BV 号或视频链接（example.com/BV1xx…）。');
}

/** @returns {Promise<string | undefined>} cookie header from cookies.txt, if present. */
async function cookieHeader() {
  if (!CACHE_ROOT) return undefined;
  try {
    const { readFile } = await import('node:fs/promises');
    const { join } = await import('node:path');
    const text = await readFile(join(CACHE_ROOT, 'cookies.txt'), 'utf8');
    const pairs = [];
    for (const line of text.split(/\r?\n/)) {
      if (!line || line.startsWith('#')) continue;
      const parts = line.split('\t');
      if (parts.length < 7) continue;
      const [, , domain, , , name, value] = parts;
      if (!/bilibili\.com$|\.bilibili\.com$/i.test(domain)) continue;
      pairs.push(`${name}=${value}`);
    }
    return pairs.length ? pairs.join('; ') : undefined;
  } catch {
    return undefined;
  }
}

/**
 * One authenticated-ish JSON GET against the Bilibili API.
 * @param {string} url
 * @param {{ params?: Record<string, string | number | undefined> }} [options]
 */
async function getJson(url, options = {}) {
  const target = new URL(url);
  for (const [key, value] of Object.entries(options.params ?? {})) {
    if (value !== undefined && value !== '') target.searchParams.set(key, String(value));
  }
  const cookie = await cookieHeader();
  const res = await fetch(target, {
    headers: {
      'User-Agent': UA,
      Referer: 'https://www.bilibili.com/',
      Accept: 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`B站接口返回 HTTP ${res.status}`);
  const body = await res.json();
  return body;
}

/**
 * Fetch video metadata, chapters and the list of available subtitle tracks.
 * @param {string} idi - normalized BV/av id.
 * @param {number} [requestedPage] - the Part to describe; clamped into range (SDD-0003)
 * @returns {Promise<{ bvid: string, cid: number, aid: number, title: string, owner: string, cover: string, duration: number, pages: Array<{ page: number, part: string, duration: number }>, page: number, pageTitle: string, pageDuration: number, chapters: Array<{ title: string, start: number }> }>}
 */
export async function fetchVideoMeta(idi, requestedPage = 1) {
  const params = idi.startsWith('aid') ? { aid: idi.slice(3) } : { bvid: idi };
  const view = await getJson(`${API}/x/web-interface/view`, { params });
  if (view.code !== 0 || !view.data) {
    throw new Error(`获取视频信息失败（code ${view.code}: ${view.message || '未知错误'}）`);
  }
  const data = view.data;
  const pages = parsePages(data, data.duration);
  // An out-of-range Part is clamped rather than refused: P99 of a 2-Part video
  // is a stale link, and the header then shows the real Part it opened.
  const page = Math.min(Math.max(1, Number(requestedPage) || 1), pages.length);
  const selected = pages[page - 1];
  const rawPage = Array.isArray(data.pages) ? data.pages[page - 1] : undefined;
  return {
    bvid: data.bvid,
    aid: data.aid,
    cid: rawPage?.cid,
    title: data.title,
    owner: data.owner?.name ?? '',
    cover: data.pic ?? '',
    duration: data.duration ?? 0,
    pages,
    page,
    pageTitle: selected.part,
    pageDuration: selected.duration,
    chapters: normalizeChapters(data),
  };
}

/**
 * Bilibili returns chapters either as `ugc_season` sections or as the
 * `view_points` field; normalize both into `{title,start}` seconds.
 * @param {any} data the `view` payload.
 */
export function normalizeChapters(data) {
  const points = data.view_points ?? data.chapters;
  if (Array.isArray(points) && points.length) {
    return points.map((point) => ({ title: String(point.content ?? point.title ?? ''), start: Number(point.from ?? point.start ?? 0) }));
  }
  const chapters = [];
  for (const section of data.ugc_season?.sections ?? []) {
    for (const episode of section.episodes ?? []) {
      chapters.push({ title: String(episode.title ?? ''), start: 0 });
    }
  }
  return chapters.slice(0, 1);
}

/**
 * List the subtitle tracks a logged-in session may read.
 * @param {string} bvid
 * @param {number} cid
 * @returns {Promise<Array<{ lan: string, lan_doc: string, url: string }>>}
 */
export async function listSubtitles(bvid, cid) {
  const body = await getJson(`${API}/x/player/wbi/v2`, { params: { bvid, cid } });
  // code -101 / -400 means not logged in; that is not fatal — ASR covers it.
  if (body.code !== 0 || !body.data) return [];
  const subtitles = body.data.subtitle?.subtitles ?? [];
  return subtitles
    .filter((item) => item && typeof item.subtitle_url === 'string' && item.subtitle_url.endsWith('.json'))
    .map((item) => ({
      lan: item.lan,
      lan_doc: item.lan_doc,
      url: item.subtitle_url.startsWith('//') ? `https:${item.subtitle_url}` : item.subtitle_url,
    }));
}

/**
 * Download and parse one subtitle track into timed cues.
 * @param {string} url
 * @returns {Promise<Array<{ start: number, end: number, text: string }>>}
 */
export async function fetchSubtitleCues(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Referer: 'https://www.bilibili.com/' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`字幕下载失败 HTTP ${res.status}`);
  const body = await res.json();
  const list = Array.isArray(body?.body) ? body.body : [];
  return list
    .map((item) => ({
      start: Number(item.from ?? 0),
      end: Number(item.to ?? 0),
      text: String(item.content ?? '').trim(),
    }))
    .filter((cue) => cue.text);
}

/**
 * Ask Bilibili for the DASH audio stream a logged-in session may play.
 * @param {string} bvid
 * @param {number} cid
 * @returns {Promise<string>} an audio URL served by the CDN.
 */
export async function fetchAudioUrl(bvid, cid) {
  const body = await getJson(`${API}/x/player/wbi/playurl`, {
    params: { bvid, cid, fnval: 16, fnver: 0, fourk: 0 },
  });
  if (body.code !== 0 || !body.data) {
    throw new Error(
      `获取音频流失败（code ${body.code}: ${body.message || '需要登录'}）。可在缓存目录放置 cookies.txt 后再试。`,
    );
  }
  const audios = body.data.dash?.audio ?? [];
  if (!audios.length) {
    throw new Error('该视频没有可用的 DASH 音轨；请在缓存目录配置 cookies.txt（需登录）。');
  }
  const best = audios.slice().sort((a, b) => (b.bandwidth ?? 0) - (a.bandwidth ?? 0))[0];
  const host = best.baseUrl || best.base_url;
  const backups = best.backupUrl || best.backup_url || [];
  if (!host) throw new Error('音频流地址为空');
  return { url: host, backups };
}
