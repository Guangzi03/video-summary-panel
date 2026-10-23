# Handover — current state of `bili-video-summary-panel`

*Last updated: 2026-10-23. This file is the single source of truth for
"where things stand". Read it first when resuming work with a cold context,
then follow the pointers.*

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
| Running Host | serves the **current** routes (`/dsh-bili-summary/proxy-prefs` → 200), so the io_uring-era generation is gone |
| Live test video | `BV1ZRbe6eENh` — 13-Part course; only **P1 (746 s)** was transcribed and summarised |

## 3. Status of every feature

| Feature | State | Spec / evidence |
|---|---|---|
| Right-Sidebar tab, five pages, player sync | shipped; **browser appearance never verified** | README |
| Bilibili metadata, subtitles, chapters | shipped | `bili.mjs`, contract tests |
| Local transcription (faster-whisper) | shipped; **real end-to-end run succeeded** on 2026-10-23 (tone clip: load ≈ 10 s, decode OK; real video `BV1ZRbe6eENh` produced 88 cues) | SDD-0002 |
| Agent-written summaries | shipped, verified on `BV1ZRbe6eENh` (10 chapters, 13 points) | SDD-0005 evidence |
| Export Markdown, notes, history | shipped | contract tests |
| Install proxy | shipped, routes live; **probe verified through a real proxy only by unit test** | SDD-0001 |
| `av` 19 fix + self-repair | shipped and **verified on this machine** | SDD-0002 |
| Multi-Part videos | **broken: P1 only, not disclosed** | SDD-0003 (P0) |
| `vsp_transcript` oversize payload | **open: one call died as "non JSON-serializable output"** | SDD-0003 (P1) |
| Download length guard | open | SDD-0003 (P1) |

## 4. Open work, in priority order

1. **SDD-0003 P0 — multi-Part disclosure and selection.** The field defect: a
   13-Part video reported `duration: 8563` (whole course) while the transcript
   covered only P1 (746 s); the agent spent four extra tool calls and concluded
   the metadata was wrong. Fix: persist `pages`, state the transcribed Part and
   the Part count in `vsp_transcript`/`vsp_status`/`/open`, and add a `page`
   parameter. Acceptance criteria are already written in SDD-0003.
2. **SDD-0003 P1 — bound the `vsp_transcript` payload** so the result can always
   be serialized and read; return a page of cues with a cursor instead of the
   whole transcript.
3. **SDD-0003 P1 — verify the downloaded audio length** against the expected
   Part duration and fail loudly instead of transcribing a truncated file.
4. **Manual, user-owned:** look at the panel in the browser (both themes), and
   complete one install through the live proxy.

## 5. Known-traps checklist (each one has cost time before)

- Editing a `routes.mjs`/`service.mjs` on disk changes nothing until the Host
  reloads. Never read a 404 on a new route as a bug before checking whether an
  old route from the same generation answers.
- The sandbox blocks writes under `~/.dsh`; use `danger-full-access` for the
  cache and say why in the justification.
- `probePython()` must never trust a path printed by the probe script (fixed,
  A9); keep that property when touching `python.mjs`.
- `av >= 19` must keep being rejected by `status()`; the requirement lives in
  `DEFAULT_PIP_PACKAGE`.
- The worker is single-flight; a second request queues.
- Do not delete cache entries you did not create; clear your own test videos
  afterwards (`BV1GJ411x7h7` is a test entry that may be removed).

## 6. SDD index

| ID | Title | Status |
|---|---|---|
| [0001](sdd/0001-style-provisioning-proxy.md) | Proxy for installation and model downloads | Accepted, field-fixed |
| [0002](sdd/0002-style-whisper-model-download.md) | `av` 19 breaks transcription; model download reliability | Accepted, root cause reproduced and fix verified |
| [0003](sdd/0003-style-multi-part-videos.md) | Multi-Part videos, bounded transcripts, download integrity | Proposed — **next task** |

## 7. Where to resume

A cold context should be able to start SDD-0003 without re-deriving anything:

1. `git log --oneline` — the last commit is the checkpoint taken while writing
   this file (`docs consolidated, 37 tests green`).
2. `npm run check && npm test` — must be 37/37 before touching anything.
3. Read `docs/sdd/0003-style-multi-part-videos.md` §3 and §4 — those are the
   behaviour and acceptance criteria to implement; write
   `test/sdd-multi-part.test.mjs` first and watch it fail.
4. Implement in `bili.mjs` (`parsePages`), `service.mjs` (`jobDir`,
   `startTranscription`, the download-length check), `tools.mjs`
   (`vsp_transcript` page + cursor), `routes.mjs` (`/open`, `/transcribe`),
   `client.js` (header `分P n/N`).
5. Update `docs/HANDOVER.md`, `docs/sdd/0003-…` acceptance record,
   `docs/sdd/README.md`, the README pair and `CHANGELOG.md` in the same commit.

## 8. Release checklist

```bash
npm run check     # node --check every JS file
npm test          # 37 offline tests today (12 contract + 25 SDD)
```

Then reinstall the bundle, toggle the row, and confirm with
`cordis_inspect_query` that `sidebar.right.pane.tab` still has
`bili-video-summary-panel` and that `Tool.listTools` lists the four `vsp_*`
tools; `curl http://127.0.0.1:3080/dsh-bili-summary/status` must answer
`ok: true`.
