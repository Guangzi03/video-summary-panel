# SDD-0009 — The plugin must not depend on where the Harness is installed

Status: Accepted
Date: 2026-10-25
Related: ADR-0009, ADR-0004 (`ctx.webServer`, not Remote namespaces)

## 1. Problem

An audit for coupling between this plugin and the Harness body found two places
where the plugin reaches into a **hard-coded install path** rather than asking
the Harness for what it needs:

1. `tools.mjs` — `resolveDefineTool()` loaded `@deepseek-ai/dsh-tools` through
   `createRequire('/usr/lib/node_modules/@deepseek-ai/dsh/package.json')`. The
   literal path was the first fallback after the optional `DSH_INSTALL_ROOT`
   environment variable, and `DSH_INSTALL_ROOT` is **not set** by the running
   Harness (verified: `process.env.DSH_INSTALL_ROOT === undefined`).
2. `test/sdd-lossless-tool-output.test.mjs` — imported
   `@deepseek-ai/dsh-util-values` through the same absolute path.

Both work on this machine only because DSH happens to be installed at
`/usr/lib/node_modules`. A user who installs the Harness elsewhere (`npm i -g`
under a different prefix, a source checkout run through `node`, Homebrew, a
Windows install) gets a plugin that fails to register its tools at all, with an
error that names a path they never chose.

The bundling itself was already correct and stays unchanged: the package lives
at `user-workspace/video-summary-panel`, is installed into the profile as a
`link:` dependency, is listed in `dsh.profile.bundles`, and declares no
dependency on any Harness package. The defect is only *how the code finds
modules at run time*.

## 2. Goals

- **G1** No source file, test or tool in this repository contains a literal path
  to a Harness installation.
- **G2** The tool-registration path resolves `defineTool` without any
  environment variable being set for it, using a resolution order that prefers
  the running Harness instance.
- **G3** When `defineTool` genuinely cannot be reached, the failure is a clear,
  actionable message rather than a silently missing tool.
- **G4** The real `defineTool` stays in use in production: its argument
  validation and schema compilation are Harness-owned behaviour and must not be
  re-implemented and allowed to drift.

## 3. Non-goals

- Removing the dependency on `@deepseek-ai/dsh-tools` from `tools.mjs`
  altogether. `ctx.tools` (the `ToolRuntime` service) exposes only
  `register(definition)`; it does not carry `defineTool`, so a plugin authoring
  tools must obtain it from somewhere. G4 forbids vendoring a copy.
- Changing the package location, the install method or the bundle list. All
  three already follow the plugin-installation contract.
- Adding a `@deepseek-ai/dsh-*` dependency to `package.json`. The skill's
  contract is explicit that a profile-installed bundle declares none, and such a
  dependency would also pin one Harness version into the plugin.

## 4. Behaviour

### 4.1 Resolution order

`resolveDefineTool()` tries, in order, and remembers the first success:

1. **The running Harness instance.** From `ctx` (`ctx.baseDir`,
   `ctx.root.baseDir`, `ctx.app.baseDir`, `ctx.app.root.baseDir`,
   `ctx.config.baseDir`) and from the Harness-provided environment
   (`DSH_INSTALL_ROOT`, `DSH_PROFILE_DIR`). A Cordis `Context`'s `baseDir` is the
   directory of the plugin file it belongs to, so these are real candidates.
   Module resolution (`createRequire`) then walks up from each candidate, which
   is what makes a source checkout or a non-standard prefix work.
2. **Whatever the module graph already resolved.** The plugin's own directory,
   then the running entry point's directory.
3. **The `dsh` executable on `PATH`.** Resolved from `process.env.PATH`; the
   package root is derived from it.

No step contains a hard-coded installation path.

### 4.2 Failure

If every candidate fails, the thrown error names what was tried and how to fix
it (for example `DSH_INSTALL_ROOT`), never a path the plugin invented.

### 4.3 Tests

`test/sdd-lossless-tool-output.test.mjs` must obtain the Harness's own
`isJsonValue` through the same discovery helper, and skip with a clear reason —
not fail — on a machine whose Harness cannot be located. A test that asserts
this repository contains no install path is added as `A1`.

## 5. Acceptance criteria

| ID | Criterion |
|---|---|
| A1 | No tracked file outside `docs/` contains `/usr/lib/node_modules`, `node_modules/@deepseek-ai/dsh/`, `/opt/homebrew`, or another literal Harness installation path. |
| A2 | `resolveDefineTool()` returns a function with `DSH_INSTALL_ROOT` unset and no `dsh` on `PATH`. |
| A3 | Resolution succeeds through the running instance when `DSH_INSTALL_ROOT` points at a valid Harness root, and does not prefer a stale earlier result once resolved. |
| A4 | When every candidate fails, the error starts with `vsp: cannot load @deepseek-ai/dsh-tools` and names the remediation. |
| A5 | The definition produced for each of the four `vsp_*` tools is unchanged in every model-visible field: name, description, parameter JSON Schema, output schema shape, and `timeoutMs`. |
| A6 | A tool built by the resolver's `defineTool` still rejects invalid arguments with the Harness's own `ToolArgsError` and the same message. |
| A7 | `test/` contains no literal Harness installation path; the JSON-value rule test locates the Harness or skips with a reason. |

## 6. Risks

- **R1 — resolution picks a different Harness than the running one.** Only
  matters with two installations; the order prefers the running instance, and a
  version skew would surface as a normal tool error, not silent corruption.
- **R2 — the test now skips instead of failing on a strange machine.** Accepted:
  a skip with a reason is honest, whereas the old test could only ever pass on
  one installation layout.
- **R3 — a future Harness removes `defineTool`.** The resolver throws the
  documented A4 message; `npm run check` still exercises the code path.

## 7. Acceptance record

Accepted 2026-10-25.

### Criterion status

| ID | Status | Evidence |
|---|---|---|
| A1 | Pass | `test/sdd-no-install-path.test.mjs` A1 scans every tracked file |
| A2 | Pass | A2 deletes `DSH_INSTALL_ROOT` and requires `resolveDefineTool()` to return a function — no install root has to be configured. (It does *not* empty `PATH`: that would test the runner's own resolution context rather than the plugin, and resolution must never depend on the port.) |
| A3 | Pass | A3 asserts the candidate list is non-empty, resolves `@deepseek-ai/dsh-tools` from it, and checks that the first candidate is a directory rather than a resolved binary path |
| A4 | Pass | A4 asserts the error prefix and remediation text |
| A5 | Pass | A5 builds the four definitions and pins the model-visible facts: names, a real description, an object-rooted parameter schema, the open `{}` output schema, and `vsp_transcript`'s one-hour timeout and required `input` |
| A6 | Pass | A6 asserts `ToolArgsError` and `invalid arguments: missing required property "a"` |
| A7 | Pass | A7 scans every file in `test/` for a literal installation path (the scanner exempts itself, since it must name the patterns) |

### Commands run

```
npm run check                 # exit 0
npm test                      # 96 tests, 96 pass, 0 fail (at acceptance)
```

Re-run after the correction below, on the current tree:

```
npm run check                 # exit 0
npm test                      # 108 tests, 108 pass, 0 fail
npm run selfcheck             # 4/4 surfaces OK against the live Host
```

### Corrections to this spec

None. Before writing code, the replica-then-compare step in §2 G4 was validated
directly against `defineTool`: building a definition from
`parameterSchemaSpecToJsonSchema` + `valueSchemaSpecToJsonSchema` +
`validateJsonSchemaValue` + `ToolArgsError` produced an identical schema shape
and a byte-identical validation message. That experiment is why G4 could be
kept as "no vendoring" while still removing the hard-coded path.

### What stays manually unverified

- A machine with DSH installed under a **non-standard prefix** was not available;
  A3 simulates it with a synthetic root rather than a real second installation.
- The plugin was reinstalled and the four tools re-listed after the change, but
  the Host keeps the generation it booted with, so confirmation of the new code
  in a live process requires a Harness restart (recorded in HANDOVER §4).

### Correction 2026-10-25 (field failure, after first acceptance)

The first accepted implementation read `ctx.app` while collecting candidates:

```js
for (const context of [ctx, ctx?.root, ctx?.app, ctx?.app?.root, ctx?.config]) { … }
```

Inside `apply`, a Cordis `Context` guards **every** service property. With the
plugin's declared `inject: ['tools', 'webServer']`, that read threw

```
cannot get property "app" without inject
```

which aborted `apply` entirely. The symptom presented as a *host-half only*
failure: the Client half registered its tab (`active: true` in the Slot tree)
while `/dsh-bili-summary/*` answered 404 and no `vsp_*` tool existed. It was
briefly misdiagnosed as a stale Host generation; the startup log's
`fiberState: 0` with `outcome: { kind: 'pending', missing: ['webServer'] }` —
shared by `web-runtime`, `client-hmr`, `open-in-app` and `directory-picker` —
pointed at `EADDRINUSE` on port 3080 instead, and only after the port was freed
did the real trap error surface.

A second probe showed the trap is broader than `app`: `ctx.baseDir` and
`ctx.fiber.baseDir` are equally guarded or undefined, and only `ctx.root` is
readable without a service grant.

Why 103 green tests missed it: every test fed plain object fakes, and a fake
Context accepts property reads the real one rejects.

**Fixed** by `contextAnchors()`: it reads only `ctx.root`, guards each access,
and is explicitly best-effort — resolution no longer depends on the Context at
all, falling back to `DSH_INSTALL_ROOT`, `DSH_PROFILE_DIR`, the plugin
directory, the running entry point, and the `dsh` on `PATH`. `registerTools` also
reads `ctx.tools` under a guard so a service-ordering problem reports a clear
message.

`test/sdd-context-inject.test.mjs` (A1–A5) builds a **real** `Context` with the
plugin's own `inject` list, which is the only way to reproduce the guard; it was
verified to fail with the original code (`cannot get property "app" without
inject`) and pass with the fix. A4 additionally scans the source for unguarded
guarded-property reads.
