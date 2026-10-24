# SDD-0003 — Multi-Part disclosure, bounded transcripts, download integrity

- **Status:** Accepted (implemented 2026-10-23; 16 executable criteria green)
- **Date:** 2026-10-23
- **Related:** SDD-0002, ADR-0002, ADR-0003
- **Raised by:** field run on `BV1ZRbe6eENh` (see §1)

## 1. Problem

Three defects were observed in one real session (agent summarising
`BV1ZRbe6eENh`, a 13-Part course):

1. **Wrong total duration next to a Part-sized transcript.** `meta.json` stored
   `duration: 8563` (the whole course) while the transcript covered P1 only
   (746 s). The agent spent four extra tool calls, then reported that "the
   metadata is probably wrong". The metadata was correct; the plugin never said
   *which Part* it had transcribed.
2. **A tool result that could not be serialized.** The first `vsp_transcript`
   call in that session returned "non JSON-serializable output"; the agent
   retried. The full cue list is returned as one payload, which is both large
   and (for some content) outside the serializer's contract.
3. **No integrity check on the downloaded audio.** The audio the worker saw was
   745 s, matching P1; nothing in the pipeline would have noticed a truncated
   download.

## 2. Goals and non-goals

**Goals**

- G1. Every surface states how many Parts the video has and which one is in
  scope: `vsp_transcript` text, `vsp_status`, `/open` payload, and the panel
  header (`分P 1/13 · 本 P 12:26 · 全集 2:22:43`).
- G2. A caller can transcribe a specific Part (`vsp_transcript(page)` and the
  panel's Part selector), and each Part caches independently.
- G3. `vsp_transcript` always returns a serializable, bounded payload: at most
  `maxCues` cues per call with a `nextStart` cursor, plus the totals.
- G4. A downloaded audio shorter than 95 % of the expected Part duration fails
  the job with a message naming both durations.

**Non-goals**

- N1. Concatenating all Parts into one transcript/summary (a later spec).
- N2. Streaming progress to the browser (still polled, ADR-0004).

## 3. Behaviour specification

### 3.1 Metadata

`meta.json` gains `pages: [{ page: number, part: string, duration: number }]`
and `page` (the Part in scope, `1` by default). The top-level `duration` stays
the collection total for display, and `pageDuration` carries the Part length.

### 3.2 Cache identity

Cache key is `<BV>[_p<N>]`: `BV1ZRbe6eENh` for P1, `BV1ZRbe6eENh_p3` for P3.
The history index keeps one entry per Part with the Part title as its label.

### 3.3 Tool and route surface

- `vsp_transcript(input, page?, transcribe?, start?, end?, maxCues?)` — `page`
  defaults to `1`; `maxCues` defaults to `400`. The rendered text begins with
  `Part 1/13 «title» · 本 P 12:26 · 全集 2:22:43` and ends with
  `nextStart: <seconds>` when more cues remain.
- `vsp_status(input)` — adds `pages`, `transcribedPages`, `totalPages`.
- `/open { input, page? }` — returns `meta.pages`, `meta.page`,
  `meta.pageDuration`.
- `/transcribe { input, page?, force? }` — queues that Part.

### 3.4 Download integrity

After `downloadAudio()`, compare the PCM length of the prepared WAV with
`pageDuration`; a shorter file raises
`音频不完整：已下载 m:ss，视频该 P 为 m:ss`, and the next run retries the
download rather than reusing the truncated file.

## 4. Acceptance criteria

- A1. `parsePages(meta)` returns every Part with page number, title and
  duration; a single-Part video returns one entry.
- A2. `cacheKey(bvid, page)` is `bvid` for page 1 and `bvid_p<page>` otherwise.
- A3. `vsp_transcript` text contains `Part 1/13`, the Part duration and the
  total duration.
- A4. `vsp_transcript` with `maxCues: 50` returns exactly 50 cues and a
  `nextStart` that equals the 51st cue's start.
- A5. `vsp_transcript(page: 3)` transcribes P3 (a stubbed Bilibili returns P3
  audio + P3 subtitles) and caches it under `BV…_p3`.
- A6. A prepared WAV shorter than 95 % of the Part duration fails the job with a
  message containing both durations.
- A7. The panel header shows `分P n/N` for a multi-Part video and nothing for a
  single-Part video.

## 5. Risks

- Page metadata differs between `ugc_season` and `pages`; only `pages` is
  authoritative for playback and is what the DASH request accepts.
- Bumping the cache key changes history for existing Part-1 entries; the index
  is migrated on read (existing `BV` entries stay valid for page 1).
- Bounding the transcript may split a chapter's evidence across two calls; the
  cursor makes this visible rather than silent.

## 6. Traceability

| Requirement | Implementation | Test |
|---|---|---|
| G1, §3.3 | `bili.mjs` `parsePages`, `service.mjs` `transcriptText` + `formatTranscriptText`, `tools.mjs`, `routes.mjs` (`/open`, `/transcript`, `/status`), `client.js` `partLabel` | A1, A3, A7 |
| G2, §3.2 | `service.mjs` `open`/`startTranscription` (`page`, `cacheKey`), `client.js` `switchPart` + Player `page` | A2, A5 |
| G3 | `service.mjs` `transcriptText` + `clampCues` (`DEFAULT_MAX_CUES` 400, `MAX_MAX_CUES` 2000) | A4 |
| G4, §3.4 | `service.mjs` after `prepareAudio`, `audio.mjs` `wavDuration` | A6 |

## 7. Acceptance record (2026-10-23)

**Status: accepted.** `npm run check` clean; `npm test` → **53/53** (12 contract +
25 SDD-0001/0002 + **16 SDD-0003**). Offline throughout: Bilibili HTTP and the
Python worker are stubbed, so no network, ffmpeg or model is involved.

| Criterion | Result | Evidence |
|---|---|---|
| A1 | pass (3 tests) | `parsePages` keeps every Part and falls back to one unnamed Part without `pages`; `?p=12` is read out of any link; a fixture guard rejects an over-long BV id |
| A2 | pass | `cacheKey('BV…', 3)` → `BV…_p3`, `cacheKey(BV, 0 or 'x')` → `BV` |
| A3 | pass (3 tests) | text begins `Part 1/3 «P1 开场» · 本 P 10:26 · 全集 32:46`; `/status` reports `totalPages`, `pages`, `transcribedPages`; a single-Part video prints no `Part 1/1` |
| A4 | pass (2 tests) | `maxCues: 50` returns 50 cues and `nextStart` = the 51st cue's start; the last page has no cursor; `maxCues: 99999` is clamped to 2000 |
| A5 | pass (2 tests) | `page: 3` transcribes P3 under `BV…_p3` with P3's own cid, leaves P1 untouched, and files a history entry labelled `P3 …` |
| A6 | pass (2 tests) | a 500 s WAV against a 626 s Part fails with `音频不完整：已下载 08:20，视频该 P 为 10:26` and both bad artefacts are deleted; 610 s (97.4 %) proceeds |
| A7 | pass | `partLabel` renders `分P 2/3 · 本 P 10:40 · 全集 32:46` / `Part 1/3` and returns `''` for one Part |

**Specification corrections made during implementation** (recorded per AGENTS.md):

- §3.3 said `/open` returns `meta.pages`; it returns the whole `getVideo` record
  as before, and additionally `page`, `pageTitle` and `pageDuration`. A new
  `/transcript` route exposes the same bounded shape the tool uses, so the
  panel and the model cannot disagree about the Part line.
- §3.4 named the message `音频不完整：已下载 m:ss，视频该 P 为 m:ss`. The
  implemented message keeps that wording and appends the Part number and title;
  A6 asserts both durations by substring, so either form passes.
- The 95 % threshold silently relies on `wavDuration` returning `0` for a file
  it cannot parse; a `0` result skips the check rather than failing a job on a
  header quirk.

**Not verified here (needs a human):**

- A real 20–40 minute multi-Part run end to end; the ASR path was exercised with
  a stub worker only.
- The panel's appearance (Part selector, both themes) in a browser.
- The exact wording Bilibili returns for `pages[].part` on the field video: the
  `Parts:` line assumes titles may already begin with `P<n>`, and strips the
  duplicate prefix accordingly.

## 8. Field evidence (2026-10-23)

`BV1ZRbe6eENh` is 13 Parts (`P1 认识 DeepSeek Harness` 746 s … `P13` 903 s,
total 8563 s). After one session:

- `transcript.json`: `source: "asr"`, 88 cues, first 0.34 s, last end 744.55 s
  — exactly P1.
- `audio-16k.wav`: 745.08 s — P1, not truncated.
- `meta.json`: `duration: 8563` — the whole course.
- `summary.json`: 10 chapters, all within ±3 s of a real cue; 13 points; the
  content was grounded (e.g. "马具" appeared in the ASR as "马去" but the agent
  recognised the meaning).
- The first `vsp_transcript` call in that session failed with "non
  JSON-serializable output"; the second one read the cached transcript.

Conclusion: the summarisation path is sound; the Part disclosure (this spec's
G1) and the payload bound (G3) are the missing pieces.
