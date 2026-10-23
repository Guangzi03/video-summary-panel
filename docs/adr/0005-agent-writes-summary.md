# 0005 — The agent writes summaries; the panel renders and exports them

- **Status:** Accepted
- **Date:** 2026-10-22
- **Related:** ADR 0004 (no second write path)

## Context

The panel could have produced summaries itself in two ways: calling a model
from a route (inventing a second answering channel with its own credentials,
errors and cost), or asking context-free heuristics to pick "key sentences".
Neither uses the conversation the user is already having, and both would let
the plugin spend money the user did not ask it to spend.

There was an earlier draft in which the tab posted to an `/api`-style sum‐
marisation endpoint and stored whatever came back. It was removed before the
documented release because it duplicated the agent's job and could not explain
where its text came from.

## Decision

- `vsp_transcript(input, …)` returns the timed transcript to the **calling
  agent**, as Markdown the model reads directly.
- `vsp_save_summary(input, overview, points?, chapters?)` normalises and stores a
  summary: chapter starts are rounded to whole seconds and sorted, points keep
  the model's order (most important first).
- The panel's **让 Agent 总结** button queues a normal user prompt into the
  current conversation (`session.prompt(...)`), naming the video id and the two
  tools. The panel then polls until `summary.json` exists.
- `vsp_ask(input, question, quote?, start?, end?)` returns a **grounded prompt**
  assembled from the selected transcript window; it does not answer. The panel
  exposes the tool-call route as **在对话中问** and stores whatever the
  conversation produces as a note.

## Consequences

- Summaries are grounded in a transcript the user can see, produced in the
  conversation the user is reading, with the user's own model and settings.
- The panel can never be used without an agent for summarising; the README
  states this as a limitation, together with the absence of a summary editor.
- Tool descriptions carry the burden of correctness: they must tell the model to
  read the transcript first, use real timestamps, and not invent content.
- `vsp_ask` being prompt-returning rather than answering keeps the plugin free
  of any model credentials.
