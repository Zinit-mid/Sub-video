"""Cấu hình tối giản cho máy chủ cục bộ SubVideo (chỉ bind 127.0.0.1)."""

from __future__ import annotations

import os
import secrets
from dataclasses import dataclass
from pathlib import Path

SERVER_DIR = Path(__file__).resolve().parent


def _resolve_data_dir() -> Path:
    preferred = SERVER_DIR / "data"
    try:
        preferred.mkdir(parents=True, exist_ok=True)
        probe = preferred / ".write_test"
        probe.write_text("ok", encoding="utf-8")
        probe.unlink(missing_ok=True)
        return preferred
    except OSError:
        local_app = os.environ.get("LOCALAPPDATA")
        fallback = Path(local_app) / "SubVideo" if local_app else Path.home() / ".subvideo"
        fallback.mkdir(parents=True, exist_ok=True)
        return fallback


DATA_DIR = _resolve_data_dir()
CACHE_DIR = DATA_DIR / "cache"
TOKEN_FILE = DATA_DIR / "token.txt"
PAIRED_EXT_FILE = DATA_DIR / "paired_ext.txt"
VOICES_CACHE_FILE = DATA_DIR / "voices_cache.json"
ENV_FILE = SERVER_DIR / ".env"

# Luôn khóa cứng địa chỉ loopback, không bao giờ lắng nghe ngoài máy
LOCAL_HOST = "127.0.0.1"


def _load_dotenv(path: Path) -> None:
    """Đọc tệp .env đơn giản không cần thư viện ngoài."""
    if not path.exists():
        return
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, val = line.split("=", 1)
        key = key.strip()
        val = val.strip()
        if len(val) >= 2 and val[0] == val[-1] and val[0] in ("'", '"'):
            val = val[1:-1]
        if key and key not in os.environ:
            os.environ[key] = val


def _load_or_create_token() -> str:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    if TOKEN_FILE.exists():
        token = TOKEN_FILE.read_text(encoding="utf-8").strip()
        if len(token) >= 16:
            return token
    token = secrets.token_urlsafe(24)
    TOKEN_FILE.write_text(token + "\n", encoding="utf-8")
    return token


def load_paired_extension_id() -> str:
    if PAIRED_EXT_FILE.exists():
        try:
            val = PAIRED_EXT_FILE.read_text(encoding="utf-8").strip()
            if len(val) == 32 and all("a" <= ch <= "p" for ch in val):
                return val
        except OSError:
            pass
    return ""


def save_paired_extension_id(ext_id: str) -> None:
    clean = str(ext_id or "").strip()
    if len(clean) == 32 and all("a" <= ch <= "p" for ch in clean):
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        PAIRED_EXT_FILE.write_text(clean + "\n", encoding="utf-8")


@dataclass(frozen=True)
class Settings:
    host: str
    port: int
    auth_token: str
    allowed_extension_id: str
    translate_base_url: str
    translate_api_key: str
    translate_model: str
    vieneu_mode: str
    vieneu_backend: str
    vieneu_precision: str
    vieneu_voice: str
    vieneu_preload: bool
    idle_unload_seconds: int
    whisper_model: str
    whisper_device: str
    cache_dir: Path


def load_settings() -> Settings:
    _load_dotenv(ENV_FILE)
    CACHE_DIR.mkdir(parents=True, exist_ok=True)

    port_raw = os.environ.get("SUBVIDEO_PORT", "18765").strip()
    try:
        port = int(port_raw)
    except ValueError:
        port = 18765

    idle_raw = os.environ.get("IDLE_UNLOAD_SECONDS", "600").strip()
    try:
        idle_unload_seconds = max(0, int(idle_raw))
    except ValueError:
        idle_unload_seconds = 600

    api_key = os.environ.get("TRANSLATE_API_KEY", "").strip()
    base_url = os.environ.get(
        "TRANSLATE_BASE_URL",
        "https://generativelanguage.googleapis.com/v1beta/openai",
    ).strip()
    model = os.environ.get("TRANSLATE_MODEL", "gemini-3.1-flash-lite").strip()

    if api_key.startswith("sk-ant-"):
        if not base_url or "generativelanguage.googleapis.com" in base_url:
            base_url = "https://api.anthropic.com/v1"
        if not model or model.startswith("gemini-"):
            model = "claude-haiku-4-5-20251001"

    return Settings(
        host=LOCAL_HOST,
        port=port,
        auth_token=_load_or_create_token(),
        allowed_extension_id=os.environ.get("ALLOWED_EXTENSION_ID", "").strip(),
        translate_base_url=base_url,
        translate_api_key=api_key,
        translate_model=model,
        vieneu_mode=os.environ.get("VIENEU_MODE", "v3turbo").strip() or "v3turbo",
        vieneu_backend=os.environ.get("VIENEU_BACKEND", "auto").strip() or "auto",
        vieneu_precision=os.environ.get("VIENEU_PRECISION", "fp32").strip() or "fp32",
        vieneu_voice=os.environ.get("VIENEU_VOICE", "Hải Đăng").strip(),
        vieneu_preload=os.environ.get("VIENEU_PRELOAD", "0").strip() in ("1", "true", "True"),
        idle_unload_seconds=idle_unload_seconds,
        whisper_model=os.environ.get("WHISPER_MODEL", "small").strip() or "small",
        whisper_device=os.environ.get("WHISPER_DEVICE", "auto").strip() or "auto",
        cache_dir=CACHE_DIR,
    )
