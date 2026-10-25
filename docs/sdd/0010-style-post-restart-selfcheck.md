# SDD-0010 — A restart must be verifiable in one command

Status: Accepted (2026-10-25: the live-restart gap closed — see §7)
Date: 2026-10-25
Related: SDD-0003 (the `/transcript` route used as the generation probe),
ADR-0004 (`ctx.webServer` routes), HANDOVER §8 (§5 trap: a running Host keeps
the module generation it booted with)

## 1. Problem

On 2026-10-25 an operator restarted DSH and asked the agent to continue. The
plugin was **silently absent**: `/dsh-bili-summary/status` and `/transcript` both
answered **404**, and the agent's tool list held none of the four `vsp_*` tools.
Nothing about the plugin had changed — `git status` was clean at `a020dce`,
`npm run check` passed and `npm test` was 94/94.

Diagnosing this took several steps that were each written down somewhere, but in
different places and with different wording: the 404-means-old-generation rule
(HANDOVER §5), the `/transcript` generation probe (§10), the release checklist's
"toggle the row, restart, then check three surfaces" (§12), and the tool-list
check in `AGENTS.md`. An agent resuming with a cold context had to assemble the
checklist by hand, and only after a summarising task had already been started
did it discover the tools were missing. The same question also had no single
answer: *is the plugin actually live right now?*

## 2. Goals

- **G1** One command answers "is the plugin live in the running Host, and is the
  on-disk cache intact", without paging the Plugin Manager.
- **G2** The command distinguishes the four surfaces that can independently be
  wrong: the HTTP generation, the four agent tools, the sidebar tab, and the
  cache.
- **G3** It runs on the operator's machine with Node only — no dependency on the
  plugin's Python environment — and exits non-zero when the Host is not current.
- **G4** The four-surface check is documented once, in HANDOVER, and the other
  documents point at it instead of restating it.

## 3. Non-goals

- Restarting DSH or toggling the bundle row on the operator's behalf. Activation
  is the operator's action; the tool only reports.
- A new HTTP route. A self-check route would itself be served by the very
  generation being questioned, so it proves nothing (and the plugin's routes are
  contract surface, not a diagnostics API).
- Changing tool behaviour, the panel, or the cache format.

## 4. Behaviour

`npm run selfcheck` (equivalently `node tools/selfcheck.mjs`) prints one line per
surface and a summary, then exits 0 or 1.

### 4.1 Surfaces

| # | Surface | Passes when |
|---|---|---|
| S1 | Host generation | `GET ${BASE}/status?input=BV1ZRbe6eENh` answers 200 with `totalPages: 13` |
| S2 | Agent tools | `${DSH_PROFILE_DIR}/cordis.patch.yml` carries a `bili-video-summary-panel` bundle row without `disabled: true`, and the four `vsp_*` names are what the bundle registers (read from `tools.mjs` `TOOL_NAMES`) |
| S3 | Sidebar tab | `package.json` `dsh.client.inject` still names the two sidebar packages |
| S4 | Cache | the cache root exists and every `videos/*/summary.json` parses as JSON |

`BASE` defaults to `http://127.0.0.1:3080/dsh-bili-summary` and can be
overridden with `VSP_SELFCHECK_BASE`; the cache root defaults to
`$DSH_HOME/bili-summary-panel` or `~/.dsh/bili-summary-panel`, overridable with
`VSP_CACHE_DIR`.

A 404, a connection error and a wrong `totalPages` all fail S1 with different
remediation text: 404 means an old Host generation ("restart DSH"), a connection
error means the Host is not running.

### 4.2 What a pass does and does not prove

S1 proves the HTTP half of the current generation is live. It cannot prove the
agent tool list of a *given session*: a session started before the restart keeps
the tool list it began with, so the operator must start a fresh session after
minting a new generation. The self-check therefore reports S2 as configuration
truth, and says so.

## 5. Acceptance criteria

| ID | Criterion |
|---|---|
| A1 | `npm run selfcheck` exists in `package.json` and runs `node tools/selfcheck.mjs`. |
| A2 | S1 fails with "restart DSH" text on HTTP 404, with "not running" text on a connection error, and passes only when `totalPages` equals the expected value. |
| A3 | S2 fails when the profile row is missing or carries `disabled: true`, and passes for the current profile layout. |
| A4 | S2 expects exactly the four names in `TOOL_NAMES`, so a rename in `tools.mjs` cannot silently pass. |
| A5 | S3 fails when either sidebar injection is removed from `package.json`. |
| A6 | S4 fails on a malformed `summary.json` and passes on the real cache layout. |
| A7 | The process exit code is 1 when any surface fails and 0 when all pass. |
| A8 | HANDOVER §5 names the single command, and §11/§12 point at it rather than restating the checks. |

## 6. Risks

- **R1 — a stale expected value.** `totalPages: 13` describes the live course
  `BV1ZRbe6eENh`; if that video changes, S1 fails for the right reason (the
  probe answered) but names a stale expectation. The output prints the observed
  value so the fix is obvious.
- **R2 — a green self-check with a stale agent session.** Covered in §4.2: the
  tool list belongs to a session, so the check reports configuration truth only.

## 7. Acceptance record

Status of the criteria after implementation (2026-10-25):

| ID | Status | Evidence |
|---|---|---|
| A1 | Met | `package.json` `scripts.selfcheck`; A1 test asserts the exact command |
| A2 | Met | A2 tests: 404 → `OLD generation` + "Restart DSH"; released port → `Host not running`; wrong Part count → observed value printed |
| A3 | Met | A3 test over an absent row, `disabled: true`, and the enabled layout |
| A4 | Met | A4 test reads `TOOL_NAMES` and requires all four names in the output |
| A5 | Met | A5 test asserts the live `package.json` injects both sidebar packages and S3 passes |
| A6 | Met | A6 test fails on `{not json` and passes on one valid summary |
| A7 | Met | A7 test: exit 0 all-pass, exit 1 with `3/4 surfaces OK` |
| A8 | Met | A8 test asserts HANDOVER names `npm run selfcheck` and `SDD-0010` |

Commands run:

```
node --test test/sdd-post-restart-selfcheck.test.mjs   # 9 tests, 9 pass
npm run check                                          # syntax + doc links, 0 broken
npm test                                               # 103 tests, 103 pass
```

Live run on the operator's machine, in the failing state this spec was written
for (`~/.dsh/profiles/web`, real cache):

```
FAIL  S1 Host generation  —  404 ... the running Host is an OLD generation. Restart DSH
PASS  S2 Agent tools      —  bundle enabled; registers vsp_status, vsp_transcript, vsp_save_summary, vsp_ask
PASS  S3 Sidebar tab      —  dsh.client.inject names both sidebar packages
PASS  S4 Cache            —  9 summary.json parse under ~/.dsh/bili-summary-panel
3/4 surfaces OK — restart DSH, then start a fresh session
```

That is the diagnostic power intended: three surfaces prove the disk is fine
while S1 alone identifies the stale Host.

Corrections made while implementing: none to §5. One implementation bug was
caught by `node --check` (a backtick inside a template literal while writing
S2's message), which is why `npm run check` now syntax-checks
`tools/selfcheck.mjs` too.

### Correction 2026-10-25 (the manual gap is closed, and S2 was overclaiming)

**The gap is closed.** On 2026-10-25 the operator freed port 3080 and started a
fresh Host. `npm run selfcheck` then reported **4/4** on the live process:

```
PASS  S1 Host generation  —  /status answers 200 for BV1ZRbe6eENh (totalPages 13)
PASS  S2 Agent tools      —  …
PASS  S3 Sidebar tab      —  dsh.client.inject names both sidebar packages
PASS  S4 Cache            —  9 summary.json parse
4/4 surfaces OK — the plugin is live
```

and `Tool.listTools` listed all four `vsp_*` tools, with `vsp_status` returning
13 Parts, `pythonReady: true` and the proxy config. So the four surfaces do read
as PASS on a Host that actually restarted with the plugin loaded.

**S2's wording was wrong and has been corrected.** It used to print
`bundle enabled; registers vsp_status, …` while the running Host bound none of
them — in the very state this spec was written for, where S1 answered 404. S2
reads `tools.mjs` and the profile patch from disk, so it can only prove
*configuration*; saying "registers" reported that as a live registration, which
is the false positive the script exists to prevent. It now says so explicitly and
points at `cordis_inspect_query` `Tool.listTools` for the live binding. The same
wording was corrected in `README.md` and `README.zh.md`.

**A second correction, and the reason this spec was not enough.** The 404 that
prompted SDD-0010 had *two* causes stacked. The first was `EADDRINUSE` on port
3080 — a previous Host still holding it, which left `webServer` pending and took
`web-runtime`, `client-hmr`, `open-in-app` and this plugin down together. After
the port was freed, the real error surfaced: `cannot get property "app" without
inject`, a bug this project introduced in SDD-0009 (see that spec's correction).
So a 404 from these routes is not on its own evidence of a stale generation —
read `~/.dsh/logs/` first. HANDOVER §5 now says this.

Test counts elsewhere in the docs that quote "94" were not rewritten at the time
(that figure described phase 1's acceptance); they have since been reconciled,
and the suite is 108 today.
