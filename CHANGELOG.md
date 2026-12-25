# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

**Development phase 1 is complete.** Every feature described below is shipped
and exercised on real videos; the offline suite is 108 tests. Nothing here is a
release candidate yet — the plugin is installed from a local path into the user's
`web` profile, not published.

### Changed

- **Aligned the bundle with the DSH plugin development standard.** Display
  metadata now lives in exported `locale/en.json` and `locale/zh.json`
  (`meta.title` / `meta.description`), with `./locale/*.json`, `./icon` and
  `./cordis.patch.yml` declared in `exports` and a complete `files` list;
  `icon.svg` was redrawn to the 36×36 self-contained, background-free icon
  format. `tools/check-docs.mjs` now verifies this manifest contract, and
  `npm run check` runs it alongside syntax and documentation checks.
  `npm test` uses an explicit file glob so it works on Node 22 as well as 26.
  Added an MIT `LICENSE` and declared it in `package.json`.

### Fixed

- **The Host half could fail to load inside `apply`** (SDD-0009 correction).
  `harnessModuleSearchPaths()` read `ctx.app`, which Cordis guards: with
  `inject: ['tools','webServer']` it threw `cannot get property "app" without
  inject`, aborting activation. The tab still appeared (the Client half loaded
  normally) while every `/dsh-bili-summary/*` route answered 404 and no `vsp_*`
  tool was bound — a misleading "stale generation" symptom. Discovery now reads
  only `ctx.root`, under a guard, and no longer depends on the Context at all;
  `registerTools` reads `ctx.tools` under a guard too.
  `test/sdd-context-inject.test.mjs` (A1–A5) reproduces the guard with a real
  `Context`, verified to fail against the original code.

### Added

- **Installation-location independence** (SDD-0009, ADR-0009). Three places
  hard-coded `/usr/lib/node_modules/@deepseek-ai/dsh` as the Harness location:
  `tools.mjs` (loading `defineTool`), `proxy.mjs` (loading `undici` for the proxy
  probe) and `test/sdd-lossless-tool-output.test.mjs` (loading the Harness's
  `isJsonValue`). They now share `harnessModuleSearchPaths()` and
  `loadHarnessModule()`, which derive candidates from the Cordis `Context`,
  `DSH_INSTALL_ROOT`, `DSH_PROFILE_DIR`, the plugin directory, the running entry
  point, and the `dsh` executable on `PATH` (resolved through its symlink, with
  ancestors walked upward). The plugin now runs wherever the Harness is
  installed; a total failure throws a message naming what was tried and the
  remediation instead of a path the plugin guessed.
- `test/sdd-no-install-path.test.mjs` (7 tests), the executable specification
  for SDD-0009, including a scan that fails the build if a literal installation
  path reappears in the source.
- **`npm run selfcheck`** (SDD-0010, `tools/selfcheck.mjs`) — after a restart,
  one command reports whether the plugin is live: the Host generation
  (`/status` answers 200 with `totalPages: 13`), the agent tools (the profile's
  bundle row is enabled and `TOOL_NAMES` still declares the four `vsp_*` names),
  the sidebar tab (`dsh.client.inject`) and the cache (every `summary.json`
  parses). It exits 1 if any surface fails, and its wording distinguishes a 404
  (an older Host generation — restart DSH) from a refused connection (the Host is
  not running). Written after a 2026-10-25 restart came back with the plugin
  silently absent: routes 404 and no `vsp_*` tools, while `git status` was clean
  and the whole suite passed (94 at the time). Its S2 line reports
  *configuration* — it reads `tools.mjs` and the profile patch from disk — and
  says so; only S1 talks to the running Host.
- `test/sdd-post-restart-selfcheck.test.mjs` (9 tests), the executable
  specification for SDD-0010.

- **`tools/check-docs.mjs` and `npm run check:docs`** — the documentation checks
  that were previously a hand-typed command: every relative link and anchor
  resolves, and the README pair keeps an identical heading structure. `npm run
  check` now runs it, so documentation drift fails the same command as a syntax
  error.
- **Multi-Part videos** (SDD-0003). Every surface now states the Part in scope:
  `vsp_transcript` text opens with `Part 3/13 «P3 …» · 本 P 11:40 · 全集 2:22:43`,
  `vsp_status` reports `pages` / `totalPages` / `transcribedPages`, and the panel
  header shows `分P n/N`. `page` selects a Part in `vsp_transcript`,
  `vsp_save_summary`, `/open` and `/transcribe`; a pasted `?p=3` link opens P3
  without saying so twice. Each Part caches independently (`BV…` for P1,
  `BV…_p3` for P3) and gets its own history row. The embedded player follows the
  selected Part.
- **Bounded transcript payloads**: `vsp_transcript` returns at most `maxCues`
  cues (default 400, hard cap 2000) and appends `nextStart: <seconds>` when more
  remain, so one call can no longer produce an unserialisable result.
- **Download integrity check**: a prepared WAV shorter than 95 % of the Part
  fails the job with `音频不完整：已下载 8:20，视频该 P 为 10:26` and deletes the
  truncated artefacts so the next run re-downloads.
- `GET /dsh-bili-summary/transcript` and a `page` argument on `/open` and
  `/transcribe`.
- `test/sdd-multi-part.test.mjs`, the executable specification for SDD-0003
  (16 tests).
- `docs/sdd/0003-style-multi-part-videos.md` with an acceptance record.

- **Proxy for installation and model downloads** (SDD-0001):
  `<cacheRoot>/config.json` holds `proxy.url` and `modelEndpoint`; the 状态 page
  edits the same file with **保存并探测** (save and probe) and **保存并用此代理安装**
  (save and install). Precedence is `VSP_PROXY` > file > `HTTPS_PROXY`/`HTTP_PROXY`/
  `ALL_PROXY` > direct. `pip` receives `--proxy`, the worker receives
  `HF_ENDPOINT` and the proxy variables. Bilibili traffic stays direct.
- `GET/POST /dsh-bili-summary/proxy-prefs` and `POST /dsh-bili-summary/proxy-test`.
- `proxy.mjs`: parsing and reason codes, credential masking, precedence,
  atomic `0600` writes, reachability probe.
- `test/sdd-proxy.test.mjs`, the executable specification for SDD-0001.
- `docs/sdd/0001-style-provisioning-proxy.md` with an acceptance record.

- English and Chinese READMEs following the Harness package-reference layout.
- `docs/adr/` with eight architecture decision records.
- `CONTRIBUTING.md` with the maintenance contract and a verification checklist.
- `test/contract.test.mjs` — twelve offline contract tests over stubbed Bilibili
  and a stubbed transcription worker; `npm test` and `npm run check` scripts.

### Changed

- Saving a new proxy invalidates the existing virtual environment (a new
  `venv-py3-<stamp>` directory) so a retry cannot be served from wheels
  installed before the change. pip timeouts raised to 30 minutes.
- Install failures now name the proxy state (`已尝试代理 …` / `未配置代理`).

### Changed

- **The `points` guidance for `vsp_save_summary` is no longer a fixed 5-12**
  (SDD-0008). Video length and density vary, and a hard cap pushed the agent to
  drop real content to hit a number; the description now says to choose as many
  as the video needs.

### Fixed

- **First-run install no longer crashes** (SDD-0007). `python.mjs` called
  `pipArgsWithProxy`, `proxyLogLine` and `maskProxy` without importing any of
  them, so every machine without an existing venv aborted installation in ~3 s
  with `pipArgsWithProxy is not defined` — the venv and micromamba strategies
  alike. The helpers are imported, and `test/sdd-provisioning.test.mjs` executes
  the real `installVenv()` (with a fake `python3`) instead of only testing the
  helpers in isolation. A live isolated install through the configured proxy now
  completes in 243 s.
- **Chapter times keep the transcript's precision** (SDD-0006). `saveSummary`
  rounded every chapter start to whole seconds, so the agent's honest `186.12`
  was stored as `186` and the chapter no longer pointed at the cue it described
  — on every summary on this machine, by up to 0.7 s. Starts now keep cue
  precision (noise trimmed to 3 decimals, negatives clamped), the tool hands the
  value through instead of rounding first, and `?t=` export links carry the
  fraction. Covered by `test/sdd-chapter-precision.test.mjs` (A1–A6).
- **`vsp_transcript` no longer fails with `value is not lossless JSON`**
  (SDD-0005). `transcriptText()` built two conditional fields (`nextStart`,
  `note`) as keys set to `undefined`, and the tool spread them into its return
  value. The Harness rejects any own property holding `undefined`, while
  `JSON.stringify` silently drops it — so the cache file looked valid and only
  the tool call died, in **every** transcript state. An absent field is now
  omitted, and every tool body returns `jsonSafe(...)` so a future field cannot
  reintroduce the defect. The sanitizer also normalises `-0`, sparse arrays and
  `BigInt`, which the Harness rejects (or `JSON.stringify` throws on), so a
  future field cannot smuggle one through. Covered by
  `test/sdd-lossless-tool-output.test.mjs` (A1–A7).
- **Part identity survives every round trip** (SDD-0004; the P12 field bug).
  Selecting P12 and clicking **开始转写** snapped back to P1 and looked dead,
  because the link box held a bare cache identity (`BV…_p12`) that carries no
  `?p=`. `partRef()`/`referenceFor()` now build every reference the panel sends,
  including `loadVideo()` and the **让 Agent 总结** prompt — the latter used to
  ask the agent to summarise P1 while P12 was on screen. The service also
  resolves a `BV…_p12` identity to P12 (explicit `page` still wins), and the 分P
  picker label is composed per locale instead of pasting two COPY fragments
  (`第` / `Part`) around a number. Covered by `test/sdd-part-identity.test.mjs`
  (A1–A7) and `test/sdd-part-picker.test.mjs` (R1–R4).
- **Transcription now works with the current `av` release.** `av` 19 changed
  `av.open()` and faster-whisper 1.2.1 then raised
  `TypeError: open() got an unexpected keyword argument 'metadata_errors'` on
  every decode. The transcriber requirement is now
  `faster-whisper "av<19"`, and an existing environment with `av >= 19` is
  reported as not ready so provisioning repairs it (SDD-0002).
- **`probePython()` no longer adopts a path printed by the probe script**; it
  keeps the interpreter it was given unless the printed path exists.
- **A long decode no longer looks frozen**: a heartbeat updates the job message
  every 15 s, and the worker gets an `OMP_NUM_THREADS` budget.
- **A failing worker spawn names its cause.** If the runtime rejects a long
  child process's pipes (an io_uring `ERR_INVALID_STATE`), the job now says so
  and names the `UV_USE_IO_URING=0` escape hatch instead of reporting an
  opaque failure. The io_uring theory below was **not** confirmed; the
  `metadata_errors` error had a different root cause (see the `av` entry above).

### Docs

- `docs/HANDOVER.md` — the current-state page to resume work from.
- `docs/sdd/README.md` — index of specifications; `0003` proposes multi-Part
  support and bounded transcripts (next task).
- The contract test no longer shells out to a real `ffmpeg` for the ASR path (a
  flaky pipe hand-off in the test harness), through a `prepareAudio()` seam.
- **Proxy probe now actually uses the proxy.** It carries an undici `ProxyAgent`
  dispatcher; a dead proxy reports `ECONNREFUSED` instead of a false success, and
  an unresolvable `undici` is reported as a probe failure (SDD-0001 A9).
- **A started transcription no longer flashes back to the button.** The accepted
  job is kept until the Host reports a terminal state, polling starts at once,
  and a `/job` read that returns nothing never clears a running job.
- **The 状态 page shows an installing state** (`正在安装…` plus the last install
  log line) instead of flipping between "not installed" and "installing", and
  disables the proxy controls while an installation runs.
- A 404/405 from a route this panel knows now says "restart DSH" instead of
  failing silently, which is what a Host running the previous module generation
  produces.
- `status()` now re-probes the provisioned Python, so the panel reports a ready
  transcription environment after a Host restart.
- Audio download streams to disk with progress instead of buffering silently.

### Removed

- Dead `/save` and `/diagnostics` routes; summaries are written only through
  `vsp_save_summary`.

## [0.1.0] - 2026-10-22

### Added

- Right-Sidebar tab **B站总结** (`sidebar.right.pane.tab`), rendered through the
  `bili-video-summary-panel` tab type, with a guide-page entry.
- Link handling for BV ids, `av` ids, `bilibili.com` URLs and `b23.tv` short
  links; `Ctrl+V` opens a pasted link.
- Transcription pipeline: uploader subtitles first, otherwise DASH audio
  download, `ffmpeg` (or `mediabunny`) conversion to 16 kHz mono, and local
  `faster-whisper` with automatic environment provisioning (venv, then
  micromamba).
- Panel pages: summary, transcript with embedded official player, questions per
  line, history, and environment status.
- Markdown export with timestamp links, via the File System Access API.
- Host web routes `/dsh-bili-summary/{status,open,history,transcribe,job,notes,reveal,export}`.
- Agent tools `vsp_status`, `vsp_transcript`, `vsp_save_summary`, `vsp_ask`.
- Per-video cache under `~/.dsh/bili-summary-panel` with atomic JSON writes and
  a six-hour metadata trust window; optional `cookies.txt` for login-gated
  content.
