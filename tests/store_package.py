"""Inspect the actual store upload, then load it in an isolated Chromium profile."""
import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile
from playwright.sync_api import sync_playwright

version = "0.4.9"
archive = Path(f"dist/subvideo-extension-v{version}.zip")
with TemporaryDirectory() as tmp:
    root = Path(tmp) / "extension"
    with ZipFile(archive) as z:
        assert z.testzip() is None
        names = z.namelist()
        assert len(names) == len(set(names))
        assert all(not Path(n).is_absolute() and ".." not in Path(n).parts and not n.lower().endswith(
            (".exe",".bat",".cmd",".py",".ps1",".pem",".env",".key")) for n in names)
        manifest = json.loads(z.read("manifest.json"))
        assert manifest["version"] == version and manifest["manifest_version"] == 3
        files = [manifest["background"]["service_worker"], manifest["action"]["default_popup"],
                 *manifest["icons"].values(),"src/shared.js","src/generic_video.js","src/video_probe.js",
                 "src/bg/constants.js","src/bg/cache.js","src/bg/license.js","src/bg/local_server.js",
                 "offscreen/offscreen.html","offscreen/pcm_worklet.js","src/timing.js",
                 "_locales/vi/messages.json","_locales/en/messages.json"]
        for script in manifest["content_scripts"]:
            files.extend(script["js"] + script.get("css", []))
        for entry in files:
            assert len(z.read(entry)) > 0, entry
        z.extractall(root)
    with sync_playwright() as pw:
        ctx = pw.chromium.launch_persistent_context(str(Path(tmp)/"profile"),
            channel="chromium", headless=True,
            args=[f"--disable-extensions-except={root}",f"--load-extension={root}"])
        try:
            worker = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event("serviceworker",timeout=20000)
            assert worker.evaluate("chrome.runtime.getManifest().version") == version
            page = ctx.new_page()
            errors = []
            page.on("pageerror",lambda error: errors.append(str(error)))
            page.goto(worker.url.split("/src/")[0]+"/popup/popup.html")
            assert page.locator("#appVersion").inner_text() == "v"+version
            page.locator("#whisperBtn").wait_for(state="attached")
            assert page.locator("#audioDisclosure").inner_text().find("Groq") >= 0
            assert "preview" not in page.locator("#downloadVoiceLink").get_attribute("href")
            page.wait_for_timeout(1500)
            assert not errors, errors
        finally:
            ctx.close()
digest = hashlib.sha256(archive.read_bytes()).hexdigest()
Path("dist/SHA256SUMS.txt").write_text(f"{digest}  {archive.name}\n",encoding="ascii")
print("STORE ZIP verified", len(names), "files", digest)
