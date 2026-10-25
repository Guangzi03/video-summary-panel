# Contributing

This plugin is part of one user's Harness Web profile. It is not published to a
registry; treat this file as the maintenance contract.

## Before you change anything

1. Read [`docs/HANDOVER.md`](docs/HANDOVER.md) — current state, environment
   facts, open work.
2. Read [`docs/adr/`](docs/adr/README.md). The seven records explain where logic
   may live, how transcription is ordered, what may be written to disk, which
   Harness APIs are intentionally *not* used, and what the install proxy may
   touch. A change that contradicts an ADR needs a new ADR, not a quiet edit.
3. For a new feature or a field defect, write a specification in
   [`docs/sdd/`](docs/sdd/README.md) first (flow in `AGENTS.md`).

## Layout

| Path | Kind | Rules |
|---|---|---|
| `index.mjs` | Host entry | Only wiring: build the service, register tools and routes. No logic. |
| `service.mjs` | Host logic | Every operation that touches network, disk or a subprocess lives here, and nowhere else. |
| `bili.mjs`, `audio.mjs`, `python.mjs` | Host helpers | Pure-ish modules; no `Service` state. Keep them testable without a Host. |
| `tools.mjs` | Agent surface | Thin wrappers over `Service`; schemas must satisfy the Harness subset. |
| `routes.mjs` | Panel surface | Thin wrappers over `Service`; JSON only. |
| `client.js` | Browser half | Rendering and polling only. No pipeline logic, no Harness Client imports. |
| `transcribe-source.mjs` | Python worker string | Keep identical to `transcribe.py`. |
| `test/` | Offline tests | No network, no `ffmpeg`, no Python; stub `fetch` and the worker. |

## Working rules

1. **One implementation per operation.** If the panel needs something, it is a
   `Service` method plus a route. If the agent needs something, it is the same
   method plus a tool. Never two copies. (ADR 0001, 0005)
2. **No session events, no remote methods.** They are unavailable to a
   profile-installed bundle; do not try. (ADR 0004)
3. **Theme tokens only** in `client.js`. No literal colours outside `icon.svg`,
   no `@deepseek-ai/dsh-client-ui-*` imports. (ADR 0006)
4. **Effects own registrations.** Every stylesheet, tab type and slot body is
   created inside `ctx.effect()`, and the returned cleanup removes it.
5. **Round-trip the Python worker.** When you edit `transcribe.py`, copy the
   same body into `transcribe-source.mjs`; the Host executes the string, not
   the file.
6. **Every failure carries its fix.** Error text names the exact path or
   command (`cookies.txt` location, `VSP_PYTHON`, `apt install python3-venv`).

## Before you commit

```bash
npm run check     # syntax of every JS file + documentation links
npm test          # 87 offline tests (contract + SDD specs)
```

Both must pass. If your change touches the transcript pipeline, add a case to
`test/contract.test.mjs` using the stub pattern already there.

## After you change the package

A running Host keeps the module generation it booted with. For any change to
`service.mjs`, `tools.mjs`, `routes.mjs` or `index.mjs` you must **toggle the
bundle row (disable/enable) and restart DSH** — re-reading the files is not
enough, and a green `npm test` does not mean the running server changed. A
`client.js` change additionally needs a browser reload.

```bash
# in the Harness profile
dsh plugin --profile web add link:/absolute/path/to/video-summary-panel
```

Then confirm, with the read-only inspector:

- `cordis_inspect_query` → client `Slots.listSubTree` root
  `sidebar.right.pane.tab` lists `bili-video-summary-panel`;
- host `Tool.listTools` lists all four `vsp_*` tools;
- `curl http://127.0.0.1:3080/dsh-bili-summary/status` answers `ok: true`;
- `curl 'http://127.0.0.1:3080/dsh-bili-summary/transcript?videoId=BV1ZRbe6eENh_p8'`
  answers `200` with `page: 8` — this route only exists in a current
  generation, so a 404 means the restart did not take.

## Versioning

Bump the manifest `version` for any change to the route payloads or the cache
file shapes, and note user-visible changes under a `CHANGELOG.md` entry. The
cache is a compatibility surface: existing `transcript.json` and `summary.json`
files must keep loading.
