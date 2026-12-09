"""Wrapper tối giản cho VieNeu-TTS v3 Turbo (Apache-2.0): nạp nền, cắt khoảng lặng, xuất WAV 16-bit."""

from __future__ import annotations

import gc
import importlib.util
import io
import json
import threading
import time
import wave
from typing import Any

import numpy as np

from .config import VOICES_CACHE_FILE, Settings

# Danh sách giọng trung tính dễ nghe ưu tiên làm mặc định nếu người dùng không chỉ định
PREFERRED_DEFAULT_VOICES = ("Hải Đăng", "Mai Anh", "Minh Quân", "Thùy Dung", "Trúc Ly")


def _load_cached_voices() -> list[str]:
    if not VOICES_CACHE_FILE.exists():
        return []
    try:
        data = json.loads(VOICES_CACHE_FILE.read_text(encoding="utf-8"))
        if isinstance(data, list):
            return [str(v).strip() for v in data if str(v).strip()]
    except Exception:
        pass
    return []


def _save_cached_voices(voices: list[str]) -> None:
    if not voices:
        return
    try:
        VOICES_CACHE_FILE.parent.mkdir(parents=True, exist_ok=True)
        VOICES_CACHE_FILE.write_text(
            json.dumps(voices, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
    except OSError:
        pass


class TTSError(RuntimeError):
    def __init__(self, message: str, status_code: int = 503) -> None:
        super().__init__(message)
        self.status_code = status_code


def _trim_silence(audio: np.ndarray, sample_rate: int, threshold: float = 0.008, pad_ms: int = 25) -> np.ndarray:
    """Cắt khoảng lặng thừa ở đầu và cuối câu để khớp sát khung thời gian phụ đề."""
    if audio.size == 0:
        return audio
    flat = np.asarray(audio, dtype=np.float32).reshape(-1)
    mask = np.abs(flat) >= threshold
    if not np.any(mask):
        return flat
    indices = np.flatnonzero(mask)
    pad = int(sample_rate * (pad_ms / 1000.0))
    start = max(0, int(indices[0]) - pad)
    end = min(flat.size, int(indices[-1]) + 1 + pad)
    return flat[start:end]


def _encode_wav_pcm16(audio: np.ndarray, sample_rate: int) -> tuple[bytes, int]:
    clipped = np.clip(np.asarray(audio, dtype=np.float32).reshape(-1), -1.0, 1.0)
    pcm16 = (clipped * 32767.0).astype("<i2")
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm16.tobytes())
    duration_ms = int(round((pcm16.size / float(sample_rate)) * 1000.0))
    return buf.getvalue(), duration_ms


class VieneuEngine:
    def __init__(self, settings: Settings) -> None:
        self._settings = settings
        self._lock = threading.Lock()
        self._tts: Any = None
        self._loading = False
        self._error: str | None = None
        self._sample_rate = 24000 if settings.vieneu_mode == "v3nano" else 48000
        self._voices: list[str] = _load_cached_voices()
        self._default_voice: str = self._pick_default_voice(self._voices) if self._voices else ""
        self._last_used_ts: float = 0.0

    def unload_if_idle(self, idle_seconds: int) -> bool:
        if idle_seconds <= 0 or self._tts is None or self._loading:
            return False
        if time.monotonic() - self._last_used_ts < idle_seconds:
            return False
        with self._lock:
            if self._tts is None or time.monotonic() - self._last_used_ts < idle_seconds:
                return False
            self._tts = None
            gc.collect()
            try:
                import torch

                if torch.cuda.is_available():
                    torch.cuda.empty_cache()
            except Exception:
                pass
            print(f"[VieNeu-TTS] Đã tự xả VRAM do không dùng quá {idle_seconds}s.")
            return True

    def is_installed(self) -> bool:
        return importlib.util.find_spec("vieneu") is not None

    def status(self) -> dict[str, Any]:
        installed = self.is_installed()
        ready = self._tts is not None
        note = None
        if not installed:
            note = "Chưa cài gói vieneu. Chạy install.bat hoặc pip install vieneu."
        elif self._error:
            note = self._error
        elif self._loading:
            note = "Đang nạp mô hình VieNeu-TTS..."
        elif ready:
            note = f"Sẵn sàng ({self._settings.vieneu_mode}, giọng: {self._default_voice})"
        else:
            note = "Sẽ tự nạp khi bật lồng tiếng lần đầu."

        return {
            "installed": installed,
            "loading": self._loading,
            "ready": ready,
            "mode": self._settings.vieneu_mode,
            "voice": self._default_voice or self._settings.vieneu_voice,
            "voices": self._voices,
            "error": self._error,
            "note": note,
        }

    def start_background_load(self) -> None:
        if not self.is_installed() or self._tts is not None or self._loading:
            return
        t = threading.Thread(target=self._safe_preload, daemon=True, name="vieneu-preload")
        t.start()

    def _safe_preload(self) -> None:
        try:
            self.ensure_loaded()
        except Exception:
            pass

    def ensure_loaded(self) -> None:
        if self._tts is not None:
            return
        with self._lock:
            if self._tts is not None:
                return
            if not self.is_installed():
                self._error = "Chưa cài gói vieneu trong môi trường Python này."
                raise TTSError(self._error, status_code=503)

            self._loading = True
            self._error = None
            try:
                from vieneu import Vieneu

                kwargs: dict[str, Any] = {"mode": self._settings.vieneu_mode}
                if self._settings.vieneu_backend != "auto":
                    kwargs["backend"] = self._settings.vieneu_backend
                if self._settings.vieneu_precision != "fp32" and self._settings.vieneu_backend != "torch":
                    kwargs["precision"] = self._settings.vieneu_precision

                try:
                    tts = Vieneu(**kwargs)
                except TypeError:
                    fallback = {"mode": self._settings.vieneu_mode}
                    if self._settings.vieneu_backend != "auto":
                        fallback["backend"] = self._settings.vieneu_backend
                    tts = Vieneu(**fallback)

                if hasattr(tts, "sample_rate") and isinstance(getattr(tts, "sample_rate"), int):
                    self._sample_rate = int(getattr(tts, "sample_rate"))

                voices: list[str] = []
                seen: set[str] = set()
                try:
                    for item in tts.list_preset_voices():
                        vname = ""
                        if isinstance(item, (tuple, list)) and len(item) >= 2:
                            vname = str(item[1]).strip()
                        elif isinstance(item, dict):
                            vname = str(item.get("id") or item.get("name") or item.get("voice") or "").strip()
                        else:
                            vname = str(item).strip()
                        if vname and vname not in seen:
                            seen.add(vname)
                            voices.append(vname)
                except Exception:
                    voices = self._voices[:]

                if voices:
                    self._voices = voices
                    _save_cached_voices(voices)
                self._default_voice = self._pick_default_voice(self._voices)

                # Làm nóng nhanh 1 câu ngắn để CUDA graph sẵn sàng trước khi người dùng xem
                try:
                    if self._default_voice:
                        tts.infer("Xin chào.", voice=self._default_voice)
                    else:
                        tts.infer("Xin chào.")
                except Exception:
                    pass

                self._tts = tts
                self._last_used_ts = time.monotonic()
                print(
                    f"[VieNeu-TTS] Đã nạp xong ({self._settings.vieneu_mode}, {self._sample_rate} Hz, "
                    f"giọng mặc định: {self._default_voice or 'mặc định SDK'})."
                )
            except Exception as exc:
                self._error = f"Không nạp được VieNeu-TTS: {exc}"
                print(f"[VieNeu-TTS] LỖI: {self._error}")
                raise TTSError(self._error, status_code=503) from exc
            finally:
                self._loading = False

    def _pick_default_voice(self, available: list[str]) -> str:
        requested = self._settings.vieneu_voice
        if requested and (not available or requested in available):
            return requested
        for pref in PREFERRED_DEFAULT_VOICES:
            if pref in available:
                return pref
        return available[0] if available else ""

    def resolve_voice(self, requested_voice: str | None) -> str:
        if requested_voice:
            clean = requested_voice.strip()
            if clean and (not self._voices or clean in self._voices):
                return clean
        return self._default_voice or self._settings.vieneu_voice

    def synthesize_wav(self, text: str, voice: str | None = None) -> tuple[bytes, int, str]:
        clean_text = " ".join(str(text or "").replace(">>", " ").split()).strip()
        if not clean_text or not any(ch.isalnum() for ch in clean_text):
            silence = np.zeros(int(self._sample_rate * 0.05), dtype=np.float32)
            wav_bytes, duration_ms = _encode_wav_pcm16(silence, self._sample_rate)
            return wav_bytes, duration_ms, self.resolve_voice(voice)

        self.ensure_loaded()
        with self._lock:
            self._last_used_ts = time.monotonic()
            chosen = self.resolve_voice(voice)
            try:
                if chosen:
                    audio = self._tts.infer(clean_text, voice=chosen)
                else:
                    audio = self._tts.infer(clean_text)
            except Exception as exc:
                raise TTSError(f"VieNeu-TTS lỗi khi tạo giọng: {exc}", status_code=500) from exc

        trimmed = _trim_silence(np.asarray(audio, dtype=np.float32), self._sample_rate)
        wav_bytes, duration_ms = _encode_wav_pcm16(trimmed, self._sample_rate)
        return wav_bytes, duration_ms, chosen
