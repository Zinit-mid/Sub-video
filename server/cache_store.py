"""Lưu và đọc cache bản dịch và âm thanh WAV theo từng videoId trên ổ cứng."""

from __future__ import annotations

import hashlib
import json
import os
import re
import time
import wave
from io import BytesIO
from pathlib import Path
from typing import Any

_SAFE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{4,64}$")
_SAFE_KEY_RE = re.compile(r"[^A-Za-z0-9_-]+")


def glossary_fingerprint(glossary: list[str]) -> str:
    normalized = sorted({term.strip().lower() for term in glossary if term.strip()})
    raw = "|".join(normalized).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()[:12]


def wav_duration_ms(wav_bytes: bytes) -> int:
    try:
        with wave.open(BytesIO(wav_bytes), "rb") as wf:
            frames = wf.getnframes()
            rate = wf.getframerate() or 48000
            return int(round((frames / float(rate)) * 1000.0))
    except Exception:
        return 0


DEFAULT_MAX_CACHE_BYTES = 500 * 1024 * 1024  # 500 MB


class CacheStore:
    def __init__(self, cache_root: Path, max_cache_bytes: int = DEFAULT_MAX_CACHE_BYTES) -> None:
        self._root = cache_root
        self._max_cache_bytes = max(10 * 1024 * 1024, int(max_cache_bytes))
        self._writes_since_prune = 0
        self._root.mkdir(parents=True, exist_ok=True)
        self.prune_audio_cache()

    def _video_dir(self, video_id: str) -> Path:
        if not _SAFE_ID_RE.match(video_id):
            raise ValueError("video_id không hợp lệ.")
        return self._root / video_id

    def _translations_path(self, video_id: str) -> Path:
        return self._video_dir(video_id) / "translations.json"

    def _audio_path(self, video_id: str, seg_key: str, voice: str, text: str) -> Path:
        safe_key = _SAFE_KEY_RE.sub("_", seg_key)[:48] or "seg"
        sig = hashlib.sha256(f"{voice}|{text}".encode("utf-8")).hexdigest()[:12]
        return self._video_dir(video_id) / "audio" / f"{safe_key}_{sig}.wav"

    def load_video(self, video_id: str) -> dict[str, Any]:
        path = self._translations_path(video_id)
        if not path.exists():
            return {
                "video_id": video_id,
                "updated_at": 0,
                "is_native_vi": False,
                "segments": {},
            }
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(data, dict) and isinstance(data.get("segments"), dict):
                return data
        except Exception:
            pass
        return {
            "video_id": video_id,
            "updated_at": 0,
            "is_native_vi": False,
            "segments": {},
        }

    def save_segments(
        self,
        video_id: str,
        *,
        source_lang: str,
        is_native_vi: bool,
        model: str,
        glossary_hash: str,
        new_segments: dict[str, dict[str, Any]],
    ) -> None:
        vdir = self._video_dir(video_id)
        vdir.mkdir(parents=True, exist_ok=True)

        existing = self.load_video(video_id)
        existing["video_id"] = video_id
        existing["source_lang"] = source_lang
        existing["is_native_vi"] = is_native_vi
        existing["model"] = model
        existing["glossary_hash"] = glossary_hash
        existing["updated_at"] = int(time.time())
        existing.setdefault("segments", {}).update(new_segments)

        target = self._translations_path(video_id)
        tmp = target.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(existing, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, target)

    def load_audio(self, video_id: str, seg_key: str, voice: str, text: str) -> tuple[bytes, int] | None:
        path = self._audio_path(video_id, seg_key, voice, text)
        if not path.exists():
            return None
        try:
            raw = path.read_bytes()
            if len(raw) < 44:
                return None
            try:
                os.utime(path, None)
            except OSError:
                pass
            return raw, wav_duration_ms(raw)
        except Exception:
            return None

    def save_audio(self, video_id: str, seg_key: str, voice: str, text: str, wav_bytes: bytes) -> None:
        path = self._audio_path(video_id, seg_key, voice, text)
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".wav.tmp")
        tmp.write_bytes(wav_bytes)
        os.replace(tmp, path)
        self._writes_since_prune += 1
        if self._writes_since_prune >= 20:
            self._writes_since_prune = 0
            self.prune_audio_cache()

    def prune_audio_cache(self) -> int:
        """Xóa các tệp .wav cũ nhất khi tổng dung lượng vượt ngưỡng max_cache_bytes."""
        files: list[tuple[float, int, Path]] = []
        total_bytes = 0
        try:
            for wav_path in self._root.rglob("*.wav"):
                if not wav_path.is_file():
                    continue
                try:
                    st = wav_path.stat()
                    total_bytes += st.st_size
                    files.append((st.st_mtime, st.st_size, wav_path))
                except OSError:
                    continue
        except OSError:
            return 0

        if total_bytes <= self._max_cache_bytes:
            return 0

        # Xóa tệp lâu không dùng nhất trước, chừa lại ~85% ngưỡng để tránh dọn liên tục
        target_bytes = int(self._max_cache_bytes * 0.85)
        files.sort(key=lambda item: item[0])
        removed = 0
        for _mtime, size, wav_path in files:
            if total_bytes <= target_bytes:
                break
            try:
                wav_path.unlink(missing_ok=True)
                total_bytes -= size
                removed += 1
            except OSError:
                continue
        return removed
