# Architecture Decision Records

This directory records the decisions that make this plugin behave the way it
does. Each record states its context, the decision, and the consequences a
maintainer must live with. A decision is superseded, never silently rewritten:
append a new record and link the old one.

| ADR | Decision | Status |
|---|---|---|
| [0001](0001-one-service-two-callers.md) | One host service, two callers (tab routes and agent tools) | Accepted |
| [0002](0002-subtitle-first-local-asr.md) | Subtitle track first, local `faster-whisper` second, cookies as the escape hatch | Accepted |
| [0003](0003-cache-and-metadata-ttl.md) | Per-video JSON cache with a six-hour metadata trust window | Accepted |
| [0004](0004-http-routes-not-session-events.md) | HTTP routes for the panel; no session events | Accepted |
| [0005](0005-agent-writes-summary.md) | The agent writes summaries; the panel renders and exports them | Accepted |
| [0006](0006-theme-tokens-and-owned-styles.md) | Theme tokens only; no Client package imports | Accepted |
| [0007](0007-proxy-scope-and-precedence.md) | The install proxy reaches `pip` and the model download only | Accepted |
| [0008](0008-tool-output-is-a-wire-format.md) | Tool output is a lossless-JSON wire format; no raw service object escapes a tool | Accepted |

Reverse-chronological context worth knowing before reading them: the plugin was
built for the Web profile, not as a package in the Harness monorepo, so it
cannot add remote methods, depend on Harness Client packages, or publish a
separate answer channel. Those constraints drive ADR 0004 and ADR 0005.
