"""Verify the installed voice server without saving or printing credentials."""
import json
from http.client import HTTPConnection
from server.config import load_settings, load_paired_extension_id
from server.native_host import handle_command
from server.register_native_host import OFFICIAL_STORE_EXT_ID


def main():
    cfg = load_settings()
    ext = cfg.allowed_extension_id or load_paired_extension_id() or OFFICIAL_STORE_EXT_ID
    result = handle_command({"cmd": "ensure_running"})
    if not result.get("ok"):
        raise RuntimeError(result.get("error", "Voice startup failed"))
    headers = {"X-SubVideo-Extension-Id": ext, "X-SubVideo-Token": result["token"],
               "Content-Type": "application/json"}
    for path in ("/health", "/tts/preview"):
        conn = HTTPConnection("127.0.0.1", result["port"], timeout=900)
        try:
            if path == "/health":
                conn.request("GET", path, headers=headers)
            else:
                conn.request("POST", path, body=b"{}", headers=headers)
            response = conn.getresponse()
            data = response.read()
            if response.status != 200:
                raise RuntimeError(f"{path} HTTP {response.status}")
            if path == "/health":
                if not json.loads(data).get("vieneu", {}).get("installed"):
                    raise RuntimeError("VieNeu unavailable")
            elif len(data) <= 44 or data[:4] != b"RIFF" or data[8:12] != b"WAVE":
                raise RuntimeError("No valid voice output")
        finally:
            conn.close()
    print("Voice preview verified")


if __name__ == "__main__":
    main()
