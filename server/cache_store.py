"""Lưu và đọc cache bản dịch theo từng videoId trên ổ cứng."""

from __future__ import annotations

import hashlib
import json
import os
import re
import time
from pathlib import Path
from typing import Any

_SAFE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{6,32}$")


def glossary_fingerprint(glossary: list[str]) -> str:
    normalized = sorted({term.strip().lower() for term in glossary if term.strip()})
    raw = "|".join(normalized).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()[:12]


class CacheStore:
    def __init__(self, cache_root: Path) -> None:
        self._root = cache_root
        self._root.mkdir(parents=True, exist_ok=True)

    def _video_dir(self, video_id: str) -> Path:
        if not _SAFE_ID_RE.match(video_id):
            raise ValueError("video_id không hợp lệ.")
        return self._root / video_id

    def _translations_path(self, video_id: str) -> Path:
        return self._video_dir(video_id) / "translations.json"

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
