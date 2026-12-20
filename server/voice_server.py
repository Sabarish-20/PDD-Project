"""
GriefBridge Local AI & Zero-Shot Voice Cloning Server
Runs on Apple Silicon (M2) with minimal memory:
- LLM Chat: Proxies to local Ollama (qwen2.5:3b / qwen2.5:1.5b / phi3:mini)
- STT: faster-whisper (base, already cached locally)
- Zero-Shot Voice Cloning: f5-tts-mlx (4-bit quantized, Apple Metal GPU)
"""
import io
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
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel

BASE_DIR = Path(__file__).resolve().parent
VOICES_DIR = BASE_DIR / "voices"
OUTPUTS_DIR = BASE_DIR / "outputs"
VOICES_DIR.mkdir(exist_ok=True)
OUTPUTS_DIR.mkdir(exist_ok=True)
META_FILE = VOICES_DIR / "registry.json"

OLLAMA_URL = os.environ.get("OLLAMA_URL", "http://127.0.0.1:11434").rstrip("/")
QUANTIZATION_BITS = int(os.environ.get("F5_QUANTIZATION", "4"))

app = FastAPI(title="GriefBridge Local AI & Voice Cloning Server")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

_whisper_model = None
_whisper_lock = threading.Lock()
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


def convert_to_24k_mono_wav(src_path: Path, dst_path: Path, max_seconds: float = 10.0) -> float:
    """Converts uploaded audio to 24kHz 16-bit mono WAV (trimmed to <=10s for M2 8GB)."""
    # Try soundfile first (works directly for wav/flac/ogg/mp3 on newer libsndfile)
    wav_tmp = src_path.with_suffix(".tmp_read.wav")
    read_path = src_path
    try:
        data, sr = sf.read(str(src_path), dtype="float32")
    except Exception:
        # Use macOS built-in afconvert (handles m4a, mp3, caf, aac, mp4 audio)
        res = subprocess.run(
            ["/usr/bin/afconvert", "-f", "WAVE", "-d", "LEI16@24000", "-c", "1", str(src_path), str(wav_tmp)],
            capture_output=True,
            text=True,
        )
        if res.returncode != 0 or not wav_tmp.exists():
            # Last resort: ffmpeg if installed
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

    # Convert to mono
    if data.ndim > 1:
        data = data.mean(axis=1)

    # Trim silence at ends & cap duration to max_seconds (ideal for F5-TTS zero-shot cloning)
    max_samples = int(sr * max_seconds)
    if len(data) > max_samples:
        data = data[:max_samples]

    # Linear resample to 24000 Hz via NumPy if needed (no scipy dependency)
    target_sr = 24000
    if sr != target_sr and len(data) > 0:
        new_len = max(1, int(round(len(data) * target_sr / sr)))
        x_old = np.linspace(0.0, 1.0, len(data), endpoint=False)
        x_new = np.linspace(0.0, 1.0, new_len, endpoint=False)
        data = np.interp(x_new, x_old, data).astype(np.float32)
        sr = target_sr

    # Peak normalize gently
    peak = float(np.max(np.abs(data))) if len(data) > 0 else 0.0
    if peak > 0.001:
        data = (data / peak * 0.92).astype(np.float32)

    sf.write(str(dst_path), data, sr, subtype="PCM_16")
    if wav_tmp.exists():
        wav_tmp.unlink(missing_ok=True)

    return float(len(data)) / float(sr) if sr else 0.0


def transcribe_audio_file(audio_path: Path) -> str:
    model = get_whisper()
    # Read with soundfile when possible to bypass PyAV format quirks
    try:
        data, sr = sf.read(str(audio_path), dtype="float32")
        if data.ndim > 1:
            data = data.mean(axis=1)
        if sr != 16000 and len(data) > 0:
            new_len = max(1, int(round(len(data) * 16000 / sr)))
            x_old = np.linspace(0.0, 1.0, len(data), endpoint=False)
            x_new = np.linspace(0.0, 1.0, new_len, endpoint=False)
            data = np.interp(x_new, x_old, data).astype(np.float32)
        segments, _ = model.transcribe(data, beam_size=1, vad_filter=True)
    except Exception:
        segments, _ = model.transcribe(str(audio_path), beam_size=1, vad_filter=True)
    return " ".join(seg.text.strip() for seg in segments if seg.text.strip()).strip()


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
        "cloningEngine": f"f5-tts-mlx (q{QUANTIZATION_BITS})" if has_f5_tts() else "unavailable",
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
        # Convert non-wav files via afconvert for reliable decoding
        target = raw_path
        if suffix.lower() != ".wav":
            try:
                convert_to_24k_mono_wav(raw_path, wav_path, max_seconds=60.0)
                target = wav_path
            except Exception:
                target = raw_path
        text = transcribe_audio_file(target)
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
        duration = convert_to_24k_mono_wav(raw_path, ref_wav, max_seconds=10.0)
        if duration < 1.0:
            ref_wav.unlink(missing_ok=True)
            raise HTTPException(status_code=400, detail="Please upload at least 2–10 seconds of clear speech.")

        try:
            ref_text = transcribe_audio_file(ref_wav)
        except Exception as exc:
            print(f"[clone] Whisper transcription warning: {exc}")
            ref_text = ""

        if not ref_text:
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
    cmd = [
        str(BASE_DIR / ".venv" / "bin" / "python"),
        "-m",
        "f5_tts_mlx.generate",
        "--text",
        text,
        "--ref-audio",
        str(ref_wav),
        "--ref-text",
        entry.get("ref_text", ""),
        "--output",
        str(out_wav),
        "--steps",
        "16",
        "--q",
        str(QUANTIZATION_BITS),
    ]

    with _tts_lock:
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=240)

    if result.returncode != 0 or not out_wav.exists():
        print("[tts] f5-tts-mlx error:", result.stderr[-800:])
        raise HTTPException(status_code=500, detail=f"Voice cloning synthesis failed: {result.stderr[-300:]}")

    # Clean up old output files to save disk space (keep last 5)
    old_files = sorted(OUTPUTS_DIR.glob("tts-*.wav"), key=lambda p: p.stat().st_mtime, reverse=True)
    for f in old_files[5:]:
        f.unlink(missing_ok=True)

    return FileResponse(str(out_wav), media_type="audio/wav", filename=out_wav.name)


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=8000)
