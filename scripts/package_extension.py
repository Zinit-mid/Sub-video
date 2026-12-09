#!/usr/bin/env python3
"""Đóng gói thư mục extension/ thành tệp .zip sạch sẵn sàng tải lên Chrome Web Store."""

from __future__ import annotations

import json
import sys
import zipfile
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
EXT_DIR = ROOT_DIR / "extension"
DIST_DIR = ROOT_DIR / "dist"

IGNORED_NAMES = {".DS_Store", "Thumbs.db", "desktop.ini"}
IGNORED_SUFFIXES = {".map", ".bak", ".tmp", ".log"}


def package_extension() -> Path:
    manifest_path = EXT_DIR / "manifest.json"
    if not manifest_path.exists():
        raise FileNotFoundError(f"Không tìm thấy {manifest_path}")

    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    version = str(manifest.get("version") or "0.0.0").strip()
    name = str(manifest.get("name") or "SubVideo").strip()

    DIST_DIR.mkdir(parents=True, exist_ok=True)
    out_zip = DIST_DIR / f"subvideo-extension-v{version}.zip"

    file_count = 0
    with zipfile.ZipFile(out_zip, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for path in sorted(EXT_DIR.rglob("*")):
            if not path.is_file():
                continue
            if path.name in IGNORED_NAMES or path.suffix.lower() in IGNORED_SUFFIXES:
                continue
            if any(part.startswith(".") for part in path.relative_to(EXT_DIR).parts):
                continue
            arcname = path.relative_to(EXT_DIR).as_posix()
            zf.write(path, arcname)
            file_count += 1

    size_kb = out_zip.stat().st_size / 1024.0
    print(f"[OK] Đã đóng gói {name} v{version} ({file_count} tệp, {size_kb:.1f} KB)")
    print(f"     Tệp tải lên Chrome Web Store: {out_zip}")
    return out_zip


def main() -> None:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    package_extension()


if __name__ == "__main__":
    main()
