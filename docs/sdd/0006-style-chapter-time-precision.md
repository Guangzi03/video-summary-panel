# SDD-0006 — Chapter times keep the transcript's precision

- **Status:** Accepted (implemented 2026-10-24; 6 executable criteria green)
- **Date:** 2026-10-24
- **Related:** SDD-0003 (Part disclosure), ADR-0005 (agent writes summaries)
- **Raised by:** the P8 field session, where the agent itself noticed the loss
  (see §1)

## 1. Problem

The `vsp_save_summary` contract says every chapter start "must be a time that
appears in the transcript". The agent obeys — it reports `186.12`, a real cue
start — and the plugin then rounds it to `186`. The chapter no longer points at
a cue:

```
cue starts (raw) : 0.34, 7.22, 14.98, …, 177.7, 186.12, 196.72, …
chapter starts   : 0,    34,   61,   …,        186,    …
```

Measured across every summary on this machine, **no chapter start equals a cue
start**, for any video:

| Video | Chapters | Starts not a real cue | Worst gap to the nearest cue |
|---|---|---|---|
| `BV1ZRbe6eENh` (P1) | 10 | 10 | 0.7 s |
| `BV1ZRbe6eENh_p8` | 5 | 5 | 0.3 s |

The cause is one line, duplicated in two places:

```js
start: Math.max(0, Math.round(Number(chapter.start) || 0))
```

in `service.saveSummary()` and again in the `vsp_save_summary` tool body.

### 1.1 Why it matters beyond tidiness

- A cue is highlighted when `liveTime >= cue.start && liveTime < cue.start + 12`.
  A chapter rounded **down** (186.12 → 186) still selects its cue; one rounded
  **up** (33.66 → 34) can skip the cue whose text the chapter summarises.
- `exportMarkdown()` writes `?t=<start>` links. A rounded start lands up to a
  second off the moment the chapter describes.
- The agent spent a paragraph of its answer explaining that "the tool rounds
  186.12 to 186". The plugin made the caller apologise for its own data loss.
- The contract check ("must appear in the transcript") cannot be enforced while
  the value is rewritten: after rounding, an honestly reported time no longer
  matches any cue, so a validation added later would reject correct input.

## 2. Goals and non-goals

**Goals**

- G1. A chapter start reported at cue precision is stored unchanged, so it
  still equals a cue start after saving.
- G2. The rounding lives in **one** place. The tool does not pre-process the
  value it hands to the service; the service is the only writer (ADR-0005).
- G3. Times remain safe to store: non-negative, finite, and rounded only to
  remove floating-point noise (3 decimals), not to whole seconds.
- G4. Existing summaries keep working; no migration is required and the panel
  renders either shape.

**Non-goals**

- N1. Snapping a chapter to the *nearest* cue. The agent is asked for a real
  cue time; silently moving it would hide a genuine mismatch instead of
  surfacing it.
- N2. Validating that every chapter start exists in the transcript. That is a
  reasonable next step, but it changes the tool's error contract and deserves
  its own spec.
- N3. Any change to cue shaping (`shapeCues`) or to the clock format.

## 3. Behaviour specification

### 3.1 One normalisation rule

`saveSummary()` normalises each chapter with:

- `start` = `round3(max(0, Number(start) || 0))`, where `round3` keeps three
  decimals (`186.12 → 186.12`, `0.34000000000000002 → 0.34`);
- chapters are still sorted by `start` (unchanged);
- `title`/`summary` are untouched.

### 3.2 The tool stops rounding

`vsp_save_summary` passes the agent's values through to `service.saveSummary()`
without arithmetic of its own. If it must coerce, it uses the same rule — but
the intended shape is a pass-through, because ADR-0005 makes the agent's input
the stored truth.

### 3.3 Display and export are unchanged

`clock()` floors to whole seconds for display, which is correct for a
`[mm:ss]` label; `?t=` deep links use the stored value. Both keep working.

## 4. Acceptance criteria

- A1. `saveSummary` stores a cue-precision start unchanged (`186.12` → `186.12`).
- A2. A chapter start stored by `saveSummary` equals a real cue start for a
  transcript whose cues have decimals.
- A3. Floating-point noise is removed (`0.30000000000000004` → `0.3`) and
  negative input is clamped to `0`.
- A4. Chapters are still sorted by `start` after normalisation.
- A5. The `vsp_save_summary` tool body does not round: the value it sends to
  the service is the agent's value.
- A6. `exportMarkdown` emits a `?t=` link carrying the fractional start.

## 5. Risks

- **Index/history shape.** History entries carry `duration`, not chapter times,
  so nothing downstream expects integers.
- **Panel rendering.** `clock()` floors, so a `186.12` start renders `03:06`
  exactly as before; only the stored value and the deep link change.
- A summary written before this change keeps its rounded starts until the agent
  re-saves it. That is acceptable: the values are still monotonic and within a
  second of the cue.

## 6. Acceptance record (2026-10-24)

**Status: accepted.** `npm run check` clean; `npm test` → **79/79**
(12 contract + 25 SDD-0001/0002 + 16 SDD-0003 + 4 picker + 7 SDD-0004 +
9 SDD-0005 + **6 SDD-0006**). All six criteria failed before the change for the
intended reason (`186.12` arrived as `186`).

| Criterion | Result | Evidence |
|---|---|---|
| A1 | pass | `saveSummary` stores `186.12` unchanged |
| A2 | pass | 15 cue-precision chapter starts all survive; the drift set is empty |
| A3 | pass | `0.1 + 0.2` → `0.3`, `-5` → `0`, `0.34000000000000002` → `0.34` |
| A4 | pass | sorting preserved: `[0.34, 33.66, 186.12]` |
| A5 | pass | the tool hands the service `186.12` — observed by spying on `saveSummary` |
| A6 | pass | the export deep link is `?t=186.12`, label still floors to `[5:00]` |

**Contract test updated.** `test/contract.test.mjs` asserted `[0, 300]` for a
`300.4` chapter — that assertion encoded the rounding this spec removes. It now
asserts `[0, 300.4]` and `?t=300.4`, with the label still `[5:00]`.

**Field replay.** The real P8 cache was re-saved with the agent's original
chapter times against the real transcript: stored `0.34, 33.66, 60.86, 106.98,
186.12`, every one a real cue start (the stored file previously read `0, 34, 61,
107, 186`).

**Not verified here:**

- The panel's rendering of a fractional chapter start. `clock()` floors, and the
  cue-highlight test (`liveTime >= start && liveTime < start + 12`) is evaluated
  in the browser; the logic is unchanged but no browser run was made.
- Summaries already on disk keep their rounded starts until re-saved.

## 7. Traceability

| Requirement | Implementation | Test |
|---|---|---|
| G1, §3.1 | `service.mjs` `saveSummary` + `round3` | A1, A2, A3 |
| G2, §3.2 | `tools.mjs` `vsp_save_summary` body | A5 |
| G3 | `round3`, non-negative clamp | A3 |
| G4, §3.3 | `exportMarkdown` unchanged | A6 |
| — | sorting kept | A4 |
