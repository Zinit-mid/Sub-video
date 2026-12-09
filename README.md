# SubVideo (Chrome Manifest V3)

Tiện ích Chrome tự viết từ đầu, tối giản, chạy phụ đề dịch **độc lập 100% trong Chrome** và có tùy chọn **Lồng tiếng Việt (VieNeu-TTS)** + **Nghe tiếng (Whisper)** chạy cục bộ trên `127.0.0.1`:

- **9 ngôn ngữ đích & 9 ngôn ngữ hiển thị tiện ích**: Tiếng Việt, English, 日本語, 한국어, 中文, Français, Deutsch, Español, ภาษาไทย.
- **Phụ đề song ngữ**: hiện đồng thời dòng gốc + bản dịch, bật/tắt 1 chạm ngay trong popup hoặc bảng `⚙` trên trình phát.
- **Dịch thông minh & đa API dự phòng**: ghép phụ đề bị cắt vụn thành câu trọn ý, giữ ngữ cảnh + bảng thuật ngữ, tự bỏ qua dịch nếu video đã có phụ đề đúng ngôn ngữ đích, tự chuyển sang API dự phòng khi gặp lỗi 429/503 (Gemini, Groq, Claude, OpenAI, DeepSeek, OpenRouter hoặc Custom), lưu cache IndexedDB theo từng `(video, ngôn ngữ)`.
- **YouTube + Trang web HTML5 khác + Whisper**: hỗ trợ trang video HTML5 thông thường và chế độ nghe tiếng trực tiếp cho video không có phụ đề; **chặn tuyệt đối Netflix và các nền tảng DRM**.
- **Lồng tiếng Tiếng Việt cực gọn**: tự ghép nối an toàn (không cần copy Token), hỗ trợ Chrome Native Messaging tự bật máy chủ ẩn không hiện cửa sổ PowerShell, chọn giọng + nút **`▶ Nghe thử`** ngay trên popup, tăng tốc tối đa `1.3×`, tự giảm tiếng gốc (ducking).

Xem giấy phép thành phần bên thứ ba tại [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) và chính sách quyền riêng tư tại [PRIVACY.md](PRIVACY.md).

---

## 1. Chỉ dùng phụ đề dịch (không cần cài phần mềm ngoài)

1. Mở `chrome://extensions` → bật **Developer mode** → **Load unpacked** → chọn thư mục **`extension/`**.
2. Bấm icon **SubVideo** trên thanh Chrome → chọn **Ngôn ngữ hiển thị** (góc phải) & **Ngôn ngữ dịch** → dán **API key** (Gemini / Groq / Claude...) → bấm **Lưu**.
3. Mở video YouTube → bấm nút mã ngôn ngữ (`VI`, `EN`, `JA`...) góc dưới bên phải trình phát.
   - Trên trang web video HTML5 khác: mở popup → bấm **Dịch trang web này**.

---

## 2. Dùng thêm Lồng tiếng Tiếng Việt (VieNeu-TTS) & Whisper

1. **Cài đặt 1 lần**: nhấp đúp **`install.bat`** (hoặc dùng bộ cài 1-click `installer\setup_on_first_run.bat`).
2. **Liên kết tự động với Chrome (1 lần)**: nếu bạn đã cài sẵn `.venv` từ trước, nhấp đúp **`connect_chrome.bat`** để tiện ích Chrome tự bật máy chủ ẩn mỗi khi cần (không cần mở PowerShell hay copy Token).
3. Mở popup **SubVideo** → chọn giọng đọc → bấm **`▶ Nghe thử`**, rồi bấm **`ĐỌC`** ngay trên trình phát YouTube.
   - Bấm **`⚙`** trên trình phát để bật/tắt song ngữ, chỉnh âm lượng giọng đọc, mức giảm tiếng gốc, tốc độ cơ sở và độ lệch thời gian.
   - Với video không có phụ đề: bấm **Nghe tiếng (Whisper)** trong popup.

---

## 3. Đóng gói phát hành (Chrome Web Store & Bộ cài Windows)

Xem hướng dẫn chi tiết và nội dung mẫu duyệt Google tại [store/CHROME_WEB_STORE_GUIDE.md](store/CHROME_WEB_STORE_GUIDE.md).

- Tạo tệp `.zip` tải lên Chrome Web Store:
  ```bash
  python scripts/package_extension.py
  ```
- Trên Windows, nhấp đúp **`installer\build_release.bat`** để đóng gói đồng thời `.zip` cho Chrome Web Store và **`SubVideo-Voice-Setup-v0.3.0.exe`** (khi đã cài Inno Setup 6).
