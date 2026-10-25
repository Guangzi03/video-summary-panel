# Handover — current state of `bili-video-summary-panel`

*Last updated: 2026-10-25, at the end of development phase 1. This file is the
single source of truth for "where things stand". Read it first when resuming
work with a cold context, then follow the pointers.*

> **Phase 1 is complete.** Every feature listed in §3 is shipped, the offline
> suite is green (87 tests), and the plugin has been used on real videos: 13
> transcripts and 9 summaries exist on this machine. What remains is the list in
> §4 — none of it blocks normal use.

## 1. What this project is

A DeepSeek Harness plugin installed into the user's **web** profile: a
right-Sidebar tab **B站总结** that turns a Bilibili link into a timed transcript
(platform subtitles or local `faster-whisper`), plus four agent tools
(`vsp_transcript`, `vsp_save_summary`, `vsp_status`, `vsp_ask`) over one Host
service.

- Package directory (the installer source): this directory.
- Profile link: `~/.dsh/profiles/web/node_modules/bili-video-summary-panel`
  → this directory (symlink). Reinstall with `plugin_manager`
  `install_bundle` using the absolute package path; the running Host only picks
  up a new generation after the bundle row is toggled (disable/enable) **and**
  DSH restarts.
- Cache root: `~/.dsh/bili-summary-panel` (`config.json`, `videos/<BV>/`,
  `venv-py3/`, `models/`).

Read in this order: [`README.md`](../README.md) (contracts) →
[`docs/adr/`](../docs/adr/README.md) (why) → [`docs/sdd/`](sdd/README.md)
(specs + acceptance records) → [`AGENTS.md`](../AGENTS.md) (rules for coding
agents).

## 2. Environment facts verified on this machine

| Fact | Value / evidence |
|---|---|
| Node | v26.11.1 |
| System Python | 3.14.8, `venv` works |
| `ffmpeg` | present (`/usr/bin/ffmpeg`) |
| Transcriber venv | `~/.dsh/bili-summary-panel/venv-py3`: **av 18.1.0 + faster-whisper 1.2.1** (rebuilt 2026-10-23 with the `av<19` pin) |
| `~/.cache` | **not writable** — every worker write must stay under the cache root (`HF_HOME`, `HF_HUB_CACHE`) |
| PyPI download speed | often slow/interrupted; user has a proxy configured in `config.json` (`http://127.0.0.1:7897`) |
| Running Host | **current generation, re-verified 2026-10-25**: `/transcript` answers 200, `/status?input=…` returns `totalPages: 13` and `transcribedPages: [1, 3, 8, 9, 11, 12]`, and the payload carries **no `undefined` keys** |
| Live test video | `BV1ZRbe6eENh` — 13-Part course (total 8563 s). Six Parts are transcribed: **P1** (746 s, 88 cues, summary), **P3** (804 s, 99 cues, summary), **P8** (247 s, 31 cues, summary, chapter times hand-corrected), **P9** (1654 s, 176 cues, no summary), **P11** (72 cues, summary), **P12** (443 s, 50 cues, no summary). `_p2` holds metadata only (a Part opened, never transcribed) |

Which Parts are transcribed can be read without the panel:

```bash
curl -s 'http://127.0.0.1:3080/dsh-bili-summary/status?input=BV1ZRbe6eENh'
```

## 3. Status of every feature

| Feature | State | Spec / evidence |
|---|---|---|
| Right-Sidebar tab, five pages, player sync | shipped; the panel itself was reviewed in both themes (2026-10-24). No session has recorded clicking a cue and watching the embedded player follow | README |
| Bilibili metadata, subtitles, chapters | shipped | `bili.mjs`, contract tests |
| Local transcription (faster-whisper) | shipped and **verified on real audio**: 13 transcripts, every one `source: asr`. The longest, P9, produced 176 cues over 1653 s (27 min, 99.9 % coverage) with the prepared WAV measuring 1653.1 s against a 1654 s `pageDuration` | SDD-0002, SDD-0003 G4 |
| Multi-Part videos | **shipped and exercised on real data**: six Parts of one course are cached independently (`BV…`, `_p3`, `_p8`, `_p9`, `_p11`, `_p12`), 5 of the 13 transcripts are Part-scoped, and `/status` reports them | SDD-0003, SDD-0004 |
| Part identity round trips | **fixed** (field bug: picking P12 then 开始转写 snapped back to P1 and looked dead) | SDD-0004 |
| Agent-written summaries | shipped and **verified end to end**: 9 summaries exist on disk, including multi-Part (`BV1ZRbe6eENh` P1/P3/P8/P11) and single-Part videos. In a batch of four sessions — three on one afternoon (2026-10-24, ~13:02–13:52) and the fourth the next morning (10-25 02:35), under 26 h apart — every one produced a summary; P3 came through the panel's 让 Agent 总结. One session hit the agent-side failure recorded in SDD-0008 and recovered on retry. P8's chapter times were hand-corrected after SDD-0006 | SDD-0005, SDD-0006, SDD-0008 |
| Chapter time precision | **fixed**: `saveSummary` keeps cue precision (`186.12`, not `186`) | SDD-0006 |
| Tool payloads are lossless JSON | **fixed and live**: `jsonSafe()` wraps every tool body; live `/transcript` returns no `undefined` keys | SDD-0005, ADR-0008 |
| `vsp_transcript` oversize payload | **fixed**: ≤ `maxCues` (default 400, cap 2000) with a `nextStart` cursor | SDD-0003 G3 / A4 |
| Download length guard | **shipped and exercised on real audio** | SDD-0003 G4 / A6 |
| Export Markdown, notes, history | shipped | contract tests |
| Install proxy | shipped; **a real isolated install succeeded through `127.0.0.1:7897` on 2026-10-24** (243 s, venv + faster-whisper + `av<19`) | SDD-0001, SDD-0007 |
| First-run provisioning | **fixed**: `python.mjs` called three proxy helpers it never imported, so every install without an existing venv died in seconds. Now imports them, and a test executes the real `installVenv` | SDD-0007 |
| `av` 19 fix + self-repair | shipped and **verified on this machine** | SDD-0002 |

## 4. Open work, in priority order

Nothing here blocks normal use; all of it was reviewed with the user at the end
of phase 1 and deliberately deferred.

1. **Player seek sync — unrecorded, so unconfirmed.** Clicking a cue posts `seek`
   to the Bilibili iframe (`client.js` `seek()`), and the code path is exercised
   by nothing but a human watching. No session has reported doing it, in either
   direction, so it is neither known-good nor known-broken. Worth one look
   whenever the transcript page is next open.
2. **P1's stored summary still has rounded chapter starts** (`0, 300, …`): it was
   written before SDD-0006. Re-run the agent, or apply the same correction P8
   received. No code migrates old summaries (SDD-0006 §5) — P8 was fixed by hand.
3. **`hasSummary` never appears in `index.json`.** `saveSummary()` writes the flag,
   but any later `open()` re-upserts a `historyEntry` without it, so the history
   list cannot tell which Parts have a summary. Cosmetic today (the panel reads
   `summary.json` directly); worth a small spec if history ever needs it.
4. **SDD-0003 follow-ups, none blocking:** the `Parts:` line assumes
   `pages[].part` may start with `P<n>` and strips the duplicate; consider a
   "transcribe all Parts" action (explicit non-goal N1, needs its own spec).
5. **ADR for Part identity.** `cacheKey` (`BV` for P1, `BV…_p<N>` otherwise) is a
   durable storage rule living only in SDD-0003 §3.2. Worth an ADR when a third
   storage rule appears.

## 5. Known-traps checklist (each one has cost time before)

- **A running Host keeps the module generation it booted with.** Editing
  `routes.mjs`/`service.mjs`/`tools.mjs` changes nothing until DSH restarts.
  Never read a 404 on a new route as a bug before checking whether an old route
  from the same generation answers. Verify a generation with
  `/dsh-bili-summary/transcript` (added in SDD-0003): a 404 means an old Host.
- **Tool output is a wire format (ADR-0008).** The Harness validates a tool body
  with `snapshotJsonValue`: an own property holding `undefined` fails the whole
  call, while `JSON.stringify` drops it — so a cached file and a route can look
  fine while `vsp_transcript` dies with `value is not lossless JSON`. Every body
  is wrapped in `jsonSafe()`; an absent value must be an absent key.
- **The same rule binds the agent's own code (SDD-0008).** Two different failures
  sound alike, and reading the wrong one sends you hunting in the plugin:
  - `tool "vsp_transcript" returned invalid output: value is not lossless JSON`
    — **our** tool body is at fault; look at `tools.mjs`/`service.mjs`.
  - `code run failed (invalid-output): program completion must be lossless JSON`
    — the **agent's** code returned an object with an `undefined`-valued key,
    e.g. `return { …, nextStart: r.nextStart }` when `nextStart` is absent from
    the result (it is omitted by design). The plugin is fine; the tool call in
    the log succeeded. One field session hit this and recovered on retry.
- **`meta.videoId` is a container identity, not a reference.** `BV…_p12` must not
  be handed back to mean "P1" (SDD-0004). Build references with
  `partRef`/`referenceFor` in the panel, or pass an explicit `page`. The service
  also reads the `_p<N>` suffix, but do not rely on that alone.
- **Never round a chapter start to whole seconds** (SDD-0006). It must stay equal
  to the cue start it describes; `normalizeStart()` only trims float noise.
- **A BV id is `BV` + exactly 10 characters.** `parseBiliId` truncates a longer
  id, so a test fixture with 11+ characters silently becomes a different video:
  cache lookups miss every time and a cache test passes for the wrong reason.
- The sandbox blocks writes under `~/.dsh`; use `danger-full-access` for the
  cache and say why in the justification. The cache root is **not** a read-only
  mount — an earlier agent reported it as such and was wrong.
- `probePython()` must never trust a path printed by the probe script (fixed,
  A9); keep that property when touching `python.mjs`.
- **A green unit test of a helper does not prove its caller.** `pipArgsWithProxy`
  was fully tested while `python.mjs` called it without importing it, killing
  every first-run install (SDD-0007). When you touch provisioning, run
  `test/sdd-provisioning.test.mjs`, which executes the real `installVenv`.
- `av >= 19` must keep being rejected by `status()`; the requirement lives in
  `DEFAULT_PIP_PACKAGE`.
- The worker is single-flight; a second request queues.
- Do not delete cache entries you did not create.

## 6. SDD index

| ID | Title | Status |
|---|---|---|
| [0001](sdd/0001-style-provisioning-proxy.md) | Proxy for installation and model downloads | Accepted, field-fixed |
| [0002](sdd/0002-style-whisper-model-download.md) | `av` 19 breaks transcription; model download reliability | Accepted, root cause reproduced and fix verified |
| [0003](sdd/0003-style-multi-part-videos.md) | Multi-Part videos, bounded transcripts, download integrity | Accepted, 16 criteria green |
| [0004](sdd/0004-style-part-identity-round-trip.md) | Part identity survives every round trip | Accepted, field bug fixed, 7 criteria green |
| [0005](sdd/0005-style-lossless-tool-output.md) | Tool payloads are lossless JSON | Accepted, field bug fixed, 9 criteria green |
| [0006](sdd/0006-style-chapter-time-precision.md) | Chapter times keep the transcript's precision | Accepted, 6 criteria green |
| [0007](sdd/0007-style-provisioning-must-run.md) | Provisioning must actually run | Accepted, field defect fixed, 5 criteria green |
| [0008](sdd/0008-style-undefined-rule-spans-agent-code.md) | The undefined rule spans agent code, not only tools | Accepted (documentation only) |

## 7. Where to resume

A cold context should be able to start without re-deriving anything:

1. `git log --oneline` — the last commit closes phase 1; `git status` must be
   clean.
2. `npm run check && npm test` — must be **87/87** before touching anything
   (12 contract + 75 SDD across SDD-0001..0008).
3. Confirm the live Host is current:
   `curl -s -o /dev/null -w '%{http_code}' 'http://127.0.0.1:3080/dsh-bili-summary/transcript?videoId=BV1ZRbe6eENh_p8'`
   must print `200`.
4. Pick work from §4. Code reading order: `service.mjs` (`open`,
   `transcriptText`, `runJob`, `saveSummary`), then `bili.mjs` (`parsePages`,
   `cacheKey`, `pageFromCacheKey`), then `tools.mjs`/`routes.mjs` (both go
   through `transcriptText`), then `client.js` (`partRef`, `referenceFor`,
   `switchPart`).
5. For a feature or a field defect, write `test/sdd-<slug>.test.mjs` first and
   watch it fail for the right reason.
6. Update `docs/HANDOVER.md`, the SDD acceptance record, `docs/sdd/README.md`,
   the README pair, `CHANGELOG.md` and (if a principle changed) an ADR in the
   same commit.

## 8. Release checklist

```bash
npm run check     # node --check every JS file
npm test          # 87 offline tests today (12 contract + 75 SDD)
```

Then reinstall the bundle, toggle the row, restart DSH, and confirm with
`cordis_inspect_query` that `sidebar.right.pane.tab` still has
`bili-video-summary-panel` and that `Tool.listTools` lists the four `vsp_*`
tools;
`curl 'http://127.0.0.1:3080/dsh-bili-summary/transcript?videoId=BV1ZRbe6eENh_p8'`
must answer `200` with `page: 8`.
