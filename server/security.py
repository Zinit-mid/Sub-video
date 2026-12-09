"""Kiểm soát truy cập cho máy chủ 127.0.0.1: chỉ chấp nhận yêu cầu từ đúng Chrome Extension."""

from __future__ import annotations

import hmac
import re
from typing import Callable

from fastapi import Request
from fastapi.responses import JSONResponse, Response
from starlette.middleware.base import BaseHTTPMiddleware

from .config import Settings

# Định dạng Extension ID chuẩn của Chrome (32 ký tự a-p)
_EXT_ORIGIN_RE = re.compile(r"^chrome-extension://([a-p]{32})$")


def _parse_extension_origin(origin: str) -> str | None:
    match = _EXT_ORIGIN_RE.match(origin.strip())
    return match.group(1) if match else None


def _is_allowed_host(host_header: str, port: int) -> bool:
    allowed = {f"127.0.0.1:{port}", "127.0.0.1"}
    return host_header.strip().lower() in allowed


def _attach_cors(resp: Response, origin: str) -> Response:
    if origin:
        resp.headers["Access-Control-Allow-Origin"] = origin
        resp.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
        resp.headers["Access-Control-Allow-Headers"] = (
            "Content-Type, X-SubVideo-Token, X-SubVideo-Extension-Id"
        )
        resp.headers["Access-Control-Expose-Headers"] = (
            "X-SubVideo-Duration-Ms, X-SubVideo-Cached, X-SubVideo-Voice"
        )
        resp.headers["Access-Control-Allow-Private-Network"] = "true"
        resp.headers["Vary"] = "Origin"
    return resp


class ExtensionOnlyMiddleware(BaseHTTPMiddleware):
    """Chặn DNS rebinding, chặn trang web lạ và bắt buộc token + Extension ID."""

    def __init__(self, app, settings: Settings) -> None:
        super().__init__(app)
        self._settings = settings

    async def dispatch(self, request: Request, call_next: Callable) -> Response:
        host = request.headers.get("host", "")
        if not _is_allowed_host(host, self._settings.port):
            return JSONResponse(
                status_code=403,
                content={"error": "Host không hợp lệ. Chỉ chấp nhận 127.0.0.1."},
            )

        origin = request.headers.get("origin", "").strip()
        ext_id_header = request.headers.get("x-subvideo-extension-id", "").strip()
        sec_fetch_site = request.headers.get("sec-fetch-site", "").strip().lower()

        verified_ext_id = ""
        if origin:
            origin_ext_id = _parse_extension_origin(origin)
            if not origin_ext_id:
                return JSONResponse(
                    status_code=403,
                    content={"error": "Chỉ chấp nhận yêu cầu từ Chrome Extension."},
                )
            if self._settings.allowed_extension_id and origin_ext_id != self._settings.allowed_extension_id:
                return JSONResponse(
                    status_code=403,
                    content={"error": "Origin không khớp ALLOWED_EXTENSION_ID trong server/.env."},
                )
            verified_ext_id = origin_ext_id
        else:
            # Chrome MV3 với host_permissions đôi khi bỏ qua Origin trên GET/POST từ service worker.
            # Chỉ cho phép khi không phải cross-site và có header Extension ID hợp lệ.
            if sec_fetch_site == "cross-site":
                return JSONResponse(
                    status_code=403,
                    content={"error": "Từ chối yêu cầu cross-site."},
                )
            if not re.match(r"^[a-p]{32}$", ext_id_header):
                return JSONResponse(
                    status_code=403,
                    content={"error": "Thiếu danh tính Chrome Extension hợp lệ."},
                )
            if self._settings.allowed_extension_id and ext_id_header != self._settings.allowed_extension_id:
                return JSONResponse(
                    status_code=403,
                    content={"error": "Extension ID không khớp ALLOWED_EXTENSION_ID trong server/.env."},
                )
            verified_ext_id = ext_id_header

        request.state.extension_id = verified_ext_id

        if request.method == "OPTIONS":
            return _attach_cors(Response(status_code=204), origin)

        # Cho phép bắt tay ghép nối lần đầu POST /pair (vẫn đã qua kiểm tra Host 127.0.0.1 + Chrome Extension ID)
        if request.method == "POST" and request.url.path == "/pair":
            response = await call_next(request)
            return _attach_cors(response, origin)

        provided_token = request.headers.get("x-subvideo-token", "")
        if not hmac.compare_digest(provided_token, self._settings.auth_token):
            return _attach_cors(
                JSONResponse(
                    status_code=401,
                    content={
                        "error": "Sai hoặc thiếu X-SubVideo-Token. Dán đúng token từ terminal máy chủ vào cài đặt tiện ích."
                    },
                ),
                origin,
            )

        response = await call_next(request)
        return _attach_cors(response, origin)
