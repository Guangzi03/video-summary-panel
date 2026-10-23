# SDD-0001 — Proxy configuration for provisioning and model downloads

- **Status:** Accepted (2026-10-23); three field defects fixed after the first acceptance — see §8
- **Date:** 2026-10-22
- **Supersedes:** —
- **Related:** ADR-0002 (subtitle-first, local ASR), ADR-0003 (cache), ADR-0004 (routes)

## 1. Problem

Provisioning the local transcriber needs three network downloads: `micromamba`
(if the venv strategy is unavailable), the Python wheels for `faster-whisper`
(via `pip`), and the Whisper model weights from `hf-mirror.com`. On a filtered
or slow network these can take tens of minutes or fail outright. Today the only
escape hatches are the `VSP_PYTHON` environment variable (bring a ready
interpreter) and `HF_ENDPOINT` (point the model download elsewhere); there is no
way to send the downloads through a local proxy.

The user asked for an HTTP proxy **host and port**, configured in the plugin's
**own configuration file** — not in the Harness `cordis` configuration — and
scoped to **the plugin's own downloads only**.

## 2. Goals and non-goals

**Goals**

- G1. A user can enter `127.0.0.1:7890` (or `http://127.0.0.1:7890`) and have
  `pip` plus the model download go through it.
- G2. Configuration lives in a plugin-owned file, editable both by hand and
  through the panel's 状态 page; no Harness configuration edit is required.
- G3. Existing environments keep working with no configuration (direct
  connection).
- G4. Every state is explainable in the panel: not configured, valid, invalid
  (with the reason), and "will apply to the next install".

**Non-goals**

- N1. Bilibili audio downloads, subtitle reads, and metadata calls are **not**
  affected (ADR-0002 keeps them direct; a proxy that cannot reach Bilibili's
  CDN turns every segment into an error).
- N2. No SOCKS proxy in this version (an HTTP(S) forward proxy only).
- N3. No per-host or per-scheme routing; no PAC files.
- N4. No proxy for the Harness itself or for other plugins.

## 3. Behaviour specification

### 3.1 File and format

- The file is `<cacheRoot>/config.json`, i.e. `~/.dsh/bili-summary-panel/config.json`
  by default, next to the cache it configures.
- Shape (UTF-8 JSON, unknown keys preserved for forward compatibility):

```json
{
  "proxy": { "url": "http://127.0.0.1:7890" },
  "modelEndpoint": "https://hf-mirror.com"
}
```

- `proxy.url` accepts `host:port`, `http://host:port`, `http://user:pass@host:port`.
  A missing scheme is read as `http`. The port must be 1–65535.
- A missing or empty `proxy.url` means direct connection.
- `modelEndpoint` is optional; when present it replaces the default
  `https://hf-mirror.com` for the model download only.
- Writes are atomic (temp file + rename) and use mode `0600`, because the URL may
  carry credentials.

### 3.2 Precedence

1. `VSP_PROXY` (environment) — an operator override for a single run.
2. `config.json` `proxy.url`.
3. `HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY` (any case) — standard environment,
   honoured so a machine already configured for a proxy needs no edit here.
4. Direct.

The **file** is the source of truth for the panel. `VSP_PROXY` is reported as an
override so a user is never surprised that the panel's value is ignored.

### 3.3 Effects

- **pip**: the effective proxy is appended as `--proxy <url>` to every pip
  invocation in `installVenv()` and `installMicromamba()`. This applies to both
  the automatic first-run install and the manual "重新安装" (reinstall) path.
- **Model download**: the worker receives `HF_ENDPOINT = <modelEndpoint>` and,
  when a proxy is set, `HTTPS_PROXY`, `HTTP_PROXY` and `ALL_PROXY` in its
  environment, so `huggingface_hub` downloads through it.
- **Bilibili traffic**: unchanged. `downloadAudio()`, `fetchSubtitleCues()`,
  `getJson()` and `getAudioUrl()` keep their own headers and timeout and never
  install a dispatcher.

### 3.4 Validation

`parseProxy(text)` returns either `{ ok: true, url }` (normalised, with scheme)
or `{ ok: false, reason }` where `reason` is one of:

| reason | Input example |
|---|---|
| `empty` | `""` (means direct — not an error) |
| `no-port` | `127.0.0.1` |
| `bad-port` | `127.0.0.1:0`, `127.0.0.1:99999`, `127.0.0.1:abc` |
| `bad-host` | `:8080`, `http://` |
| `scheme` | `ftp://host:21` |

### 3.5 Panel surface (状态 page)

- A proxy input (placeholder `127.0.0.1:7890`) pre-filled with the saved value
  and a **保存并探测** (Save & test) button, plus a **保存** (Save) button and a
  hint that a newly saved value applies to the **next** install.
- Saving while a job is running is rejected with a clear message
  (`install-in-progress`) instead of silently changing a running installation.
- **Test** (probe) asks the Host to reach
  `https://pypi.org/pypi/faster-whisper/json` through the effective proxy with a
  5 s timeout and reports `reachable (Nmss)` or the failure reason. **The probe
  request itself must travel through the proxy** (undici `ProxyAgent`
  dispatcher); a direct request would report success while the proxy never saw
  traffic, and an unresolvable `undici` is reported as a probe failure rather
  than a silent direct request.
- The banner shows: `未设置（直连）`, `已设置 http://127.0.0.1:7890`, or the
  validation error, and names an environment override when one is in effect.
- The proxy string is shown **masked** (`http://user:***@host:port`) wherever it
  is displayed; the full value is only used by the Host process.

### 3.6 Routes

Extends ADR-0004's route table:

| Route | Method | Input | Result |
|---|---|---|---|
| `/proxy-prefs` | GET | — | `{ config: { proxy: { url, source, masked }, modelEndpoint, invalid? } }` |
| `/proxy-prefs` | POST | `{ proxy?: string, modelEndpoint?: string }` | the same shape after writing |
| `/proxy-test` | POST | `{ proxy?: string }` (unsaved value wins) | `{ ok, reached, ms, error? }` |

Writing **configuration** is explicitly allowed here; writing **summaries** stays
exclusive to `vsp_save_summary` (ADR-0005). The route is a configuration
surface, not a data surface.

### 3.7 Errors and logs

Every provisioning attempt writes one line per pip invocation reporting whether a
proxy was used and which one (masked). A failed install's message includes the
proxy state, so a user can tell "wrong proxy" from "wrong package".

## 4. Acceptance criteria (executable)

The implementation is accepted when `npm test` passes, covering:

- A1. `parseProxy` accepts `127.0.0.1:7890` and `http://127.0.0.1:8080`, and
  rejects each `reason` case in §3.4 with that exact reason.
- A2. `loadProxyPrefs(readFile)` prefers `VSP_PROXY` over the file, reports
  `source`, and masks credentials.
- A3. `saveProxyPrefs(writeJson)` writes only the plugin file, keeps unknown
  keys, and rejects invalid input without writing.
- A4. `writeConfig` refuses while a job is running (`install-in-progress`).
- A5. A stubbed pip run receives `--proxy <url>` when configured and no
  `--proxy` argument when not.
- A6. The worker environment carries `HF_ENDPOINT` and `HTTPS_PROXY` when
  configured.
- A7. Bilibili functions are called with no proxy dispatcher (asserted by
  checking that the fetch options they build contain no `dispatcher` and that
  `defaultCacheRoot()`-relative code paths never call `withProxy`).
- A8. `GET /proxy-prefs` and `POST /proxy-test` answer in the §3.6 shapes (via
  `proxy.mjs` helpers `describePrefs()` and `testProxy()`).
- A9. `testProxy` sends its request **through** the proxy: a black-hole proxy
  fails the probe, a refused proxy reports `ECONNREFUSED`, and neither falls
  back to a direct connection.
- A10. A route the running Host generation does not have surfaces a "restart
  DSH" hint in the panel instead of failing silently.

## 5. Test plan

| Level | Test | Covers |
|---|---|---|
| Unit | `test/style-proxy.test.mjs` — parse/normalise/mask/precedence | A1, A2, A3 |
| Unit | stubbed pip argv and worker env | A5, A6 |
| Unit | conflict while a job runs | A4 |
| Contract | `describePrefs()` / `testProxy()` with stubbed `fetch` | A8 |
| Manual | 状态 page: enter a live proxy, Save & test reports reachable | §3.5 |
| Manual | install with a dead proxy reports a failure that names the proxy | §3.7 |

## 6. Risks

- **A local proxy that cannot reach Bilibili** is harmless because N1 keeps audio
  direct.
- **A cached wheel can hide a wrong proxy**; the probe in §3.5 exists so success
  is measured before installing.
- **Credentials in a file** are mitigated by mode `0600` and masking, and the
  file never enters the session log.

## 7. Traceability

| Requirement | Implementation | Test |
|---|---|---|
| G1, §3.3 | `proxy.mjs` `pipArgsWithProxy`, `workerEnv` | A5, A6 |
| G2, §3.1 | `proxy.mjs` `readConfig` / `writeConfig` | A2, A3 |
| §3.4 | `proxy.mjs` `parseProxy` | A1 |
| §3.5, §3.6 | `routes.mjs`, `client.js` status page | A8, manual |
| N1 | untouched `bili.mjs`, `audio.mjs` | A7 |

-----

## 8. Acceptance record

**Accepted:** 2026-10-23 (implementation complete, spec green; one manual check remains).

### Criterion status

| Criterion | Status | Evidence |
|---|---|---|
| A1 parse and reason codes | ✅ | `test/sdd-proxy.test.mjs` — 3 tests |
| A2 precedence, masking, `source` | ✅ | 6 tests, including `VSP_PROXY` > file and env fallback |
| A3 atomic `0600` write, unknown keys kept, invalid rejected | ✅ | 2 tests |
| A4 configuration frozen while installing | ✅ | service-level test (`install-in-progress`) |
| A5 pip arguments | ✅ | unit test + `pipArgsWithProxy` used by both provisioning strategies |
| A6 worker environment | ✅ | unit test + service passes `workerEnv(...)` into the spawn |
| A7 Bilibili traffic stays direct | ✅ | source-level assertion that `bili.mjs`/`audio.mjs` import no proxy and set no dispatcher |
| A8 route helpers and shapes | ✅ | 2 tests, plus a live route contract run (below) |
| Manual §3.5 (live proxy reachable) | ⏳ | no reachable forward proxy in the verification environment; the probe path was exercised with a refused socket (`error` reported, no crash) |
| Manual §3.7 (failure names proxy state) | ✅ | install error text includes `已尝试代理 …` / `未配置代理` |

### Corrections made to this specification during implementation

- §3.6 now shows the `{ config: … }` envelope the routes actually return.
- A4 is proven at the service level (`Service.prefsInput`) rather than through a
  live HTTP request, because the running Host keeps its boot generation.
- A8 is proven through `describePrefs()` / `testProxy()` with stubbed `fetch`
  instead of fake `req`/`res` objects.
- Added to §3.5's behaviour: saving a value invalidates the existing venv so a
  retry cannot be served from wheels cached before the change.

### Commands run

```
npm run check   → clean
npm test        → 31 tests, 31 pass, 0 fail (12 contract + 19 SDD-0001)   [at acceptance time]
Current suite: 37 tests (12 contract + 25 SDD-0001/0002) — see docs/HANDOVER.md
```

Live route contract (Host routes in a stubbed `webServer`):

```
GET  /proxy-prefs  → {"config":{"proxy":{"url":"","source":"direct",…}}}
POST /proxy-prefs  {proxy:"127.0.0.1:7890"}     → source "file"
POST /proxy-prefs  {proxy:"ftp://x:1"}          → {"ok":false,"error":"代理地址无效（scheme）：ftp://x:1"}
POST /proxy-prefs  {proxy:"http://u:p@h:7890"}  → masked "http://u:***@h:7890", file mode 600
POST /proxy-test   {proxy:"http://127.0.0.1:9"} → reached with error, no crash
```

File precedence proven against a real `Service`:

```
file only    : http://127.0.0.1:9 | source file
VSP_PROXY set: http://127.0.0.1:18080 | source env-var | fileUrl = http://127.0.0.1:9
```

### Field defects found after the first acceptance

| Defect | Root cause | Fix | Coverage |
|---|---|---|---|
| Proxy probe succeeded but the proxy saw no traffic | `testProxy` used a plain `fetch` and ignored its `proxy` argument | probe carries an undici `ProxyAgent` dispatcher; missing `undici` is an explicit failure | A9 |
| 状态 page flickered ("not installed" → "installing" → back) | the page had no installing state and read `pythonReady` before the venue existed | stage-aware headline (`正在安装…` + last install-log line) and the job progress card on the same page; proxy controls disabled while installing | A4, A10 |
| "开始转写" flashed and reverted to the button | `loadVideo()` overwrote the just-accepted job with the `/job` read, which returned nothing while the Host had the old routes | the accepted job is kept until the Host reports a terminal state; polling starts immediately and never clears a live job | contract "a running job stays visible" |
| "立即转写" ran for a while, then failed with `TypeError: open() got an unexpected keyword argument 'metadata_errors'` | **not yet reproduced.** The io_uring pipe-transfer hypothesis came from a plausible reading of the message, not from an observed failure, and a direct reproduction attempt did not reproduce it | the spawner still names an io_uring cause when it sees one; the real cause is open and is investigated in [SDD-0002](../sdd/0002-style-whisper-model-download.md) | — |

Status of these three: **fixed**, covered by the tests named above; the
manual proxy-install check below stays open.
