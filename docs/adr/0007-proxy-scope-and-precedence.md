# 0007 — The install proxy reaches pip and the model download only

- **Status:** Accepted
- **Date:** 2026-10-23
- **Specification:** [SDD-0001](../sdd/0001-style-provisioning-proxy.md)
- **Related:** ADR-0002 (subtitle-first), ADR-0004 (routes)

## Context

Configuring a proxy was requested because installing `faster-whisper` behind a
slow or filtered network is the plugin's worst first-run experience. Two
questions had to be settled: **which** traffic may use a proxy, and **where** the
configuration lives.

A global `setGlobalDispatcher(new ProxyAgent(...))` would satisfy the install
case in three lines and silently route every other request in the Host process —
including another plugin's, and including Bilibili audio that a local proxy may
not be able to reach. Storing the value in the Harness `cordis` configuration
would also work, but couples a network escape hatch to the Harness configuration
and to edits outside the plugin.

## Decision

1. **Scope.** The proxy reaches exactly two places:
   - `pip`, as `--proxy <url>` on every invocation of both provisioning
     strategies;
   - the transcription worker's environment (`HTTPS_PROXY`, `HTTP_PROXY`,
     `ALL_PROXY`), which `huggingface_hub` reads for model weights.
   Bilibili metadata, subtitles and audio never touch it; the plugin installs no
   global dispatcher (asserted by a test).
2. **Storage.** The plugin's own file, `<cacheRoot>/config.json`, written
   atomically with mode `0600`, editable from the 状态 page through
   `/proxy-prefs`. Unknown keys are preserved. Credentials are masked in every
   display and log line.
3. **Precedence.** `VSP_PROXY` > file > `HTTPS_PROXY`/`HTTP_PROXY`/`ALL_PROXY`
   > direct. The panel reports which one is in force.
4. **Invalidation.** Saving a new value discards the cached virtual environment,
   because pip could otherwise be satisfied entirely from wheels downloaded
   before the change and report a misleading success.
5. **Failure honesty.** The `micromamba` binary download cannot follow the proxy
   (it is a plain `fetch`); the log says so instead of implying coverage.

## Consequences

- A user with a proxied network fixes the install without touching Bilibili
  reachability, which is the failure mode that would otherwise look unrelated
  (`HTTP 567`-class errors).
- The proxy is opt-in per machine and never inherited from another plugin's
  decision.
- Configuration is a file next to the cache: easy to inspect, easy to delete,
  and independent of Harness upgrades.
- SOCKS5 is not supported; a user with a SOCKS-only proxy must use `VSP_PYTHON`
  or a chained HTTP proxy.
- The panel gained its first *write* route (configuration only), narrowing ADR
  0004's "routes never write" statement to "routes never write **summaries**".
