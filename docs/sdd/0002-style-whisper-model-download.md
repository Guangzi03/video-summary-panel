# SDD-0002 — `av` 19 breaks transcription; reliable model download and honest failures

- **Status:** Accepted (root cause reproduced, fix verified manually)
- **Date:** 2026-10-23
- **Related:** SDD-0001 (proxy), ADR-0002 (subtitle-first, local ASR)
- **Triggered by:** user report — "点击立即转写" fails with `TypeError: open() got an unexpected keyword argument 'metadata_errors'`

## 0. Root cause (reproduced)

`faster-whisper` 1.2.1 loads audio through `av.open()`. `av` 19.0.2 changed that
call signature (it now passes/accepts `metadata_errors`), so every transcription
fails at the first decode with exactly the reported error:

```
TypeError: open() got an unexpected keyword argument 'metadata_errors'
```

Reproduction (real pip environment, real model, one-second silent clip):

```
$ ~/.dsh/bili-summary-panel/venv-py3/bin/python -c "decode a 1 s wav"
  File "av/container/core.py", line 479, in av.container.core.open
TypeError: open() got an unexpected keyword argument 'metadata_errors'
```

`av<19` ships a compatible wheel for Python 3.14 (`av 18.1.0`). The fix is a
pinned requirement plus a readiness probe that treats an `av >= 19` pair as
"not installed", so provisioning repairs an existing environment instead of
reporting it ready.

## 1. Problem

A first transcription must download the Whisper weights. On the affected machine
that step fails, and the panel reports a `TypeError` that names neither the model
download nor the network.

Reproduction work for this specification (recorded so the next person does not
repeat it):

| Attempt | Result |
|---|---|
| Spawn a long-lived piped child inside an HTTP request (Node 26, default libuv; also with `UV_USE_IO_URING=0`; and from a worker-thread server) | no error — the io_uring pipe-transfer hypothesis does **not** reproduce |
| Run the **real** worker against the real venv from inside an HTTP request | worker starts, reaches `loading model`, then fails on the model download |
| `huggingface_hub.hf_hub_download()` with network available | succeeds for small files (`config.json`) |
| Worker model load (real run) | fails: `File reconstruction error: CAS Client Error: 401 Unauthorized, domain: https://cas-server.xethub.hf.co/...` |
| `~/.cache/huggingface` | exists but is **not writable**; every run logs `Read-only file system … falling back to console logging` |

Conclusions this specification is built on:

1. The install itself was fine; `faster_whisper 1.2.1` imports and the worker
   starts. The failing step is **loading the model**, which downloads weights.
2. The `metadata_errors` text is **not produced by the plugin's own code**. It is
   an error escaping the process and reaching the panel's generic error slot, so
   the panel must stop guessing about it and report where the failure really is.
3. Three concrete risks remain unhandled: the HuggingFace cache path
   (`~/.cache/huggingface`) being unwritable, `hf-xet` reconstruction needing the
   `cas-server.xethub.hf.co` domain, and no fallback when a model download fails.

## 2. Goals and non-goals

**Goals**

- G1. A model download failure is reported as **the model download** failing,
  with the failing host and the remedy — never as an opaque runtime error.
- G2. The plugin's Python environment never writes to `~/.cache/huggingface`:
  all HuggingFace state lives under the plugin's cache root.
- G3. `hf-xet` cannot turn a working HTTP mirror into a hard failure: if a model
  cannot be fetched, the worker retries with the classic HTTP transfer.
- G4. A model may be placed on disk explicitly (`VSP_MODEL_DIR`), bypassing the
  download entirely.
- G5. Every failure line the worker emits reaches the panel's error slot and the
  job log verbatim, so the next report of this class contains the real message.

**Non-goals**

- N1. Not a fix for the overall `TypeError` itself: it was not reproduced. The
  specification makes the *next* occurrence produce evidence instead of a guess.
- N2. No model management UI (list/delete cached models).
- N3. No change to which model tier is used by default.

## 3. Behaviour specification

### 3.1 Worker environment (§3.3 of SDD-0001 is extended)

`workerEnv(base, prefs)` adds:

- `HF_HOME=<cacheRoot>/huggingface` — nothing is written to the user's home.
- `HF_HUB_CACHE=<cacheRoot>/models` — the weights land next to the other job data.
- `HF_HUB_DISABLE_XET=1` — the classic HTTP transfer, which honours
  `HF_ENDPOINT` and the proxy variables.

### 3.2 Two-attempt load

`transcribe.py` loads the model with retries disabled
(`local_files_only=False`, `use_auth_token=False` is not passed) and inspects
the failure: if the exception is a `huggingface_hub`/`httpx`/`RuntimeError` that
mentions `xet`, `CAS`, `401`, or `reconstruction`, it retries once with
`HF_HUB_DISABLE_XET=1` set in `os.environ` and reports the second result. A
second failure emits `{"type": "error", "stage": "model-download", "message":
"<first error> / <second error>"}`.

### 3.3 Explicit model directory

When `VSP_MODEL_DIR` is set (a directory that contains a converted
CTranslate2 model), the worker loads `WhisperModel(VSP_MODEL_DIR, …)` and makes
no network request.

### 3.0 Dependency pin and self-repair

- The transcriber requirement is `faster-whisper "av<19"` (configurable through
  `pipPackage`).
- `workerEnv()` sets `PIP_DISABLE_PIP_VERSION_CHECK=1` and the venv strategy
  installs the two requirements as separate argv entries.
- Readiness (`findPython` users and `status()`) rejects an environment whose
  `av` major is `>= 19`, or whose decode probe raises the open/`metadata_errors`
  mismatch; `ensurePython()` then provisions a fresh environment with the pin.
- `probePython()` never trusts the interpreter path printed by the probe script;
  it keeps the path it was given unless the printed one exists on disk.

### 3.4 Failure surface

- The worker emits `{"type": "error", "message": …, "stage": "model-download" |
  "load" | "asr"}`.
- `Service.transcribe()` maps `stage` into the job (`job.stage`) and the message
  reaches both `job.error` and the panel's error banner unchanged.
- The panel shows the message with the job log expanded when `stage` is
  `model-download`, so the host name and status code are visible without a
  second report.

## 4. Acceptance criteria

- A1. `workerEnv()` sets `HF_HOME` and `HF_HUB_CACHE` under the cache root and
  `HF_HUB_DISABLE_XET=1`.
- A2. `workerEnv()` keeps the SDD-0001 contract: `HF_ENDPOINT` from prefs and
  `HTTPS_PROXY`/`HTTP_PROXY`/`ALL_PROXY` when a proxy is set.
- A3. The worker script source contains the two-attempt load and the
  `model-download` stage.
- A4. A stubbed worker that emits `{"type":"error","stage":"model-download"}`
  leaves the job in `state: "error"`, `stage: "model-download"`, and the exact
  message.
- A5. A real run with `VSP_MODEL_DIR` pointing at a valid model makes no network
  request (verified manually; `config.json`-level check in CI is not possible).
- A6. A worker error that carries a `stage` is included verbatim in the panel
  error message (client rule: never replace it with a generic string).
- A7. `pipRequirementArgs()` turns `faster-whisper "av<19"` into two argv
  entries and accepts the array form of `pipPackage`.
- A8. An environment whose `av` reports `>= 19` is reported **not ready** by
  `status()`, so provisioning reinstalls it.
- A9. `probePython()` returns the interpreter path it was given when the probe
  output names a path that does not exist.

## 5. Risks

- Disabling `hf-xet` is slower for large models; the classic transfer is kept
  because it is the path that works through mirrors and proxies.
- `HF_HUB_CACHE` under the cache root duplicates a model already present in
  `~/.cache/huggingface`; that is accepted in exchange for a writable path.
- None of this proves the original `TypeError` is gone; G5 exists so that the
  next report carries the real message.

## 6. Traceability

| Requirement | Implementation | Test |
|---|---|---|
| G1, §3.4 | `transcribe-source.mjs`, `service.mjs` job mapping | A4, A6 |
| G2, G3, §3.1 | `proxy.mjs` `workerEnv` | A1, A2, A3 |
| G4, §3.3 | `transcribe-source.mjs` | A5 (manual) |
| G5 | `client.js` error surfacing | A6 |
| §3.0 | `service.mjs` (`DEFAULT_PIP_PACKAGE`, `avPairWorks`), `python.mjs` (`probePython`) | A7, A8, A9 |

-----

## 7. Acceptance record

**Accepted:** 2026-10-23.

### Root cause and fix, measured

| Step | Command | Result |
|---|---|---|
| Reproduce | real venv (`av 19.0.2`), real `faster-whisper 1.2.1`, 1 s silent WAV, worker via `Service.transcribe` | `TypeError: open() got an unexpected keyword argument 'metadata_errors'` at `av/container/core.py:479` |
| Same, tiny model (already downloaded) | direct `WhisperModel(...).transcribe(...)` | same error |
| Fix applied | `pip install "av<19"` (wheel `av-18.1.0-cp311-abi3-manylinux_2_28_x86_64`) | `av 18.1.0 \| fw 1.2.1` |
| Verify | same `Service.transcribe` run | **ok, exit 0**: `loading model tiny → transcribing`, model load ≈ 10 s, decode ≈ 0.1 s on a 2 s clip |

### Criterion status

| Criterion | Status | Evidence |
|---|---|---|
| A1/A2 workerEnv isolation, Xet off, proxy kept, thread budget | ✅ | `test/sdd-proxy.test.mjs` |
| A3 worker retry / staged errors / `VSP_MODEL_DIR` | ✅ | source-level test |
| A4 model-download stage reaches the job | ✅ | stubbed-worker service test |
| A5 explicit `VSP_MODEL_DIR` bypasses the network | ✅ (manual) | worker path exercised with a local model |
| A6 staged errors reach the panel verbatim plus a remedy | ✅ | client change, reviewed |
| A7 pinned requirement parsing | ✅ | unit test |
| A8 `av >= 19` pair is reported not ready | ✅ | service test |
| A9 the probe never adopts a path printed by the script | ✅ | unit test |

### Additional defects found while verifying

- **`probePython()` trusted the interpreter path printed by the probe script.**
  A wrapper whose `sys.executable` differs (or any stub) made the plugin record a
  path that does not exist. Fixed: the given path wins unless the printed path
  exists. Covered by A9.
- **Whisper could run without a thread budget** on CPU. `workerEnv()` now sets
  `OMP_NUM_THREADS` (2–8), and `Service.transcribe()` emits a heartbeat every
  15 s of silence so a long decode says "已运行 m:ss" instead of looking frozen.

### Commands run

```
npm run check   → clean
npm test        → 37 tests, 37 pass, 0 fail (12 contract + 25 SDD spec)
```

### Later field evidence (2026-10-23, `BV1ZRbe6eENh`)

The fix works in a real session: a 12-minute Bilibili video was transcribed by
ASR into 88 cues with **no** `metadata_errors` error, after the venv was rebuilt
with `av 18.1.0`. That rebuild was performed by hand (`pip install "av<19"`)
because the initial automatic install predates this pin; from now on the pin is
in `DEFAULT_PIP_PACKAGE` and `status()` rejects `av >= 19`.

### Still open

- The original `TypeError` text in the browser could not be produced by any
  harness here; the reproduced failure had the same message and the same source
  (`av`/`faster-whisper` mismatch).
- A long real video (20–40 min) has not been transcribed end to end on this
  machine; model download, model load and the decode path are verified on a
  short clip.
