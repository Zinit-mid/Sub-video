"""Cấu hình tối giản cho máy chủ cục bộ SubVideo (chỉ bind 127.0.0.1)."""

from __future__ import annotations

import os
import secrets
from dataclasses import dataclass
from pathlib import Path

SERVER_DIR = Path(__file__).resolve().parent
DATA_DIR = SERVER_DIR / "data"
CACHE_DIR = DATA_DIR / "cache"
TOKEN_FILE = DATA_DIR / "token.txt"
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


@dataclass(frozen=True)
class Settings:
    host: str
    port: int
    auth_token: str
    allowed_extension_id: str
    translate_base_url: str
    translate_api_key: str
    translate_model: str
    cache_dir: Path


def load_settings() -> Settings:
    _load_dotenv(ENV_FILE)
    CACHE_DIR.mkdir(parents=True, exist_ok=True)

    port_raw = os.environ.get("SUBVIDEO_PORT", "18765").strip()
    try:
        port = int(port_raw)
    except ValueError:
        port = 18765

    api_key = os.environ.get("TRANSLATE_API_KEY", "").strip()
    base_url = os.environ.get(
        "TRANSLATE_BASE_URL",
        "https://generativelanguage.googleapis.com/v1beta/openai",
    ).strip()
    model = os.environ.get("TRANSLATE_MODEL", "gemini-2.5-flash-lite").strip()

    # Nếu người dùng dán key Claude (sk-ant-) mà chưa đổi cấu hình mặc định của Gemini, tự chuyển sang Anthropic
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
        cache_dir=CACHE_DIR,
    )
