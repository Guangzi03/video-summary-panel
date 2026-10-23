# 0001 — One host service, two callers

- **Status:** Accepted
- **Date:** 2026-10-22
- **Deciders:** plugin maintainer

## Context

The Bilibili summary panel has two ways to bring a video to the plugin: a user
with a pasted link, and an agent asked to "summarise this video". Both need the
same expensive operations — Bilibili metadata and subtitle discovery, audio
download, `ffmpeg` conversion, Python provisioning, `faster-whisper`
transcription — and both must see the same result. Duplicating that logic in
the browser and in a tool would let the panel and the model disagree about a
transcript, and every fix would have to be made twice.

## Decision

Implement every operation exactly once, as a method on the `Service` class in
`service.mjs`:

- The tab reaches those methods through HTTP routes registered under
  `/dsh-bili-summary/*` (`routes.mjs`).
- The agent reaches the same methods through `vsp_*` tools (`tools.mjs`).

The browser half holds no pipeline logic. It resolves a link through `/open`,
starts work through `/transcribe`, reads progress through `/job`, and renders
what the service stored. `vsp_transcript` and `/transcribe` call the same
`startTranscription()` and wait on the same job record.

## Consequences

- One place to fix a bug or change a step; the panel and the agent can never
  observe different transcripts.
- The Host routes are a public-ish surface: their payload shapes are documented
  in the README's route table and must stay backward compatible while the panel
  is cached in a browser.
- Anything the panel needs must be expressible as JSON over HTTP. That is why
  progress is polled rather than pushed (see ADR 0004).
- A long transcription is started by one caller and may be observed by the
  other; the job record, not the caller's request, owns its state.
