"""Chrome Native Messaging Host cho SubVideo (com.subvideo.voice).

Cho phép tiện ích Chrome:
1. Tự khởi động máy chủ giọng đọc 127.0.0.1 ẩn hoàn toàn (không hiện cửa sổ PowerShell).
2. Nhận trực tiếp { port, token } an toàn mà người dùng không cần copy/dán token thủ công.
"""

from __future__ import annotations

import json
import os
import socket
import struct
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

from .config import LOCAL_HOST, SERVER_DIR, load_settings

PROJECT_ROOT = SERVER_DIR.parent


def _read_message() -> dict[str, Any] | None:
    raw_len = sys.stdin.buffer.read(4)
    if len(raw_len) < 4:
        return None
    msg_len = struct.unpack("<I", raw_len)[0]
    if msg_len <= 0 or msg_len > 1024 * 1024:
        return None
    raw_body = sys.stdin.buffer.read(msg_len)
    if len(raw_body) < msg_len:
        return None
    return json.loads(raw_body.decode("utf-8"))


def _write_message(payload: dict[str, Any]) -> None:
    encoded = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    sys.stdout.buffer.write(struct.pack("<I", len(encoded)))
    sys.stdout.buffer.write(encoded)
    sys.stdout.buffer.flush()


def _is_port_open(host: str, port: int, timeout: float = 0.25) -> bool:
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def _pick_headless_python() -> str:
    cur = Path(sys.executable)
    if os.name == "nt":
        pyw = cur.with_name("pythonw.exe")
        if pyw.exists():
            return str(pyw)
    return str(cur)


def _start_server_background() -> None:
    py_exe = _pick_headless_python()
    cmd = [py_exe, "-m", "server.main"]
    kwargs: dict[str, Any] = {
        "cwd": str(PROJECT_ROOT),
        "stdin": subprocess.DEVNULL,
        "stdout": subprocess.DEVNULL,
        "stderr": subprocess.DEVNULL,
        "close_fds": True,
    }
    if os.name == "nt":
        create_no_window = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
        detached = getattr(subprocess, "DETACHED_PROCESS", 0x00000008)
        new_group = getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0x00000200)
        kwargs["creationflags"] = create_no_window | detached | new_group
    else:
        kwargs["start_new_session"] = True
    subprocess.Popen(cmd, **kwargs)


def handle_command(msg: dict[str, Any]) -> dict[str, Any]:
    cmd = str(msg.get("cmd") or "ensure_running").strip()
    cfg = load_settings()

    if cmd == "ping":
        return {
            "ok": True,
            "running": _is_port_open(LOCAL_HOST, cfg.port),
            "port": cfg.port,
            "token": cfg.auth_token,
        }

    if cmd == "ensure_running":
        if _is_port_open(LOCAL_HOST, cfg.port):
            return {
                "ok": True,
                "running": True,
                "started": False,
                "port": cfg.port,
                "token": cfg.auth_token,
            }

        try:
            _start_server_background()
        except Exception as exc:
            return {"ok": False, "error": f"Không khởi động được máy chủ giọng đọc: {exc}"}

        deadline = time.monotonic() + 12.0
        while time.monotonic() < deadline:
            if _is_port_open(LOCAL_HOST, cfg.port):
                return {
                    "ok": True,
                    "running": True,
                    "started": True,
                    "port": cfg.port,
                    "token": cfg.auth_token,
                }
            time.sleep(0.25)

        return {
            "ok": False,
            "error": "Đã gọi khởi động máy chủ giọng đọc nhưng chưa thấy mở cổng 127.0.0.1.",
        }

    return {"ok": False, "error": f"Lệnh không hỗ trợ: {cmd}"}


def main() -> None:
    try:
        msg = _read_message()
        if msg is None:
            return
        resp = handle_command(msg)
        _write_message(resp)
    except Exception as exc:
        try:
            _write_message({"ok": False, "error": str(exc)})
        except Exception:
            pass


if __name__ == "__main__":
    main()
