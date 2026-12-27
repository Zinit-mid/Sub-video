"""Máy chủ cục bộ SubVideo (chỉ bind 127.0.0.1):
- Mốc 2: Lồng tiếng tiếng Việt bằng VieNeu-TTS v3 Turbo + cache WAV theo videoId.
- Mốc 3: Nhận dạng giọng nói tùy chọn bằng faster-whisper cho video không có phụ đề.
"""

from __future__ import annotations

import asyncio
import sys
from contextlib import asynccontextmanager
from typing import Any
from urllib.parse import quote

import uvicorn
from fastapi import FastAPI, Query, Request
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field

from .asr_engine import ASRError, WhisperEngine
from .cache_store import CacheStore
from .config import (
    ENV_FILE,
    SERVER_DIR,
    Settings,
    load_paired_extension_id,
    load_settings,
    save_paired_extension_id,
)
from .security import ExtensionOnlyMiddleware
from .tts_engine import TTSError, VieneuEngine


class TTSRequest(BaseModel):
    video_id: str = Field(min_length=4, max_length=64)
    key: str = Field(min_length=1, max_length=120)
    text: str = Field(min_length=1, max_length=1200)
    voice: str | None = Field(default=None, max_length=80)


class TTSPreviewRequest(BaseModel):
    voice: str | None = Field(default=None, max_length=80)
    text: str | None = Field(default=None, max_length=240)


def create_app(settings: Settings | None = None) -> FastAPI:
    cfg = settings or load_settings()
    cache = CacheStore(cfg.cache_dir)
    tts_engine = VieneuEngine(cfg)
    asr_engine = WhisperEngine(cfg)

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        if cfg.vieneu_preload and tts_engine.is_installed():
            tts_engine.start_background_load()

        async def _idle_watcher():
            while True:
                await asyncio.sleep(60)
                if cfg.idle_unload_seconds > 0:
                    await asyncio.to_thread(tts_engine.unload_if_idle, cfg.idle_unload_seconds)
                    await asyncio.to_thread(asr_engine.unload_if_idle, cfg.idle_unload_seconds)

        watcher_task = asyncio.create_task(_idle_watcher())
        try:
            yield
        finally:
            watcher_task.cancel()
            try:
                await watcher_task
            except asyncio.CancelledError:
                pass

    app = FastAPI(title="SubVideo Local Server", docs_url=None, redoc_url=None, lifespan=lifespan)
    app.add_middleware(ExtensionOnlyMiddleware, settings=cfg)

    @app.post("/pair")
    async def pair_extension(request: Request) -> JSONResponse:
        ext_id = getattr(request.state, "extension_id", "") or ""
        if not ext_id:
            return JSONResponse(status_code=403, content={"error": "Thiếu danh tính Chrome Extension."})

        locked_id = cfg.allowed_extension_id or load_paired_extension_id()
        if locked_id and locked_id != ext_id:
            return JSONResponse(
                status_code=403,
                content={
                    "error": "Máy chủ đã ghép nối với một Extension ID khác. Nếu bạn vừa cài lại tiện ích, xóa tệp paired_ext.txt hoặc dán Token thủ công."
                },
            )
        if not locked_id:
            try:
                save_paired_extension_id(ext_id)
            except OSError:
                pass

        return JSONResponse(
            content={
                "ok": True,
                "token": cfg.auth_token,
                "port": cfg.port,
                "extension_id": ext_id,
            }
        )

    @app.get("/health")
    async def health() -> dict[str, Any]:
        return {
            "ok": True,
            "server": "running",
            "host": cfg.host,
            "port": cfg.port,
            "extension_id_locked": bool(cfg.allowed_extension_id or load_paired_extension_id()),
            "vieneu": tts_engine.status(),
            "whisper": asr_engine.status(),
        }

    @app.post("/tts/preview")
    async def preview_tts(payload: TTSPreviewRequest) -> Response:
        sample_text = (payload.text or "").strip() or "Xin chào, đây là giọng lồng tiếng Việt của SubVideo."
        req_voice = (payload.voice or "").strip() or None
        voice_hint = tts_engine.resolve_voice(req_voice)
        preview_key = f"preview_{voice_hint or 'default'}"

        try:
            cached = cache.load_audio("preview", preview_key, voice_hint, sample_text)
        except ValueError:
            cached = None

        if cached is not None and tts_engine.status().get("voices"):
            wav_bytes, dur_ms = cached
            return Response(
                content=wav_bytes,
                media_type="audio/wav",
                headers={
                    "X-SubVideo-Duration-Ms": str(dur_ms),
                    "X-SubVideo-Cached": "1",
                    "X-SubVideo-Voice": quote(voice_hint, safe=""),
                },
            )

        try:
            wav_bytes, dur_ms, used_voice = await asyncio.to_thread(
                tts_engine.synthesize_wav, sample_text, req_voice
            )
        except TTSError as exc:
            return JSONResponse(status_code=exc.status_code, content={"error": str(exc)})

        try:
            cache.save_audio("preview", f"preview_{used_voice or 'default'}", used_voice, sample_text, wav_bytes)
        except Exception:
            pass

        return Response(
            content=wav_bytes,
            media_type="audio/wav",
            headers={
                "X-SubVideo-Duration-Ms": str(dur_ms),
                "X-SubVideo-Cached": "0",
                "X-SubVideo-Voice": quote(used_voice, safe=""),
            },
        )

    @app.post("/tts")
    async def synthesize_tts(payload: TTSRequest) -> Response:
        voice_hint = tts_engine.resolve_voice(payload.voice)
        try:
            cached = cache.load_audio(payload.video_id, payload.key, voice_hint, payload.text)
        except ValueError as exc:
            return JSONResponse(status_code=400, content={"error": str(exc)})

        if cached is not None:
            wav_bytes, dur_ms = cached
            return Response(
                content=wav_bytes,
                media_type="audio/wav",
                headers={
                    "X-SubVideo-Duration-Ms": str(dur_ms),
                    "X-SubVideo-Cached": "1",
                    "X-SubVideo-Voice": quote(voice_hint, safe=""),
                },
            )

        try:
            wav_bytes, dur_ms, used_voice = await asyncio.to_thread(
                tts_engine.synthesize_wav, payload.text, payload.voice
            )
        except TTSError as exc:
            return JSONResponse(status_code=exc.status_code, content={"error": str(exc)})

        try:
            cache.save_audio(payload.video_id, payload.key, used_voice, payload.text, wav_bytes)
        except Exception:
            pass

        return Response(
            content=wav_bytes,
            media_type="audio/wav",
            headers={
                "X-SubVideo-Duration-Ms": str(dur_ms),
                "X-SubVideo-Cached": "0",
                "X-SubVideo-Voice": quote(used_voice, safe=""),
            },
        )

    @app.post("/asr/install")
    async def install_asr() -> JSONResponse:
        try:
            result = await asyncio.to_thread(asr_engine.install_package)
            return JSONResponse(content=result)
        except ASRError as exc:
            return JSONResponse(status_code=exc.status_code, content={"error": str(exc)})

    @app.post("/asr")
    async def transcribe_asr(
        request: Request,
        language: str = Query(default="auto", max_length=16),
    ) -> JSONResponse:
        wav_bytes = await request.body()
        if not wav_bytes or len(wav_bytes) < 44:
            return JSONResponse(status_code=400, content={"error": "Thiếu dữ liệu âm thanh WAV."})
        if len(wav_bytes) > 10 * 1024 * 1024:
            return JSONResponse(status_code=413, content={"error": "Đoạn âm thanh vượt quá 10 MB."})

        try:
            result = await asyncio.to_thread(asr_engine.transcribe_wav, wav_bytes, language)
            return JSONResponse(content=result)
        except ASRError as exc:
            return JSONResponse(status_code=exc.status_code, content={"error": str(exc)})

    return app


def _ensure_env_file() -> None:
    if not ENV_FILE.exists():
        example = SERVER_DIR / ".env.example"
        if example.exists():
            try:
                ENV_FILE.write_text(example.read_text(encoding="utf-8"), encoding="utf-8")
            except OSError:
                pass


def main() -> None:
    from .config import DATA_DIR
    import os

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    log_path = DATA_DIR / "server.log"
    pid_path = DATA_DIR / "server.pid"
    headless = sys.stdout is None or sys.stderr is None

    if headless:
        try:
            if log_path.exists() and log_path.stat().st_size > 5 * 1024 * 1024:
                backup = log_path.with_suffix(".log.1")
                os.replace(log_path, backup)
        except OSError:
            pass
        log_file = open(log_path, "a", encoding="utf-8", buffering=1)
        sys.stdout = log_file
        sys.stderr = log_file
    else:
        if hasattr(sys.stdout, "reconfigure"):
            sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        if hasattr(sys.stderr, "reconfigure"):
            sys.stderr.reconfigure(encoding="utf-8", errors="replace")

    try:
        pid_path.write_text(str(os.getpid()), encoding="utf-8")
    except Exception:
        pass

    _ensure_env_file()
    cfg = load_settings()

    token_display = (
        f"{cfg.auth_token[:4]}••••{cfg.auth_token[-4:]}"
        if headless and len(cfg.auth_token) >= 8
        else cfg.auth_token
    )
    print("============================================================")
    print("  SubVideo Local Server — VieNeu-TTS & Whisper (127.0.0.1)")
    print("============================================================")
    print(f"- Địa chỉ      : http://{cfg.host}:{cfg.port}")
    print(f"- Token bảo mật: {token_display}")
    print(
        f"- Khóa Ext ID  : {cfg.allowed_extension_id or load_paired_extension_id() or 'Chưa khóa (có thể điền ALLOWED_EXTENSION_ID trong server/.env)'}"
    )
    print(f"- VieNeu-TTS   : mode={cfg.vieneu_mode}, giọng mặc định={cfg.vieneu_voice}")
    print(f"- Whisper      : model={cfg.whisper_model} (tùy chọn, nạp khi dùng)")
    print("============================================================\n")

    app = create_app(cfg)
    uvicorn.run(
        app,
        host=cfg.host,
        port=cfg.port,
        log_level="info",
        use_colors=not headless,
    )


if __name__ == "__main__":
    main()
