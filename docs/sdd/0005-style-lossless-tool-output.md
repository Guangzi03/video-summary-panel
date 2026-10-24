# SDD-0005 — Tool payloads must be lossless JSON

- **Status:** Accepted (2026-10-24; spec written before implementation, 6 executable criteria green)
- **Date:** 2026-10-24
- **Related:** SDD-0003 (bounded transcripts), SDD-0004 (part identity)
- **Supersedes the §7 correction in:** SDD-0004 ("not reproduced … not carried
  forward as a known defect")

## 1. Problem

A second field report on `BV1ZRbe6eENh?p=8` shows the defect that SDD-0004 §7
recorded as unreproducible:

> `Error: tool "vsp_transcript" returned invalid output: value is not lossless JSON`

The agent retried the tool many times, every call failed, and it only produced a
summary by reading `transcript.json` from the cache directory by hand. The
transcription itself succeeded: page 8, 31 cues, 246.6 s, cached under
`BV1ZRbe6eENh_p8`. The failure is entirely in the **return path**.

### 1.1 Where the value dies

The Harness validates every successful tool body before rendering it
(`dsh-tools` `createSuccessResult` → `snapshotToolValue` → `snapshotJsonValue`):

| Harness step | Consequence for us |
|---|---|
| `snapshotJsonValue(candidate)` returns `undefined` for a non-JSON value | `ToolOutputError: value is not lossless JSON` |
| the check walks **own enumerable keys** and rejects `undefined` | one `undefined` field fails the whole call |
| JSON.stringify would have dropped the key silently | the failure is **not** visible in the cached file, which is valid JSON |

### 1.2 Cause

`service.transcriptText()` builds `frame.result` with two conditional fields:

```js
nextStart: <number> | undefined,        // set only when more cues remain
note: '…'      | undefined,             // set only when no transcript exists
```

`vsp_transcript` returns `{ ...view.result, text: view.text }`. The spread
copies the keys, so **every** state carries at least one `undefined`:

| State | `nextStart` | `note` | Verdict |
|---|---|---|---|
| Part fully transcribed, within limit | `undefined` | `undefined` | fails |
| Transcript longer than `maxCues` | number | `undefined` | fails |
| No transcript yet (before `transcribe`) | `undefined` | string | fails |

Measured with the Harness's own `isJsonValue`: all three are `false`; the same
objects after a `JSON.parse(JSON.stringify(…))` round trip are `true`. Every
other `vsp_*` tool happened to return only defined values, which is why the
defect surfaced on `vsp_transcript` alone and only after SDD-0003 added the
conditional fields.

### 1.3 Why the tests missed it

The offline suite asserts on the service's return value directly. Nothing
applied the Harness's own JSON rule to what a **tool** returns, so a contract the
service satisfies and the transport rejects went unnoticed.

## 2. Goals and non-goals

**Goals**

- G1. `vsp_transcript` succeeds for **every** state of §1.2 and returns its
  rendered text.
- G2. The rule lives in one place. Every `vsp_*` tool result is lossless JSON,
  so a future field cannot reintroduce the defect.
- G3. The transcript is still reachable when the tool path is broken: the
  rendered text is the primary contract, and the JSON carries no `undefined`.
- G4. A regression test fails on the current code for the right reason and
  passes after the fix, using the Harness's own `isJsonValue` when available.

**Non-goals**

- N1. Changing the panel route payloads (`/transcript` etc.). They travel as
  `JSON.stringify` bodies, where `undefined` fields are correctly dropped.
- N2. Reworking the bound/cursor design of SDD-0003.
- N3. Writing a summary for the field report's Part: the agent already stored
  one; this spec is about the transport.

## 3. Behaviour specification

### 3.1 One sanitizer owns tool output

`tools.mjs` gains `jsonSafe(value)`: a recursive copy that drops
`undefined`-valued keys, converts non-finite numbers to their JSON form, and
leaves everything else untouched. It is applied to the value returned by
**every** `vsp_*` tool's `execute`:

| Tool | Today | After |
|---|---|---|
| `vsp_status` | returned as-is | `jsonSafe(...)` |
| `vsp_transcript` | `{ ...result, text }` | `jsonSafe({ ...result, text })` |
| `vsp_save_summary` | return object | `jsonSafe(...)` |
| `vsp_ask` | `{ prompt }` | `jsonSafe(...)` |

The rule is structural, not a fix for the two known keys: it holds for a body
the service grows later.

### 3.2 `nextStart` stays absent, never `undefined`

A value with no next page **omits** `nextStart` rather than setting it to
`undefined`. The rendered text already distinguishes the two cases
("还有 N 句 … 用 start: X 继续读取" vs `nextStart: none`), so the model's view
does not change.

### 3.3 The rendered text remains the contract

`formatTranscript(value)` is unchanged: it prefers `value.text` (the service's
own render, SDD-0003 G1) and falls back to pretty-printed JSON.

## 4. Acceptance criteria

- A1. `vsp_transcript` semantics: the value a transcript tool returns for a
  fully transcribed Part, for a page cut by `maxCues`, and for a Part with no
  transcript yet are each lossless JSON.
- A2. None of the three values contains an `undefined`-valued key; `nextStart`
  is absent when there is no next page.
- A3. The rendered text the model reads is unchanged by the sanitization: it
  still starts with the Part line and still ends with `nextStart: none` (or the
  continuation hint).
- A4. `jsonSafe` drops `undefined` keys at any depth (object fields, array
  items stay in place), and leaves a JSON value byte-identical.
- A5. Every registered tool's `execute` result is passed through the sanitizer
  (structure check over the real tool table).
- A6. A value carrying `undefined`/NaN survives `jsonSafe` and is accepted by
  the Harness's `isJsonValue` (skipped only if the Harness package is absent).
- A7. The non-`undefined` shapes `snapshotJsonValue` also rejects (`-0`, a sparse
  array, a `BigInt`) are cleaned by `jsonSafe` too (added 2026-10-24, see §7).

## 5. Risks

- **Silent data loss.** Dropping `undefined` keys is lossy by definition; that is
  the point (JSON has no `undefined`). Any consumer that distinguished "absent"
  from "undefined" cannot, but neither can the wire format.
- **Double sanitization cost.** Transcript payloads are at most 2000 cues; the
  copy is linear and negligible next to the tool's own render.
- `jsonSafe` must not stringify a large object graph twice; it walks and copies.

## 6. Traceability

| Requirement | Implementation | Test |
|---|---|---|
| G1, §3.1 | `tools.mjs` `jsonSafe` + per-tool application | A1, A5 |
| G2 | one sanitizer, applied to every tool | A5 |
| §3.2 | `service.transcriptText` omits `nextStart` | A2 |
| G3 | `formatTranscript` untouched | A3 |
| G4 | `isJsonValue` from the Harness in the test | A6 |

## 7. Acceptance record (2026-10-24)

**Status: accepted.** `npm run check` clean; `npm test` → **73/73**
(12 contract + 25 SDD-0001/0002 + 16 SDD-0003 + 4 picker + 7 SDD-0004 +
**9 SDD-0005**). Offline throughout: Bilibili HTTP is stubbed, the Harness's own
`isJsonValue` is loaded from the installed package.

| Criterion | Result | Evidence |
|---|---|---|
| A1 | pass | all three transcript states are lossless: fully transcribed (no `nextStart`, no `note`), cut by `maxCues`, and no transcript yet |
| A2 | pass | `Object.hasOwn(result, 'nextStart')` is `false` when there is no next page, before and after sanitization |
| A3 | pass | rendered text unchanged: leads with `# title — owner` and `Part 8/13 «P8 再次打开»`, keeps `[00:00] 第一句。` and `nextStart: none` |
| A4 | pass | `jsonSafe` drops `undefined` keys at any depth, maps `undefined` array items to `null` (positions preserved), and returns an already-JSON value equal to its input |
| A5 | pass | a real `registerTools()` pass registers exactly `vsp_ask`, `vsp_save_summary`, `vsp_status`, `vsp_transcript`; each body is executed through the stub registry against a service that leaks `undefined` and returns an accepted value |
| A6 | pass | `{a: undefined, b: NaN, c: {d: undefined}}` is rejected raw and accepted after `jsonSafe` |
| A7 | pass | `-0` → `0`, a sparse array → `[1, null, 3]`, a `BigInt` → its decimal string; every case is `isJsonValue` and stringifiable |

**Root cause reproduced against the original code** (independent of the test
file, which cannot even import `jsonSafe` before the fix):

```
=== ORIGINAL CODE:  tool value not lossless: true   undefined keys: nextStart,note
=== FIXED CODE:     tool value not lossless: false  undefined keys: none
```

**Field replay.** The real P8 cache (`BV1ZRbe6eENh_p8`: 31 cues, 246.6 s) was
copied into a writable cache root and driven through the **registered**
`vsp_transcript` body: `accepted by Harness rule: true`, `cues: 31`,
`page: 8`, `nextStart present: false`, header
`Part 8/13 «8. 关闭dsh后如何再次打开» · 本 P 04:07 · 全集 2:22:43`.

**Specifications corrected during implementation:** the fixture first modelled
`BV1ZRbe6eENh` as two Parts, so P8 was really P2 and half the criteria failed
for the wrong reason; it is now a faithful 13-Part list. §3.1 also wraps the
tool at registration (`sanitized(defineTool({...}))`) rather than at each
`execute`, so a tool added later cannot bypass the rule — that is what A5 pins.

**Not verified here:**

- The **live Host** still runs the module generation it booted with, so the
  running `vsp_transcript` keeps failing until DSH restarts. The fix is proven
  on disk and through the registered bodies, not through the running server.
- A real agent turn calling `vsp_transcript` end to end after the restart.

## 8. Review correction (2026-10-24)

The first implementation of `jsonSafe` only handled `undefined`, non-finite
numbers and `Date`. Reviewing it against the Harness's own `snapshotJsonValue`
showed three more shapes that function rejects and the sanitizer did **not**
clean, so the "JSON-safe copy" claim was too broad:

| Input | Before | After |
|---|---|---|
| `-0` | copied as `-0`; `walkJsonValue` rejects negative zero outright | `0` |
| sparse array `[1, , 3]` | `map` preserved the hole; the key-count check rejects it | `[1, null, 3]` |
| `BigInt` | copied as a `BigInt`; `JSON.stringify` then **throws** | decimal string |

None of these is reachable from the current service (cue times are rounded
finite numbers), so the field bug is unaffected — but the sanitizer's whole
purpose is to hold for shapes the service grows later, and a `BigInt` would have
thrown inside the tool renderer. A7 pins all three. The rules in §3.1 are
amended accordingly.

## 9. Follow-up

- ADR candidate: "tool output is a wire format" — the general rule that no tool
  body may hand the Harness a raw service object. Worth a record if another
  plugin in this profile ever registers tools.

