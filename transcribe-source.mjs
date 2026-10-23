/**
 * The transcription worker, embedded as a string.
 *
 * Keeping it in one module means the Host writes a single file into the cache
 * directory and never has to resolve a package path at runtime. Edit
 * `transcribe.py` for readability; this file is the executable copy.
 *
 * SDD-0002: the HuggingFace cache is isolated by `workerEnv()`, `hf-xet` is
 * disabled, an explicit `VSP_MODEL_DIR` skips the download, and a failed
 * download retries once without Xet and reports `stage: "model-download"`.
 */

/** faster-whisper worker: reads one JSON argv, streams JSON lines to stdout. */
const TRANSCRIBE_PY = String.raw`import json
import os
import sys
import wave


def emit(payload):
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def is_xet_failure(error):
    text = str(error)
    return any(marker in text for marker in ("xet", "Xet", "CAS", "401", "reconstruction", "reconstruction_v2"))


def load_model(model_name, model_dir, emit_fn):
    from faster_whisper import WhisperModel

    explicit = os.environ.get("VSP_MODEL_DIR")
    if explicit:
        emit_fn({"type": "status", "message": "using model directory %s" % explicit})
        return WhisperModel(explicit, device="cpu", compute_type="int8")

    try:
        return WhisperModel(model_name, device="cpu", compute_type="int8", download_root=model_dir)
    except Exception as first:
        if not is_xet_failure(first):
            raise
        emit_fn({"type": "status", "message": "model download failed (%s); retrying without xet" % type(first).__name__})
        os.environ["HF_HUB_DISABLE_XET"] = "1"
        try:
            return WhisperModel(model_name, device="cpu", compute_type="int8", download_root=model_dir)
        except Exception as second:
            raise RuntimeError("%s / retry: %s" % (first, second)) from second


def main():
    request = json.loads(sys.argv[1])
    audio = request["audio"]
    language = request.get("language") or None
    model_name = request.get("model") or "small"
    model_dir = request.get("modelDir") or None
    initial_prompt = request.get("initialPrompt") or None

    with wave.open(audio, "rb") as handle:
        frames = handle.getnframes()
        rate = handle.getframerate()
        total_seconds = frames / float(rate) if rate else 0.0

    emit({"type": "status", "message": "loading model %s" % model_name})
    try:
        model = load_model(model_name, model_dir, emit)
    except Exception as error:
        emit({"type": "error", "stage": "model-download", "message": "%s: %s" % (type(error).__name__, error)})
        sys.exit(1)

    emit({"type": "status", "message": "transcribing"})
    segments, info = model.transcribe(
        audio,
        language=language,
        vad_filter=True,
        vad_parameters={"min_silence_duration_ms": 500},
        beam_size=5,
        condition_on_previous_text=False,
        initial_prompt=initial_prompt,
    )
    duration = float(getattr(info, "duration", 0) or total_seconds or 1.0)
    last_bucket = -1
    for segment in segments:
        text = (getattr(segment, "text", "") or "").strip()
        start = float(segment.start or 0)
        end = float(segment.end or start)
        if text:
            emit({"type": "cue", "start": round(start, 2), "end": round(end, 2), "text": text})
        fraction = max(0.0, min(1.0, start / duration))
        bucket = int(fraction * 100)
        if bucket != last_bucket and bucket % 2 == 0:
            last_bucket = bucket
            emit({"type": "progress", "fraction": round(fraction, 3)})

    emit({"type": "progress", "fraction": 1.0})
    emit({"type": "done"})


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception as error:
        emit({"type": "error", "stage": "asr", "message": "%s: %s" % (type(error).__name__, error)})
        sys.exit(1)
`;

export default TRANSCRIBE_PY;
