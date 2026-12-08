"""Điểm vào máy chủ cục bộ SubVideo (Mốc 1: kiểm tra sức khỏe, dịch phụ đề, cache theo video)."""

from __future__ import annotations

import importlib.util
import sys
from contextlib import asynccontextmanager
from typing import Any

import uvicorn
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from .cache_store import CacheStore, glossary_fingerprint
from .config import Settings, load_settings
from .security import ExtensionOnlyMiddleware
from .translator import TranslationError, TranslatorClient


class TranslateItem(BaseModel):
    id: int
    key: str = Field(min_length=1, max_length=120)
    start_ms: int = Field(ge=0)
    end_ms: int = Field(ge=0)
    text: str = Field(min_length=1, max_length=1000)


class TranslateRequest(BaseModel):
    video_id: str = Field(min_length=6, max_length=32)
    video_title: str = Field(default="", max_length=300)
    source_lang: str = Field(default="en", max_length=32)
    glossary: list[str] = Field(default_factory=list)
    context: list[str] = Field(default_factory=list)
    items: list[TranslateItem] = Field(min_length=1, max_length=20)


class NativeSegment(BaseModel):
    id: int
    key: str = Field(min_length=1, max_length=120)
    start_ms: int = Field(ge=0)
    end_ms: int = Field(ge=0)
    vi: str = Field(min_length=1, max_length=1000)


class SaveNativeRequest(BaseModel):
    source_lang: str = Field(default="vi", max_length=32)
    items: list[NativeSegment] = Field(min_length=1, max_length=5000)


def create_app(settings: Settings | None = None) -> FastAPI:
    cfg = settings or load_settings()
    cache = CacheStore(cfg.cache_dir)
    translator = TranslatorClient(cfg)

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        yield
        await translator.close()

    app = FastAPI(title="SubVideo Local Server", docs_url=None, redoc_url=None, lifespan=lifespan)
    app.add_middleware(ExtensionOnlyMiddleware, settings=cfg)

    @app.get("/health")
    async def health() -> dict[str, Any]:
        vieneu_installed = importlib.util.find_spec("vieneu") is not None
        api_ready = translator.is_configured()
        return {
            "ok": True,
            "server": "running",
            "host": cfg.host,
            "port": cfg.port,
            "extension_id_locked": bool(cfg.allowed_extension_id),
            "translation_api": {
                "ready": api_ready,
                "model": cfg.translate_model,
                "base_url": cfg.translate_base_url,
                "error": None if api_ready else "Chưa cấu hình TRANSLATE_API_KEY trong server/.env",
            },
            "vieneu": {
                "installed": vieneu_installed,
                "ready": False,
                "note": (
                    "Đã cài đặt (sẽ kích hoạt ở Mốc 2 - Lồng tiếng)"
                    if vieneu_installed
                    else "Chưa cài gói vieneu trong môi trường Python này"
                ),
            },
        }

    @app.get("/cache/{video_id}")
    async def get_video_cache(video_id: str, glossary_hash: str = "") -> JSONResponse:
        try:
            data = cache.load_video(video_id)
        except ValueError as exc:
            return JSONResponse(status_code=400, content={"error": str(exc)})

        segments = data.get("segments", {})
        # Nếu glossary đổi, vẫn chỉ trả về bản ghi khớp glossary_hash (hoặc native VI)
        filtered: dict[str, dict[str, Any]] = {}
        for key, seg in segments.items():
            if data.get("is_native_vi") or not glossary_hash or seg.get("glossary_hash") == glossary_hash:
                filtered[key] = seg

        return JSONResponse(
            content={
                "video_id": video_id,
                "is_native_vi": bool(data.get("is_native_vi")),
                "count": len(filtered),
                "segments": filtered,
            }
        )

    @app.post("/cache/{video_id}/native")
    async def save_native_vi(video_id: str, payload: SaveNativeRequest) -> JSONResponse:
        try:
            to_store = {
                item.key: {
                    "id": item.id,
                    "start_ms": item.start_ms,
                    "end_ms": item.end_ms,
                    "source": item.vi,
                    "vi": item.vi,
                    "glossary_hash": "native",
                }
                for item in payload.items
            }
            cache.save_segments(
                video_id,
                source_lang=payload.source_lang,
                is_native_vi=True,
                model="native-vi",
                glossary_hash="native",
                new_segments=to_store,
            )
            return JSONResponse(content={"ok": True, "saved": len(to_store)})
        except ValueError as exc:
            return JSONResponse(status_code=400, content={"error": str(exc)})

    @app.post("/translate")
    async def translate(payload: TranslateRequest) -> JSONResponse:
        g_hash = glossary_fingerprint(payload.glossary)
        try:
            cached_video = cache.load_video(payload.video_id)
        except ValueError as exc:
            return JSONResponse(status_code=400, content={"error": str(exc)})

        cached_segments: dict[str, Any] = cached_video.get("segments", {})

        missing: list[TranslateItem] = []
        results: dict[str, dict[str, Any]] = {}

        for item in payload.items:
            hit = cached_segments.get(item.key)
            if hit and hit.get("glossary_hash") == g_hash and hit.get("vi"):
                results[item.key] = {
                    "id": item.id,
                    "key": item.key,
                    "vi": hit["vi"],
                    "cached": True,
                }
            else:
                missing.append(item)

        usage: dict[str, Any] = {}
        if missing:
            try:
                translated_by_id, usage = await translator.translate_batch(
                    video_title=payload.video_title,
                    source_lang=payload.source_lang,
                    glossary=payload.glossary,
                    previous_context=payload.context,
                    items=[m.model_dump() for m in missing],
                )
            except TranslationError as exc:
                return JSONResponse(status_code=exc.status_code, content={"error": str(exc)})

            to_save: dict[str, dict[str, Any]] = {}
            for item in missing:
                vi_text = translated_by_id.get(item.id, "").strip()
                if not vi_text:
                    # Nếu model trả thiếu 1 mục, không lưu cache mục rỗng
                    results[item.key] = {
                        "id": item.id,
                        "key": item.key,
                        "vi": item.text,
                        "cached": False,
                    }
                    continue
                results[item.key] = {
                    "id": item.id,
                    "key": item.key,
                    "vi": vi_text,
                    "cached": False,
                }
                to_save[item.key] = {
                    "id": item.id,
                    "start_ms": item.start_ms,
                    "end_ms": item.end_ms,
                    "source": item.text,
                    "vi": vi_text,
                    "glossary_hash": g_hash,
                }

            if to_save:
                cache.save_segments(
                    payload.video_id,
                    source_lang=payload.source_lang,
                    is_native_vi=False,
                    model=cfg.translate_model,
                    glossary_hash=g_hash,
                    new_segments=to_save,
                )

        ordered = [results[item.key] for item in payload.items]
        return JSONResponse(content={"items": ordered, "glossary_hash": g_hash, "usage": usage})

    return app


def _ensure_env_interactive() -> None:
    """Tự tạo server/.env nếu chưa có và hỏi dán API key 1 lần ngay trên terminal."""
    from .config import ENV_FILE, SERVER_DIR

    if not ENV_FILE.exists():
        example = SERVER_DIR / ".env.example"
        if example.exists():
            ENV_FILE.write_text(example.read_text(encoding="utf-8"), encoding="utf-8")

    if not ENV_FILE.exists():
        return

    text = ENV_FILE.read_text(encoding="utf-8")
    has_key = False
    for line in text.splitlines():
        s = line.strip()
        if s.startswith("TRANSLATE_API_KEY=") and len(s.split("=", 1)[1].strip()) > 0:
            has_key = True
            break

    if not has_key and sys.stdin and sys.stdin.isatty():
        print("Chưa có TRANSLATE_API_KEY trong server/.env (mặc định dùng Google Gemini).")
        try:
            key = input("Dán API key dịch vào đây rồi nhấn Enter (hoặc nhấn Enter để bỏ qua): ").strip()
        except EOFError:
            key = ""
        if key:
            lines = text.splitlines()
            replaced = False
            for idx, line in enumerate(lines):
                if line.strip().startswith("TRANSLATE_API_KEY="):
                    lines[idx] = f"TRANSLATE_API_KEY={key}"
                    replaced = True
                    break
            if not replaced:
                lines.append(f"TRANSLATE_API_KEY={key}")
            ENV_FILE.write_text("\n".join(lines) + "\n", encoding="utf-8")
            print("Đã lưu API key vào server/.env.\n")


def main() -> None:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")

    _ensure_env_interactive()
    cfg = load_settings()
    print("============================================================")
    print("  SubVideo Local Server (chỉ mở trên 127.0.0.1)")
    print("============================================================")
    print(f"- Địa chỉ      : http://{cfg.host}:{cfg.port}")
    print(f"- Token bảo mật: {cfg.auth_token}")
    print(
        f"- Khóa Ext ID  : {cfg.allowed_extension_id or 'Chưa khóa (nên điền ALLOWED_EXTENSION_ID trong server/.env)'}"
    )
    print(
        f"- API Dịch     : {cfg.translate_model} @ {cfg.translate_base_url}"
        if cfg.translate_api_key
        else "- API Dịch     : CHƯA CẤU HÌNH TRANSLATE_API_KEY (tạo file server/.env từ server/.env.example)"
    )
    print("============================================================\n")

    app = create_app(cfg)
    uvicorn.run(app, host=cfg.host, port=cfg.port, log_level="info")


if __name__ == "__main__":
    main()
