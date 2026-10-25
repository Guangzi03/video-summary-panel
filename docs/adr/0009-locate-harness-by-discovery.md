# ADR-0009 — Locate Harness packages by discovery, never by a fixed path

- **Status:** Accepted (with a correction recorded at the end)
- **Date:** 2026-10-25
- **Deciders:** plugin maintainer
- **Related:** [ADR-0004](0004-http-routes-not-session-events.md); corrected by SDD-0009's field failure

## Context

A profile-installed bundle is not a dependency of the Harness packages, so
`import '@deepseek-ai/dsh-tools'` from the plugin's own files does not resolve.
Two places needed a Harness package at run time:

- `tools.mjs` needs `defineTool` to author the four `vsp_*` tools;
- `proxy.mjs` needs the Harness's `undici` for a `ProxyAgent` during the proxy
  probe.

The first implementation reached for a fixed installation path
(`/usr/lib/node_modules/@deepseek-ai/dsh`) after an optional `DSH_INSTALL_ROOT`
environment variable, which the running Harness does not set. That made the
plugin work on exactly one installation layout.

The alternatives were considered and rejected:

- **Vendor a copy of `defineTool`.** It performs argument validation and schema
  compilation that the Harness owns; a copy would drift and would let a tool
  accept arguments the real runtime rejects (SDD-0009 G4).
- **Declare `@deepseek-ai/dsh-tools` as a dependency.** A profile bundle
  declares no Harness dependencies, and a version pin would couple the plugin
  to one Harness release.
- **Require the user to set `DSH_INSTALL_ROOT`.** That turns an installation
  detail into a configuration burden, and the plugin cannot know what a broken
  environment variable means.

## Decision

Resolve Harness packages through `harnessModuleSearchPaths()`, which derives
candidate directories from facts the runtime already provides, in this order:

1. the Cordis `Context` chain (`ctx.baseDir` and friends) — the running
   instance's own view;
2. `DSH_INSTALL_ROOT`, when a launcher names the installation explicitly;
3. `DSH_PROFILE_DIR` and its `node_modules`;
4. the plugin's own directory (covers a source checkout that links the Harness);
5. the running entry point's directory;
6. the `dsh` executable on `PATH`, resolved through its symlink, with every
   ancestor directory walked upward.

No candidate is a literal path. `test/sdd-no-install-path.test.mjs` A1 fails the
build if one appears in the source.

The real `defineTool` is always used; a total failure throws a message that names
what was tried and how to fix it.

## Consequences

- The plugin installs and runs wherever the Harness is installed, which is what
  the plugin-installation contract already promised.
- The plugin still has a *runtime* dependency on Harness packages; it has no
  *declared* one, and no assumptions about where they live.
- One test can now skip instead of fail on a machine with an unreachable
  Harness: the JSON-value rule falls back to a local copy and reports its
  source. That is honest, whereas the previous test could only pass on one
  layout.
- Discovery is memoised for the process lifetime; `resolveDefineTool.reset()`
  exists for tests only.

## Correction 2026-10-25 — the Context contributes almost nothing

The decision above is unchanged, but one input to it was wrong. The original
implementation read the Cordis `Context` chain to find a `baseDir`:

```js
for (const context of [ctx, ctx?.root, ctx?.app, ctx?.app?.root, ctx?.config]) { … }
```

Inside `apply` those reads throw. With a declared `inject`, Cordis guards every
service property: `ctx.app` and `ctx.baseDir` both raise
`cannot get property "…" without inject`, and `ctx.fiber.baseDir` is undefined.
Only `ctx.root` is readable without a grant, and on a plain context even that
carries no `baseDir`.

The throw aborted activation, so the Host half never registered a route or a
tool while the Client half loaded normally — a working tab beside 404s.

Discovery therefore no longer depends on the Context at all. `contextAnchors()`
reads only `ctx.root`, guards every access, and is explicitly best-effort; the
environment, the plugin directory, the running entry point and the `dsh` on
`PATH` carry resolution. That is the same decision, minus a candidate source
that never worked and could only fail loudly.
