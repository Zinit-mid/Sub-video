# SubVideo Việt (Chrome Manifest V3)

Tiện ích Chrome tự viết từ đầu, tối giản và linh hoạt:
- **Mốc 1 — Phụ đề dịch (độc lập 100% trong Chrome)**: không cần cài Python hay mở máy chủ. Hỗ trợ Claude, Google Gemini, Groq, OpenAI, DeepSeek, OpenRouter; tự ghép câu, giữ ngữ cảnh + glossary, bỏ qua dịch nếu video đã có phụ đề tiếng Việt, lưu cache theo từng video trong IndexedDB.
- **Mốc 2 — Lồng tiếng VieNeu-TTS cục bộ (tùy chọn)**: bật nút **`ĐỌC`** ngay trên trình phát YouTube/HTML5 khi đã chạy `run_server.bat`. Tự prefetch 30–60 giây, tăng tốc tối đa 1,3× giữ cao độ, giảm tiếng gốc (ducking), chỉnh âm lượng/tốc độ/độ lệch ngay trên video, lưu cache WAV theo video trên đĩa.
- **Mốc 3 — Trang web khác & Video không có phụ đề (Whisper)**:
  - Hỗ trợ video HTML5 có phụ đề `.vtt` / `.srt` / `<track>` trên các trang học tập/video khác (Coursera, Udemy, TED, Vimeo...).
  - Hỗ trợ video không có phụ đề bằng **Whisper cục bộ** (`faster-whisper`, giấy phép MIT, không cần FFmpeg).
  - **Tự chặn tuyệt đối Netflix và các trang/video có DRM chống sao chép.**

Xem chi tiết giấy phép tại [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).

---

## 1. Chỉ xem phụ đề dịch (0 phần mềm cài thêm)

1. Mở `chrome://extensions` → bật **Developer mode** → bấm **Load unpacked** → chọn thư mục **`extension/`**.
2. Bấm icon **SubVideo Việt** trên thanh tiện ích Chrome → tab **Dịch phụ đề** → dán **API key** (Claude / Gemini / Groq...) → bấm **Lưu & Kiểm tra**.
3. Mở video YouTube → bấm nút **`VI`** góc dưới bên phải trình phát.
   - Với trang web khác (Coursera, Udemy, TED, Vimeo...): mở popup → tab **Lồng tiếng & Trang khác** → bấm **Bật phụ đề trên trang web này**.

---

## 2. Dùng thêm Lồng tiếng VieNeu-TTS (và/hoặc Whisper)

1. **Lần đầu trên máy mới**: nhấp đúp **`install.bat`** *(nếu máy đã cài sẵn `.venv` với `vieneu` từ bước đo tốc độ thì bỏ qua bước này; nếu muốn thêm Whisper cho video không phụ đề chỉ cần chạy `pip install faster-whisper` trong `.venv`)*.
2. **Mỗi lần muốn lồng tiếng / Whisper**: nhấp đúp **`run_server.bat`** → chép dòng **Token bảo mật** hiện ra.
3. Trong popup Chrome → tab **Lồng tiếng & Trang khác** → dán **Token bảo mật** → bấm **Lưu máy chủ** (thấy **Máy chủ** và **VieNeu-TTS** báo xanh là xong; lần sau không cần dán lại).
4. Trên trình phát YouTube:
   - Bấm **`ĐỌC`** để bật/tắt lồng tiếng VieNeu-TTS.
   - Bấm **`⚙`** ngay cạnh để chỉnh âm lượng giọng đọc, mức giảm tiếng gốc, tốc độ cơ sở và độ lệch thời gian (±ms).
   - Với video không có phụ đề: mở popup → tab **Lồng tiếng & Trang khác** → bấm **Bật Whisper (video không có phụ đề)**.
