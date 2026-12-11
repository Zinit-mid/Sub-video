# Hướng dẫn đăng SubVideo lên Chrome Web Store

## 1. Chi phí & chế độ hiển thị
- **Phí nhà phát triển Google**: **5 USD đóng 1 lần duy nhất** (dùng trọn đời, đăng được tới 20 tiện ích).
- **Chế độ hiển thị**:
  - **Unlisted (Không công khai)**: chỉ ai có đường link mới cài được, không hiện trên tìm kiếm công khai (duyệt nhanh hơn).
  - **Public (Công khai)**: mọi người tìm thấy trên Chrome Web Store.

---

## 2. Tạo tệp `.zip` chuẩn để tải lên

Chạy lệnh sau (hoặc nhấp đúp `installer\build_release.bat` trên Windows):

```bash
python scripts/package_extension.py
```

Kết quả sẽ xuất ra tệp: `dist/subvideo-extension-v0.4.0.zip`.

---

## 3. Nội dung mẫu dán vào biểu mẫu Chrome Web Store

### Privacy Policy URL
```
https://github.com/Zinit-mid/Sub-video/blob/main/PRIVACY.md
```

### Single Purpose Description (Tiếng Anh — bắt buộc cho Google duyệt)
```
SubVideo translates video subtitles into the user's chosen language (with optional bilingual display) on YouTube and standard HTML5 video pages, and optionally connects to the user's local 127.0.0.1 companion server for offline Vietnamese voice dubbing and live Whisper transcription.
```

### Store Description (Tiếng Anh)
```
Watch videos in any language with clean, contextual subtitles — running directly in Chrome with your own API key.

FREE FEATURES:
• YouTube Subtitle Translation into Vietnamese or English using your own API key (Gemini, Groq, Claude, OpenAI, DeepSeek, OpenRouter, or custom OpenAI-compatible).
• Smart Sentence Merging & Context Styles: Avoids robotic phrasing and keeps proper nouns / glossary terms consistent.
• Clean Drag-and-Drop Overlay & Local IndexedDB Cache.

PRO FEATURES ($2.99 one-time license via Gumroad):
• Bilingual Subtitles (original + translated lines together).
• All 9 Target Languages: Vietnamese, English, Japanese, Korean, Chinese, French, German, Spanish, and Thai.
• Non-YouTube Standard HTML5 Video Sites (DRM/copy-protected platforms such as Netflix are blocked).
• Multi-API Automatic Failover + 5m / Full-Video Prefetching.
• Optional Local Companion (Windows): Offline Vietnamese voice dubbing (VieNeu-TTS) and live Whisper transcription running privately on 127.0.0.1.

Privacy-First: No developer relay server, no tracking, no ads. Keys and subtitle caches stay on your device.
```

### Permission Justifications (Giải trình quyền trong tab Privacy Practices)

- **`storage`**:
  > Stores user preferences (UI language, target language, bilingual mode, glossary terms, audio volume/speed/offset tuning), Pro license activation state, and user-provided LLM API keys locally on the user's device.

- **`activeTab`**:
  > Allows the user to explicitly activate subtitle translation or live Whisper captioning on the currently active HTML5 video page when clicking the action button in the popup.

- **`scripting`**:
  > Injects the subtitle overlay and HTML5 video caption reader into the active non-YouTube tab only when the user clicks "Translate this page" or "Live Listen (Whisper)" (excluding DRM-protected sites).

- **`tabCapture`**:
  > Captures audio from the active tab strictly when the user clicks "Live Listen (Whisper)" for videos without subtitles, streaming audio chunks exclusively to the user's local 127.0.0.1 Whisper server.

- **`offscreen`**:
  > Required by Chrome Manifest V3 to process the MediaStream from `tabCapture` into 16kHz PCM WAV audio chunks in an offscreen document while live Whisper mode is active.

- **`nativeMessaging`**:
  > Optional connection to the user's locally installed `com.subvideo.voice` companion app on Windows so the extension can start the local 127.0.0.1 VieNeu-TTS / Whisper server automatically and pair securely without manual token copying.

- **Host permissions (`youtube.com`, LLM API endpoints, `api.gumroad.com`, `127.0.0.1`)**:
  > - `https://www.youtube.com/*`: Mounts the subtitle/dubbing controls on the YouTube player and reads active subtitle tracks.
  > - LLM provider endpoints (`generativelanguage.googleapis.com`, `api.anthropic.com`, `api.openai.com`, `api.groq.com`, `api.deepseek.com`, `openrouter.ai`): Sends subtitle batches directly from the browser using the user's own API key.
  > - `https://api.gumroad.com/*`: Validates optional SubVideo Pro license keys entered by the user directly against Gumroad's official license API.
  > - `http://127.0.0.1/*`: Connects strictly to the user's optional local voice dubbing / Whisper server on loopback.

---

## 4. Gắn bộ cài giọng đọc Windows lên GitHub Releases (khi chia sẻ cho người dùng khác)

1. Chạy `installer\build_release.bat` trên máy Windows (có cài [Inno Setup 6](https://jrsoftware.org/isinfo.php) miễn phí để tạo `SubVideo-Voice-Setup.exe`, hoặc dùng bản `SubVideo-Voice-Portable.zip` tự tạo sẵn).
2. Trên GitHub → **Releases** → **Draft a new release** → đính kèm tệp `SubVideo-Voice-Setup.exe`.
3. Sau khi tiện ích đã lên Chrome Web Store và có **Extension ID cố định**, bạn có thể thêm ID đó vào `server/register_native_host.py` để bộ cài `.exe` tự liên kết với cả người dùng mới cài từ Store.
