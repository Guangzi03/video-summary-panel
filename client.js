/**
 * Browser half of the Bilibili video-summary panel.
 *
 * Registers a right-Sidebar tab type ("B站总结"): paste a link, read the
 * uploader's subtitles or transcribe locally with faster-whisper, read a
 * timestamped summary beside a clickable transcript, keep the embedded
 * Bilibili player in sync, review history, ask about any selected cue, and
 * export a Markdown note. Summaries are written by the agent through the
 * `vsp_save_summary` tool and shown here after a light poll.
 */
window.__ModuleLoader__.load({
  id: 'bili-video-summary-panel',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useRef, useMemo, useCallback, useSyncExternalStore } = React;

    const TAB_ID = 'bili-video-summary-panel';
    const TAB_KIND = 'bili-summary';
    const API = '/dsh-bili-summary';
    const PLAYER_ORIGIN = 'https://player.bilibili.com';
    const ACCENT = 'var(--dsw-alias-brand-primary)';
    const POLL_MS = 6000;

    /**
     * Turn a cache identity back into a reference that names its Part.
     *
     * The link box holds `BV…` / `BV…_p12` because that is what the Agent
     * prompt needs, but a bare identity carries no Part: every Host call that
     * re-resolves it (open, transcribe) would silently mean P1. Anywhere the
     * panel sends the current selection back, send this instead.
     * @param {string} videoId cache identity
     * @param {number} [page] 1-based Part on screen
     * @returns {string} `BV…` for P1, `BV…?p=N` otherwise
     */
    function partRef(videoId, page) {
      const base = String(videoId || '').replace(/_p\d+$/, '');
      const part = Number(page);
      if (!base) return '';
      return Number.isInteger(part) && part > 1 ? `${base}?p=${part}` : base;
    }

    /**
     * The reference for a loaded video, i.e. `partRef` applied to whatever
     * shape the Host just returned (SDD-0004 §3.1). Every round trip — the link
     * box, a transcribe request, the agent prompt — goes through this one
     * function so a new call site cannot quietly send a bare identity again.
     * @param {{ videoId?: string, page?: number } | null} meta
     * @returns {string}
     */
    function referenceFor(meta) {
      if (!meta) return '';
      return partRef(meta.videoId || meta.bvid || '', meta.page);
    }

    /**
     * One row of the 分P picker (SDD-0004 §3.7). The prefix depends on the
     * locale, so it is composed here instead of pasting two COPY fragments
     * around a number: the old copy produced a dangling `第` and a doubled
     * `Part`.
     * @param {'zh'|'en'} locale
     * @param {number} page
     * @param {number} total
     * @param {string} title
     * @param {string} time an already formatted `m:ss`
     */
    function partOptionLabel(locale, page, total, title, time) {
      const head = locale === 'en' ? `Part ${page}/${total}` : `分P ${page}/${total}`;
      return `${head} · ${title || ''} · ${time}`.replace(/·\s+·/g, '·');
    }

    /* ------------------------------------------------------------------ */
    /* copy                                                                */
    /* ------------------------------------------------------------------ */

    const COPY = {
      zh: {
        tabTitle: 'B站总结',
        guideTitle: 'B站总结',
        guideDescription: '粘贴链接，读官方字幕或本机转写，看带时间戳的总结',
        inputPlaceholder: '粘贴 B站 链接或 BV 号（Ctrl+V 自动打开）',
        open: '打开',
        transcribe: '开始转写',
        retranscribe: '重新转写',
        export: '导出',
        askAgent: '让 Agent 总结',
        overview: '一句话总结',
        points: '要点',
        chapters: '章节',
        transcript: '字幕稿',
        notes: '追问',
        history: '历史',
        status: '状态',
        emptyTitle: '粘贴一个 B站 视频链接开始',
        emptyHint: '20–40 分钟的视频最合适：先取官方字幕，没有就在本机转写。',
        needTranscript: '还没有字幕稿',
        needTranscriptHint: '点「开始转写」：有官方字幕直接读取，没有则下载音频在本机转写。',
        ask: '追问',
        askPlaceholder: '针对这段字幕提问，例如：这一段说的结论是什么？',
        askSend: '提问',
        askInChat: '在对话中问',
        askThinking: '思考中…',
        askEmpty: '还没有追问',
        askEmptyHint: '在「字幕稿」里点任意一句右边的「追问」，回答会保存到这里。',
        noSummary: '还没有总结',
        noSummaryHint: '点「让 Agent 总结」：Agent 会读这份字幕稿，并把带时间戳的总结写回面板。',
        sourceSubtitle: '官方字幕',
        sourceAsr: '本地转写',
        searchTranscript: '在字幕里搜索',
        noMatch: '没有匹配的字幕',
        copy: '复制',
        copied: '已复制',
        embed: '站内播放',
        openSite: '在 B站 打开',
        ready: '转写环境已就绪',
        notReady: '转写环境未安装',
        notReadyHint: '首次转写会自动创建虚拟环境并安装 faster-whisper（约 5–10 分钟）。',
        present: '已具备',
        absent: '缺少',
        refresh: '刷新',
        noHistory: '还没有历史',
        noHistoryHint: '打开或转写过的视频会出现在这里；字幕与总结已缓存，不会重复转写。',
        queued: '排队中',
        error: '出错了',
        dismiss: '知道了',
        sent: '已发送给 Agent',
        filled: '提示已填入输入框',
        delete: '删除',
        log: '任务日志',
        progress: '进度',
        cueCount: '句',
        playerHint: '点字幕跳转；播放器若未同步，用「在 B站 打开」定位。',
        proxyTitle: '安装代理',
        proxyHint: '仅用于 faster-whisper 安装与模型下载，B站 流量仍走直连。保存后对下一次安装生效。',
        proxyPlaceholder: '127.0.0.1:7890',
        proxySave: '保存',
        proxyTest: '保存并探测',
        proxyTesting: '探测中…',
        proxyDirect: '未设置（直连）',
        proxySaved: '已保存，将在下一次安装时生效',
        proxyOverride: '环境变量覆盖',
        proxyReachable: '可达',
        proxyUnreachable: '不可达',
        proxyInvalid: '地址无效',
        proxyInstallNow: '保存并用此代理安装',
        installing: '正在安装转写环境…',
        installingHint: '首次安装会创建虚拟环境并下载 faster-whisper，可能需要几分钟。',
        staleHost: '当前运行的 Harness 还是旧版本，代理路由尚未生效；请重启 DSH 后再试。',
        modelDownloadHint: '模型下载失败：多见于 HuggingFace 的 xet 通道（cas-server.xethub.hf.co）不走代理或被镜像拒绝。可在「状态」页把代理填好并重试；仍失败时，把模型目录放到本地并设置环境变量 VSP_MODEL_DIR 指向它即可跳过下载。',
        probeViaProxy: '探测经代理',
        partPickerLabel: '分P',
      },
      en: {
        tabTitle: 'Bilibili summary',
        guideTitle: 'Bilibili summary',
        guideDescription: 'Paste a link: uploader subtitles or local transcription, then a timed summary',
        inputPlaceholder: 'Paste a Bilibili link or BV id (Ctrl+V opens it)',
        open: 'Open',
        transcribe: 'Transcribe',
        retranscribe: 'Transcribe again',
        export: 'Export',
        askAgent: 'Summarise with agent',
        overview: 'Summary',
        points: 'Key points',
        chapters: 'Chapters',
        transcript: 'Transcript',
        notes: 'Questions',
        history: 'History',
        status: 'Status',
        emptyTitle: 'Paste a Bilibili video link to begin',
        emptyHint: 'Best for 20–40 minute videos: uploader subtitles first, local transcription otherwise.',
        needTranscript: 'No transcript yet',
        needTranscriptHint: 'Start transcription: uploader subtitles are read directly, otherwise the audio is transcribed locally.',
        ask: 'Ask',
        askPlaceholder: 'Ask about this line, e.g. what is the conclusion here?',
        askSend: 'Ask',
        askInChat: 'Ask in chat',
        askThinking: 'Thinking…',
        askEmpty: 'No questions yet',
        askEmptyHint: 'Use "Ask" beside any transcript line; answers are saved here.',
        noSummary: 'No summary yet',
        noSummaryHint: 'Click "Summarise with agent": the agent reads the transcript and writes a timed summary back into the panel.',
        sourceSubtitle: 'Uploader subtitles',
        sourceAsr: 'Local transcription',
        searchTranscript: 'Search the transcript',
        noMatch: 'No matching lines',
        copy: 'Copy',
        copied: 'Copied',
        embed: 'Embedded player',
        openSite: 'Open on Bilibili',
        ready: 'Transcription environment ready',
        notReady: 'Transcription environment not installed',
        notReadyHint: 'The first transcription creates a virtual environment and installs faster-whisper (about 5–10 minutes).',
        present: 'present',
        absent: 'missing',
        refresh: 'Refresh',
        noHistory: 'No history yet',
        noHistoryHint: 'Videos you open or transcribe appear here; transcripts and summaries are cached.',
        queued: 'Queued',
        error: 'Something went wrong',
        dismiss: 'Dismiss',
        sent: 'Sent to the agent',
        filled: 'Prompt filled into the composer',
        delete: 'Delete',
        log: 'Job log',
        progress: 'Progress',
        cueCount: 'lines',
        playerHint: 'Click a line to seek; if the player does not follow, use "Open on Bilibili".',
        proxyTitle: 'Install proxy',
        proxyHint: 'Used only for faster-whisper installation and model downloads; Bilibili traffic stays direct. A saved value applies to the next installation.',
        proxyPlaceholder: '127.0.0.1:7890',
        proxySave: 'Save',
        proxyTest: 'Save & test',
        proxyTesting: 'Testing…',
        proxyDirect: 'Not set (direct)',
        proxySaved: 'Saved; applies to the next installation',
        proxyOverride: 'overridden by environment',
        proxyReachable: 'reachable',
        proxyUnreachable: 'unreachable',
        proxyInvalid: 'invalid address',
        proxyInstallNow: 'Save and install with this proxy',
        installing: 'Installing the transcription environment…',
        installingHint: 'The first install creates a virtual environment and downloads faster-whisper; this can take a few minutes.',
        staleHost: 'The running Harness is still on the previous version, so the proxy routes are not active. Restart DSH and try again.',
        modelDownloadHint: 'The model download failed. This is usually HuggingFace Xet (cas-server.xethub.hf.co) not going through the proxy or being rejected by the mirror. Set the proxy on the Status page and retry; if it still fails, place the model locally and point VSP_MODEL_DIR at it to skip the download.',
        probeViaProxy: 'probed via proxy',
        partPickerLabel: 'Part',
      },
    };

    /* ------------------------------------------------------------------ */
    /* helpers                                                             */
    /* ------------------------------------------------------------------ */

    function clock(seconds) {
      const total = Math.max(0, Math.floor(Number(seconds) || 0));
      const hours = Math.floor(total / 3600);
      const minutes = Math.floor((total % 3600) / 60);
      const secs = total % 60;
      const pad = (value) => String(value).padStart(2, '0');
      return hours ? `${hours}:${pad(minutes)}:${pad(secs)}` : `${minutes}:${pad(secs)}`;
    }

    function bvOf(input) {
      const match = String(input || '').match(/BV[0-9A-Za-z]{10}/);
      return match ? match[0] : '';
    }

    /**
     * Header line for the Part in scope (SDD-0003 G1, A7).
     * A multi-Part video says `分P 2/3 · 本 P 10:40 · 全集 32:46`; a single-Part
     * video says nothing, because "Part 1/1" is noise next to a plain duration.
     * @param {{ pages?: any[], page?: number, pageDuration?: number, duration?: number }} meta
     * @param {'zh'|'en'} locale
     * @returns {string} an empty string when the video has one Part.
     */
    function partLabel(meta, locale) {
      if (!meta || !Array.isArray(meta.pages) || meta.pages.length <= 1) return '';
      const page = Number(meta.page) || 1;
      const total = meta.pages.length;
      const current = meta.pages[page - 1] || {};
      const pageSeconds = Number(meta.pageDuration || current.duration || 0);
      const totalSeconds = Number(meta.duration || 0);
      if (locale === 'en') {
        return `Part ${page}/${total} · this part ${clock(pageSeconds)} · full ${clock(totalSeconds)}`;
      }
      return `分P ${page}/${total} · 本 P ${clock(pageSeconds)} · 全集 ${clock(totalSeconds)}`;
    }

    async function api(path, options) {
      const response = await fetch(`${API}${path}`, {
        method: options && options.method ? options.method : 'GET',
        headers: options && options.body ? { 'content-type': 'application/json' } : undefined,
        body: options && options.body ? JSON.stringify(options.body) : undefined,
      });
      const payload = await response.json().catch(() => ({ ok: false, error: `HTTP ${response.status}` }));
      if (!payload.ok) {
        // 404/405 on a route this panel knows means the Host has not reloaded
        // since the plugin update; say so instead of failing silently.
        if (response.status === 404 || response.status === 405) {
          throw new Error(`${payload.error || `HTTP ${response.status}`}\n（提示：若刚更新过插件，请重启 DSH；当前运行的进程仍使用旧版本的路由。）`);
        }
        throw new Error(payload.error || `HTTP ${response.status}`);
      }
      return payload;
    }

    function summarizePrompt(meta) {
      // Must name the Part on screen (SDD-0004 G2): a bare `BV…_p12` is read by
      // the Host as P1, so the user would get a summary of the wrong Part.
      const reference = referenceFor(meta);
      const part = meta && Number(meta.page) > 1 ? `（第 ${meta.page} P${meta.pages && meta.pages[meta.page - 1] ? `「${meta.pages[meta.page - 1].part}」` : ''}）` : '';
      return (
        `请用 vsp_transcript 打开并总结这个 B站 视频：${reference}${part}。` +
        '通读字幕稿后，用 vsp_save_summary 把带时间戳的总结写进「B站总结」面板：' +
        '一句话结论、5–12 条要点、按内容分段的章节（start 用字幕里真实出现的时间点）。' +
        '不要编造字幕里没有的内容。'
      );
    }

    /* ------------------------------------------------------------------ */
    /* styles: theme tokens only                                           */
    /* ------------------------------------------------------------------ */

    const CSS = `
.vsp-root{position:relative;display:flex;flex-direction:column;height:100%;min-height:0;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.55}
.vsp-top{display:flex;gap:6px;padding:10px 12px 8px;align-items:center}
.vsp-input{flex:1;min-width:0;height:30px;padding:0 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-size:13px;font-family:inherit;outline:none}
.vsp-input:focus{border-color:${ACCENT}}
.vsp-btn{display:inline-flex;align-items:center;justify-content:center;gap:4px;height:30px;padding:0 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-size:13px;font-family:inherit;cursor:pointer;white-space:nowrap}
.vsp-btn:hover:not([disabled]){background:var(--dsw-alias-bg-layer-2)}
.vsp-btn:focus-visible{outline:2px solid ${ACCENT};outline-offset:1px}
.vsp-btn[disabled]{opacity:.45;cursor:default}
.vsp-btn.primary{background:${ACCENT};color:var(--dsw-alias-bg-base);border-color:transparent}
.vsp-btn.ghost{border-color:transparent;background:transparent;color:var(--dsw-alias-label-secondary)}
.vsp-btn.ghost:hover:not([disabled]){color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-2)}
.vsp-btn.small{height:24px;padding:0 8px;font-size:12px;border-radius:6px}
.vsp-tabs{display:flex;gap:2px;padding:0 10px;border-bottom:1px solid var(--dsw-alias-border-l1)}
.vsp-tab{padding:7px 9px;font-size:12.5px;font-family:inherit;color:var(--dsw-alias-label-secondary);cursor:pointer;border:0;border-bottom:2px solid transparent;background:none}
.vsp-tab[data-active="true"]{color:var(--dsw-alias-label-primary);border-bottom-color:${ACCENT}}
.vsp-body{flex:1;min-height:0;overflow:auto;padding:12px;scroll-behavior:smooth}
.vsp-card{border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1);padding:10px 12px;margin-bottom:10px}
.vsp-meta{display:flex;gap:10px;align-items:flex-start}
.vsp-cover{width:96px;height:60px;border-radius:8px;object-fit:cover;background:var(--dsw-alias-bg-layer-2);flex:none}
.vsp-title{font-size:13.5px;font-weight:600;line-height:1.4;margin:0 0 2px;word-break:break-word}
.vsp-sub{color:var(--dsw-alias-label-secondary);font-size:12px;word-break:break-word}
.vsp-parts{display:flex;gap:6px;align-items:center;margin-top:6px}
.vsp-select{flex:1;min-width:0;height:26px;padding:0 6px;border-radius:6px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-size:12px;font-family:inherit;outline:none}
.vsp-select:focus{border-color:${ACCENT}}
.vsp-select[disabled]{opacity:.55}
.vsp-actions{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
.vsp-progress{height:4px;border-radius:2px;background:var(--dsw-alias-bg-layer-2);overflow:hidden;margin-top:8px}
.vsp-progress>i{display:block;height:100%;background:${ACCENT};transition:width .4s ease}
.vsp-status{font-size:12px;color:var(--dsw-alias-label-secondary);margin-top:6px;display:flex;gap:6px;align-items:center}
.vsp-dot{width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-state-idle-primary);flex:none}
.vsp-dot.live{background:${ACCENT};animation:vsp-pulse 1.2s infinite}
@keyframes vsp-pulse{0%,100%{opacity:1}50%{opacity:.35}}
.vsp-h{font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary);margin:0 0 6px}
.vsp-points{margin:0;padding-left:18px}
.vsp-points li{margin-bottom:5px}
.vsp-chip{display:inline-flex;align-items:center;gap:4px;padding:1px 7px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-size:11.5px;white-space:nowrap}
.vsp-cue{display:flex;gap:8px;padding:5px 6px;border-radius:8px;cursor:pointer;border:1px solid transparent;align-items:flex-start}
.vsp-cue:hover{background:var(--dsw-alias-bg-layer-2)}
.vsp-cue[data-selected="true"]{border-color:${ACCENT};background:var(--dsw-alias-bg-layer-2)}
.vsp-cue[data-live="true"] .vsp-time{color:${ACCENT};font-weight:600}
.vsp-time{flex:none;width:46px;font-variant-numeric:tabular-nums;font-size:11.5px;color:var(--dsw-alias-label-secondary);padding-top:1px}
.vsp-text{min-width:0;word-break:break-word;flex:1}
.vsp-cue-side{display:flex;flex-direction:column;gap:2px;align-items:flex-end;flex:none}
.vsp-ask{margin:4px 6px 10px 58px;display:flex;flex-direction:column;gap:6px}
.vsp-textarea{width:100%;min-height:58px;resize:vertical;border-radius:8px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);padding:6px 8px;font:inherit;outline:none}
.vsp-textarea:focus{border-color:${ACCENT}}
.vsp-answer{border-left:2px solid ${ACCENT};padding:2px 0 2px 8px;white-space:pre-wrap}
.vsp-empty{text-align:center;color:var(--dsw-alias-label-secondary);padding:28px 14px}
.vsp-empty b{display:block;color:var(--dsw-alias-label-primary);font-size:13.5px;margin-bottom:6px}
.vsp-error{border:1px solid var(--dsw-alias-state-error-primary);border-radius:10px;padding:8px 10px;margin-bottom:10px;white-space:pre-wrap;font-size:12px}
.vsp-log{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px;color:var(--dsw-alias-label-secondary);max-height:140px;overflow:auto;white-space:pre-wrap}
.vsp-row{display:flex;align-items:center;gap:8px}
.vsp-grow{flex:1;min-width:0}
.vsp-hit{display:block;width:100%;text-align:left;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);border-radius:10px;padding:8px 10px;margin-bottom:8px;cursor:pointer;color:inherit;font-family:inherit;font-size:13px}
.vsp-hit:hover{background:var(--dsw-alias-bg-layer-2)}
.vsp-hit[data-active="true"]{border-color:${ACCENT}}
.vsp-hit-title{font-size:12.5px;font-weight:600;display:block;word-break:break-word}
.vsp-player{position:relative;width:100%;aspect-ratio:16/9;border-radius:10px;overflow:hidden;background:var(--dsw-alias-bg-layer-2);margin-bottom:10px}
.vsp-player iframe{position:absolute;inset:0;width:100%;height:100%;border:0}
.vsp-toast{position:absolute;right:14px;bottom:12px;z-index:5;box-shadow:0 4px 14px rgba(0,0,0,.2)}
.vsp-guide-entry{display:flex;flex-direction:column;gap:2px;width:100%;text-align:left;padding:10px 12px;border-radius:10px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-family:inherit;cursor:pointer}
.vsp-guide-entry:hover{background:var(--dsw-alias-bg-layer-2)}
.vsp-guide-title{font-size:13px;font-weight:600}
`;

    /* ------------------------------------------------------------------ */
    /* controls                                                            */
    /* ------------------------------------------------------------------ */

    function Button(props) {
      const { children, variant, small, ...rest } = props;
      const classes = ['vsp-btn'];
      if (variant) classes.push(variant);
      if (small) classes.push('small');
      return h('button', { type: 'button', className: classes.join(' '), ...rest }, children);
    }

    function Chip(props) {
      return h('span', { className: 'vsp-chip', ...props.rest }, props.children);
    }

    function ErrorCard(props) {
      if (!props.error) return null;
      return h(
        'div',
        { className: 'vsp-error', role: 'alert' },
        h('div', { className: 'vsp-row' }, h('b', { className: 'vsp-grow' }, props.t('error')), h(Button, { small: true, variant: 'ghost', onClick: props.onDismiss }, props.t('dismiss'))),
        props.error,
      );
    }

    /* ------------------------------------------------------------------ */
    /* player bridge                                                       */
    /* ------------------------------------------------------------------ */

    function Player(props) {
      const { videoId, playerRef, onTime, page } = props;
      // The player must show the Part whose transcript is on screen, otherwise
      // "click a cue to seek" jumps to the wrong minute (SDD-0003 G2).
      const part = Number(page) || 1;
      const src = `${PLAYER_ORIGIN}/player.html?bvid=${encodeURIComponent(videoId)}&page=${part}&autoplay=0&danmaku=0&high_quality=1`;
      useEffect(() => {
        let ready = false;
        function onMessage(event) {
          if (event.origin !== PLAYER_ORIGIN) return;
          let data = event.data;
          if (typeof data === 'string') {
            try {
              data = JSON.parse(data);
            } catch {
              return;
            }
          }
          if (!data || typeof data !== 'object') return;
          if (data.event === 'video_media_loaded') ready = true;
          if (ready && (data.event === 'video_media_playing' || data.event === 'video_media_player_stop')) {
            const seconds = Number(data.time ?? (data.data && data.data.seconds));
            if (Number.isFinite(seconds)) onTime(seconds);
          }
        }
        window.addEventListener('message', onMessage);
        return () => window.removeEventListener('message', onMessage);
      }, [onTime]);
      return h('div', { className: 'vsp-player' }, h('iframe', { ref: playerRef, src, allow: 'autoplay; fullscreen; picture-in-picture', allowFullscreen: true, title: 'bilibili player' }));
    }

    /* ------------------------------------------------------------------ */
    /* panel                                                               */
    /* ------------------------------------------------------------------ */

    function Panel(props) {
      const t = props.t;
      const locale = props.locale === 'en' ? 'en' : 'zh';
      const session = props.session;
      const [input, setInput] = useState('');
      const [video, setVideo] = useState(null);
      const [tab, setTab] = useState('summary');
      const [job, setJob] = useState(null);
      const [error, setError] = useState('');
      const [status, setStatus] = useState(null);
      const [history, setHistory] = useState([]);
      const [selected, setSelected] = useState(null);
      const [askDraft, setAskDraft] = useState('');
      const [asking, setAsking] = useState(false);
      const [search, setSearch] = useState('');
      const [liveTime, setLiveTime] = useState(0);
      const [notes, setNotes] = useState([]);
      const [toast, setToast] = useState('');
      const [opening, setOpening] = useState(false);
      const [proxyInput, setProxyInput] = useState('');
      const [proxyBusy, setProxyBusy] = useState(false);
      const [proxyResult, setProxyResult] = useState(null);
      const playerRef = useRef(null);
      const playerReadyRef = useRef(false);

      const videoId = (video && video.meta && video.meta.videoId) || '';
      const transcript = (video && video.transcript) || null;
      const summary = (video && video.summary) || null;
      const blocked = Boolean(job && (job.state === 'queued' || job.state === 'running'));
      /** The proxy cannot change while an installation runs (SDD-0001 §3.5). */
      const proxyFrozen = Boolean(blocked || (status && status.provisioning));
      const cues = useMemo(() => {
        if (transcript) return transcript.cues;
        if (blocked && job && job.cues) return job.cues;
        return [];
      }, [transcript, blocked, job]);

      const flash = useCallback((message) => {
        setToast(message);
        setTimeout(() => setToast(''), 1800);
      }, []);

      async function refreshStatus() {
        try {
          const next = await api('/status');
          setStatus(next);
          setProxyInput((current) => (current === '' ? (next.config?.proxy?.masked ?? '') : current));
        } catch {
          /* decorative */
        }
      }

      async function saveProxy(withTest, reinstall) {
        setProxyBusy(true);
        setProxyResult(null);
        try {
          const saved = await api('/proxy-prefs', { method: 'POST', body: { proxy: proxyInput } });
          setStatus((previous) => ({ ...(previous ?? {}), config: saved.config }));
          if (withTest) {
            const result = await api('/proxy-test', { method: 'POST', body: { proxy: proxyInput } });
            setProxyResult(result);
            if (!result.ok) throw new Error(`${t('proxyUnreachable')}：${result.error ?? ''}`);
            setToast(`${t('probeViaProxy')} · ${t('proxyReachable')} ${result.ms} ms`);
          } else {
            setToast(t('proxySaved'));
          }
          setTimeout(() => setToast(''), 2400);
          if (reinstall) await startTranscription(true);
        } catch (problem) {
          setError(problem.message);
        } finally {
          setProxyBusy(false);
        }
      }

      async function refreshHistory() {
        try {
          setHistory((await api('/history')).videos || []);
        } catch {
          /* ignore */
        }
      }

      const loadVideo = useCallback(
        async (reference) => {
          const payload = await api('/open', { method: 'POST', body: { input: reference } });
          setVideo(payload);
          if (payload.meta && payload.meta.videoId) {
            // The box must name the Part that is on screen (SDD-0004 §3.2):
            // a bare identity here discards a picker selection on the next
            // "打开" or post-job refresh.
            setInput(referenceFor(payload.meta));
            const notePayload = await api(`/notes?videoId=${encodeURIComponent(payload.meta.videoId)}`).catch(() => ({ notes: [] }));
            setNotes(notePayload.notes || []);
          }
          return payload;
        },
        [],
      );

      /**
       * Read the job for a video. A response without a job never clears one that
       * is still running: an old Host, a race, or a failed request must not make
       * a live transcription look like nothing happened.
       */
      const refreshJob = useCallback(async (id) => {
        if (!id) return null;
        try {
          const payload = await api(`/job?videoId=${encodeURIComponent(id)}`);
          const next = payload.job || null;
          setJob((previous) => {
            if (next) return next;
            return previous && (previous.state === 'queued' || previous.state === 'running') ? previous : null;
          });
          return next;
        } catch {
          return null;
        }
      }, []);

      async function openVideo(reference) {
        const target = String(reference || '').trim();
        if (!target) return;
        setOpening(true);
        setError('');
        try {
          const opened = await loadVideo(target);
          await refreshJob(opened?.meta?.videoId || '');
          setTab('summary');
          refreshHistory();
        } catch (problem) {
          setError(problem.message);
        } finally {
          setOpening(false);
        }
      }

      /**
       * Open another Part of the same video (SDD-0003 G2). Each Part has its
       * own transcript and summary, so the panel reloads rather than merging.
       */
      async function switchPart(page) {
        const bvid = (video && video.meta && (video.meta.bvid || video.meta.videoId)) || '';
        if (!bvid || !Number.isFinite(page) || page < 1) return;
        setError('');
        try {
          const opened = await api('/open', { method: 'POST', body: { input: bvid, page } });
          setVideo(opened);
          const id = (opened.meta && opened.meta.videoId) || '';
          // The link box must name the Part on screen: "开始转写" and "打开" both
          // send its contents back, and a bare BV id would mean P1.
          if (id) setInput(partRef(id, (opened.meta && opened.meta.page) || page));
          setJob(null);
          await refreshJob(id);
          const notePayload = await api(`/notes?videoId=${encodeURIComponent(id)}`).catch(() => ({ notes: [] }));
          setNotes(notePayload.notes || []);
        } catch (problem) {
          setError(problem.message);
        }
      }

      async function startTranscription(force) {
        // Prefer the Part on screen over the link box: after picking P12 the box
        // may still read a bare identity, which the Host resolves to P1.
        const shown = video && video.meta ? video.meta.videoId : '';
        const target = shown ? partRef(shown, video.meta.page) : input.trim() || videoId;
        if (!target) return;
        setError('');
        try {
          const payload = await api('/transcribe', { method: 'POST', body: { input: target, force: Boolean(force) } });
          const accepted = payload.job || null;
          setJob(accepted);
          const opened = await loadVideo(target);
          // Keep the accepted job unless the Host already advanced it: the panel
          // must show progress from the first frame instead of blinking back.
          if (accepted && accepted.state !== 'done') await refreshJob(opened?.meta?.videoId || accepted.videoId);
          if (!(status && status.pythonReady)) setTab('status');
          refreshStatus();
        } catch (problem) {
          setError(problem.message);
        }
      }

      /* reveal the video the agent just worked on */
      useEffect(() => {
        let stop = false;
        api('/reveal')
          .then((payload) => {
            if (stop || !payload.reveal || !payload.reveal.videoId) return;
            return loadVideo(payload.reveal.videoId)
              .then(() => refreshJob(payload.reveal.videoId))
              .then(() => refreshHistory());
          })
          .catch(() => {});
        refreshStatus();
        refreshHistory();
        return () => {
          stop = true;
        };
      }, [loadVideo]);

      /* job polling while a transcription runs */
      useEffect(() => {
        if (!blocked || !videoId) return undefined;
        let stopped = false;
        const tick = async () => {
          const next = await refreshJob(videoId);
          if (stopped || !next) return;
          if (next.state === 'done') {
            await loadVideo(videoId);
            refreshHistory();
            refreshStatus();
          }
          if (next.state === 'error') {
            const stage = next.stage ? `［${next.stage}］` : '';
            setError(`${stage}${next.error || t('error')}${next.stage === 'model-download' ? `\n\n${t('modelDownloadHint')}` : ''}`);
            setTab('status');
          }
        };
        const timer = setInterval(tick, 1200);
        tick();
        return () => {
          stopped = true;
          clearInterval(timer);
        };
      }, [blocked, videoId, loadVideo, refreshJob]);

      /* summary written by the agent lands here without a manual reload */
      useEffect(() => {
        if (!videoId) return undefined;
        const timer = setInterval(async () => {
          try {
            const notesPayload = await api(`/notes?videoId=${encodeURIComponent(videoId)}`);
            setNotes(notesPayload.notes || []);
            if (!summary) {
              const payload = await api('/open', { method: 'POST', body: { input: videoId } });
              if (payload.summary) setVideo(payload);
            }
          } catch {
            /* ignore */
          }
        }, POLL_MS);
        return () => clearInterval(timer);
      }, [videoId, summary]);

      const seek = useCallback((seconds) => {
        const target = Math.max(0, Math.floor(Number(seconds) || 0));
        setLiveTime(target);
        const frame = playerRef.current;
        if (frame && frame.contentWindow) {
          frame.contentWindow.postMessage({ command: 'seek', argument: target }, PLAYER_ORIGIN);
          frame.contentWindow.postMessage({ command: 'play', argument: 0 }, PLAYER_ORIGIN);
        }
      }, []);

      async function copyText(text) {
        try {
          await navigator.clipboard.writeText(text);
          flash(t('copied'));
        } catch {
          setError('浏览器拒绝了剪贴板访问');
        }
      }

      function askAgentToSummarize() {
        sendPrompt(summarizePrompt(video && video.meta ? video.meta : null));
      }

      function askInChat(cue) {
        sendPrompt(`关于 B站 视频 ${videoId} 的这段字幕（${clock(cue.start)}）：「${cue.text}」\n请用 vsp_transcript 取这份字幕并回答。`);
      }

      /** Send a prompt into the current Session; fall back to copying it. */
      function sendPrompt(prompt) {
        try {
          if (session && typeof session.prompt === 'function') {
            Promise.resolve(session.prompt([{ type: 'text', text: prompt }], 'queue')).then(
              (result) => {
                if (result && result.ok === false) setError(`${result.error.code}: ${result.error.message}`);
                else flash(t('sent'));
              },
              (problem) => setError(problem.message),
            );
            return;
          }
          copyText(prompt);
          flash(t('filled'));
        } catch (problem) {
          setError(problem.message);
        }
      }

      async function sendAsk(cue) {
        const question = askDraft.trim();
        if (!question || !videoId) return;
        setAsking(true);
        try {
          const payload = await api('/ask', {
            method: 'POST',
            body: { input: videoId, question, quote: cue.text, start: cue.start, end: cue.end },
          });
          const saved = await api('/notes', {
            method: 'POST',
            body: { input: videoId, question, quote: cue.text, start: cue.start, end: cue.end, answer: payload.answer, kind: 'ask' },
          });
          setNotes((previous) => previous.concat(saved.note));
          setAskDraft('');
          setSelected(null);
        } catch (problem) {
          setError(problem.message);
        } finally {
          setAsking(false);
        }
      }

      async function deleteNote(noteId) {
        try {
          await api(`/notes?videoId=${encodeURIComponent(videoId)}&noteId=${encodeURIComponent(noteId)}`, { method: 'DELETE' });
          setNotes((previous) => previous.filter((note) => note.id !== noteId));
        } catch (problem) {
          setError(problem.message);
        }
      }

      async function exportMarkdown() {
        if (!videoId) return;
        try {
          const payload = await api(`/export?videoId=${encodeURIComponent(videoId)}`);
          const title = ((video.meta && video.meta.title) || 'video-summary').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 80);
          const blob = new Blob([payload.markdown], { type: 'text/markdown;charset=utf-8' });
          if (window.showSaveFilePicker) {
            const handle = await window.showSaveFilePicker({
              suggestedName: `${title}.md`,
              types: [{ description: 'Markdown', accept: { 'text/markdown': ['.md'] } }],
            });
            const writable = await handle.createWritable();
            await writable.write(blob);
            await writable.close();
          } else {
            const url = URL.createObjectURL(blob);
            const anchor = document.createElement('a');
            anchor.href = url;
            anchor.download = `${title}.md`;
            anchor.click();
            setTimeout(() => URL.revokeObjectURL(url), 4000);
          }
          flash(t('export'));
        } catch (problem) {
          if (problem && problem.name === 'AbortError') return;
          setError(problem.message);
        }
      }

      /* ---------------- blocks ---------------- */

      const topBar = h(
        'div',
        { className: 'vsp-top' },
        h('input', {
          className: 'vsp-input',
          value: input,
          placeholder: t('inputPlaceholder'),
          'aria-label': t('inputPlaceholder'),
          onChange: (event) => setInput(event.target.value),
          onPaste: (event) => {
            const text = event.clipboardData && event.clipboardData.getData('text');
            if (text && bvOf(text)) {
              setInput(text.trim());
              setTimeout(() => openVideo(text.trim()), 0);
            }
          },
          onKeyDown: (event) => {
            if (event.key !== 'Enter') return;
            if ((event.ctrlKey || event.metaKey) && input.trim()) startTranscription(false);
            else if (input.trim()) openVideo(input.trim());
          },
        }),
        h(Button, { variant: 'primary', disabled: opening || !input.trim(), onClick: () => openVideo(input.trim()) }, t('open')),
      );

      const tabs = video
        ? h(
            'div',
            { className: 'vsp-tabs', role: 'tablist' },
            [
              ['summary', t('overview')],
              ['transcript', t('transcript')],
              ['notes', notes.length ? `${t('notes')} (${notes.length})` : t('notes')],
              ['history', t('history')],
              ['status', t('status')],
            ].map(([key, label]) =>
              h(
                'button',
                { key, type: 'button', role: 'tab', className: 'vsp-tab', 'data-active': String(tab === key), 'aria-selected': String(tab === key), onClick: () => setTab(key) },
                label,
              ),
            ),
          )
        : null;

      function renderProgress() {
        return h(
          'div',
          { style: { marginTop: 8 } },
          h('div', { className: 'vsp-progress' }, h('i', { style: { width: `${Math.round((job && job.progress ? job.progress : 0) * 100)}%` } })),
          h(
            'div',
            { className: 'vsp-status' },
            h('span', { className: 'vsp-dot live' }),
            h('span', { className: 'vsp-grow' }, (job && job.message) || t('progress')),
            job && job.detail && job.detail !== job.message ? h('span', { className: 'vsp-sub' }, job.detail) : null,
            job && job.cueCount ? h(Chip, null, `${job.cueCount} ${t('cueCount')}`) : null,
          ),
        );
      }

      function renderSummary() {
        const meta = video.meta || {};
        return h(
          React.Fragment,
          null,
          h(
            'div',
            { className: 'vsp-card' },
            h(
              'div',
              { className: 'vsp-meta' },
              meta.cover ? h('img', { className: 'vsp-cover', src: meta.cover, alt: '', referrerPolicy: 'no-referrer', loading: 'lazy' }) : null,
              h(
                'div',
                { className: 'vsp-grow' },
                h('div', { className: 'vsp-title' }, meta.title),
                h('div', { className: 'vsp-sub' }, `${meta.owner || ''} · ${clock(meta.duration)} · ${meta.videoId}`),
                partLabel(meta, locale) ? h('div', { className: 'vsp-sub', 'data-role': 'part-label' }, partLabel(meta, locale)) : null,
                Array.isArray(meta.pages) && meta.pages.length > 1
                  ? h(
                      'div',
                      { className: 'vsp-parts' },
                      h('label', { className: 'vsp-sub', htmlFor: 'vsp-part-select' }, t('partPickerLabel')),
                      h(
                        'select',
                        {
                          id: 'vsp-part-select',
                          className: 'vsp-select',
                          value: String(meta.page || 1),
                          disabled: blocked,
                          onChange: (event) => switchPart(Number(event.target.value)),
                        },
                        meta.pages.map((entry) =>
                          h(
                            'option',
                            { key: entry.page, value: String(entry.page) },
                            partOptionLabel(locale, entry.page, meta.pages.length, entry.part, clock(entry.duration)),
                          ),
                        ),
                      ),
                    )
                  : null,
                h(
                  'div',
                  { style: { marginTop: 6 } },
                  transcript
                    ? h(Chip, null, `${transcript.source === 'subtitle' ? t('sourceSubtitle') : t('sourceAsr')} · ${transcript.cues.length} ${t('cueCount')}`)
                    : h(Chip, null, t('needTranscript')),
                ),
              ),
            ),
            h(
              'div',
              { className: 'vsp-actions' },
              h(
                Button,
                { variant: transcript ? undefined : 'primary', disabled: blocked, onClick: () => startTranscription(Boolean(transcript)) },
                blocked ? t('queued') : transcript ? t('retranscribe') : t('transcribe'),
              ),
              h(Button, { onClick: askAgentToSummarize }, t('askAgent')),
              h(Button, { disabled: !transcript, onClick: exportMarkdown }, t('export')),
            ),
            blocked ? renderProgress() : null,
          ),
          h(ErrorCard, { error, onDismiss: () => setError(''), t }),
          summary
            ? h(
                React.Fragment,
                null,
                summary.overview ? h('div', { className: 'vsp-card' }, h('div', { className: 'vsp-h' }, t('overview')), h('div', null, summary.overview)) : null,
                summary.points && summary.points.length
                  ? h(
                      'div',
                      { className: 'vsp-card' },
                      h('div', { className: 'vsp-h' }, t('points')),
                      h('ul', { className: 'vsp-points' }, summary.points.map((point, index) => h('li', { key: index }, point))),
                    )
                  : null,
                summary.chapters && summary.chapters.length
                  ? h(
                      'div',
                      { className: 'vsp-card' },
                      h('div', { className: 'vsp-h' }, t('chapters')),
                      summary.chapters.map((chapter) =>
                        h(
                          'div',
                          { key: `${chapter.start}-${chapter.title}`, className: 'vsp-cue', onClick: () => seek(chapter.start) },
                          h('span', { className: 'vsp-time' }, clock(chapter.start)),
                          h('span', { className: 'vsp-text' }, h('b', { style: { display: 'block', fontWeight: 600, fontSize: '12.5px' } }, chapter.title), chapter.summary ? h('span', null, chapter.summary) : null),
                        ),
                      ),
                    )
                  : null,
              )
            : h(
                'div',
                { className: 'vsp-empty' },
                h('b', null, transcript ? t('noSummary') : t('needTranscript')),
                h('div', null, transcript ? t('noSummaryHint') : t('needTranscriptHint')),
                h(
                  'div',
                  { className: 'vsp-actions', style: { justifyContent: 'center' } },
                  transcript
                    ? h(Button, { variant: 'primary', onClick: askAgentToSummarize }, t('askAgent'))
                    : h(Button, { variant: 'primary', disabled: blocked, onClick: () => startTranscription(false) }, t('transcribe')),
                ),
              ),
        );
      }

      function renderTranscript() {
        const meta = video.meta || {};
        const needle = search.trim();
        const visible = needle ? cues.filter((cue) => cue.text.includes(needle)) : cues;
        return h(
          React.Fragment,
          null,
          h(
            'div',
            { className: 'vsp-card', style: { padding: '8px 10px', marginBottom: 8 } },
            h(
              'div',
              { className: 'vsp-row' },
              h('input', { className: 'vsp-input', value: search, placeholder: t('searchTranscript'), onChange: (event) => setSearch(event.target.value) }),
              h(Button, { onClick: () => window.open(`https://www.bilibili.com/video/${meta.videoId}?t=${liveTime}`, '_blank', 'noopener') }, t('openSite')),
            ),
            h('div', { className: 'vsp-sub', style: { marginTop: 6 } }, t('playerHint')),
          ),
          h(ErrorCard, { error, onDismiss: () => setError(''), t }),
          h(Player, { videoId: meta.bvid || meta.videoId, page: meta.page, playerRef, onTime: setLiveTime }),
          cues.length === 0
            ? h('div', { className: 'vsp-empty' }, h('b', null, blocked ? t('progress') : t('needTranscript')), h('div', null, blocked && job ? job.message : t('needTranscriptHint')))
            : needle && visible.length === 0
              ? h('div', { className: 'vsp-empty' }, t('noMatch'))
              : visible.map((cue, index) => {
                  const key = `${cue.start}-${index}`;
                  const isSelected = selected === key;
                  const noteCount = notes.filter((note) => note.start === cue.start).length;
                  const isLive = liveTime >= cue.start && liveTime < cue.start + 12;
                  return h(
                    'div',
                    { key },
                    h(
                      'div',
                      {
                        className: 'vsp-cue',
                        'data-selected': String(isSelected),
                        'data-live': String(isLive),
                        onClick: () => seek(cue.start),
                        role: 'button',
                        tabIndex: 0,
                        onKeyDown: (event) => {
                          if (event.key === 'Enter') seek(cue.start);
                        },
                      },
                      h('span', { className: 'vsp-time' }, clock(cue.start)),
                      h('span', { className: 'vsp-text' }, cue.text),
                      h(
                        'span',
                        { className: 'vsp-cue-side' },
                        noteCount ? h(Chip, null, `💬 ${noteCount}`) : null,
                        h(
                          Button,
                          {
                            small: true,
                            variant: 'ghost',
                            onClick: (event) => {
                              event.stopPropagation();
                              setSelected(isSelected ? null : key);
                              setAskDraft('');
                            },
                          },
                          t('ask'),
                        ),
                      ),
                    ),
                    isSelected
                      ? h(
                          'div',
                          { className: 'vsp-ask' },
                          h('textarea', {
                            className: 'vsp-textarea',
                            autoFocus: true,
                            value: askDraft,
                            placeholder: t('askPlaceholder'),
                            onChange: (event) => setAskDraft(event.target.value),
                            onKeyDown: (event) => {
                              if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) sendAsk(cue);
                              if (event.key === 'Escape') setSelected(null);
                            },
                          }),
                          h(
                            'div',
                            { className: 'vsp-actions', style: { marginTop: 0 } },
                            h(Button, { variant: 'primary', small: true, disabled: !askDraft.trim() || asking, onClick: () => sendAsk(cue) }, asking ? t('askThinking') : t('askSend')),
                            h(Button, { small: true, variant: 'ghost', onClick: () => askInChat(cue) }, t('askInChat')),
                            h(Button, { small: true, variant: 'ghost', onClick: () => copyText(`[${clock(cue.start)}] ${cue.text}`) }, t('copy')),
                          ),
                        )
                      : null,
                  );
                }),
        );
      }

      function renderNotes() {
        return h(
          React.Fragment,
          null,
          h('div', { className: 'vsp-h' }, t('notes')),
          notes.length === 0
            ? h('div', { className: 'vsp-empty' }, h('b', null, t('askEmpty')), h('div', null, t('askEmptyHint')))
            : notes
                .slice()
                .sort((a, b) => a.start - b.start)
                .map((note) =>
                  h(
                    'div',
                    { key: note.id, className: 'vsp-card' },
                    h(
                      'div',
                      { className: 'vsp-row' },
                      h(Button, { small: true, variant: 'ghost', onClick: () => seek(note.start) }, clock(note.start)),
                      h('span', { className: 'vsp-sub vsp-grow' }, note.quote),
                      h(Button, { small: true, variant: 'ghost', onClick: () => deleteNote(note.id) }, t('delete')),
                    ),
                    h('div', { className: 'vsp-h', style: { margin: '6px 0' } }, note.question),
                    h('div', { className: 'vsp-answer' }, note.answer),
                  ),
                ),
        );
      }

      function renderHistory() {
        return h(
          React.Fragment,
          null,
          h('div', { className: 'vsp-row', style: { marginBottom: 8 } }, h('div', { className: 'vsp-h vsp-grow', style: { margin: 0 } }, t('history')), h(Button, { small: true, onClick: refreshHistory }, t('refresh'))),
          history.length === 0
            ? h('div', { className: 'vsp-empty' }, h('b', null, t('noHistory')), h('div', null, t('noHistoryHint')))
            : history.map((entry) =>
                h(
                  'button',
                  { key: entry.videoId, type: 'button', className: 'vsp-hit', 'data-active': String(entry.videoId === videoId), onClick: () => openVideo(entry.videoId) },
                  h('span', { className: 'vsp-hit-title' }, entry.title),
                  h('span', { className: 'vsp-sub' }, `${entry.owner || ''} · ${clock(entry.duration)} · ${entry.videoId}`),
                ),
              ),
        );
      }

      function renderStatus() {
        const ready = Boolean(status && status.pythonReady);
        // An install in flight is its own state: "not installed" would be a lie
        // while pip is working, and "ready" is not true until the probe passes.
        const installing = Boolean(status && status.provisioning);
        const headline = installing ? t('installing') : ready ? t('ready') : t('notReady');
        const detail = installing
          ? (status.provisionLog && status.provisionLog.length ? status.provisionLog[status.provisionLog.length - 1] : t('installingHint'))
          : ready
            ? `Python ${status.pythonVersion} · faster-whisper · ${status.model}`
            : t('notReadyHint');
        return h(
          React.Fragment,
          null,
          h(
            'div',
            { className: 'vsp-card' },
            h('div', { className: 'vsp-h' }, headline),
            h('div', { className: 'vsp-sub' }, detail),
            h(
              'div',
              { style: { marginTop: 6 } },
              h(Chip, { style: { marginRight: 6 } }, `ffmpeg: ${status && status.ffmpeg ? t('present') : t('absent')}`),
              h(Chip, null, `cookies: ${status && status.cookies ? t('present') : t('absent')}`),
            ),
            h(Button, { small: true, style: { marginTop: 8 }, onClick: refreshStatus }, t('refresh')),
          ),
          h(
            'div',
            { className: 'vsp-card' },
            h('div', { className: 'vsp-h' }, t('proxyTitle')),
            h('div', { className: 'vsp-sub', style: { marginBottom: 6 } }, t('proxyHint')),
            h(
              'div',
              { className: 'vsp-row' },
              h('input', {
                className: 'vsp-input',
                value: proxyInput,
                placeholder: t('proxyPlaceholder'),
                'aria-label': t('proxyTitle'),
                onChange: (event) => setProxyInput(event.target.value),
                onKeyDown: (event) => {
                  if (event.key === 'Enter' && !proxyBusy) saveProxy(false, false);
                },
              }),
              h(Button, { disabled: proxyBusy || proxyFrozen, onClick: () => saveProxy(false, false) }, t('proxySave')),
              h(Button, { variant: 'primary', disabled: proxyBusy || proxyFrozen, onClick: () => saveProxy(true, false) }, proxyBusy ? t('proxyTesting') : t('proxyTest')),
            ),
            h(
              'div',
              { className: 'vsp-sub', style: { marginTop: 6 } },
              (() => {
                const proxy = status && status.config && status.config.proxy;
                if (!proxy) return null;
                if (proxy.source === 'direct') return `${t('proxyDirect')} · ${status.config.modelEndpoint}`;
                const source = proxy.source === 'env-var'
                  ? `${t('proxyOverride')}${proxy.fileUrl ? ` · 文件值 ${proxy.fileUrl}` : ''}`
                  : status.config.modelEndpoint;
                return `${proxy.masked} · ${source}`;
              })(),
            ),
            proxyResult
              ? h(
                  'div',
                  { className: 'vsp-sub', style: { marginTop: 4 } },
                  `${proxyResult.ok ? '✓' : '✗'} ${proxyResult.ok ? `${t('proxyReachable')} ${proxyResult.ms} ms` : `${t('proxyUnreachable')}：${proxyResult.error ?? ''}`}`,
                )
              : null,
            !(status && status.pythonReady)
              ? h(Button, { small: true, style: { marginTop: 8 }, disabled: proxyBusy, onClick: () => saveProxy(false, true) }, t('proxyInstallNow'))
              : null,
          ),
          h(ErrorCard, { error, onDismiss: () => setError(''), t }),
          blocked ? h('div', { className: 'vsp-card' }, h('div', { className: 'vsp-h' }, t('progress')), renderProgress()) : null,
          blocked && job && job.log && job.log.length ? h('div', { className: 'vsp-card' }, h('div', { className: 'vsp-h' }, t('log')), h('div', { className: 'vsp-log' }, job.log.slice(-40).join('\n'))) : null,
          status && status.provisionLog && status.provisionLog.length ? h('div', { className: 'vsp-card' }, h('div', { className: 'vsp-h' }, t('log')), h('div', { className: 'vsp-log' }, status.provisionLog.join('\n'))) : null,
        );
      }

      let content;
      if (!video) {
        content = h(
          'div',
          { className: 'vsp-empty' },
          h('b', null, t('emptyTitle')),
          h('div', null, t('emptyHint')),
          error ? h(ErrorCard, { error, onDismiss: () => setError(''), t }) : null,
          history.length
            ? h(
                'div',
                { style: { marginTop: 16, textAlign: 'left' } },
                h('div', { className: 'vsp-h' }, t('history')),
                history.slice(0, 6).map((entry) =>
                  h('button', { key: entry.videoId, type: 'button', className: 'vsp-hit', onClick: () => openVideo(entry.videoId) }, h('span', { className: 'vsp-hit-title' }, entry.title), h('span', { className: 'vsp-sub' }, `${entry.owner || ''} · ${clock(entry.duration)}`)),
                ),
              )
            : null,
        );
      } else if (tab === 'transcript') content = renderTranscript();
      else if (tab === 'notes') content = renderNotes();
      else if (tab === 'history') content = renderHistory();
      else if (tab === 'status') content = renderStatus();
      else content = renderSummary();

      return h('div', { className: 'vsp-root' }, topBar, tabs, h('div', { className: 'vsp-body' }, content), toast ? h(Chip, { className: 'vsp-toast' }, toast) : null);
    }

    /* ------------------------------------------------------------------ */
    /* locale                                                              */
    /* ------------------------------------------------------------------ */

    function translation(t) {
      return useCallback((key) => (t[key] === undefined ? key : t[key]), [t]);
    }

    function useLanguage(ctx) {
      const locale = ctx.get('locale');
      const subscribe = useCallback(
        (listener) => {
          if (!locale || typeof locale.subscribe !== 'function') return () => {};
          return locale.subscribe(listener);
        },
        [locale],
      );
      const snapshot = useCallback(() => {
        if (!locale) return 'zh';
        try {
          const value = typeof locale.getSnapshot === 'function' ? locale.getSnapshot() : locale.getLocale();
          const id = typeof value === 'string' ? value : value && (value.id || value.locale);
          return typeof id === 'string' ? id : 'zh';
        } catch {
          return 'zh';
        }
      }, [locale]);
      const id = useSyncExternalStore(subscribe, snapshot, () => 'zh');
      return String(id).toLowerCase().startsWith('en') ? COPY.en : COPY.zh;
    }

    /* ------------------------------------------------------------------ */
    /* plugin body                                                         */
    /* ------------------------------------------------------------------ */

    const inject = ['slots', 'sidebarRightTabs'];

    function apply(ctx) {
      ctx.effect(() => {
        const tag = document.createElement('style');
        tag.dataset.plugin = TAB_ID;
        tag.textContent = CSS;
        document.head.appendChild(tag);
        return () => tag.remove();
      }, 'vsp.styles');

      ctx.effect(() => {
        const text = COPY.zh;
        return ctx.sidebarRightTabs.register({
          id: TAB_ID,
          kind: TAB_KIND,
          priority: 'extension',
          keepMounted: true,
          title: () => text.tabTitle,
          guide: [{ id: 'open', order: 45, title: () => text.guideTitle, description: () => text.guideDescription }],
        });
      }, 'vsp.tab-type');

      ctx.effect(
        () =>
          ctx.slots.inject('sidebar.right.pane.tab', () =>
            ctx.slots.register({ name: 'sidebar.right.pane.tab', key: TAB_ID }, function SummaryTab(standard) {
              const copy = useLanguage(ctx);
              const t = translation(copy);
              // `partLabel` writes prose, not a COPY key: it varies with the
              // Part count, so it takes the locale id instead of a table row.
              const locale = copy === COPY.en ? 'en' : 'zh';
              let session = null;
              try {
                session = standard && typeof standard.useSession === 'function' ? standard.useSession((value) => value) : null;
              } catch {
                session = null;
              }
              return h(Panel, { t, session, locale });
            }),
          ),
        'vsp.tab-body',
      );
    }

    // `internals` is for the offline tests only: the Host ignores extra keys.
    return { inject, apply, internals: { partRef, referenceFor, partOptionLabel, summarizePrompt } };
  },
});
