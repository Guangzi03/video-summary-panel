# Specifications (SDD)

Every feature and every field defect gets a specification here **before**
implementation, and an acceptance record after. The process is written down in
[`AGENTS.md`](../../AGENTS.md#specification-driven-flow); the executable half
lives in `test/sdd-*.test.mjs`, whose test names carry the criterion ids
(`A1`, `A2`, …).

| ID | Title | Status | Executable tests |
|---|---|---|---|
| [0001](0001-style-provisioning-proxy.md) | Proxy for installation and model downloads | Accepted; three field defects fixed after first acceptance | `test/sdd-proxy.test.mjs` (A1–A9) |
| [0002](0002-style-whisper-model-download.md) | `av` 19 breaks transcription; model download reliability | Accepted; root cause reproduced, fix verified on this machine | `test/sdd-proxy.test.mjs` (A1–A9 of SDD-0002) |
| [0003](0003-style-multi-part-videos.md) | Multi-Part disclosure, bounded transcripts, download integrity | Accepted; exercised on real data — six Parts of one course transcribed, including a 27-minute Part (P9, 176 cues), and the summarise round trip through the panel ran on P3 | `test/sdd-multi-part.test.mjs` (A1–A7, 16 tests) |
| [0004](0004-style-part-identity-round-trip.md) | Part identity must survive every round trip | Accepted; the fix for the P12 field bug. §7's "not reproduced" row is superseded by SDD-0005 | `test/sdd-part-identity.test.mjs` (A1–A7, 7 tests), `test/sdd-part-picker.test.mjs` (R1–R4, 4 tests) |
| [0005](0005-style-lossless-tool-output.md) | Tool payloads must be lossless JSON | Accepted; the fix for every `vsp_transcript` call failing on `BV1ZRbe6eENh?p=8` | `test/sdd-lossless-tool-output.test.mjs` (A1–A7, 9 tests) |
| [0006](0006-style-chapter-time-precision.md) | Chapter times keep the transcript's precision | Accepted; `186.12` no longer becomes `186` | `test/sdd-chapter-precision.test.mjs` (A1–A6, 6 tests) |
| [0007](0007-style-provisioning-must-run.md) | Provisioning must actually run | Accepted; first-run install was dead (`pipArgsWithProxy is not defined`), now proven by a live install through the proxy | `test/sdd-provisioning.test.mjs` (A1–A5, 5 tests) |
| [0008](0008-style-undefined-rule-spans-agent-code.md) | The undefined rule spans agent code, not only tools | Accepted (documentation only); explains `program completion must be lossless JSON` and is **not** a return of SDD-0005 | `test/sdd-undefined-scope.test.mjs` (A1–A3, 3 tests) |
| [0009](0009-style-no-harness-install-path.md) | The plugin must not depend on where the Harness is installed | Accepted; replaced three hard-coded installation paths with discovery. **Corrected 2026-10-25:** the discovery read `ctx.app`, which Cordis guards, so `apply` aborted and the Host half never loaded | `test/sdd-no-install-path.test.mjs` (A1–A7, 7 tests), `test/sdd-context-inject.test.mjs` (A1–A5, 5 tests) |
| [0010](0010-style-post-restart-selfcheck.md) | A restart must be verifiable in one command | Accepted 2026-10-25; the live-restart gap closed with a 4/4 run, and S2's overclaiming wording was corrected | `test/sdd-post-restart-selfcheck.test.mjs` (A1–A8, 9 tests) |

Totals: **108 offline tests = 12 contract + 96 SDD** across the eleven SDD files
above plus `test/contract.test.mjs`. That file is deliberately *not* listed in
the table: it predates this process and holds general contract assertions that
belong to no single specification. Keep this line and the per-row counts honest
in the same commit that changes a test file; `npm test` prints the authoritative
number.

Naming: `NNNN-style-<slug>.md`, kebab-case, with `-style-` separating the number
from the topic so the id stays stable if the title changes.

When a specification is accepted, append an **acceptance record** section
(criterion table, commands run, corrections made, what stays manually
unverified) — never silently edit an accepted criterion; add a correction line
under the record instead.
