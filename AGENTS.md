# AGENTS.md

Instructions for coding agents working on `bili-video-summary-panel`, a
DeepSeek Harness plugin installed into a user's **web** profile.

**Start here when the context is cold:** read
[`docs/HANDOVER.md`](docs/HANDOVER.md) — it holds the environment facts, the
status of every feature, the open work in priority order, the known traps, and
the SDD index. Do not trust an older summary of state over that file, and keep
it current (see the Documentation contract).

## What this is

A right-Sidebar tab (**B站总结**) that turns a Bilibili link into a timed
transcript and an agent-written summary, plus four `vsp_*` tools over the same
Host service. Read `README.md` for the route, cache and tool contracts, and
`docs/adr/README.md` for why it is shaped this way.

## Non-negotiable rules

1. **One implementation per operation.** It lives as a `Service` method in
   `service.mjs`. The panel gets a route in `routes.mjs`; the agent gets a tool
   in `tools.mjs`. Never duplicate pipeline logic in the browser.
2. **No session events and no remote methods.** A profile-installed bundle
   cannot append new session event types (breaks Session reopen) or register
   Remote namespaces (needs the monorepo build). Use `ctx.webServer` routes.
3. **Theme tokens only** in `client.js` (`--dsw-alias-*`). Do not import
   `@deepseek-ai/dsh-client-ui-*` or any Harness Client package. No literal
   colours outside `icon.svg`.
4. **Effects own registrations.** Stylesheets, the tab type and slot bodies are
   created inside `ctx.effect()` and removed by its cleanup.
5. **Agent writes summaries.** Summaries enter storage only through
   `vsp_save_summary`. Do not add a route that writes one, and do not answer
   questions from the Host (`vsp_ask` returns a grounded prompt).
6. **Keep the worker in sync.** `transcribe-source.mjs` embeds `transcribe.py`;
   edit one, copy to the other.
7. **The proxy reaches installs only.** Proxy settings live in
   `<cacheRoot>/config.json` (SDD-0001) and may reach `pip` and the worker
   environment. They must never reach Bilibili traffic, and no global dispatcher
   may be installed.
8. **Locate Harness packages by discovery, never by a fixed path** (SDD-0009,
   ADR-0009). A profile bundle cannot `import '@deepseek-ai/dsh-tools'` from its
   own files, so anything needing a Harness package — `defineTool`, `undici`,
   `dsh-util-values` — goes through `harnessModuleSearchPaths()` /
   `loadHarnessModule()` in `tools.mjs`. Never type `/usr/lib/node_modules/…` or
   any other installation path into the source or a test;
   `test/sdd-no-install-path.test.mjs` A1 fails the build if you do.
9. **Never read a guarded `Context` property inside `apply`** (SDD-0009
   correction). With a declared `inject`, `ctx.app` and even `ctx.baseDir` throw
   `cannot get property "…" without inject`; only `ctx.root` is readable. A throw
   aborts activation while the **Client half still loads**, so you see a working
   tab beside 404 routes and a missing tool list — easy to misread as a stale
   Host. `contextAnchors()` is the only place allowed to touch the Context.
   `test/sdd-context-inject.test.mjs` uses a real `Context` for that reason;
   plain-object fakes cannot reproduce the guard, which is how 103 green tests
   missed it.

## Verify before reporting done

```bash
npm run check                 # node --check on every JS file, then tools/check-docs.mjs (links, README parity, bundle manifest)
npm test                      # offline tests (108 today: 12 contract + 96 SDD)
npm run selfcheck             # Host changes only: four live surfaces (SDD-0010)
```

For Host changes, free port 3080 and start a fresh Host (see the trap below),
then run `npm run selfcheck` — all four surfaces must pass. **Only S1 talks to
the running Host**; S2 reads files from disk and proves configuration, so a
green S2 beside a 404 S1 means the Host did not load the plugin. Confirm the two
surfaces a script cannot see with `cordis_inspect_query`: client
`Slots.listSubTree` on `sidebar.right.pane.tab` (expect key
`bili-video-summary-panel`), and host `Tool.listTools` (expect `vsp_status`,
`vsp_transcript`, `vsp_save_summary`, `vsp_ask`) in a session started **after**
the restart.

## Things that bite

- `av` 19 breaks faster-whisper 1.2.1 (`metadata_errors`); the requirement is
  pinned in `DEFAULT_PIP_PACKAGE` and `status()` must keep rejecting `av >= 19`.
- `~/.cache` is not writable on this machine; the worker's HuggingFace state
  lives under the cache root (`HF_HOME`, `HF_HUB_CACHE`) for that reason.
- `fetch` against `files.pythonhosted.org` can be very slow here; provisioning
  may stall on network, not on a bug. Configure the install proxy
  (`<cacheRoot>/config.json`, SDD-0001) or point `VSP_PYTHON` at an existing
  interpreter with `faster_whisper`.
- A running Host keeps the module generation it booted with: editing `routes.mjs`
  or `service.mjs` on disk changes nothing until the Host reloads. Never trust a
  404 from a route you just added as proof of a bug — check whether other routes
  from the same generation answer first.
- The Bilibili audio stream often needs login. `cookies.txt` (Netscape format)
  in the cache root fixes it; error messages must name that path.
- **Tool output is a wire format (ADR-0008).** The Harness validates a tool
  result with `snapshotJsonValue`: an own property holding `undefined` fails the
  whole call, while `JSON.stringify` drops it — so a route (and the cached file)
  can look fine while `vsp_transcript` dies with `value is not lossless JSON`.
  Never return a raw service object from a tool: every body is wrapped in
  `jsonSafe()`, and an absent value must be an absent key (`...(cond ? {x} : {})`).
  `test/sdd-lossless-tool-output.test.mjs` proves it over the real registration.
  **The same rule binds agent-written code (SDD-0008):** `program completion must
  be lossless JSON` means the *agent's* returned object carried an `undefined`
  (e.g. `nextStart: r.nextStart` when the key is absent), not that the tool
  failed — a tool failure says `tool "…" returned invalid output`.
- Normalise and sort chapters only in `saveSummary()`; tool and route callers
  both go through it. `normalizeStart()` keeps the transcript's precision
  (SDD-0006): never round a chapter start to whole seconds — it must stay equal
  to the cue start it describes.
- Chinese UI strings live in the `COPY` table in `client.js`; keep the `zh` and
  `en` entries parallel.
- Do not delete anything under `~/.dsh/bili-summary-panel` that you did not
  create, and clear your own test videos from it afterwards.

## Specification-driven flow

For a feature, not a bug fix:

1. **Spec** — `docs/sdd/NNNN-style-<slug>.md`: problem, goals/non-goals,
   behaviour, acceptance criteria with IDs, risks, traceability; add a row to
   `docs/sdd/README.md`.
2. **Executable spec** — `test/sdd-<slug>.test.mjs`, one test per criterion,
   using the `A1`, `A2`… labels. Run it and confirm it fails for the right reason.
3. **Implement** until the spec passes; correct the spec only where it was
   demonstrably wrong, and record that in the acceptance record.
4. **Accept** — append an acceptance record to the spec: statuses, the command
   output summary, and what remains manually unverified.
5. **Document** — README pair, CHANGELOG, ADR if a principle changed.

## Documentation contract

Every user-visible change updates, in the same commit:

- `docs/HANDOVER.md` — status table, environment facts, open work, and the
  verification paragraph; this is the file a fresh context reads first;
- `README.md` **and** `README.zh.md` — same sections and anchors in both;
- `CHANGELOG.md` under `[Unreleased]`;
- a new ADR when a principle in `docs/adr/` changes (never edit an accepted ADR
  in place; supersede it);
- `docs/sdd/` — a specification before implementation, its acceptance record
  after, for any new feature (see the flow above), and one row in its
  [`README.md`](docs/sdd/README.md) index;
- the "not yet verified" paragraph in the README dev note, so it stays honest;
- `CONTRIBUTING.md` when the module layout, the verification commands or the
  restart procedure change — it is the maintenance contract, and it was the one
  document that silently rotted for three feature rounds.

`npm run check:docs` catches broken links and README drift; it cannot catch a
stale *number*, an unlisted file, or a superseded procedure. Those are what
rotted last time, so re-derive counts from the machine (`npm test` prints the
authoritative test total, `wc -l` gives line counts) instead of copying an older
figure.
