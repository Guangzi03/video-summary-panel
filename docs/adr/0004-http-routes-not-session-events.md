# 0004 — HTTP routes for the panel; no session events

- **Status:** Accepted
- **Date:** 2026-10-22
- **Supersedes:** an earlier draft that planned to broadcast progress through a
  forwarded Cordis event (`vsp/job`)

## Context

The panel needs to start work, watch progress, read history, and export a file.
Three possible channels existed:

1. **Remote methods** (`ctx.remote.<ns>`): the idiomatic way to let a client
   call the Host. Generating them requires the Harness build pipeline, which a
   profile-installed bundle outside the monorepo does not have.
2. **Forwarded Cordis events**: `ctx.remote.$on` only accepts an allowlist
   compiled into `@deepseek-ai/dsh-api-remotes`. A plugin cannot add to it, so a
   `vsp/job` event would never reach the browser.
3. **Session events**: appending a new event type would give an auditable log,
   but a live `Session.append()` cannot set `ignorable: true`, so the Session
   would refuse to reopen after a restart.

## Decision

Use the Host Web server's public route registration
(`ctx.webServer.register({ kind: 'exact', path })`) for every panel operation,
under a single namespace `/dsh-bili-summary`:

`/status`, `/open`, `/history`, `/transcribe`, `/job`, `/notes`, `/reveal`,
`/export`.

Progress is pulled: the tab polls `/job` every 1.2 s while a job runs and
`/notes` (plus `/open` while no summary exists yet) every 6 s. Summaries written
by the agent are discovered by that same poll rather than pushed.

The panel also writes **no** session events. The agent's tool calls are the
audit trail of what the model saw.

## Consequences

- The plugin stays a plain bundle: one Host entry, one Client entry, no build
  step and no Harness internals in its dependency graph.
- Progress has up to a 1.2 s delay and the summary appears within 6 s; that was
  judged fine for a minutes-long job and avoids a streaming protocol.
- Routes are a same-origin surface on the loopback Web server. They perform no
  authorization beyond the Web server's own admission, which is acceptable for
  a local-only, single-user panel but must be documented.
- The dead `/save` and `/diagnostics` routes were removed under this decision:
  summaries are written only by `vsp_save_summary`, and nothing may invent a
  second write path.
