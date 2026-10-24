# ADR-0008 — Tool output is a wire format, not a service object

- **Status:** Accepted (2026-10-24)
- **Context spec:** [SDD-0005](../sdd/0005-style-lossless-tool-output.md)
- **Related:** ADR-0001 (one service, two callers)

## Context

ADR-0001 gives the panel and the agent one implementation per operation: the
panel reads a service result through an HTTP route, the agent through a tool.
The two transports do not validate the same way.

- A route writes `JSON.stringify(payload)`. An own property holding
  `undefined` disappears; the caller gets a smaller object and nothing fails.
- A tool result is validated by the Harness's `snapshotJsonValue` before it is
  rendered. An own property holding `undefined` fails **the entire call** with
  `value is not lossless JSON`.

So the same service value was legal through `/transcript` and fatal through
`vsp_transcript`. In the field (SDD-0005 §1) every transcript call failed while
the cached JSON on disk was perfectly valid — because `JSON.stringify` had
written that file. The failure looked like a broken transcription pipeline; it
was a transport mismatch.

## Decision

**A tool body never returns a raw service object.** Every tool value passes
through `jsonSafe()` in `tools.mjs`, applied at registration
(`tools.register(sanitized(defineTool({...})))`), so a tool added later cannot
bypass the rule:

- an absent value is an **absent key**, never a key set to `undefined`;
- an `undefined` array item, or a hole, becomes `null` so positions are kept;
- a non-finite number becomes `null`, its JSON form;
- `-0` becomes `0` and a `BigInt` becomes its decimal string, because
  `snapshotJsonValue` rejects negative zero and cannot carry a BigInt;
- dates become ISO strings.

The service itself also stops producing the bad shape at the source
(`transcriptText` omits `nextStart`/`note`), because a value that is not JSON
is not a correct property of any result, whichever transport reads it.

## Consequences

- **Positive.** The defect class is closed structurally, not by fixing two
  field names. `test/sdd-lossless-tool-output.test.mjs` exercises the real
  `registerTools()` pass, so a new tool without the wrapper fails A5.
- **Positive.** The rendered text (`formatTranscript`) is untouched: the model's
  view did not change when the payload was fixed.
- **Negative.** Dropping `undefined` keys is lossy by definition. A consumer
  that distinguished "absent" from "undefined" cannot, but neither can JSON —
  the wire format never carried that distinction.
- **Cost.** One extra deep copy per tool result. Transcripts are capped at 2000
  cues, so this is linear and small next to rendering.
- **Operational.** A running Host keeps the module generation it booted with, so
  a `tools.mjs` change only reaches a live tool call after DSH restarts. A
  green offline suite is not evidence that the running server is fixed; the
  acceptance record says so explicitly.
