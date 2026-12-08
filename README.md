# SubVideo Việt (Chrome Manifest V3)

Tiện ích Chrome tự viết từ đầu cho YouTube theo kiến trúc linh hoạt:
- **Mốc 1 (Phụ đề dịch — chạy độc lập 100% trong Chrome)**: không cần cài Python hay bật máy chủ cục bộ. Chỉ nạp thư mục `extension/` vào Chrome, dán API key dịch (Claude / Gemini / Groq / OpenAI / DeepSeek / OpenRouter) là dùng ngay trên mọi máy.
- **Mốc 2 (Lồng tiếng VieNeu-TTS — tùy chọn)**: chỉ cần bật máy chủ cục bộ `127.0.0.1` khi bạn bật lồng tiếng.

Xem giấy phép thành phần bên thứ ba tại [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).

---

## Cách dùng Mốc 1 (chỉ 2 bước, không cần chạy Python)

1. Mở Chrome → gõ `chrome://extensions` → bật **Developer mode** → bấm **Load unpacked** → chọn thư mục **`extension/`**.
2. Bấm biểu tượng **SubVideo Việt** trên thanh tiện ích Chrome (mảnh ghép 🧩) → dán **API key** của bạn (tự nhận diện **Claude**, **Gemini**, **Groq**, **OpenRouter**...) → bấm **Lưu & Kiểm tra**.
3. Mở video YouTube có phụ đề → bấm nút **`VI`** ở góc dưới bên phải trình phát YouTube:
   - Video đã có phụ đề tiếng Việt: dùng luôn, không gọi API dịch.
   - Video ngôn ngữ khác: tự ghép câu trọn ý, dịch gọn kèm ngữ cảnh + glossary trước ~55 giây, lưu cache theo từng video trong IndexedDB của Chrome.
