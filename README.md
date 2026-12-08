# SubVideo Việt (Chrome Manifest V3 + Local Server)

Tiện ích Chrome tự viết từ đầu để dịch phụ đề (Mốc 1) và lồng tiếng Việt bằng VieNeu-TTS (Mốc 2) cho video YouTube có phụ đề.

Xem giấy phép thành phần bên thứ ba tại [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).

---

## Cách chạy thử Mốc 1 (Phụ đề tiếng Việt trên YouTube)

### 1. Cấu hình & chạy máy chủ cục bộ (`127.0.0.1`)

Trong thư mục dự án (đã kích hoạt `.venv` từ Bước 2):

1. Sao chép `server\.env.example` thành `server\.env` và điền `TRANSLATE_API_KEY` (ví dụ Google Gemini, Groq, OpenAI, DeepSeek...).
2. Chạy máy chủ:

```powershell
python -m server.main
```

3. Terminal sẽ in ra **Token bảo mật** (`X-SubVideo-Token`). Giữ cửa sổ này chạy.

### 2. Nạp tiện ích vào Chrome

1. Mở `chrome://extensions` → bật **Developer mode** (góc trên bên phải).
2. Bấm **Load unpacked** → chọn thư mục `extension/`.
3. Bấm vào icon **SubVideo Việt** trên thanh công cụ Chrome:
   - Dán **Token bảo mật** từ terminal vào ô Token.
   - (Khuyến nghị) Bấm **Chép** ở mục **Extension ID**, dán vào `ALLOWED_EXTENSION_ID=...` trong `server/.env`, rồi khởi động lại máy chủ.
   - Thêm các tên riêng/thuật ngữ cần giữ nguyên vào ô **Glossary** nếu muốn, sau đó bấm **Lưu cài đặt**.
   - Kiểm tra cả **Máy chủ (127.0.0.1)** và **API dịch** đều báo xanh.

### 3. Chạy thử trên YouTube

- Mở một video YouTube có phụ đề (tiếng Anh hoặc đã có tiếng Việt).
- Bấm nút **`VI`** ngay trên thanh điều khiển góc dưới bên phải trình phát YouTube để bật/tắt.
- Nếu video đã có sẵn phụ đề tiếng Việt, tiện ích sẽ dùng luôn và không gọi API dịch.
- Nếu video chỉ có phụ đề tiếng Anh/ngôn ngữ khác, tiện ích tự ghép câu, dịch trước ~55 giây, hiển thị phụ đề Việt và lưu cache theo từng video tại `server/data/cache/`.
