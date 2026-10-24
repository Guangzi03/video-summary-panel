# SDD-0004 — Part identity must survive every round trip

- **Status:** Accepted (implemented 2026-10-24; 7 executable criteria green)
- **Date:** 2026-10-24
- **Related:** SDD-0003 (accepted), ADR-0004
- **Raised by:** a field report on `BV1ZRbe6eENh` (see §1), and a review of the
  first fix for it (§7)

## 1. Problem

After SDD-0003 shipped per-Part caching, a user selected **P12** in the 分P
picker and clicked **开始转写**. The panel snapped back to P1 and appeared to do
nothing. The transcription itself had in fact run to completion in the
background (50 cues, page 12, cached under `BV1ZRbe6eENh_p12`); only the UI
lost track of *which* Part it was showing.

A first fix (uncommitted, reviewed in §7) introduced `partRef()` and used it in
`switchPart()` and `startTranscription()`. It is correct as far as it goes, but
the same defect class remains in three other places, each of which reaches the
Host (or the agent) with a container identity that means **P1**:

1. **`loadVideo()` re-fills the link box from `meta.videoId`.** `switchPart()`
   sets `BV…?p=12`, then the `loadVideo()` it calls replaces it with the bare
   `BV…_p12`. Any later click on **打开**, or the post-job refresh, discards the
   selection. Reproduced: `open(BV)` after `switchPart` returns `page 1`.
2. **`summarizePrompt()` builds its reference from `meta.videoId || meta.bvid`.**
   On P12 that is `BV…_p12`, so **让 Agent 总结** asks the agent to summarise
   **P1** while the user is looking at P12. This is the worst of the three: the
   user cannot tell it went wrong, because a summary does appear.
3. **`transcriptText()` accepts a container identity.** `/transcript?videoId=BV…_p12`
   resolves to P1 today. The route is the panel's render source, so any caller
   that passes the identity it just got back loses the Part.

The underlying cause is structural, not three independent slips: the service
returns a **container** identity (`meta.videoId` = `BV…_p12`) and nothing
contracts that a **reference** (`BV…?p=12`) is what must travel back.

## 2. Goals and non-goals

**Goals**

- G1. A Part selection is never silently replaced by P1 through a round trip.
  Every place the panel sends a reference back to the Host carries the Part.
- G2. The agent-facing prompt names the Part the user is looking at, and it is
  built from one helper so a future call site cannot drift.
- G3. The Host under test can resolve a container identity to its own Part, so a
  caller that does send `BV…_p12` still gets P12 (defence in depth; §3.3).
- G4. Panel copy for translation is fixed in one pass: the picker's `第`/`Part`
  prefix is composed with a number in Chinese only, and the existing phrasing is
  asserted so it cannot silently regress (see §6 regression note).

**Non-goals**

- N1. Changing the on-disk cache layout: `BV…_p12` stays the directory name
  (SDD-0003 §3.2 is accepted and not reopened).
- N2. Adding a global "current Part" store; the Part lives on `video.meta.page`.
- N3. Deriving Part identity from `pages[].page` numbering assumptions (§7).

## 3. Behaviour specification

### 3.1 One helper owns reference construction (browser)

`partRef(videoId, page)` stays the only way the panel builds a reference:
`BV…` for P1, `BV…?p=N` otherwise. It must be used by **every** call site that
hands a reference to the Host or to the agent:

| Call site | Before | After |
|---|---|---|
| `switchPart()` → link box | bare identity | `partRef(...)` (already done) |
| `startTranscription()` | bare identity | `partRef(...)` (already done) |
| `loadVideo()` → link box | bare identity | `partRef(...)` |
| `summarizePrompt()` | bare identity | `partRef(...)` |

### 3.2 The link box and the screen never disagree

After any load that settles (open, switch Part, finished job), the link box
shows the reference of the Part on screen. A user may edit the box, but the
panel does not rewrite it to a *different* Part than the one shown.

### 3.3 The service resolves a container identity to its own Part

`transcriptText(input)` and `open(input)` accept all of:
`BV…`, `BV…?p=12`, `https://…/video/BV…?p=12`, and `BV…_p12`.
For a container identity the Part encoded in the suffix is used when the caller
passes no explicit `page`. An explicit `page` still wins.

### 3.4 A shared `page` cannot silently mean P1 (server contract, unchanged)

`startTranscription(input, { page })` and `open(input, { page })` keep the
existing precedence: explicit `page` > `?p=` in the input > suffix > 1.

## 4. Acceptance criteria

- A1. `partRef` round-trips: `pageOfRef(partRef(BV, 12)) === 12`, and
  `partRef(BV, 1)` carries no `?p=`.
- A2. `loadVideo`-style reload keeps the Part: opening what `switchPart` set on
  the box resolves back to P12, not P1.
- A3. `summarizePrompt` for P12 names a reference the Host resolves to P12.
- A4. `service.open('BV…_p12')` returns page 12 with P12's cid and pageDuration.
- A5. `service.transcriptText('BV…_p12')` returns the P12 transcript, and
  `transcriptText('BV…_p12', { page: 3 })` honours the explicit page instead.
- A6. Every reference form of §3.3 resolves to the same Part for the same video.
- A7. The panel's Part picker label composes correctly in both locales
  (no dangling `第` / `Part` with no number).

## 5. Risks

- Resolving a container identity server-side means two inputs now mean the same
  video; the history index is keyed by container identity, so nothing collides.
- `partRef` strips `_p\d+$`; a BV id can never end that way (BV = `BV` + 10
  alphanumerics), so the strip cannot damage a real id.
- A user who deliberately pastes `BV…_p12` gets P12 rather than P1 — that is the
  intended reading of the suffix, not a regression.

## 6. Regression note (from review)

The first fix added `test/sdd-part-picker.test.mjs` (R1–R4). R1 and R4 pin the
"bare identity means P1" behaviour, which §3.3 deliberately *changes* for the
service. Those two tests therefore assert the service's old contract and must be
rewritten to assert the panel-level contract (the box must carry `?p=`), not the
service's tolerance. This spec supersedes their intent; see §7.

## 7. Review record — claims in the first fix that were wrong

Reviewing the first fix against the running code changed three stated facts.
None of them invalidate the `partRef` approach; each one is recorded so the next
reader does not inherit an unverified claim.

| Claim in the first fix | Verified reality |
|---|---|
| "B站 `pages` numbering is always 1..N contiguous, so indexing by position is equivalent" | Unverified. Given sparse metadata (`page` 1, 3, 5) position-based indexing **mislabels** Parts. The revert is acceptable; the justification is an assumption and is recorded as such (N3). |
| "`vsp_transcript` raises `value is not lossless JSON`; unrelated to this bug" | **Wrong on both counts, corrected 2026-10-24.** Unrelated to the Part bug — true. "Not reproduced" — false: the Harness validates tool output with `snapshotJsonValue`, which **rejects** an own property set to `undefined`; `JSON.stringify` drops the key, which is exactly why reading the cache hid the failure. It is a real, universal defect of `vsp_transcript`, fixed under **SDD-0005**. |
| "The cache root is mounted read-only, so the P9/P13 probe dirs cannot be deleted" | The directory is readable and owned by the user with normal permissions. The inability was almost certainly the agent sandbox, not the mount. |

## 8. Acceptance record (2026-10-24)

**Status: accepted.** `npm run check` clean; `npm test` → **64/64**
(12 contract + 25 SDD-0001/0002 + 16 SDD-0003 + 4 picker + **7 SDD-0004**).
Offline throughout: Bilibili HTTP is stubbed and the browser bundle is loaded
through a captured module loader, so no DOM, network or model is involved.

| Criterion | Result | Evidence |
|---|---|---|
| A1 | pass | `partRef` round-trips through the Host's own parser; a container identity is accepted as the base; `partRef('')` is `''` |
| A2 | pass | `referenceFor` is the single rule; reloading the box's contents resolves to P12, not P1 |
| A3 | pass | the prompt contains `BV…?p=12` plus a `（第 12 P「…」）` note, and that reference opens P12 on the Host |
| A4 | pass | `open('BV…_p12')` returns page 12, P12's cid and P12's `pageDuration` |
| A5 | pass | `transcriptText('BV…_p12')` returns the P12 transcript with `Part 12/13`; an explicit `page: 3` wins |
| A6 | pass | container, `?p=`, short URL and `?spm=1&p=12` all resolve to 12; `_p0` falls back to 1 |
| A7 | pass | `分P 12/13 · …` and `Part 12/13 · …` — no dangling `第`, no doubled `Part` |

**Field replay.** The exact failing sequence was replayed against a stubbed API:
pick P12 → `loadVideo(bare identity)` → transcribe. Result: `12 → 12 → 12`, and
an explicit `page: 3` still yields 3.

**Specifications corrected during implementation** (per AGENTS.md):

- §3.3 initially routed the suffix lookup through `parseBiliId`. That was wrong:
  `parseBiliId` returns only the BV, so `_p12` was already gone when the Part was
  read. The suffix is now read from the raw input text.
- §6 predicted that R1/R4 would need rewriting; both were. R4's assertion is
  inverted (it pinned the old "container means P1" contract that §3.3 replaces)
  and R1 now states the panel-side reason rather than a service-side rule.
- `service.mjs`'s private `pageOfId` was folded into `bili.mjs`
  `pageFromCacheKey`; one parser now serves both the write and read paths.

**Not verified here:**

- The panel in a real browser (the bundle is exercised through its factory, not
  rendered).
- That Bilibili never returns a non-contiguous `pages[].page` (§7, N3). The code
  still indexes by array position, which is correct for the field video and
  wrong only under that unobserved assumption.

## 9. Traceability

| Requirement | Implementation | Test |
|---|---|---|
| G1, §3.1, §3.2 | `client.js` `partRef`, `loadVideo`, `switchPart`, `startTranscription` | A1, A2 |
| G2, §3.1 | `client.js` `summarizePrompt` | A3 |
| G3, §3.3 | `bili.mjs` `pageFromCacheKey`, `service.mjs` `requestedPage` | A4, A5, A6 |
| G4 | `client.js` `partOptionLabel` + `COPY` | A7 |
