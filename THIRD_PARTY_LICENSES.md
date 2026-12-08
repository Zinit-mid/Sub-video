# Giấy phép thành phần bên thứ ba (Third-Party Licenses)

Dự án này chỉ sử dụng mã tự viết và các thư viện / mô hình đã được kiểm tra giấy phép trước khi tích hợp.

## 1. Giọng đọc (TTS)
- **VieNeu-TTS (`pnnbao97/VieNeu-TTS`, gói PyPI `vieneu`)**
  - Mô hình sử dụng: `pnnbao-ump/VieNeu-TTS-v3-Turbo` (và tùy chọn nhẹ hơn `pnnbao-ump/VieNeu-TTS-v3-Nano`)
  - Giấy phép: **Apache License 2.0**
  - Giọng đọc dựng sẵn (preset voices): thuộc cùng **Apache License 2.0** theo xác nhận của tác giả trong Model Card (`pnnbao-ump/VieNeu-TTS-v3-Turbo`).
  - Thành phần lõi kèm theo:
    - `MOSS-Audio-Tokenizer-Nano` (OpenMOSS-Team): **Apache License 2.0**
    - `sea-g2p` (Phạm Nguyễn Ngọc Bảo): **Apache License 2.0**
    - `onnxruntime`: **MIT**
    - `numpy`, `soundfile`: **BSD-3-Clause** (`libsndfile` liên kết động: **LGPL-2.1**)
    - `soxr`: **LGPL-2.1**
    - `tokenizers`, `huggingface_hub`: **Apache License 2.0**
  - Lưu ý: Khi phân phối lại bất kỳ thành phần nào của VieNeu-TTS, cần giữ nguyên tệp `LICENSE` và `NOTICE` của dự án gốc `pnnbao97/VieNeu-TTS`.

## 2. Máy chủ cục bộ (dự kiến cho bước tiếp theo)
- `fastapi`: **MIT**
- `uvicorn`: **BSD-3-Clause**
- `httpx`: **BSD-3-Clause**
- `pydantic`: **MIT**

## 3. API dịch (bên ngoài, do người dùng tự cấu hình)
- Người dùng tự cung cấp API key của nhà cung cấp LLM tương thích chuẩn OpenAI (ví dụ: Google Gemini, OpenAI, Groq, DeepSeek, OpenRouter). Việc sử dụng tuân theo điều khoản dịch vụ của nhà cung cấp tương ứng.
