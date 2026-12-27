"""Unit tests for SubVideo local Python server (CacheStore eviction & security middleware)."""

from __future__ import annotations

import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from server.cache_store import CacheStore
from server.config import Settings
from server.security import _is_allowed_host, _parse_extension_origin


class TestCacheStore(unittest.TestCase):
    def test_rejects_invalid_video_id(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            store = CacheStore(Path(tmp))
            with self.assertRaises(ValueError):
                store.load_audio("../escape", "k1", "v1", "hi")
            with self.assertRaises(ValueError):
                store.load_audio("ab", "k1", "v1", "hi")

    def test_audio_roundtrip_and_lru_eviction(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            # Minimum clamped max_cache_bytes is 10 MB; simulate files exceeding threshold
            store = CacheStore(Path(tmp), max_cache_bytes=10 * 1024 * 1024)
            fake_wav = b"RIFF" + b"\x00" * (1024 * 1024)  # ~1 MB each
            for idx in range(12):
                store.save_audio("vid_1234", f"seg_{idx}", "voiceA", f"text {idx}", fake_wav)
                wav_path = store._audio_path("vid_1234", f"seg_{idx}", "voiceA", f"text {idx}")
                ts = 1_700_000_000 + idx * 10
                os.utime(wav_path, (ts, ts))

            removed = store.prune_audio_cache()
            self.assertGreaterEqual(removed, 3)
            # Oldest file evicted, newest file retained
            self.assertIsNone(store.load_audio("vid_1234", "seg_0", "voiceA", "text 0"))
            self.assertIsNotNone(store.load_audio("vid_1234", "seg_11", "voiceA", "text 11"))


class TestSecurityHelpers(unittest.TestCase):
    def test_host_and_extension_origin_validation(self) -> None:
        self.assertTrue(_is_allowed_host("127.0.0.1:18765", 18765))
        self.assertTrue(_is_allowed_host("127.0.0.1", 18765))
        self.assertFalse(_is_allowed_host("evil.example:18765", 18765))
        self.assertFalse(_is_allowed_host("127.0.0.1:9999", 18765))

        valid_id = "a" * 32
        self.assertEqual(_parse_extension_origin(f"chrome-extension://{valid_id}"), valid_id)
        self.assertIsNone(_parse_extension_origin("https://evil.example"))
        self.assertIsNone(_parse_extension_origin("chrome-extension://short"))

    def test_middleware_enforces_paired_extension_lock(self) -> None:
        import asyncio
        from starlette.requests import Request
        from starlette.responses import JSONResponse
        from server.security import ExtensionOnlyMiddleware

        with tempfile.TemporaryDirectory() as tmp:
            cfg = Settings(
                host="127.0.0.1",
                port=18765,
                auth_token="tok_secret_123456",
                allowed_extension_id="",
                translate_base_url="",
                translate_api_key="",
                translate_model="",
                cache_dir=Path(tmp),
                vieneu_mode="standard",
                vieneu_backend="auto",
                vieneu_precision="fp32",
                vieneu_voice="",
                vieneu_preload=False,
                whisper_model="base",
                whisper_device="cpu",
                idle_unload_seconds=0,
            )
            mw = ExtensionOnlyMiddleware(app=None, settings=cfg)

            async def call_next(_req: Request) -> JSONResponse:
                return JSONResponse({"ok": True})

            def make_req(headers: dict[str, str], path: str = "/health") -> Request:
                raw_headers = [(k.lower().encode(), v.encode()) for k, v in headers.items()]
                scope = {
                    "type": "http",
                    "method": "GET",
                    "path": path,
                    "headers": raw_headers,
                    "query_string": b"",
                }
                return Request(scope)

            paired_id = "a" * 32
            other_id = "b" * 32
            with mock.patch("server.security.load_paired_extension_id", return_value=paired_id):
                # Spoofed non-paired extension ID without Origin must be rejected 403
                r_bad = asyncio.run(
                    mw.dispatch(
                        make_req(
                            {
                                "host": "127.0.0.1:18765",
                                "x-subvideo-extension-id": other_id,
                                "x-subvideo-token": cfg.auth_token,
                            }
                        ),
                        call_next,
                    )
                )
                self.assertEqual(r_bad.status_code, 403)

                # Paired extension ID with wrong token must be rejected 401
                r_unauth = asyncio.run(
                    mw.dispatch(
                        make_req(
                            {
                                "host": "127.0.0.1:18765",
                                "x-subvideo-extension-id": paired_id,
                                "x-subvideo-token": "wrong_token",
                            }
                        ),
                        call_next,
                    )
                )
                self.assertEqual(r_unauth.status_code, 401)

                # Paired extension ID with valid token succeeds
                r_ok = asyncio.run(
                    mw.dispatch(
                        make_req(
                            {
                                "host": "127.0.0.1:18765",
                                "x-subvideo-extension-id": paired_id,
                                "x-subvideo-token": cfg.auth_token,
                            }
                        ),
                        call_next,
                    )
                )
                self.assertEqual(r_ok.status_code, 200)


if __name__ == "__main__":
    unittest.main()
