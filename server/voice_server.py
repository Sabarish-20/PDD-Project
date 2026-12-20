"""
GriefBridge Local AI & Zero-Shot Voice Cloning Server
Optimized for Apple Silicon M2 (8GB RAM):
- LLM Chat: Proxies to local Ollama (qwen2.5:3b / qwen2.5:1.5b / phi3:mini)
- STT: faster-whisper (base, cached locally)
- Zero-Shot Voice Cloning: In-memory f5-tts-mlx (4-bit quantized, Metal GPU)
  Uses Whisper translate for non-English reference clips so f5-tts-mlx handles
  Indian/multilingual voice samples cleanly and synthesizes fast (~5-12s).
"""
import json
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional

import numpy as np
import requests
import soundfile as sf
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel

BASE_DIR = Path(__file__).resolve().parent
VOICES_DIR = BASE_DIR / "voices"
OUTPUTS_DIR = BASE_DIR / "outputs"
VOICES_DIR.mkdir(exist_ok=True)
OUTPUTS_DIR.mkdir(exist_ok=True)
META_FILE = VOICES_DIR / "registry.json"

OLLAMA_URL = os.environ.get("OLLAMA_URL", "http://127.0.0.1:11434").rstrip("/")
QUANTIZATION_BITS = int(os.environ.get("F5_QUANTIZATION", "4"))
F5_MODEL_NAME = os.environ.get("F5_MODEL_NAME", "lucasnewman/f5-tts-mlx")
F5_STEPS = int(os.environ.get("F5_STEPS", "16"))
F5_METHOD = os.environ.get("F5_METHOD", "euler")
SAMPLE_RATE = 24000
TARGET_RMS = 0.1

app = FastAPI(title="GriefBridge Local AI & Voice Cloning Server")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

_whisper_model = None
_whisper_lock = threading.Lock()
_f5_model = None
_tts_lock = threading.Lock()


def load_registry() -> Dict[str, Dict[str, Any]]:
    if not META_FILE.exists():
        return {}
    try:
        return json.loads(META_FILE.read_text("utf-8"))
    except Exception:
        return {}


def save_registry(reg: Dict[str, Dict[str, Any]]) -> None:
    META_FILE.write_text(json.dumps(reg, indent=2), "utf-8")


def get_whisper():
    global _whisper_model
    with _whisper_lock:
        if _whisper_model is None:
            from faster_whisper import WhisperModel
            _whisper_model = WhisperModel("base", device="cpu", compute_type="int8")
        return _whisper_model


def get_f5_model():
    global _f5_model
    if _f5_model is None:
        from f5_tts_mlx.cfm import F5TTS
        print(f"[tts] Loading {F5_MODEL_NAME} (q{QUANTIZATION_BITS}) into memory...")
        _f5_model = F5TTS.from_pretrained(F5_MODEL_NAME, quantization_bits=QUANTIZATION_BITS)
        print("[tts] f5-tts-mlx ready!")
    return _f5_model


def has_f5_tts() -> bool:
    try:
        import f5_tts_mlx  # noqa: F401
        return True
    except Exception:
        return False


def has_whisper() -> bool:
    try:
        import faster_whisper  # noqa: F401
        return True
    except Exception:
        return False


def sanitize_ref_text(text: str) -> str:
    """Keep clean ASCII/Latin text for f5-tts-mlx compatibility (avoids Tamil/Greek script errors)."""
    cleaned = re.sub(r"[^\x20-\x7E]+", " ", text or "")
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    if len(cleaned) < 5:
        return "Hello, it is so good to talk with you again today."
    return cleaned


def convert_to_24k_mono_wav(src_path: Path, dst_path: Path, max_seconds: float = 6.5) -> float:
    """Converts uploaded audio to 24kHz 16-bit mono WAV (trimmed to <=6.5s for fast M2 cloning)."""
    wav_tmp = src_path.with_suffix(".tmp_read.wav")
    read_path = src_path
    try:
        data, sr = sf.read(str(src_path), dtype="float32")
    except Exception:
        res = subprocess.run(
            ["/usr/bin/afconvert", "-f", "WAVE", "-d", "LEI16@24000", "-c", "1", str(src_path), str(wav_tmp)],
            capture_output=True,
            text=True,
        )
        if res.returncode != 0 or not wav_tmp.exists():
            ffmpeg = shutil.which("ffmpeg")
            if not ffmpeg:
                raise HTTPException(
                    status_code=400,
                    detail=f"Unsupported audio format. Please upload WAV, MP3, or M4A. ({res.stderr.strip()})",
                )
            subprocess.run(
                [ffmpeg, "-y", "-i", str(src_path), "-ac", "1", "-ar", "24000", "-t", str(max_seconds), str(wav_tmp)],
                check=True,
                capture_output=True,
            )
        read_path = wav_tmp
        data, sr = sf.read(str(read_path), dtype="float32")
    finally:
        if wav_tmp.exists() and read_path != wav_tmp:
            wav_tmp.unlink(missing_ok=True)

    if data.ndim > 1:
        data = data.mean(axis=1)

    max_samples = int(sr * max_seconds)
    if len(data) > max_samples:
        data = data[:max_samples]

    if sr != SAMPLE_RATE and len(data) > 0:
        new_len = max(1, int(round(len(data) * SAMPLE_RATE / sr)))
        x_old = np.linspace(0.0, 1.0, len(data), endpoint=False)
        x_new = np.linspace(0.0, 1.0, new_len, endpoint=False)
        data = np.interp(x_new, x_old, data).astype(np.float32)
        sr = SAMPLE_RATE

    peak = float(np.max(np.abs(data))) if len(data) > 0 else 0.0
    if peak > 0.001:
        data = (data / peak * 0.90).astype(np.float32)

    sf.write(str(dst_path), data, sr, subtype="PCM_16")
    if wav_tmp.exists():
        wav_tmp.unlink(missing_ok=True)

    return float(len(data)) / float(sr) if sr else 0.0


def transcribe_audio_file(audio_path: Path, translate_to_english: bool = False) -> str:
    model = get_whisper()
    task = "translate" if translate_to_english else "transcribe"
    try:
        data, sr = sf.read(str(audio_path), dtype="float32")
        if data.ndim > 1:
            data = data.mean(axis=1)
        if sr != 16000 and len(data) > 0:
            new_len = max(1, int(round(len(data) * 16000 / sr)))
            x_old = np.linspace(0.0, 1.0, len(data), endpoint=False)
            x_new = np.linspace(0.0, 1.0, new_len, endpoint=False)
            data = np.interp(x_new, x_old, data).astype(np.float32)
        segments, _ = model.transcribe(data, task=task, beam_size=1, vad_filter=True)
    except Exception:
        segments, _ = model.transcribe(str(audio_path), task=task, beam_size=1, vad_filter=True)
    return " ".join(seg.text.strip() for seg in segments if seg.text.strip()).strip()


def split_for_tts(text: str, max_chars: int = 180) -> List[str]:
    clean = re.sub(r"\s+", " ", text).strip()
    if len(clean) <= max_chars:
        return [clean]
    parts = re.split(r"(?<=[.!?])\s+", clean)
    chunks: List[str] = []
    cur = ""
    for p in parts:
        if len(cur) + len(p) + 1 <= max_chars:
            cur = f"{cur} {p}".strip()
        else:
            if cur:
                chunks.append(cur)
            cur = p
    if cur:
        chunks.append(cur)
    return chunks or [clean[:max_chars]]


def synthesize_in_memory(ref_wav: Path, ref_text: str, text: str, out_wav: Path) -> float:
    import mlx.core as mx
    from f5_tts_mlx.generate import estimated_duration, FRAMES_PER_SEC
    from f5_tts_mlx.utils import convert_char_to_pinyin

    t0 = time.time()
    f5tts = get_f5_model()

    audio_np, sr = sf.read(str(ref_wav), dtype="float32")
    if audio_np.ndim > 1:
        audio_np = audio_np.mean(axis=1)
    if sr != SAMPLE_RATE:
        new_len = max(1, int(round(len(audio_np) * SAMPLE_RATE / sr)))
        audio_np = np.interp(
            np.linspace(0.0, 1.0, new_len, endpoint=False),
            np.linspace(0.0, 1.0, len(audio_np), endpoint=False),
            audio_np,
        ).astype(np.float32)

    # Cap reference at 6.5s for speed and clean alignment
    max_ref = int(SAMPLE_RATE * 6.5)
    if len(audio_np) > max_ref:
        audio_np = audio_np[:max_ref]

    audio_mx = mx.array(audio_np)
    rms = mx.sqrt(mx.mean(mx.square(audio_mx)))
    if float(rms.item()) > 0.001 and float(rms.item()) < TARGET_RMS:
        audio_mx = audio_mx * TARGET_RMS / rms

    safe_ref = sanitize_ref_text(ref_text)
    chunks = split_for_tts(text)
    waves: List[np.ndarray] = []

    for chunk in chunks:
        safe_gen = sanitize_ref_text(chunk)
        est_sec = estimated_duration(audio_mx, safe_ref, safe_gen, speed=1.0)
        est_sec = max(1.5, min(est_sec, 25.0))
        duration_frames = int(est_sec * FRAMES_PER_SEC)

        tokens = convert_char_to_pinyin([safe_ref + " " + safe_gen])
        wave, _ = f5tts.sample(
            mx.expand_dims(audio_mx, axis=0),
            text=tokens,
            duration=duration_frames,
            steps=F5_STEPS,
            method=F5_METHOD,
            cfg_strength=2.0,
            sway_sampling_coef=-1.0,
        )
        wave = wave[audio_mx.shape[0]:]
        mx.eval(wave)
        waves.append(np.array(wave, dtype=np.float32))

    final_wave = np.concatenate(waves) if len(waves) > 1 else waves[0]
    # Gentle normalize output so volume is strong and clear
    peak = float(np.max(np.abs(final_wave))) if len(final_wave) > 0 else 0.0
    if peak > 0.001:
        final_wave = final_wave / peak * 0.90

    sf.write(str(out_wav), final_wave, SAMPLE_RATE, subtype="PCM_16")
    elapsed = time.time() - t0
    print(f"[tts] Synthesized {len(final_wave)/SAMPLE_RATE:.2f}s audio in {elapsed:.2f}s (steps={F5_STEPS}, method={F5_METHOD})")
    return elapsed


class ChatRequest(BaseModel):
    model: Optional[str] = "qwen2.5:3b"
    messages: List[Dict[str, str]]
    stream: Optional[bool] = False
    options: Optional[Dict[str, Any]] = None


class TTSRequest(BaseModel):
    text: str
    voice_id: str


@app.get("/health")
def health():
    ollama_ok = False
    ollama_models: List[str] = []
    try:
        r = requests.get(f"{OLLAMA_URL}/api/tags", timeout=2)
        if r.ok:
            ollama_ok = True
            ollama_models = [m.get("name", "") for m in r.json().get("models", [])]
    except Exception:
        pass

    reg = load_registry()
    return {
        "ok": True,
        "ollama": ollama_ok,
        "ollamaModels": ollama_models,
        "whisper": has_whisper(),
        "voiceCloning": has_f5_tts(),
        "f5Loaded": _f5_model is not None,
        "cloningEngine": f"f5-tts-mlx (q{QUANTIZATION_BITS}, {F5_METHOD}/{F5_STEPS})" if has_f5_tts() else "unavailable",
        "clonedVoices": [{"voice_id": k, "name": v.get("name", k)} for k, v in reg.items()],
    }


@app.get("/api/voices")
def list_voices():
    reg = load_registry()
    return {"voices": [{"voice_id": k, **v} for k, v in reg.items()]}


@app.post("/api/chat")
def proxy_chat(req: ChatRequest):
    payload = {
        "model": req.model or "qwen2.5:3b",
        "messages": req.messages,
        "stream": False,
        "options": req.options or {"temperature": 0.75, "num_predict": 180},
    }
    try:
        r = requests.post(f"{OLLAMA_URL}/api/chat", json=payload, timeout=60)
        if not r.ok:
            raise HTTPException(status_code=r.status_code, detail=r.text)
        data = r.json()
        content = data.get("message", {}).get("content", "")
        content = re.sub(r"<think>[\s\S]*?</think>", "", content, flags=re.IGNORECASE).strip()
        return {"message": {"role": "assistant", "content": content}, "reply": content, "model": payload["model"]}
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Ollama unreachable: {exc}")


@app.post("/api/transcribe")
async def transcribe(file: UploadFile = File(...)):
    suffix = Path(file.filename or "audio.m4a").suffix or ".m4a"
    with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp:
        raw_path = Path(tmp.name)
        raw_path.write_bytes(await file.read())
    wav_path = raw_path.with_suffix(".conv.wav")
    try:
        target = raw_path
        if suffix.lower() != ".wav":
            try:
                convert_to_24k_mono_wav(raw_path, wav_path, max_seconds=60.0)
                target = wav_path
            except Exception:
                target = raw_path
        text = transcribe_audio_file(target, translate_to_english=False)
        return {"text": text}
    finally:
        raw_path.unlink(missing_ok=True)
        wav_path.unlink(missing_ok=True)


@app.post("/api/clone")
async def clone_voice(name: str = Form("Loved One"), file: UploadFile = File(...)):
    voice_id = f"local-clone-{uuid.uuid4().hex[:12]}"
    suffix = Path(file.filename or "sample.wav").suffix or ".wav"
    raw_path = VOICES_DIR / f"{voice_id}_raw{suffix}"
    ref_wav = VOICES_DIR / f"{voice_id}.wav"

    raw_bytes = await file.read()
    if len(raw_bytes) < 2000:
        raise HTTPException(status_code=400, detail="Audio sample is too short or empty.")
    raw_path.write_bytes(raw_bytes)

    try:
        duration = convert_to_24k_mono_wav(raw_path, ref_wav, max_seconds=6.5)
        if duration < 1.0:
            ref_wav.unlink(missing_ok=True)
            raise HTTPException(status_code=400, detail="Please upload at least 2–6 seconds of clear speech.")

        # Always translate reference transcript to English/ASCII so f5-tts-mlx handles Tamil/regional clips cleanly
        try:
            raw_ref = transcribe_audio_file(ref_wav, translate_to_english=True)
            ref_text = sanitize_ref_text(raw_ref)
        except Exception as exc:
            print(f"[clone] Whisper transcription warning: {exc}")
            ref_text = "Hello, it is so good to talk with you again today."

        reg = load_registry()
        reg[voice_id] = {
            "name": name,
            "wav_path": str(ref_wav),
            "ref_text": ref_text,
            "duration": round(duration, 2),
            "created_at": int(time.time()),
        }
        save_registry(reg)
        return {
            "voice_id": voice_id,
            "name": name,
            "ref_text": ref_text,
            "duration": round(duration, 2),
            "engine": f"f5-tts-mlx (q{QUANTIZATION_BITS})",
        }
    finally:
        raw_path.unlink(missing_ok=True)


@app.post("/api/tts")
def synthesize_speech(req: TTSRequest):
    text = (req.text or "").strip()
    if not text:
        raise HTTPException(status_code=400, detail="Text is required.")
    if not has_f5_tts():
        raise HTTPException(status_code=503, detail="f5-tts-mlx is not installed.")

    reg = load_registry()
    entry = reg.get(req.voice_id)
    if not entry:
        raise HTTPException(status_code=404, detail=f"Cloned voice '{req.voice_id}' not found on local server.")

    ref_wav = Path(entry["wav_path"])
    if not ref_wav.exists():
        raise HTTPException(status_code=404, detail="Reference audio file is missing on server.")

    out_wav = OUTPUTS_DIR / f"tts-{uuid.uuid4().hex[:10]}.wav"
    try:
        with _tts_lock:
            synthesize_in_memory(ref_wav, entry.get("ref_text", ""), text, out_wav)
    except Exception as exc:
        import traceback
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Voice cloning synthesis failed: {exc}")

    if not out_wav.exists() or out_wav.stat().st_size < 1000:
        raise HTTPException(status_code=500, detail="Synthesized audio file was empty.")

    # Clean up old output files to save disk space (keep last 5)
    old_files = sorted(OUTPUTS_DIR.glob("tts-*.wav"), key=lambda p: p.stat().st_mtime, reverse=True)
    for f in old_files[5:]:
        f.unlink(missing_ok=True)

    return FileResponse(
        str(out_wav),
        media_type="audio/wav",
        filename=out_wav.name,
        headers={"Cache-Control": "no-store"},
    )


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=8000)
