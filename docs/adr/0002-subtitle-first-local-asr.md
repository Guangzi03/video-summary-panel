# 0002 — Subtitle track first, local `faster-whisper` second

- **Status:** Accepted
- **Date:** 2026-10-22

## Context

A Bilibili video may carry a subtitle track uploaded by its author, including
Bilibili's own AI-generated `ai-zh` track. Reading it is free, instant, and
exactly what the author published. Transcription is the opposite: it needs the
audio stream, a local Python environment, a 484 MB-class model download, and
several minutes of CPU time for a 20–40 minute video.

The earlier alternatives considered were the Harness speech-to-text service
(local SenseVoice) and a bundled Python engine. Both were rejected: SenseVoice
caps a call at about four megabytes / 120 seconds, so a 40-minute video would be
cut into dozens of independently recognised chunks whose sentences cross the
seams; a bundled engine cannot be trusted to exist for every host platform.

## Decision

`runJob()` follows a fixed order and stops at the first success:

1. **Uploader subtitles** — `listSubtitles()` at open time, then
   `fetchSubtitleCues()` for the preferred track (`ai-zh`, then any `zh*`, then
   the first track). Reading failure is logged and the job continues.
2. **Local transcription** — download the DASH audio, convert to 16 kHz mono
   PCM16 (`ffmpeg`, else `mediabunny`), then run the worker on the whole file so
   segments are recognised in context rather than in fixed chunks.
3. **Failure with an actionable message** — when the audio stream needs login,
   the error names the exact `cookies.txt` path to create.

Transcription runs with `vad_filter=True`, `condition_on_previous_text=False`
and `beam_size=5`; the worker reports progress as JSON lines so the panel sees
the transcript grow.

## Consequences

- Most public videos with subtitles never touch Python; the common path is a
  few network calls.
- The first transcription on a machine is slow and downloads a model; the
  panel must show staged progress and an install log rather than a spinner.
- Audio quality, network speed, and whether Bilibili requires login decide
  whether the local path works at all. `cookies.txt` and `VSP_PYTHON` are the
  two documented escape hatches.
- Whisper mishears proper nouns. This is accepted, and the README says so;
  the `initialPrompt` config exists to bias common terms.
