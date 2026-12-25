# Handover — current state of `bili-video-summary-panel`

*Last updated: 2026-10-25, end of development phase 1. This file is the single
source of truth for "where things stand". Read it first when resuming work with
a cold context, then follow the pointers. Sections 7–10 exist so a context that
has lost the conversation can still find code, diagnose a failure, change things
safely, and check that the prose still matches the machine.*

> **Phase 1 is complete.** Every feature listed in §3 is shipped, the offline
> suite is green (108 tests), and the plugin has been used on real videos: 13
> transcripts and 9 summaries exist on this machine. What remains is the list in
> §4 — none of it blocks normal use.

## 1. What this project is

A DeepSeek Harness plugin installed into the user's **web** profile: a
right-Sidebar tab **B站总结** that turns a Bilibili link into a timed transcript
(platform subtitles or local `faster-whisper`), plus four agent tools
(`vsp_transcript`, `vsp_save_summary`, `vsp_status`, `vsp_ask`) over one Host
service.

- Package directory (the installer source): this directory.
- Profile link: `~/.dsh/profiles/web/node_modules/bili-video-summary-panel`
  → this directory (symlink). Reinstall with `plugin_manager`
  `install_bundle` using the absolute package path; the running Host only picks
  up a new generation after the bundle row is toggled (disable/enable) **and**
  DSH restarts.
- Cache root: `~/.dsh/bili-summary-panel` (`config.json`, `videos/<BV>/`,
  `venv-py3/`, `models/`).
- Bundle standard: display metadata is exported via `locale/en.json` and
  `locale/zh.json`, the icon via `./icon` (`icon.svg`, 36×36), and the patch via
  `./cordis.patch.yml`; `npm run check` verifies this manifest alongside syntax,
  links and README parity.

Read in this order: [`README.md`](../README.md) (contracts) →
[`docs/adr/`](../docs/adr/README.md) (why) → [`docs/sdd/`](sdd/README.md)
(specs + acceptance records) → [`AGENTS.md`](../AGENTS.md) (rules for coding
agents).

## 2. Environment facts verified on this machine

| Fact | Value / evidence |
|---|---|
| Node | v26.11.1 during phase 1; the current shell reports v22.22.2 (see §10 note on `npm test`) |
| System Python | 3.14.8, `venv` works |
| `ffmpeg` | present (`/usr/bin/ffmpeg`) |
| Transcriber venv | `~/.dsh/bili-summary-panel/venv-py3`: **av 18.1.0 + faster-whisper 1.2.1** (rebuilt 2026-10-23 with the `av<19` pin) |
| `~/.cache` | **not writable** — every worker write must stay under the cache root (`HF_HOME`, `HF_HUB_CACHE`) |
| PyPI download speed | often slow/interrupted; user has a proxy configured in `config.json` (`http://127.0.0.1:7897`) |
| Running Host | **current generation, re-verified 2026-10-25**: `/transcript` answers 200, `/status?input=…` returns `totalPages: 13` and `transcribedPages: [1, 3, 8, 9, 11, 12]`, and the payload carries **no `undefined` keys** |
| Live test video | `BV1ZRbe6eENh` — 13-Part course (total 8563 s). Six Parts are transcribed: **P1** (746 s, 88 cues, summary), **P3** (804 s, 99 cues, summary), **P8** (247 s, 31 cues, summary, chapter times hand-corrected), **P9** (1654 s, 176 cues, no summary), **P11** (72 cues, summary), **P12** (443 s, 50 cues, no summary). `_p2` holds metadata only (a Part opened, never transcribed) |

Which Parts are transcribed can be read without the panel:

```bash
curl -s 'http://127.0.0.1:3080/dsh-bili-summary/status?input=BV1ZRbe6eENh'
```

## 3. Status of every feature

| Feature | State | Spec / evidence |
|---|---|---|
| Right-Sidebar tab, five pages, player sync | shipped; the panel itself was reviewed in both themes (2026-10-24). No session has recorded clicking a cue and watching the embedded player follow | README |
| Bilibili metadata, subtitles, chapters | shipped | `bili.mjs`, contract tests |
| Local transcription (faster-whisper) | shipped and **verified on real audio**: 13 transcripts, every one `source: asr`. The longest, P9, produced 176 cues over 1653 s (27 min, 99.9 % coverage) with the prepared WAV measuring 1653.1 s against a 1654 s `pageDuration` | SDD-0002, SDD-0003 G4 |
| Multi-Part videos | **shipped and exercised on real data**: six Parts of one course are cached independently (`BV…`, `_p3`, `_p8`, `_p9`, `_p11`, `_p12`), 5 of the 13 transcripts are Part-scoped, and `/status` reports them | SDD-0003, SDD-0004 |
| Part identity round trips | **fixed** (field bug: picking P12 then 开始转写 snapped back to P1 and looked dead) | SDD-0004 |
| Agent-written summaries | shipped and **verified end to end**: 9 summaries exist on disk, including multi-Part (`BV1ZRbe6eENh` P1/P3/P8/P11) and single-Part videos. In a batch of four sessions — three on one afternoon (2026-10-24, ~13:02–13:52) and the fourth the next morning (10-25 02:35), under 26 h apart — every one produced a summary; P3 came through the panel's 让 Agent 总结. One session hit the agent-side failure recorded in SDD-0008 and recovered on retry. P8's chapter times were hand-corrected after SDD-0006 | SDD-0005, SDD-0006, SDD-0008 |
| Chapter time precision | **fixed**: `saveSummary` keeps cue precision (`186.12`, not `186`) | SDD-0006 |
| Tool payloads are lossless JSON | **fixed and live**: `jsonSafe()` wraps every tool body; live `/transcript` returns no `undefined` keys | SDD-0005, ADR-0008 |
| `vsp_transcript` oversize payload | **fixed**: ≤ `maxCues` (default 400, cap 2000) with a `nextStart` cursor | SDD-0003 G3 / A4 |
| Download length guard | **shipped and exercised on real audio** | SDD-0003 G4 / A6 |
| Export Markdown, notes, history | shipped | contract tests |
| Install proxy | shipped; **a real isolated install succeeded through `127.0.0.1:7897` on 2026-10-24** (243 s, venv + faster-whisper + `av<19`) | SDD-0001, SDD-0007 |
| First-run provisioning | **fixed**: `python.mjs` called three proxy helpers it never imported, so every install without an existing venv died in seconds. Now imports them, and a test executes the real `installVenv` | SDD-0007 |
| `av` 19 fix + self-repair | shipped and **verified on this machine** | SDD-0002 |
| Installation-location independence | **fixed**: three hard-coded `/usr/lib/node_modules/@deepseek-ai/dsh` paths (`tools.mjs`, `proxy.mjs`, one test) replaced by discovery. Verified offline, and a synthetic alternate prefix was resolved from `DSH_INSTALL_ROOT` and preferred; a real second installation was not available | SDD-0009, ADR-0009 |
| Guarded Context properties | **fixed and verified live** (2026-10-25): reading `ctx.app` inside `apply` threw `cannot get property "app" without inject` and aborted the Host half while the Client half stayed healthy. `contextAnchors()` now reads only `ctx.root`, under a guard; `npm run selfcheck` reports **4/4** and `Tool.listTools` lists all four `vsp_*` after a restart | SDD-0009 correction, `test/sdd-context-inject.test.mjs` |
| Post-restart self-check | **new**: `npm run selfcheck` (`tools/selfcheck.mjs`) reports four surfaces — Host generation, agent tools, sidebar tab, cache — and exits 1 on any failure. Written after the 2026-10-25 restart that left the plugin silently absent with a clean tree | SDD-0010 |

## 4. Open work, in priority order

Nothing here blocks normal use; all of it was reviewed with the user at the end
of phase 1 and deliberately deferred.

1. **Player seek sync — unrecorded, so unconfirmed.** Clicking a cue posts `seek`
   to the Bilibili iframe (`client.js` `seek()`), and the code path is exercised
   by nothing but a human watching. No session has reported doing it, in either
   direction, so it is neither known-good nor known-broken. Worth one look
   whenever the transcript page is next open.
2. **Five stored summaries still have whole-second chapter starts**, written
   before SDD-0006: `BV1ZRbe6eENh` (P1), `BV1ZRbe6eENh_p3`, `BV19Nbq6vEq9`,
   `BV1fAWyzaEAF`, `BV1uronYREWR` — every chapter start in each is an integer.
   Re-run the agent for those videos, or apply by hand the correction P8
   received. No code migrates old summaries (SDD-0006 §5). The two newest
   summaries are correct (`BV12btSe5Eph` 12 chapters with 1 integer, which is a
   genuine `0`, and `BV13x4y187s1` with 2), so the fix holds for new writes —
   this is a data backlog, not a live defect. List the affected files with:

   ```bash
   for d in ~/.dsh/bili-summary-panel/videos/*/; do
     s="$d/summary.json"; [ -f "$s" ] || continue
     node -e 'const j=require(process.argv[1]);const a=(j.chapters||[]).map(c=>c.start);
       if(a.length&&a.every(Number.isInteger))console.log("ROUNDED "+process.argv[2])' "$s" "$(basename "$d")"
   done
   ```

   It prints exactly the five ids above; an empty result means the backlog is
   cleared.
3. **`hasSummary` never appears in `index.json`.** `saveSummary()` writes the flag,
   but any later `open()` re-upserts a `historyEntry` without it, so the history
   list cannot tell which Parts have a summary. Cosmetic today (the panel reads
   `summary.json` directly); worth a small spec if history ever needs it.
4. **SDD-0003 follow-ups, none blocking:** the `Parts:` line assumes
   `pages[].part` may start with `P<n>` and strips the duplicate; consider a
   "transcribe all Parts" action (explicit non-goal N1, needs its own spec).
5. **ADR for Part identity.** `cacheKey` (`BV` for P1, `BV…_p<N>` otherwise) is a
   durable storage rule living only in SDD-0003 §3.2. Worth an ADR when a third
   storage rule appears.

## 5. Known-traps checklist (each one has cost time before)

- **Never hard-code the Harness installation path** (SDD-0009, ADR-0009). A
  profile-installed bundle is not a dependency of the Harness packages, so
  `import '@deepseek-ai/dsh-tools'` does not resolve from this plugin's own
  files — but the fix is `harnessModuleSearchPaths()` / `loadHarnessModule()` in
  `tools.mjs`, never a literal `/usr/lib/node_modules/…`. Anything that needs a
  Harness package (`defineTool`, `undici`, `dsh-util-values`) goes through those
  two functions. `test/sdd-no-install-path.test.mjs` A1 fails the build if a
  literal path reappears. One distinction cost a round of test failures: a path
  *derived* by resolving the `dsh` symlink on `PATH` is discovery and fine; a
  path *typed into the source* is the defect.
- **Never read a guarded `Context` property inside `apply`** (SDD-0009
  correction). With a declared `inject`, Cordis guards **every** service
  property: `ctx.app` throws `cannot get property "app" without inject`,
  `ctx.baseDir` throws the same way, and `ctx.fiber.baseDir` is undefined. Only
  `ctx.root` is readable without a grant. A throw here aborts `apply`, and the
  symptom is deceptive — the **Client half still loads** (the tab appears in
  `Slots.listSubTree` with `active: true`) while the Host half registers no
  routes and no tools, so `/dsh-bili-summary/*` answers 404 and `Tool.listTools`
  has no `vsp_*`. `contextAnchors()` is the only place allowed to touch the
  Context, and it is best-effort on purpose. Fake object contexts hide this
  entirely: `test/sdd-context-inject.test.mjs` builds a **real** `Context` with
  the plugin's own `inject` list because that is the only way to reproduce it.
- **A 404 from our routes is not proof the plugin is stale.** Check the startup
  log in `~/.dsh/logs/` first: `outcome: { kind: 'pending', missing: ['webServer'] }`
  on several plugins at once (`web-runtime`, `client-hmr`, `open-in-app`, and
  ours) means `webServer` never came up, usually because of
  `EADDRINUSE … 127.0.0.1:3080` — a previous Host still holding the port. Kill it,
  confirm `ss -ltn | grep 3080` is empty, then start. Restarting without freeing
  the port reproduces the same 404.
- **A running Host keeps the module generation it booted with.** Editing
  `routes.mjs`/`service.mjs`/`tools.mjs` changes nothing until DSH restarts.
  Never read a 404 on a new route as a bug before checking whether an old route
  from the same generation answers. Verify a generation with
  `/dsh-bili-summary/transcript` (added in SDD-0003): a 404 means an old Host.
- **After any restart, run `npm run selfcheck` before starting work** (SDD-0010).
  One command, four lines — S1 Host generation (route 200, `totalPages: 13` for
  the probe video), S2 Agent tools (bundle row enabled, four `vsp_*` names),
  S3 Sidebar tab (`dsh.client.inject`), S4 Cache (every `summary.json` parses) —
  and a non-zero exit when any fails. On 2026-10-25 a restart came back with the
  plugin *silently absent*: routes 404 and no `vsp_*` tools, while `git status`
  was clean and the suite passed. That is an old generation, not a code fault. A
  session started **before** the restart keeps the tool list it began with, so a
  fresh session is part of the recovery, not an afterthought.
  **Read what each line proves.** Only S1 talks to the running Host. S2 reads
  `tools.mjs` and the profile patch from disk, so it proves *configuration*, not
  that the Host binds the tools — a green S2 beside a 404 S1 is the
  stale-generation case, not a working plugin. Confirm the live binding with
  `cordis_inspect_query` `Tool.listTools` in a session started after the restart.
  `totalPages: 13` is this machine's fact about `BV1ZRbe6eENh`; override it with
  `VSP_SELFCHECK_PARTS` rather than trusting the default elsewhere.
- **Tool output is a wire format (ADR-0008).** The Harness validates a tool body
  with `snapshotJsonValue`: an own property holding `undefined` fails the whole
  call, while `JSON.stringify` drops it — so a cached file and a route can look
  fine while `vsp_transcript` dies with `value is not lossless JSON`. Every body
  is wrapped in `jsonSafe()`; an absent value must be an absent key.
- **The same rule binds the agent's own code (SDD-0008).** Two different failures
  sound alike, and reading the wrong one sends you hunting in the plugin:
  - `tool "vsp_transcript" returned invalid output: value is not lossless JSON`
    — **our** tool body is at fault; look at `tools.mjs`/`service.mjs`.
  - `code run failed (invalid-output): program completion must be lossless JSON`
    — the **agent's** code returned an object with an `undefined`-valued key,
    e.g. `return { …, nextStart: r.nextStart }` when `nextStart` is absent from
    the result (it is omitted by design). The plugin is fine; the tool call in
    the log succeeded. One field session hit this and recovered on retry.
- **`meta.videoId` is a container identity, not a reference.** `BV…_p12` must not
  be handed back to mean "P1" (SDD-0004). Build references with
  `partRef`/`referenceFor` in the panel, or pass an explicit `page`. The service
  also reads the `_p<N>` suffix, but do not rely on that alone.
- **Never round a chapter start to whole seconds** (SDD-0006). It must stay equal
  to the cue start it describes; `normalizeStart()` only trims float noise.
- **A BV id is `BV` + exactly 10 characters.** `parseBiliId` truncates a longer
  id, so a test fixture with 11+ characters silently becomes a different video:
  cache lookups miss every time and a cache test passes for the wrong reason.
- The sandbox blocks writes under `~/.dsh`; use `danger-full-access` for the
  cache and say why in the justification. The cache root is **not** a read-only
  mount — an earlier agent reported it as such and was wrong.
- `probePython()` must never trust a path printed by the probe script (fixed,
  A9); keep that property when touching `python.mjs`.
- **A green unit test of a helper does not prove its caller.** `pipArgsWithProxy`
  was fully tested while `python.mjs` called it without importing it, killing
  every first-run install (SDD-0007). When you touch provisioning, run
  `test/sdd-provisioning.test.mjs`, which executes the real `installVenv`.
- `av >= 19` must keep being rejected by `status()`; the requirement lives in
  `DEFAULT_PIP_PACKAGE`.
- The worker is single-flight; a second request queues.
- Do not delete cache entries you did not create.

## 6. SDD index

| ID | Title | Status |
|---|---|---|
| [0001](sdd/0001-style-provisioning-proxy.md) | Proxy for installation and model downloads | Accepted, field-fixed |
| [0002](sdd/0002-style-whisper-model-download.md) | `av` 19 breaks transcription; model download reliability | Accepted, root cause reproduced and fix verified |
| [0003](sdd/0003-style-multi-part-videos.md) | Multi-Part videos, bounded transcripts, download integrity | Accepted, 16 criteria green |
| [0004](sdd/0004-style-part-identity-round-trip.md) | Part identity survives every round trip | Accepted, field bug fixed, 7 criteria green |
| [0005](sdd/0005-style-lossless-tool-output.md) | Tool payloads are lossless JSON | Accepted, field bug fixed, 9 criteria green |
| [0006](sdd/0006-style-chapter-time-precision.md) | Chapter times keep the transcript's precision | Accepted, 6 criteria green |
| [0007](sdd/0007-style-provisioning-must-run.md) | Provisioning must actually run | Accepted, field defect fixed, 5 criteria green |
| [0008](sdd/0008-style-undefined-rule-spans-agent-code.md) | The undefined rule spans agent code, not only tools | Accepted (documentation only) |
| [0009](sdd/0009-style-no-harness-install-path.md) | The plugin must not depend on where the Harness is installed | Accepted, then **corrected**: the discovery read a guarded `Context` property and aborted activation. 7 + 5 criteria green |
| [0010](sdd/0010-style-post-restart-selfcheck.md) | A restart must be verifiable in one command | Accepted; live-restart gap closed with a 4/4 run. 9 criteria green |

## 7. Source map (what lives where, and why)

Line counts checked 2026-10-25, so a cold reader can tell a big file from a small
one before opening it:

| File | Lines | Holds |
|---|---|---|
| `service.mjs` | ~1195 | The `Service` class: job queue, `open`, `transcriptText`, `runJob`, `saveSummary`, notes, export. **Every operation lives here** (ADR-0001) |
| `client.js` | ~1293 | The browser bundle: tab body, five pages, `partRef`/`referenceFor`, `switchPart`, the `COPY` table (zh/en must stay parallel) |
| `bili.mjs` | ~310 | Bilibili REST: `parseBiliId`, `parsePartFromUrl`, `cacheKey`, `pageFromCacheKey`, `parsePages`, subtitles, DASH audio |
| `proxy.mjs` | 294 | Proxy parse/mask/precedence, `pipArgsWithProxy`, `workerEnv`, `testProxy` |
| `tools.mjs` | 507 | The four `vsp_*` tools, `buildToolDefinitions`, `jsonSafe` + `sanitized()`, and **all Harness-package discovery**: `harnessModuleSearchPaths`, `loadHarnessModule`, `contextAnchors` |
| `python.mjs` | ~268 | Provisioning: `probePython`, `findPython`, `installVenv`, `installMicromamba` |
| `audio.mjs` | ~228 | Download with progress, ffmpeg → 16 kHz WAV, mediabunny fallback, `wavDuration` |
| `routes.mjs` | ~142 | The 11 HTTP routes under `/dsh-bili-summary` |
| `transcribe-source.mjs` / `transcribe.py` | ~109 / 93 | The worker. **The Host runs the embedded string, not the file** |
| `index.mjs` | ~37 | Host entry; provides `node:child_process` to `service.mjs` |
| `locale/en.json`, `locale/zh.json` | 4 / 4 | `meta.title` and `meta.description` for Plugin Manager (DSH bundle standard) |
| `icon.svg` | 6 | 36×36 self-contained bundle icon, exported as `./icon` |
| `tools/check-docs.mjs` | 147 | Documentation checks: links, anchors, README parity, and the DSH bundle manifest contract. Run by `npm run check` |
| `tools/selfcheck.mjs` | 196 | `npm run selfcheck`: four surfaces (Host generation, tool config, sidebar injection, cache) after a restart (SDD-0010) |

Two invariants no test currently guards — check them by hand when touching them:

- `transcribe.py` and the string in `transcribe-source.mjs` must be identical.
  Verify with:
  `node --input-type=module -e "import PY from './transcribe-source.mjs'; import {readFile} from 'node:fs/promises'; console.log(PY === await readFile('transcribe.py','utf8'))"`
  (true as of phase 1).
- The `zh` and `en` halves of `COPY` in `client.js` must have the same keys.

## 8. Diagnosing a failure: which layer is it?

Read the **exact** error text before opening the plugin. Each of these has
happened at least once, and they feel alike:

| Symptom | Layer | Where to look |
|---|---|---|
| `tool "vsp_xxx" returned invalid output: value is not lossless JSON` | our tool body | `tools.mjs` / `service.mjs` — SDD-0005 |
| `code run failed (invalid-output): program completion must be lossless JSON` | the **agent's** own code | not the plugin; SDD-0008 |
| A route answers 404 although it is on disk | an old Host generation | restart DSH; probe `/transcript` |
| `pipArgsWithProxy is not defined` | `python.mjs` imports | SDD-0007 |
| `audio incomplete` / `音频不完整` | download / Part duration | `runJob`'s guard; check `pageDuration` |
| Transcript ends early but no error | wrong Part | SDD-0004; compare `page` with the link's `?p=` |
| Chapter times are whole seconds | old summary written before SDD-0006 | re-run the agent |
| Panel shows P1 after picking another Part | an old `client.js` generation | browser reload + bundle toggle |

## 9. How to change something safely

The rules in [`AGENTS.md`](../AGENTS.md) are binding; this is the short form for
a cold start:

1. A **feature or field defect** gets a spec in `docs/sdd/NNNN-style-<slug>.md`
   first, then `test/sdd-<slug>.test.mjs` written to fail, then the
   implementation, then an acceptance record appended to the spec.
2. A **user-visible change** updates, in one commit: this file, both READMEs,
   `CHANGELOG.md` under `[Unreleased]`, the SDD index row, and an ADR if a
   principle changed.
3. Never edit an accepted ADR or an accepted SDD criterion in place — supersede
   it and say so (SDD-0005 §7 → SDD-0004 §7's row is the worked example).
4. Verify with `npm run check && npm test`. `check` already runs the
   documentation link checks described in §10.

## 10. Verifying the documentation itself

Prose drifts silently — a renamed section, a deleted file, a stale count. One
command catches the mechanical half:

```bash
npm run check:docs      # node tools/check-docs.mjs
# links: 85 checked, 0 broken
# README parity: ok (26 headings)
# DSH bundle manifest: 23 checked, 0 problems
```

It fails (exit 1) on a broken relative link, a missing anchor, a README pair
whose heading structures diverge, or a DSH bundle manifest violation, and it
names the file and target. The same checks are importable: `checkLinks()`,
`checkReadmeParity()` and `checkManifest()` in
[`tools/check-docs.mjs`](../tools/check-docs.mjs).

The half it cannot check is **whether a number still matches the machine**. For
any figure a document quotes, re-derive it:

| Claim | Re-derive with |
|---|---|
| test counts | `npm test` (last line: `ℹ pass N`) |
| transcribed Parts | `curl -s 'http://127.0.0.1:3080/dsh-bili-summary/status?input=<BV>'` |
| how many summaries / transcripts exist | list `~/.dsh/bili-summary-panel/videos/*/summary.json` |
| the venv's av / faster-whisper versions | `ls ~/.dsh/bili-summary-panel/venv-py3/lib/*/site-packages/` |
| which Host generation runs | `curl -s -o /dev/null -w '%{http_code}' 'http://127.0.0.1:3080/dsh-bili-summary/transcript?videoId=BV1ZRbe6eENh_p8'` |

Every documentation bug found late in phase 1 was of the second kind: a stale
test count, a stale Parts list, a file claimed unverified after it had been
verified. When in doubt, ask the machine.

**Shell note (2026-12-25):** the current shell has Node 22.22.2 rather than the
phase-1 Node 26.11.1. `npm test` now passes `test/*.test.mjs` explicitly because
`node --test test/` is rejected by v22. Under v22, 107 of 108 tests pass;
`test/sdd-proxy.test.mjs` A9 fails with `fetch failed（UND_ERR_INVALID_ARG）`
because the built-in `fetch` rejects the `ProxyAgent` dispatcher from the
separately loaded `undici` package. That is a runner/version mismatch, not a
regression in the proxy logic.

## 11. Where to resume

A cold context should be able to start without re-deriving anything:

1. `git log --oneline` — the last commit closes phase 1; `git status` must be
   clean.
2. `npm run check && npm test` — must be **108/108** before touching anything
   (12 contract + 96 SDD across SDD-0001..0010).
3. Confirm the live Host is current:
   `curl -s -o /dev/null -w '%{http_code}' 'http://127.0.0.1:3080/dsh-bili-summary/transcript?videoId=BV1ZRbe6eENh_p8'`
   must print `200`. Prefer `npm run selfcheck` (SDD-0010), which covers the
   Host generation, the tool list, the sidebar tab and the cache in one run.
4. Pick work from §4. Code reading order: `service.mjs` (`open`,
   `transcriptText`, `runJob`, `saveSummary`), then `bili.mjs` (`parsePages`,
   `cacheKey`, `pageFromCacheKey`), then `tools.mjs`/`routes.mjs` (both go
   through `transcriptText`), then `client.js` (`partRef`, `referenceFor`,
   `switchPart`).
5. For a feature or a field defect, write `test/sdd-<slug>.test.mjs` first and
   watch it fail for the right reason.
6. Update `docs/HANDOVER.md`, the SDD acceptance record, `docs/sdd/README.md`,
   the README pair, `CHANGELOG.md` and (if a principle changed) an ADR in the
   same commit.

## 12. Release checklist

```bash
npm run check     # node --check every JS file + doc links, README parity, bundle manifest
npm test          # 108 offline tests today (12 contract + 96 SDD)
npm run check:docs # documentation only: links, anchors, README pair parity
```

Then, for a Host change: **free port 3080 first** (`ss -ltnp | grep 3080`, `kill
<pid>`, and confirm `ss -ltn | grep 3080` prints nothing), start a fresh
`dsh web`, and run `npm run selfcheck` (SDD-0010) — all four surfaces must pass.
Toggling the bundle row alone is not a restart, and leaving the old process
holding 3080 leaves every `webServer`-dependent plugin pending with no visible
error. For the two surfaces a script cannot see without the Harness,
`cordis_inspect_query` must show `sidebar.right.pane.tab` still holding
`bili-video-summary-panel`, and `Tool.listTools` must list the four `vsp_*`
names — in a session started **after** the restart.
