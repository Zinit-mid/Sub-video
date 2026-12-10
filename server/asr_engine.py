"""Wrapper tùy chọn cho faster-whisper (MIT) đọc trực tiếp WAV 16 kHz PCM — không cần FFmpeg."""

from __future__ import annotations

import gc
import importlib
import importlib.util
import io
import os
import subprocess
import sys
import threading
import time
import wave
from typing import Any

import numpy as np

from .config import Settings


class ASRError(RuntimeError):
    def __init__(self, message: str, status_code: int = 503) -> None:
        super().__init__(message)
        self.status_code = status_code


def _decode_wav_mono_16k(wav_bytes: bytes) -> np.ndarray:
    """Giải mã WAV 16-bit PCM sang float32 [-1, 1] bằng thư viện chuẩn Python (không cần FFmpeg)."""
    try:
        with wave.open(io.BytesIO(wav_bytes), "rb") as wf:
            channels = wf.getnchannels()
            sampwidth = wf.getsampwidth()
            frames = wf.readframes(wf.getnframes())
    except Exception as exc:
        raise ASRError(f"Dữ liệu âm thanh WAV không hợp lệ: {exc}", status_code=400) from exc

    if sampwidth != 2:
        raise ASRError("Chỉ hỗ trợ âm thanh PCM 16-bit WAV.", status_code=400)

    audio = np.frombuffer(frames, dtype="<i2").astype(np.float32) / 32768.0
    if channels > 1:
        audio = audio.reshape(-1, channels).mean(axis=1)
    return audio


class WhisperEngine:
    def __init__(self, settings: Settings) -> None:
        self._settings = settings
        self._lock = threading.Lock()
        self._model: Any = None
        self._loading = False
        self._installing = False
        self._error: str | None = None
        self._active_device = ""
        self._last_used_ts: float = 0.0

    def unload_if_idle(self, idle_seconds: int) -> bool:
        if idle_seconds <= 0 or self._model is None or self._loading:
            return False
        if time.monotonic() - self._last_used_ts < idle_seconds:
            return False
        with self._lock:
            if self._model is None or time.monotonic() - self._last_used_ts < idle_seconds:
                return False
            self._model = None
            gc.collect()
            try:
                import torch

                if torch.cuda.is_available():
                    torch.cuda.empty_cache()
            except Exception:
                pass
            print(f"[Whisper] Đã tự xả VRAM do không dùng quá {idle_seconds}s.")
            return True

    def is_installed(self) -> bool:
        return importlib.util.find_spec("faster_whisper") is not None

    def install_package(self) -> dict[str, Any]:
        """Tự động cài gói faster-whisper (MIT) vào chính môi trường Python hiện tại mà không cần khởi động lại."""
        if self.is_installed():
            return {"ok": True, "installed": True, "already_installed": True}

        with self._lock:
            if self.is_installed():
                return {"ok": True, "installed": True, "already_installed": True}
            self._installing = True
            self._error = None
            try:
                kwargs: dict[str, Any] = {
                    "stdout": subprocess.PIPE,
                    "stderr": subprocess.PIPE,
                    "text": True,
                    "timeout": 240,
                }
                if os.name == "nt":
                    kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)

                print("[Whisper] Đang tự động cài faster-whisper...")
                proc = subprocess.run(
                    [sys.executable, "-m", "pip", "install", "--quiet", "faster-whisper"],
                    **kwargs,
                )
                importlib.invalidate_caches()
                if proc.returncode != 0 or not self.is_installed():
                    err_tail = (proc.stderr or proc.stdout or "").strip()[-240:]
                    self._error = f"Không tự cài được faster-whisper: {err_tail or 'lỗi pip'}"
                    raise ASRError(self._error, status_code=500)

                print("[Whisper] Đã cài xong faster-whisper (sẵn sàng dùng ngay không cần khởi động lại).")
                return {"ok": True, "installed": True, "already_installed": False}
            except ASRError:
                raise
            except Exception as exc:
                self._error = f"Không tự cài được faster-whisper: {exc}"
                raise ASRError(self._error, status_code=500) from exc
            finally:
                self._installing = False

    def status(self) -> dict[str, Any]:
        installed = self.is_installed()
        ready = self._model is not None
        if self._installing:
            note = "Đang tự cài gói faster-whisper..."
        elif not installed:
            note = "Chưa cài faster-whisper (sẽ tự cài khi bấm Nghe tiếng)."
        elif self._error:
            note = self._error
        elif self._loading:
            note = f"Đang nạp Whisper ({self._settings.whisper_model})..."
        elif ready:
            note = f"Sẵn sàng ({self._settings.whisper_model} / {self._active_device})"
        else:
            note = f"Đã cài ({self._settings.whisper_model}), sẽ tự nạp khi bật chế độ nghe giọng."

        return {
            "installed": installed,
            "installing": self._installing,
            "loading": self._loading,
            "ready": ready,
            "model": self._settings.whisper_model,
            "device": self._active_device,
            "error": self._error,
            "note": note,
        }

    def ensure_loaded(self) -> None:
        if self._model is not None:
            return
        with self._lock:
            if self._model is not None:
                return
            if not self.is_installed():
                self._error = "Chưa cài gói faster-whisper. Chạy `pip install faster-whisper` trong môi trường Python của máy chủ."
                raise ASRError(self._error, status_code=503)

            self._loading = True
            self._error = None
            try:
                from faster_whisper import WhisperModel

                pref_dev = self._settings.whisper_device
                candidates: list[tuple[str, str]]
                if pref_dev == "cpu":
                    candidates = [("cpu", "int8")]
                elif pref_dev == "cuda":
                    candidates = [("cuda", "int8_float16"), ("cuda", "float16"), ("cpu", "int8")]
                else:
                    candidates = [("cuda", "int8_float16"), ("cpu", "int8")]

                last_exc: Exception | None = None
                for dev, ctype in candidates:
                    try:
                        model = WhisperModel(
                            self._settings.whisper_model,
                            device=dev,
                            compute_type=ctype,
                        )
                        self._model = model
                        self._active_device = f"{dev}:{ctype}"
                        self._last_used_ts = time.monotonic()
                        print(f"[Whisper] Đã nạp model {self._settings.whisper_model} trên {self._active_device}.")
                        return
                    except Exception as exc:
                        last_exc = exc
                        continue

                raise RuntimeError(str(last_exc or "Không thể khởi tạo WhisperModel"))
            except Exception as exc:
                self._error = f"Không nạp được faster-whisper: {exc}"
                print(f"[Whisper] LỖI: {self._error}")
                raise ASRError(self._error, status_code=503) from exc
            finally:
                self._loading = False

    def _run_transcribe(self, audio: np.ndarray, lang_arg: str | None) -> dict[str, Any]:
        seg_iter, info = self._model.transcribe(
            audio,
            language=lang_arg,
            beam_size=1,
            vad_filter=False,
            condition_on_previous_text=False,
        )
        segments = []
        texts = []
        for seg in seg_iter:
            t = str(seg.text or "").strip()
            if t:
                texts.append(t)
                segments.append(
                    {
                        "start": round(float(seg.start), 2),
                        "end": round(float(seg.end), 2),
                        "text": t,
                    }
                )
        detected_lang = getattr(info, "language", "") or (lang_arg or "")
        joined = " ".join(texts).strip()
        if joined:
            print(f"[Whisper] ({detected_lang}): {joined[:90]}")
        return {
            "language": detected_lang,
            "text": joined,
            "segments": segments,
        }

    def transcribe_wav(self, wav_bytes: bytes, language: str | None = None) -> dict[str, Any]:
        audio = _decode_wav_mono_16k(wav_bytes)
        if audio.size < 1600:  # < 0.1 giây
            return {"language": language or "", "text": "", "segments": []}

        # Bỏ qua đoạn im lặng hoàn toàn
        rms = float(np.sqrt(np.mean(audio * audio)))
        if rms < 0.001:
            return {"language": language or "", "text": "", "segments": []}

        self.ensure_loaded()
        lang_arg = None if not language or language == "auto" else language.strip()

        with self._lock:
            self._last_used_ts = time.monotonic()
            try:
                return self._run_transcribe(audio, lang_arg)
            except Exception as exc:
                # Trên Windows cài PyTorch cu128, ctranslate2 CUDA có thể thiếu cublas64_12.dll -> tự chuyển sang CPU int8
                if self._active_device.startswith("cuda"):
                    try:
                        from faster_whisper import WhisperModel

                        print(f"[Whisper] CUDA lỗi ({exc}) -> tự chuyển sang CPU int8...")
                        self._model = WhisperModel(
                            self._settings.whisper_model,
                            device="cpu",
                            compute_type="int8",
                        )
                        self._active_device = "cpu:int8"
                        return self._run_transcribe(audio, lang_arg)
                    except Exception as cpu_exc:
                        raise ASRError(f"Whisper lỗi khi nhận dạng: {cpu_exc}", status_code=500) from cpu_exc
                raise ASRError(f"Whisper lỗi khi nhận dạng: {exc}", status_code=500) from exc
