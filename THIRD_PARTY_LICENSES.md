# Giấy phép thành phần bên thứ ba (Third-Party Licenses)

Dự án này chỉ sử dụng mã tự viết và các thư viện / mô hình đã được kiểm tra giấy phép trước khi tích hợp.

## 1. Giọng đọc (TTS — Mốc 2)
- **VieNeu-TTS (`pnnbao97/VieNeu-TTS`, gói PyPI `vieneu`)**
  - Mô hình sử dụng: `pnnbao-ump/VieNeu-TTS-v3-Turbo` (tùy chọn nhẹ hơn: `pnnbao-ump/VieNeu-TTS-v3-Nano`)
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

## 2. Nhận dạng giọng nói & Lọc giọng nói cho video không có phụ đề (Silero VAD + Whisper)
- **`@ricky0123/vad-web` (`extension/offscreen/vendor/bundle.min.js`, `vad.worklet.bundle.min.js`)**: **ISC License**
- **`onnxruntime-web` (`extension/offscreen/vendor/ort.wasm.min.js`, `ort-wasm-simd-threaded.*`)**: **MIT License**
- **`Silero VAD v5` (`extension/offscreen/vendor/silero_vad_v5.onnx`)**: **MIT License**
- **`faster-whisper` (`SYSTRAN/faster-whisper`, máy chủ cục bộ tùy chọn)**: **MIT License**
- **`ctranslate2`**: **MIT License**
- **Trọng số mô hình Whisper (`Systran/faster-whisper-small`, chuyển đổi từ OpenAI Whisper)**: **MIT License**

## 3. Máy chủ cục bộ (`server/`)
- `fastapi`: **MIT**
- `uvicorn`: **BSD-3-Clause**
- `httpx`: **BSD-3-Clause**
- `pydantic`: **MIT**

## 4. API dịch (bên ngoài, do người dùng tự cấu hình trong tiện ích)
- Người dùng tự cung cấp API key của nhà cung cấp LLM (Google Gemini, Anthropic Claude, Groq, OpenAI, DeepSeek, OpenRouter...). Việc sử dụng tuân theo điều khoản dịch vụ của nhà cung cấp tương ứng.
