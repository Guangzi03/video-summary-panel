# Handover — current state of `bili-video-summary-panel`

*Last updated: 2026-10-24 (SDD-0005 implemented: tool payloads are lossless JSON). This file is the single source
of truth for "where things stand". Read it first when resuming work with a cold
context, then follow the pointers.*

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
| Live test video | `BV1ZRbe6eENh` — 13-Part course; **P1 (746 s)**, **P8 (247 s, 31 cues)** and **P12 (443 s, 50 cues)** are transcribed and cached; P1 and P8 have summaries |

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
| Multi-Part videos | **shipped**: every surface states `Part n/N`, `page` selects a Part, each Part caches as `BV…_p<N>` | SDD-0003 (accepted) |
| Part identity round trips | **fixed** (field bug: picking P12 then 开始转写 snapped back to P1 and looked dead). Every reference the panel sends carries the Part; the service also resolves a `_p<N>` suffix | SDD-0004 (accepted) |
| `vsp_transcript` oversize payload | **fixed**: ≤ `maxCues` (default 400, cap 2000) with a `nextStart` cursor | SDD-0003 G3 / A4 |
| Tool payloads are lossless JSON | **fixed** (field bug: every `vsp_transcript` call failed with `value is not lossless JSON`; `nextStart`/`note` were keys set to `undefined`). Every tool body now returns `jsonSafe(...)`, which also normalises `-0`, sparse arrays and `BigInt`; `transcriptText` omits absent fields | SDD-0005 (accepted) |
| Download length guard | **shipped**: a WAV under 95 % of the Part fails the job and deletes both artefacts | SDD-0003 G4 / A6 |
| Chapter time precision | **fixed**: `saveSummary` no longer rounds to whole seconds, so a chapter start still equals the cue it describes (`186.12`, not `186`). Summaries already on disk keep rounded starts until re-saved | SDD-0006 (accepted) |

## 4. Open work, in priority order

1. **Manual, user-owned — the one big gap.** Run a real 20–40 minute video (ideally
   multi-Part) end to end: transcription through a real worker, the panel's Part
   selector in both themes, and a live proxy install. Everything shipped since
   SDD-0003 is proven offline only.
2. **SDD-0003 follow-ups, none blocking:** the `Parts:` line assumes `pages[].part`
   may start with `P<n>` and strips the duplicate; confirm against a real
   response. Consider a "transcribe all Parts" action (explicit non-goal N1, needs
   its own spec).
3. **ADR for Part identity.** `cacheKey` (`BV` for P1, `BV…_p<N>` otherwise) is a
   durable storage decision living only in SDD-0003 §3.2. Worth an ADR when a
   third storage rule appears.

## 4b. The lossless-JSON trap (SDD-0005)

A tool body's return value is validated by the Harness with `snapshotJsonValue`
(`dsh-tools` `createSuccessResult`): an own property whose value is `undefined`
fails the **whole** call, while `JSON.stringify` drops the key silently — so the
cached file looks valid and only the tool call dies. Never return a raw service
object from a tool: `jsonSafe()` in `tools.mjs` wraps every `execute`, and a
service field that may be absent must be **omitted** (`...(cond ? {x} : {})`),
not set to `undefined`. A running Host does not pick up a `tools.mjs` edit
until it restarts.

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
- **`meta.videoId` is a container identity, not a reference.** `BV…_p12` handed
  back to an older `/open` meant P1 (SDD-0004). Build references with
  `partRef`/`referenceFor` in the panel, or pass an explicit `page`. The service
  now also reads the `_p<N>` suffix, but never rely on that alone.
- **A BV id is `BV` + exactly 10 characters.** `parseBiliId` truncates a longer
  id, so a test fixture with 11+ characters silently becomes a different video:
  cache lookups miss every time and a cache test passes for the wrong reason.
  `sdd-multi-part.test.mjs` asserts its own fixture for this reason.
- Do not delete cache entries you did not create; clear your own test videos
  afterwards (`BV1GJ411x7h7` is a test entry that may be removed).

## 6. SDD index

| ID | Title | Status |
|---|---|---|
| [0001](sdd/0001-style-provisioning-proxy.md) | Proxy for installation and model downloads | Accepted, field-fixed |
| [0002](sdd/0002-style-whisper-model-download.md) | `av` 19 breaks transcription; model download reliability | Accepted, root cause reproduced and fix verified |
| [0003](sdd/0003-style-multi-part-videos.md) | Multi-Part videos, bounded transcripts, download integrity | Accepted, 16 executable criteria green |
| [0004](sdd/0004-style-part-identity-round-trip.md) | Part identity survives every round trip | Accepted, field bug fixed, 7 criteria green |
| [0005](sdd/0005-style-lossless-tool-output.md) | Tool payloads are lossless JSON | Accepted, field bug fixed, 9 criteria green |
| [0006](sdd/0006-style-chapter-time-precision.md) | Chapter times keep the transcript's precision | Accepted, 6 criteria green |

## 7. Where to resume

A cold context should be able to start without re-deriving anything:

1. `git log --oneline` — SDD-0003 is committed; `git status` must be clean.
2. `npm run check && npm test` — must be **79/79** before touching anything
   (12 contract + 67 SDD across SDD-0001..0006).
3. Pick work from §4. The code is read in this order: `service.mjs`
   (`open`, `transcriptText`, `runJob`), then `bili.mjs` (`parsePages`,
   `cacheKey`), then `tools.mjs`/`routes.mjs` (both go through `transcriptText`),
   then `client.js` (`partLabel`, `switchPart`).
4. For a new feature, write `test/sdd-<slug>.test.mjs` first and watch it fail.
5. Update `docs/HANDOVER.md`, the SDD acceptance record, `docs/sdd/README.md`,
   the README pair and `CHANGELOG.md` in the same commit.

## 8. Release checklist

```bash
npm run check     # node --check every JS file
npm test          # 79 offline tests today (12 contract + 67 SDD)
```

Then reinstall the bundle, toggle the row, and confirm with
`cordis_inspect_query` that `sidebar.right.pane.tab` still has
`bili-video-summary-panel` and that `Tool.listTools` lists the four `vsp_*`
tools; `curl http://127.0.0.1:3080/dsh-bili-summary/status` must answer
`ok: true`.
