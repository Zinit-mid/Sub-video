"""Tự động đăng ký Chrome/Edge Native Messaging Host (com.subvideo.voice) trên Windows.

Giúp tiện ích Chrome tự bật máy chủ giọng đọc ẩn và tự kết nối mà không cần copy Token.
Không cần quyền quản trị (chỉ ghi vào HKCU và %LOCALAPPDATA%\\SubVideo).
"""

from __future__ import annotations

import json
import os
import re
import sys
from pathlib import Path

from .config import DATA_DIR, SERVER_DIR, save_paired_extension_id

HOST_NAME = "com.subvideo.voice"
PROJECT_ROOT = SERVER_DIR.parent
EXT_ID_RE = re.compile(r"^[a-p]{32}$")


def _discover_extension_ids() -> list[str]:
    """Tự tìm Extension ID của SubVideo trong hồ sơ Chrome / Edge hiện tại."""
    found: list[str] = []
    seen: set[str] = set()
    local_app = os.environ.get("LOCALAPPDATA")
    if not local_app:
        return found

    browser_roots = [
        Path(local_app) / "Google" / "Chrome" / "User Data",
        Path(local_app) / "Microsoft" / "Edge" / "User Data",
        Path(local_app) / "BraveSoftware" / "Brave-Browser" / "User Data",
    ]
    expected_ext_dir = str((PROJECT_ROOT / "extension").resolve()).lower()

    for root in browser_roots:
        if not root.exists():
            continue
        for pref_name in ("Secure Preferences", "Preferences"):
            for pref_path in root.glob(f"*/{pref_name}"):
                try:
                    data = json.loads(pref_path.read_text(encoding="utf-8", errors="ignore"))
                except Exception:
                    continue
                settings = (data.get("extensions") or {}).get("settings") or {}
                if not isinstance(settings, dict):
                    continue
                for ext_id, info in settings.items():
                    if not EXT_ID_RE.match(str(ext_id)) or not isinstance(info, dict):
                        continue
                    manifest = info.get("manifest") or {}
                    name = str(manifest.get("name") or "").strip().lower()
                    path = str(info.get("path") or "").strip().lower()
                    is_match = (
                        (path and Path(path).resolve() == Path(expected_ext_dir))
                        or name in ("subvideo", "subvideo việt", "subvideo viet")
                    )
                    if is_match and ext_id not in seen:
                        seen.add(ext_id)
                        found.append(ext_id)
    return found


def register_windows(ext_ids: list[str]) -> bool:
    if os.name != "nt":
        print("Script này chỉ dùng trên Windows.")
        return False

    import winreg

    host_dir = DATA_DIR / "native_host"
    host_dir.mkdir(parents=True, exist_ok=True)

    py_exe = Path(sys.executable).resolve()
    bat_path = host_dir / "run_native_host.bat"
    manifest_path = host_dir / f"{HOST_NAME}.json"

    bat_content = (
        "@echo off\r\n"
        f'cd /d "{PROJECT_ROOT}"\r\n'
        f'"{py_exe}" -m server.native_host %*\r\n'
    )
    bat_path.write_text(bat_content, encoding="utf-8")

    manifest_obj = {
        "name": HOST_NAME,
        "description": "SubVideo Local Voice Companion (VieNeu-TTS & Whisper)",
        "path": str(bat_path.resolve()),
        "type": "stdio",
        "allowed_origins": [f"chrome-extension://{eid}/" for eid in ext_ids],
    }
    manifest_path.write_text(json.dumps(manifest_obj, ensure_ascii=False, indent=2), encoding="utf-8")

    reg_keys = [
        rf"Software\Google\Chrome\NativeMessagingHosts\{HOST_NAME}",
        rf"Software\Microsoft\Edge\NativeMessagingHosts\{HOST_NAME}",
        rf"Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\{HOST_NAME}",
    ]
    for subkey in reg_keys:
        try:
            with winreg.CreateKey(winreg.HKEY_CURRENT_USER, subkey) as k:
                winreg.SetValueEx(k, "", 0, winreg.REG_SZ, str(manifest_path.resolve()))
        except OSError:
            pass

    if ext_ids:
        try:
            save_paired_extension_id(ext_ids[0])
        except OSError:
            pass

    print(f"[OK] Đã liên kết tự động với Chrome/Edge cho Extension ID: {', '.join(ext_ids)}")
    print(f"     Manifest: {manifest_path}")
    return True


def main() -> None:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")

    cli_ids = [arg.strip() for arg in sys.argv[1:] if EXT_ID_RE.match(arg.strip())]
    ext_ids = cli_ids or _discover_extension_ids()

    if not ext_ids:
        print("Không tự tìm thấy Extension ID của SubVideo trong Chrome/Edge.")
        print("Mẹo: Mở tiện ích SubVideo -> Cài đặt nâng cao -> bấm 'Chép' Extension ID rồi dán vào dưới đây:")
        try:
            manual = input("Dán Extension ID (32 chữ cái, bỏ trống để hủy): ").strip()
        except EOFError:
            manual = ""
        if EXT_ID_RE.match(manual):
            ext_ids = [manual]
        else:
            print("Đã bỏ qua liên kết Native Messaging. Bạn vẫn có thể bật máy chủ bằng run_server_hidden.vbs (tự ghép nối không cần Token).")
            return

    register_windows(ext_ids)


if __name__ == "__main__":
    main()
