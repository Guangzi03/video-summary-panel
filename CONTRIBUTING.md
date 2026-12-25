# Contributing

This plugin is part of one user's Harness Web profile. It is not published to a
registry; treat this file as the maintenance contract.

## Before you change anything

1. Read [`docs/HANDOVER.md`](docs/HANDOVER.md) — current state, environment
   facts, open work.
2. Read [`docs/adr/`](docs/adr/README.md). The nine records explain where logic
   may live, how transcription is ordered, what may be written to disk, which
   Harness APIs are intentionally *not* used, what the install proxy may touch,
   how tool output is serialised, and how the plugin finds Harness packages
   without assuming where they are installed. A change that contradicts an ADR
   needs a new ADR, not a quiet edit.
3. For a new feature or a field defect, write a specification in
   [`docs/sdd/`](docs/sdd/README.md) first (flow in `AGENTS.md`).

## Layout

| Path | Kind | Rules |
|---|---|---|
| `index.mjs` | Host entry | Only wiring: build the service, register tools and routes. No logic. |
| `service.mjs` | Host logic | Every operation that touches network, disk or a subprocess lives here, and nowhere else. |
| `bili.mjs`, `audio.mjs`, `python.mjs`, `proxy.mjs` | Host helpers | Pure-ish modules; no `Service` state. Keep them testable without a Host. `proxy.mjs` owns proxy parsing, masking, precedence and the reachability probe. |
| `tools.mjs` | Agent surface | Thin wrappers over `Service`; schemas must satisfy the Harness subset. |
| `routes.mjs` | Panel surface | Thin wrappers over `Service`; JSON only. |
| `client.js` | Browser half | Rendering and polling only. No pipeline logic, no Harness Client imports. |
| `cordis.patch.yml` | Bundle patch | `insert` row for the Host half; declared by `package.json` `dsh.bundle.patch`. |
| `locale/en.json`, `locale/zh.json` | Display metadata | `meta.title` and `meta.description` read by Plugin Manager without activating the bundle; keep both locales parallel. |
| `icon.svg` | Bundle icon | 36×36 self-contained SVG, transparent margins, no tile/background. Exported as `./icon`. |
| `transcribe-source.mjs` | Python worker string | Keep identical to `transcribe.py`. |
| `test/` | Offline tests | No network, no `ffmpeg`, no Python; stub `fetch` and the worker. `sdd-*.test.mjs` names tests after the SDD criterion ids (`A1`, `A2`, …). |
| `tools/check-docs.mjs` | Doc & manifest checks | Link/anchor resolution, README pair parity, and the DSH bundle manifest contract; run by `npm run check`. |
| `tools/selfcheck.mjs` | Post-restart check | `npm run selfcheck`: four surfaces, non-zero exit on failure (SDD-0010). |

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
7. **Locate Harness packages by discovery, never by a hard-coded path.** A
   profile bundle cannot `import '@deepseek-ai/dsh-tools'` from its own files, so
   `defineTool`, `undici` and `dsh-util-values` all go through
   `harnessModuleSearchPaths()` / `loadHarnessModule()` in `tools.mjs`.
   `test/sdd-no-install-path.test.mjs` A1 fails the build if a literal
   installation path reappears. (ADR 0009)
8. **Never read a guarded `Context` property inside `apply`.** `ctx.app` and
   `ctx.baseDir` throw `cannot get property "…" without inject`; only `ctx.root`
   is readable, and `contextAnchors()` is the only place allowed to touch it.
   A throw there aborts activation while the Client half still loads, which looks
   like a stale Host. `test/sdd-context-inject.test.mjs` reproduces it with a
   real `Context` — plain-object fakes cannot. (SDD-0009 correction)

## Before you commit

```bash
npm run check     # syntax of every JS file + doc links, README parity, DSH bundle manifest
npm test          # 108 offline tests (12 contract + 96 SDD)
```

Both must pass. If your change touches the transcript pipeline, add a case to
`test/contract.test.mjs` using the stub pattern already there.

## After you change the package

A running Host keeps the module generation it booted with. For a change to
`service.mjs`, `tools.mjs`, `routes.mjs`, `proxy.mjs` or `index.mjs`, re-reading
the files is not enough and a green `npm test` does not mean the running server
changed. A `client.js` change additionally needs a browser reload.

```bash
# 1. free the port FIRST -- a previous Host still holding 3080 makes the next
#    start fail with EADDRINUSE, which silently leaves every webServer-dependent
#    plugin pending (web-runtime, client-hmr, open-in-app, and ours)
ss -ltnp | grep 3080
kill <pid>
ss -ltn | grep 3080          # must print nothing before continuing

# 2. start a fresh Host
UV_USE_IO_URING=0 dsh web
```

A clean start prints **no** `did not activate` warning. Then confirm with one
command instead of assembling the checklist by hand:

```bash
npm run selfcheck            # four surfaces; exit 1 if any fails
```

Read what each line proves. Only **S1** talks to the running Host; S2 reads
`tools.mjs` and the profile patch from disk, so a green S2 beside a 404 S1 is a
Host that did not load the plugin, not a working one.

For the two surfaces a script cannot see without the Harness:

- `cordis_inspect_query` → client `Slots.listSubTree` root
  `sidebar.right.pane.tab` lists `bili-video-summary-panel`;
- host `Tool.listTools` lists all four `vsp_*` tools — checked in a session
  started **after** the restart, since a session keeps the tool list it began
  with.

If a route answers 404, read `~/.dsh/logs/` **before** suspecting the plugin: a
`pending` outcome missing `webServer` across several plugins means the port was
taken, and the real activation error (if any) follows once that is fixed.

## Versioning

Bump the manifest `version` for any change to the route payloads or the cache
file shapes, and note user-visible changes under a `CHANGELOG.md` entry. The
cache is a compatibility surface: existing `transcript.json` and `summary.json`
files must keep loading.
