# Privacy Policy — SubVideo (Chính sách quyền riêng tư)

*Last updated: 2026-12-11*

## English

**SubVideo** is designed with privacy first. The developer does **not** operate any backend server, does **not** collect personal data, does **not** use analytics or tracking, and does **not** sell or share user data with third parties.

### 1. Data Stored Locally on Your Device
- **Settings & API Keys (`chrome.storage.local`)**: Your chosen display language, target subtitle language, bilingual toggle, glossary terms, audio tuning preferences, Pro license activation status (masked/key), and your own translation API key(s) are stored **only locally** inside your Chrome browser profile.
- **Subtitle Translation Cache (`IndexedDB`)**: Translated subtitles are cached locally in your browser so revisiting a video does not re-translate it. You can clear this cache at any time inside **Advanced settings → Clear cache**.

### 2. External Requests (Only When Triggered by You)
- **Translation API Providers**: When you enable subtitle translation on a video that does not already have subtitles in your chosen target language, the extension sends only the video's subtitle text, video title, and your glossary terms directly from your browser to the LLM API provider you configured (e.g., Google Gemini, Groq, Anthropic Claude, OpenAI, DeepSeek, OpenRouter, or your custom OpenAI-compatible endpoint) using your own API key. Their respective privacy policies govern that API traffic.
- **Optional Pro License Verification (`https://api.gumroad.com/*`)**: If you enter a SubVideo Pro license key purchased via Gumroad, the extension communicates directly with Gumroad's license verification API (`POST https://api.gumroad.com/v2/licenses/verify`) solely to validate your key and enforce license status (checked periodically in the background when Pro is active). No browsing history, video content, or LLM API keys are ever sent to Gumroad.
- **Optional Local Voice Server (`http://127.0.0.1`)**: If you choose to use Vietnamese voice dubbing (VieNeu-TTS) or live transcription (Whisper), the extension communicates **exclusively with `127.0.0.1` on your own computer** (authenticated via Chrome Extension ID and local token / Chrome Native Messaging). Audio and subtitle text processed locally never leave your computer.

### 3. Tab Audio Capture (Optional Whisper Mode)
- `tabCapture` is used **only** when you explicitly click **Live Listen (Whisper)** in the popup for a video without subtitles. Captured audio is sent solely to your own local server at `http://127.0.0.1` for offline speech-to-text and is never uploaded to the developer or any third party.

### 4. DRM & Copy-Protected Sites
- SubVideo intentionally blocks Netflix and other DRM/EME-protected streaming platforms and does not interact with protected content.

### 5. Contact
For privacy questions or issues, please open an issue at: https://github.com/Zinit-mid/Sub-video/issues

---

## Tiếng Việt

**SubVideo** được thiết kế ưu tiên tuyệt đối quyền riêng tư. Tác giả **không** vận hành máy chủ trung gian, **không** thu thập dữ liệu cá nhân, **không** gắn công cụ theo dõi/quảng cáo và **không** chia sẻ dữ liệu với bên thứ ba.

### 1. Dữ liệu chỉ lưu cục bộ trên máy bạn
- **Cài đặt & API key (`chrome.storage.local`)**: Ngôn ngữ hiển thị, ngôn ngữ dịch, chế độ song ngữ, danh sách thuật ngữ, tùy chỉnh âm thanh, trạng thái bản quyền Pro và API key do bạn tự nhập chỉ được lưu ngay trên trình duyệt Chrome của bạn.
- **Bộ nhớ đệm phụ đề (`IndexedDB`)**: Bản dịch phụ đề được lưu cục bộ theo từng video để lần sau mở lại không cần dịch lại. Bạn có thể bấm **Cài đặt nâng cao → Xóa cache** bất cứ lúc nào.

### 2. Kết nối ra ngoài (chỉ khi bạn sử dụng tính năng tương ứng)
- **Nhà cung cấp API dịch do bạn chọn**: Khi bật dịch một video chưa có phụ đề đúng ngôn ngữ đích, tiện ích chỉ gửi trực tiếp nội dung phụ đề, tiêu đề video và danh sách thuật ngữ từ trình duyệt của bạn tới nhà cung cấp API bạn cấu hình (Google Gemini, Groq, Anthropic Claude, OpenAI, DeepSeek, OpenRouter...) bằng chính API key của bạn.
- **Xác thực bản quyền SubVideo Pro (`https://api.gumroad.com/*`, tùy chọn)**: Khi bạn nhập mã License Key Pro mua qua Gumroad, tiện ích chỉ gửi mã khóa tới API chính thức của Gumroad để xác nhận kích hoạt hợp lệ. Lịch sử xem video, nội dung phụ đề hay API key dịch tuyệt đối không được gửi tới Gumroad.
- **Máy chủ giọng đọc cục bộ (`http://127.0.0.1`, tùy chọn)**: Khi bạn bật lồng tiếng tiếng Việt (VieNeu-TTS) hoặc nghe tiếng trực tiếp (Whisper), tiện ích chỉ giao tiếp nội bộ với máy chủ trên chính máy tính của bạn (`127.0.0.1`), không gửi âm thanh ra Internet.

### 3. Thu âm thanh tab (chỉ khi bạn bấm bật Whisper)
- Quyền `tabCapture` chỉ chạy khi bạn chủ động bấm **Nghe tiếng (Whisper)** trong popup cho video không có phụ đề, và âm thanh chỉ gửi tới máy chủ cục bộ `127.0.0.1` trên máy bạn.

### 4. Không hỗ trợ trang chống sao chép (DRM)
- SubVideo chặn sẵn Netflix và các nền tảng có bảo vệ DRM/EME.
