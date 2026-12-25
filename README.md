---
description: "For people using, maintaining, or reviewing the Bilibili video-summary panel: a right-Sidebar tab that turns a Bilibili link into a timed transcript, an agent-written summary, and a Markdown note."
kind: "package-reference"
---

# bili-video-summary-panel

English | [中文](README.zh.md)

## Summary

`bili-video-summary-panel` adds **B站总结** (Bilibili summary) to the Harness Web UI as a right-Sidebar tab, and gives the agent four `vsp_*` tools over the same code. A user pastes a BV id or link; the panel opens the video, reads the uploader's subtitle track, or downloads the audio and transcribes it locally with `faster-whisper`; the agent reads the transcript and writes a timed summary back into the panel. Everything a video produces — metadata, transcript, summary, questions, cached audio — lives in one cache directory, so nothing is transcribed twice and the panel works again after a Host restart.

For the intended use case — a 20–40 minute Bilibili video — the summary is readable in the panel beside a clickable transcript and the embedded official player, and exports as a Markdown note with timestamp links.

## Table of Contents

- [Use this package](#use-this-package)
  - [Install](#install)
  - [Using the panel](#using-the-panel)
  - [Configuration](#configuration)
  - [Proxy for installation and model downloads](#proxy)
  - [Requirements and cache layout](#requirements-and-cache-layout)
- [Understand the implementation](#understand-the-implementation)
  - [Architecture](#architecture)
  - [Source map](#source-map)
  - [HTTP routes](#http-routes)
  - [Cache data](#cache-data)
- [Further exploration](#further-exploration)
- [Model Experience](#model-experience)
  - [System prompt](#system-prompt)
  - [Tool schemas and results](#tool-schemas-and-results)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

<a id="install"></a>
### Install

```bash
dsh plugin --profile web add link:/absolute/path/to/video-summary-panel
```

Restart the Harness after the first install: the tab type and the Host routes are both instantaneous-startup contributions. `plugin_manager` `install_bundle` with the package directory as `target` performs the same steps; the bundle declares one dependency, `mediabunny` (pinned `1.62.0`).

Plugin Manager reads the localized title, description and icon from `locale/en.json`, `locale/zh.json` and `icon.svg` without activating the bundle; `npm run check` verifies these exports, the `files` list, the JavaScript syntax and the documentation links.

The plugin does not assume where the Harness is installed. A profile bundle is not a dependency of the Harness packages, so the packages it needs at run time (`defineTool`, `undici`) are located by discovery — from the running `Context`, `DSH_INSTALL_ROOT`, `DSH_PROFILE_DIR`, the plugin directory, the running entry point, and the `dsh` executable on `PATH` — never from a fixed path (ADR-0009).

After any restart, confirm the plugin is live in one command (SDD-0010):

```bash
npm run selfcheck
```

It reports four surfaces — the Host generation (`/status` answers 200), the agent tools (the bundle row is enabled and `TOOL_NAMES` declares the four `vsp_*` names — configuration read from disk, not a live binding), the sidebar tab (the client injection) and the cache (every stored `summary.json` parses) — and exits 1 if any of them fails. Only the first surface talks to the running Host; confirm a live tool binding with `cordis_inspect_query` `Tool.listTools` in a session started after the restart. A 404 here means the running Host is an older generation: restart DSH rather than debugging the plugin, and start a **new session**, because a session that began before the restart keeps the tool list it started with.

<a id="using-the-panel"></a>
### Using the panel

1. Open the right Sidebar and choose **+ → B站总结**, or pick the entry from the Sidebar's guide page.
2. Paste a BV id, an `av` id, a `bilibili.com` link or a `b23.tv` short link. `Ctrl+V` opens a pasted link immediately, and `Enter` opens the typed one.
3. Choose **开始转写** (Transcribe). The uploader's subtitle track is used when it exists; otherwise the audio is downloaded and transcribed locally. Progress, the current stage and the accumulating cues appear in place.
4. Choose **让 Agent 总结** (Summarise with agent). The prompt is queued into the current conversation; the agent calls `vsp_transcript` and then `vsp_save_summary`, and the panel shows the summary after its next poll (every 6 s).

The panel has five pages:

| Page | Contents |
|---|---|
| 一句话总结 | one-paragraph conclusion, key points, chapter cards |
| 字幕稿 | the embedded official player, searchable transcript, live line highlight |
| 追问 | questions asked about one transcript line, stored with the line's time |
| 历史 | every opened or transcribed video, newest first |
| 状态 | provisioning state, `ffmpeg` and `cookies.txt` presence, install and job logs (refresh with **刷新**) |

Points and chapter cards seek the player; a line can be copied, asked about in place, or sent to the chat. **导出** (Export) writes the Markdown note through the File System Access API when the browser supports it, and downloads the file otherwise.

<a id="configuration"></a>
### Configuration

The row's `config` is read once at activation. Defaults are suitable for Chinese Bilibili content:

```yaml
- id: bili-video-summary-panel
  name: bili-video-summary-panel
  config:
    model: small            # faster-whisper size: base | small | medium
    language: zh            # transcription language; use en for English videos
    # cacheDir: /data/vsp   # cache root; defaults to ~/.dsh/bili-summary-panel
    # initialPrompt: ""     # glossary hint, e.g. product or person names
    # pipPackage: faster-whisper
```

Environment variables are read by the Host process:

| Variable | Effect |
|---|---|
| `VSP_CACHE_DIR` | Cache root, overriding both `cacheDir` and the default. |
| `VSP_PYTHON` | First Python candidate for transcription. Point it at an interpreter that already has `faster_whisper`. |
| `VSP_PROXY` | Proxy for installation and model downloads; overrides the plugin's own configuration file. |
| `VSP_META_TTL_MS` | How long cached Bilibili metadata is trusted before it is read again (default `21600000`, six hours). |

<a id="proxy"></a>
### Proxy for installation and model downloads

When `pip` or the Whisper model download is slow or blocked, give the plugin a
proxy. Configuration lives in the plugin's **own file**,
`<cacheRoot>/config.json` — not in the Harness configuration:

```json
{
  "proxy": { "url": "http://127.0.0.1:7890" },
  "modelEndpoint": "https://hf-mirror.com"
}
```

The 状态 page edits the same file: type `127.0.0.1:7890` (scheme optional,
`http://user:pass@host:port` also accepted), then **保存并探测** to save and probe
`pypi.org` through it, or **保存并用此代理安装** to save and start provisioning.
Exit codes and reason codes are listed in
[SDD-0001](docs/sdd/0001-style-provisioning-proxy.md).

- **Applies to:** the `pip` calls that install `faster-whisper` and the worker's
  `huggingface_hub` model download (`HF_ENDPOINT`, `HTTPS_PROXY` in its
  environment).
- **Does not apply to:** Bilibili metadata, subtitles and audio, which stay
  direct (ADR-0002).
- **Precedence:** `VSP_PROXY` > `config.json` > `HTTPS_PROXY` / `HTTP_PROXY` /
  `ALL_PROXY` > direct. An environment override is shown as such in the panel.
- **When it takes effect:** on the *next* installation. Saving a new value
  invalidates the existing virtual environment, so the retry cannot be served
  from wheels installed before the change. A proxy cannot be changed while an
  installation is running.
- **Credentials** are stored in a `0600` file and masked (`http://user:***@…`)
  everywhere the panel displays them.

<a id="requirements-and-cache-layout"></a>
### Requirements and cache layout

| Requirement | Needed for | When missing |
|---|---|---|
| Node (shipped with the Harness) | everything | — |
| `ffmpeg` on `PATH` | fast audio conversion | falls back to `mediabunny` decoding in JavaScript |
| `python3` with `venv` | automatic `faster-whisper` install | `micromamba` is downloaded as the fallback strategy |
| `cookies.txt` (Netscape format) in the cache root | login-gated subtitles and audio streams | public videos usually work; the panel explains the fix when not |

The cache root (`~/.dsh/bili-summary-panel` by default) holds the index, one directory per video, the provisioned Python environment under `venv-py3/`, and the Whisper model under `models/`. Delete the directory to reclaim the space; the next transcription provisions again. The first transcription is the slow one: it creates the virtual environment, installs `faster-whisper`, and downloads the model from `hf-mirror.com`.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation details — click to expand</summary>

<a id="architecture"></a>
### Architecture

- **One service, two callers.** `Service` (`service.mjs`) owns Bilibili access, the audio pipeline, the Python environment, a one-at-a-time job queue, and JSON persistence. The tab reaches it through the `/dsh-bili-summary/*` routes; the agent reaches the same methods through the `vsp_*` tools. The tab never computes a transcript itself.
- **Subtitle first, memory second.** `open()` resolves the reference, trusts cached metadata for six hours (and falls back to it when offline), and lists subtitle tracks. `startTranscription()` refuses to queue a job for a video with a cached transcript unless `force` is requested, so re-opening is free.
- **Cues are shaped once.** `shapeCues()` splits long segments at sentence punctuation, distributes each segment's duration by character share, then merges adjacent fragments that are open and close in time. Merging stops at a sentence-ending character, which is why an ASR run with 1–2 second segments reads as sentences instead of fragments.
- **Provisioning is observable.** `ensurePython()` tries `VSP_PYTHON`, then any `venv-*` created earlier, then `python3`. When none has `faster_whisper` it installs into a venv (and falls back to `micromamba` when `venv` is unavailable), streaming every installer line to the job log that the 状态 page shows. `status()` re-probes that environment, so a Host restart reports readiness correctly.
- **No session events.** The panel keeps its own store keyed by BV id. It deliberately writes no session events: an unrecognised event type cannot be appended live without breaking Session reopen.

<a id="source-map"></a>
### Source map

| File | Responsibility |
|---|---|
| [`index.mjs`](index.mjs) | Host entry: builds the `Service`, registers tools and routes, and hands `node:child_process` to the service. |
| [`service.mjs`](service.mjs) | Job queue, transcript pipeline, cue shaping, summary/note stores, Markdown export, `vsp_ask` prompt assembly. |
| [`bili.mjs`](bili.mjs) | URL and BV resolution (including `b23.tv`), metadata and chapters, subtitle discovery and download, DASH audio URL, `cookies.txt` parsing, cache root. |
| [`audio.mjs`](audio.mjs) | Streaming audio download with progress, `ffmpeg` conversion, and the `mediabunny` decode-and-resample fallback. |
| [`python.mjs`](python.mjs) | Python discovery and probing, venv and `micromamba` provisioning, command runner. |
| [`transcribe-source.mjs`](transcribe-source.mjs) | The worker script as a string; the Host writes it into the cache before each transcription. [`transcribe.py`](transcribe.py) is the same script kept readable. |
| [`tools.mjs`](tools.mjs) | `vsp_status`, `vsp_transcript`, `vsp_save_summary`, `vsp_ask`, and `harnessModuleSearchPaths()` / `loadHarnessModule()` — how every Harness package is located (ADR-0009). |
| [`proxy.mjs`](proxy.mjs) | The plugin configuration file: proxy parsing, masking, precedence, pip arguments, worker environment, reachability probe. |
| [`routes.mjs`](routes.mjs) | The ten panel routes. |
| [`client.js`](client.js) | Browser half: registers the tab type, renders the panel, bridges the player, polls job and summary state. |
| [`test/contract.test.mjs`](test/contract.test.mjs) | Offline contract tests; run with `node --test test/`. |
| [`test/sdd-proxy.test.mjs`](test/sdd-proxy.test.mjs) | Executable spec for SDD-0001, one test per acceptance criterion. |
| [`docs/adr/`](docs/adr/README.md) | Architecture decision records for the choices above. |

<a id="http-routes"></a>
### HTTP routes

All routes are exact matches under `/dsh-bili-summary` and answer JSON. A failure is `{ "ok": false, "error": "<message>" }` with status 400.

| Route | Method | Input | Result |
|---|---|---|---|
| `/status` | GET | `?input=` (optional) | `pythonReady`, `pythonVersion`, `provisioning`, `provisionLog`, `ffmpeg`, `model`, `cacheRoot`, `cookies`; with `input`, also `videoId`, `title`, `page`, `pages`, `totalPages`, `transcribedPages` |
| `/open` | POST | `{ input, page? }` | `{ meta, transcript, summary, notes }`; `meta` carries `pages`, `page`, `pageTitle`, `pageDuration` |
| `/history` | GET | — | `{ videos: [{ videoId, title, owner, cover, duration, updatedAt }] }` |
| `/transcribe` | POST | `{ input, page?, force? }` | `{ job }` (a settled snapshot when the transcript was cached) |
| `/transcript` | GET | `?videoId=&maxCues=` | the bounded, Part-aware view the panel renders — the same shape `vsp_transcript` returns |
| `/job` | GET | `?videoId=` | `{ job }` or `{ job: null }` |
| `/notes` | GET / POST / DELETE | `?videoId=`, body, `?noteId=` | `{ notes }`, `{ note }`, `{ ok }` |
| `/reveal` | GET | `?videoId=` | `{ reveal: { videoId, at } \| null }`; with a query it also marks the video for the panel |
| `/proxy-prefs` | GET / POST | — / `{ proxy?, modelEndpoint? }` | `{ config }`: effective proxy with `source`, `masked`, `editable`, plus `modelEndpoint` |
| `/proxy-test` | POST | `{ proxy? }` (an unsaved value wins) | `{ ok, reached, ms, proxy, error? }` |
| `/export` | GET | `?videoId=` | `{ markdown }` |

The browser polls `/job` every 1.2 s while a job runs and `/notes` (plus `/open` while no summary exists) every 6 s; there is no streaming side channel.

<a id="cache-data"></a>
### Cache data

```
<cacheRoot>/
  index.json                     newest-first history, at most 500 entries
  config.json                    the plugin's own configuration (proxy, model endpoint), 0600
  cookies.txt                    optional, Netscape format, read per request
  transcribe.py                  the worker, rewritten before each transcription
  venv-py3/                      provisioned Python (or mamba/env/py311)
  models/                        faster-whisper download_root
  videos/<BV>/                   video id with anything but [0-9A-Za-z_] replaced
    meta.json                    metadata, chapters, subtitle track list, fetchedAt
    transcript.json              { source: "subtitle" | "asr", cues: [{ start, end, text }] }
    summary.json                 { overview, points, chapters, model, createdAt }
    notes.json                   [{ id, start, end, quote, question, answer, kind }]
    media/                       audio.m4a and audio-16k.wav intermediates
```

</details>

-----

<a id="further-exploration"></a>
## Further exploration

- The right-Sidebar tab contract this package implements — `dsh-client-ui-sidebar-right` (in the Harness installation: `node_modules/@deepseek-ai/dsh-client-ui-sidebar-right/README.md`): tab types, the `sidebar.right.pane.tab` seat, and the guide page.
- Tool definition and schema rules — `@deepseek-ai/dsh-tools` (installation `README.md`); the schemas the model receives are listed under [Tool schemas and results](#tool-schemas-and-results).
- The Host route carrier — `@deepseek-ai/dsh-host-webserver` (installation `README.md`).
- The Harness plugin authoring rules this package follows — the `cordis-plugin-development` skill: theme tokens only, no Client package imports, effects own every registration.
- Why the package is shaped this way — [`docs/adr/`](docs/adr/README.md): seven short records on the shared service, subtitle-first transcription, the cache, routes instead of events, agent-written summaries, the styling boundary, and the install proxy's scope.
- Feature specifications and their acceptance records — [`docs/sdd/`](docs/sdd/README.md) (index): SDD-0001 proxy, SDD-0002 the `av` 19 failure, SDD-0003 multi-Part and bounded transcripts (accepted).
- Where the work stands and what comes next — [`docs/HANDOVER.md`](docs/HANDOVER.md).

-----

<a id="model-experience"></a>
## Model Experience

### System prompt

<a id="system-prompt"></a>

#### What the model sees

Nothing is added. This package registers no prompt section and no context: the tools describe themselves, and the panel writes the summary prompt into the conversation as a normal user message when the user chooses **让 Agent 总结**.

#### Token impact

Zero fixed cost. Each panel-triggered request adds one short user message that names the video id and the two tools to use.

#### KV cache impact

The prompt prefix is unchanged, so no cache invalidation is introduced.

### Tool schemas and results

<a id="tool-schemas-and-results"></a>

#### What the model sees

| Tool | Parameters | Result |
|---|---|---|
| `vsp_status(input?)` | optional video reference | JSON: provisioning readiness, model, cache root; with `input`, also the Part list and which Parts are already transcribed |
| `vsp_transcript(input, page?, transcribe?, start?, end?, maxCues?)` | video reference, the Part to read, the transcript-when-missing flag, a time window, and a cue bound (default 400, cap 2000) | Markdown text: title and owner, a `Part n/N «title» · 本 P … · 全集 …` line, the Part list, Bilibili chapters, `[mm:ss] text` cues, and `nextStart: <seconds>` when more remain |
| `vsp_save_summary(input, overview, points?, chapters?)` | overview required; chapters are `{ start, title, summary? }` with `additionalProperties: false` | JSON: `{ ok, videoId, title, chapters, points }` |
| `vsp_ask(input, question, quote?, start?, end?)` | question required; optional selected line and window | Markdown text: a grounded prompt built from the transcript window |

Every tool body returns `jsonSafe(...)`, so its value is lossless JSON: the Harness rejects an own property holding `undefined`, which `JSON.stringify` hides — an absent value must be an absent key, not a key set to `undefined`. The same sanitizer normalises `-0`, sparse arrays and `BigInt`, which the validator also refuses (SDD-0005).

`vsp_transcript` may wait for the whole transcription; its cooperative timeout is one hour. When the video has no transcript and `transcribe` is `false`, it returns a metadata-only result that says so rather than failing. It works one Part at a time: `page` selects the Part (a pasted `?p=3` link selects it automatically), each Part caches on its own key, and a result longer than `maxCues` ends with `nextStart` so the caller can continue with `start: nextStart`.

#### Token impact

Chapter starts keep the transcript's own precision (a cue at `186.12` is stored as `186.12`, not rounded to `186`), so a chapter still points at the line it summarises; labels and `?t=` deep links follow (SDD-0006).

Fixed schema cost for four tools, plus the transcript text on each `vsp_transcript` call — a 30-minute video is roughly 8–15 thousand characters of cues. `maxCues` (default 400) caps one call's payload, and narrowing `start`/`end` bounds it further when a follow-up only needs one section.

#### KV cache impact

Schema definitions are stable while the plugin stays enabled. Transcript results append after the reusable prefix; nothing here invalidates earlier entries.

-----

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

These are current constraints, not a backlog.

- **No editor for the summary.** Summaries exist only when the agent writes them with `vsp_save_summary`; the panel shows, seeks and exports them but cannot edit them.
- **`vsp_ask` returns a prompt, not an answer.** The tool hands back the grounded prompt so the calling agent answers inside its own Turn. The panel exposes this as **在对话中问**; there is no separate answering model, and a route-level `/ask` was deliberately removed rather than invent an answer channel.
- **Transcription is single-flight.** One job runs at a time per Host process; a second request queues behind the first.
- **CPU only.** The worker runs `faster-whisper` with `compute_type="int8"` on the CPU. GPU decoding is deferred, as is batching several videos.
- **Multi-Part videos are handled one Part at a time.** Every Part is listed and every surface names the one in scope (`Part n/N`), `page` selects another Part, and each Part keeps its own transcript, summary and history row. What is still missing is the opposite: there is no way to concatenate all Parts into one transcript or one summary in a single action — that is an explicit non-goal of [SDD-0003](docs/sdd/0003-style-multi-part-videos.md) (N1).
- **First-run provisioning needs a working PyPI path.** It tries the default index and then `pypi.org` directly; on a slow or filtered network, configure the [proxy](#proxy) or set `VSP_PYTHON` to a ready interpreter.
- **The `micromamba` fallback cannot follow the proxy.** Its binary download is a plain `fetch` without proxy support, and the panel logs the proxy state rather than claiming one; the venv strategy is the proxied path.
- **No SOCKS5.** Only an HTTP(S) forward proxy is accepted (SDD-0001).
- **`av` is pinned below 19.** `av` 19 changed `av.open()` and faster-whisper 1.2.1 raises `TypeError: open() got an unexpected keyword argument 'metadata_errors'` on every decode; the transcriber requirement is `faster-whisper "av<19"` (override with `pipPackage`). An environment already built with `av >= 19` is reported as not ready and reinstalled (SDD-0002).
- **A long-lived worker may be rejected by the runtime.** If the Host process reports that it cannot hand a child process's pipes to the HTTP server (an io_uring error), launch DSH with `UV_USE_IO_URING=0`. This was a hypothesis for a reported failure, not a confirmed cause — the `av` mismatch above was the actual cause.
- **Localisation is internal.** The tab copies strings from its own `COPY` table chosen by the current locale id, rather than registering a `locale` namespace dictionary.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer's working context — click to expand</summary>

This note is not authoritative; [`docs/HANDOVER.md`](docs/HANDOVER.md) is the current-state page. Verification so far: `npm test` (108 offline tests — 12 contract + 96 SDD, covering proxy precedence and masking, the probe travelling through the proxy, worker env isolation, the `av` readiness gate, the transcript pipeline, Part disclosure, bounded transcript payloads, the download-length guard, Part identity across every panel-to-Host round trip, lossless tool output against the Harness's own validator, and chapter-time precision), real `faster-whisper` transcription of **13 videos and Parts** (all `source: asr`, from a 30-cue clip up to a **176-cue, 27-minute Part** at 99.9 % coverage), 9 real summaries written back through `vsp_save_summary`, `ffmpeg` conversion, a live proxy-precedence check, and a live Host serving the Part-aware `/transcript` route with no `undefined` keys. A real isolated install **through the configured proxy** (243 s: venv + faster-whisper + `av<19`). The panel was reviewed by the user in both light and dark themes (including the 分P selector), and the agent's summarise path runs end to end. The post-restart self-check `npm run selfcheck` (SDD-0010) is implemented with 9 tests. **Not yet verified:** clicking a transcript cue and watching the embedded Bilibili player follow — no session has recorded it either way. The other open items are listed in [`docs/HANDOVER.md`](docs/HANDOVER.md) §4.

Two places where the implementation disagreed with an earlier description, corrected before this document was written: a dead `/save` route and a `/diagnostics` route were removed (summaries are written only through `vsp_save_summary`), and `status()` now re-probes the provisioned Python so readiness survives a Host restart.

Release checklist: `npm run check` (syntax plus documentation link checks), `npm test`, then reinstall the bundle and confirm the tab and the four tools in `cordis_inspect_query`.

</details>
