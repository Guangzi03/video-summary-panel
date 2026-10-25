# SDD-0008 — The undefined rule applies to agent code, not only to tools

- **Status:** Accepted (documentation-only; no code change)
- **Date:** 2026-10-24
- **Related:** SDD-0005, ADR-0008
- **Raised by:** one of four field sessions where the agent's own code failed

## 1. Problem

Across four field sessions, one failed with:

```
Error: code run failed (invalid-output): program completion must be lossless JSON
```

The agent retried once and then worked normally. The temptation is to read this
as the SDD-0005 defect returning — `vsp_transcript` failing again. It is not.

The tool call **succeeded**: the full 92-cue transcript is visible in the
session below the error. What failed is the agent's **program completion** — the
value its code returned to the runtime.

### 1.1 Where it actually came from

`dsh-ptc-runtime-node`'s `prepareCompletion()` validates the program's return
value with `snapshotPtcJsonValue`; when that returns `undefined` it emits
`invalid-output: program completion must be lossless JSON`. The agent had
written:

```js
return { videoId: r.videoId, …, nextStart: r.nextStart, existingSummary: r.existingSummary, text: r.text };
```

`r.nextStart` is **absent** from the tool's result (SDD-0005 §3.2 omits the key
when there is no next page), so reading it yields `undefined` and the object
then carries an `undefined`-valued own property — exactly the shape the
validator rejects.

Verified against the running Host:

| Value | Verdict |
|---|---|
| `/transcript` result | `nextStart` key absent, **0** undefined-valued keys |
| the agent's returned object | `nextStart: undefined` → **rejected** |

So the plugin was correct throughout, and the defect that bit SDD-0005 has not
returned.

### 1.2 Why the documentation caused this

ADR-0008 and the AGENTS trap say "a tool body never returns a raw service
object". Both are about **our** code. Neither says the same rule governs the
**agent's** code when it builds a return value out of a tool result — even
though it is the same validator and the same failure message. A reader with a
cold context has no way to tell the two apart from the error text alone, which
is exactly what happened here.

### 1.3 A second, separate observation

The agent also wrote 17 points where the `vsp_save_summary` description says
"5-12". That is not a defect to fix: video length and information density vary,
and a hard cap would make the agent drop genuinely important content to satisfy
a number. The guidance is advisory, and the description should read that way so
a future reader does not turn it into a validator.

## 2. Goals and non-goals

**Goals**

- G1. The handover and the agent rules state that the lossless-JSON rule binds
  **agent-written code** too, with the distinguishing sign: a failing tool call
  names the tool; a failing program names `program completion`.
- G2. The `5-12` figure is documented as advisory guidance, not a limit that
  anything enforces.

**Non-goals**

- N1. Changing `tools.mjs`, `service.mjs` or `client.js`. Nothing in the plugin
  is wrong.
- N2. Changing `dsh-ptc-runtime-node`. The validator is doing its job.
- N3. Trying to stop the agent from writing `undefined` — that is model
  behaviour, not a plugin contract, and no plugin change can guarantee it.

## 3. Behaviour specification

Documentation only:

- `docs/HANDOVER.md` §5 gains a trap stating both provenances of the same
  failure and how to tell them apart.
- `AGENTS.md` "Things that bite" amends the lossless-JSON bullet the same way.
- `tools.mjs`'s `points` description changes from "5-12" to wording that says
  it is guidance, chosen to fit the video.

## 4. Acceptance criteria

- A1. HANDOVER names both failure sites and the strings that distinguish them.
- A2. AGENTS.md carries the same distinction.
- A3. The `points` description no longer reads as a hard 5-12 limit.
- A4. No code behaviour changes; `npm test` stays green.

## 5. Risks

- **Documentation drift.** Recording an observation without a code change risks
  being read as "fixed". The section states explicitly that the cause is agent
  code and that the plugin needed no change.
- Editing the `points` description changes the tool schema text, which the model
  sees. That is intentional and low-risk: it removes a constraint rather than
  adding one.

## 6. Acceptance record (2026-10-24)

**Status: accepted.** No plugin behaviour changed. `npm run check` clean;
`npm test` → **87/87** (12 contract + 75 SDD). The three criteria are asserted
against the documents in `test/sdd-undefined-scope.test.mjs`; all three failed
before the edits.

| Criterion | Result | Evidence |
|---|---|---|
| A1 | pass | HANDOVER §5 contrasts the two messages and states which side is at fault for each |
| A2 | pass | AGENTS.md "Things that bite" carries the same distinction |
| A3 | pass | the `points` block no longer says 5-12; it says there is no fixed count |

**Evidence for the diagnosis** (against the running Host, not inferred):

```
/transcript result  : nextStart key absent, 0 undefined-valued keys
agent returned object: nextStart: undefined -> rejected by snapshotPtcJsonValue
```

The failing code was read from the session: it built its return value field by
field, including `nextStart: r.nextStart`, where `r` is the tool result. Since
SDD-0005 §3.2 omits `nextStart` when there is no next page, the read produced
`undefined`.

**Why this is not fixed in code.** The validator is correct and the tool output
is correct; the `undefined` originates in model-written code. No change to this
plugin can stop that, and the failure recovered on retry within the same
session. This spec records the distinction so the next reader does not reopen
SDD-0005.

## 7. Traceability

| Requirement | Implementation | Test |
|---|---|---|
| G1 | `docs/HANDOVER.md` §5, `AGENTS.md` | A1, A2 |
| G2 | `tools.mjs` `points` description | A3 |
