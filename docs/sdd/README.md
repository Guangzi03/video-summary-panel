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
| [0003](0003-style-multi-part-videos.md) | Multi-Part disclosure, bounded transcripts, download integrity | **Proposed — next task** | not yet written |

Naming: `NNNN-style-<slug>.md`, kebab-case, with `-style-` separating the number
from the topic so the id stays stable if the title changes.

When a specification is accepted, append an **acceptance record** section
(criterion table, commands run, corrections made, what stays manually
unverified) — never silently edit an accepted criterion; add a correction line
under the record instead.
