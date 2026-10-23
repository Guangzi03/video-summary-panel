# 0003 — Per-video JSON cache with a six-hour metadata trust window

- **Status:** Accepted
- **Date:** 2026-10-22

## Context

A 30-minute video costs minutes of CPU to transcribe. A user will open the same
video again — to re-read the summary, to export it, or because a lesson has
several videos in one session. The session log cannot hold this data: the
plugin may not append events with a new type (see ADR 0004), and transcripts
are far too large to inject into the conversation casually.

The cache must also survive a Host restart, which rules out keeping everything
in memory, and it must stay inspectable by a human debugging a bad transcript.

## Decision

Store everything under one cache root (`$VSP_CACHE_DIR`, else `cacheDir`,
else `~/.dsh/bili-summary-panel`):

- `index.json` — newest-first history, capped at 500 entries.
- `videos/<BV>/` — `meta.json`, `transcript.json`, `summary.json`,
  `notes.json`, and `media/` intermediates.
- `transcribe.py` — the worker, rewritten from `transcribe-source.mjs` before
  each run so the two cannot drift.
- `venv-py3/` (or `mamba/env/py311`) and `models/`.

Every file is written atomically: `writeJson()` writes a temporary file and
renames it, so an interrupted Host never leaves a half-written transcript.

Cached metadata (`meta.json`) is trusted for six hours (`VSP_META_TTL_MS`), then
re-read; a network failure falls back to the cached copy so an offline session
can still read an existing transcript. The transcript itself never expires —
it is the expensive artifact, and `force: true` is the explicit way to redo it.

## Consequences

- Re-opening a video is free: `startTranscription()` returns a settled snapshot
  when `transcript.json` exists and `force` was not requested.
- The cache grows to roughly the size of the audio plus the environment; the
  README states that deleting the directory is the reset.
- Metadata staleness is bounded at six hours rather than being purely
  event-driven; a corrected title appears late but never much later than a day.
- File formats are a compatibility surface: `transcript.json` cues and
  `summary.json` chapters are read by both the panel and the tools, so a field
  rename needs a migration or a version field.
