# SDD-0007 — Provisioning must actually run

- **Status:** Accepted (implemented 2026-10-24; 5 executable criteria green)
- **Date:** 2026-10-24
- **Related:** SDD-0001 (proxy), SDD-0002 (`av` pin), ADR-0007
- **Raised by:** the first live attempt to install through the configured proxy

## 1. Problem

Testing the install path for real (SDD-0001's remaining "proven only by unit
test" gap) failed in **3.5 seconds** with:

```
FAILED after 3.5 s: pipArgsWithProxy is not defined
```

`python.mjs` calls `pipArgsWithProxy(...)` twice — once in `installVenv()` and
once in `installMicromamba()` — but never imports it. The helper is exported by
`proxy.mjs`; `python.mjs` imports nothing from it.

The consequence is not subtle: **every first-run install crashed** before
creating a virtual environment, on both strategies. The only reason nobody saw
it is that this machine already had `venv-py3` (av 18.1.0 + faster-whisper
1.2.1) built by hand, so `ensurePython()` short-circuited on the existing
environment and never entered provisioning.

### 1.1 Why the tests missed it

`test/sdd-proxy.test.mjs` tests `pipArgsWithProxy()` **as a function** — it
imports it from `proxy.mjs` and asserts the argv it builds. That is a true
statement about `proxy.mjs` and says nothing about whether `python.mjs` can call
it. The provisioning functions themselves were never executed by any test.

This is the same failure shape as SDD-0005 (a value that was legal in the layer
under test and fatal in the layer that consumed it), one level up: a helper that
is correct in isolation and missing at the call site. **Unit-testing a function
proves the function; it does not prove the caller.**

### 1.2 Scope of the defect

`installVenv()` is the **primary** provisioning strategy (it is tried first, and
`micromamba` only runs after it fails). `installMicromamba()` has the identical
defect. Between them, no machine without a pre-built venv could ever transcribe
— which is the first-run experience the panel advertises.

## 2. Goals and non-goals

**Goals**

- G1. `installVenv()` runs to completion on a machine with no venv, with or
  without a proxy configured.
- G2. `installMicromamba()` does not reference an undefined binding.
- G3. A test executes the provisioning entry points far enough to prove they
  reach `pip` — not just that a helper builds arguments.
- G4. No remaining reference to an undeclared identifier anywhere in the
  shipped `.mjs` files (a static check, cheap to keep).

**Non-goals**

- N1. Changing what is installed, or the `av<19` pin (SDD-0002).
- N2. Re-running a real network install inside the offline suite; G3 stubs the
  subprocess instead.
- N3. Refactoring `python.mjs` beyond the missing import.

## 3. Behaviour specification

### 3.1 The import exists

`python.mjs` imports `pipArgsWithProxy` (and any other helper it calls) from
`./proxy.mjs`. No behaviour changes: the argv is exactly what
`pipArgsWithProxy()` already produces.

### 3.2 Provisioning is executable, not just present

A test calls `installVenv()` with the subprocess runner stubbed, and asserts
that:

- a venv is created under the requested directory;
- the `pip` invocation carries `--proxy <url>` when a proxy is set, and no
  `--proxy` when it is not;
- the requirement list includes the `av<19` pin.

`installMicromamba()` gets the same treatment at the level of "does it get past
its argv construction", since its download step is network-bound.

### 3.3 A static guard against undeclared identifiers

The suite includes a check that every `pipArgsWithProxy`-style call in
`python.mjs` resolves to a binding that is imported or declared in that file.
Implemented as a targeted assertion rather than a general linter, so it stays
dependency-free.

## 4. Acceptance criteria

- A1. `python.mjs` imports `pipArgsWithProxy`; `installVenv()` no longer throws
  `ReferenceError`.
- A2. `installVenv()` with a proxy passes `--proxy <url>` to pip, and without a
  proxy passes none — verified by executing it against a stubbed runner.
- A3. `installMicromamba()` builds its argv without referencing an undeclared
  identifier.
- A4. `installVenv()` restores the `av<19` pin in what it asks pip to install.
- A5. A static check fails if any identifier called as a function in
  `python.mjs` is neither imported nor declared there.

## 5. Risks

- **The fix is one line.** The risk is not in the change but in the belief that
  "the unit tests pass" covers provisioning. §1.1 records the general lesson.
- Stubbing the runner means the real network path is still only proven by the
  manual test that found this defect (see the acceptance record): the isolated
  install through the live proxy.
- A general import linter would have caught this class, but adding a linter is a
  tooling decision for the whole profile, not for this plugin alone (N3).

## 6. Acceptance record (2026-10-24)

**Status: accepted.** `npm run check` clean; `npm test` → **84/84**
(12 contract + 72 SDD). All five criteria failed before the change; A5 named
exactly the three missing bindings (`pipArgsWithProxy`, `proxyLogLine`,
`maskProxy`).

| Criterion | Result | Evidence |
|---|---|---|
| A1 | pass | `python.mjs` imports all three proxy helpers from `./proxy.mjs` |
| A2 | pass | `installVenv()` really runs against a fake `python3`: pip receives `--proxy http://127.0.0.1:7897` when configured and no `--proxy` when not; the proxy line is logged |
| A3 | pass | `installMicromamba()` builds its argv through the imported helper |
| A4 | pass | the `av<19` pin reaches pip's argv |
| A5 | pass | a static check over comments/strings-stripped source finds no called identifier without a binding |

**First live install through the proxy (manual, the test that found this).**
An isolated install in `/tmp` — the working `venv-py3` never touched:

```
proxy: http://127.0.0.1:7897 | source: file
  [3s] 网络：经代理 http://127.0.0.1:7897（来源 config）
SUCCESS in 242.9 s -> …/venv-proxytest/bin/python 3.14
```

Before the fix the same call died in **3.5 s** with
`pipArgsWithProxy is not defined`.

**Specification corrections:**

- §3.2 planned to stub the subprocess runner. That would have required
  refactoring `python.mjs` to inject it. A fake `python3` placed first on `PATH`
  exercises the **real** `installVenv` body with no source changes, which is both
  simpler and closer to production, so the test does that instead.
- A5's first implementation reported false positives (`print(` inside a Python
  snippet, `already (` in a comment, `resolve`/`reject` as Promise executor
  parameters). It now strips comments and string literals and whitelists the
  Promise executor names, so the only names it reports are real ones.

**Not verified here:**

- The panel's own 状态 page driving this install (the same `installVenv` was
  called directly).
- A full `micromamba` install: only its argv construction is proven, since its
  download step is network- and platform-bound.

## 7. Traceability

| Requirement | Implementation | Test |
|---|---|---|
| G1, §3.1 | `python.mjs` import of `maskProxy`, `pipArgsWithProxy`, `proxyLogLine` | A1, A2, A4 |
| G2 | `installMicromamba` | A3 |
| G3, §3.2 | execution test over the real `installVenv` with a fake `python3` | A2, A4 |
| G4, §3.3 | static identifier check | A5 |
