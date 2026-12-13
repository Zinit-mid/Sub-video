# SubVideo 0.4.9 · Chrome Web Store

Cập nhật mục SubVideo hiện có bằng tệp `subvideo-extension-v0.4.9.zip`. Không tải tệp EXE, mã nguồn GitHub hay ZIP chứa cả bộ cài lên cửa hàng.

## Nội dung cập nhật

Cải thiện đồng bộ phụ đề khi tua, tạm dừng và đổi tốc độ. Bổ sung nhận dạng giọng nói bằng Groq cho video thiếu phụ đề, đọc trước trên video cùng nguồn tương thích, tự chờ khi gặp giới hạn API và hỗ trợ trình phát HTML5 trong khung có quyền truy cập. Độ trễ trực tiếp phụ thuộc mạng và dịch vụ. Cần Chrome 116 trở lên.

## Privacy policy URL

https://github.com/Zinit-mid/Sub-video/blob/main/PRIVACY.md

## Single purpose

Generate, translate and display synchronized video captions, with optional spoken Vietnamese playback of translated captions.

## Description

Translate YouTube captions with your own API key. Pro adds bilingual display, additional target languages, configured backup translation services, supported HTML5 players and listening for videos without captions. When listening is enabled, a saved Groq key sends tab audio and supported read-ahead audio to Groq. Without a Groq key, listening requires the optional Windows companion. The companion also supports Vietnamese dubbing. Cloud translation sends text to configured providers. Provider fees and usage limits may apply. Protected video is excluded.

## Permission explanations

- storage · Save preferences, user-entered credentials, license and session state.
- activeTab and scripting · Find an accessible video and mount caption controls when the user activates a non-YouTube page.
- tabCapture · Capture tab sound for transcription after the user starts listening or requests automatic listening for a page without captions. A saved Groq key routes audio to Groq. Otherwise the companion transcribes locally.
- offscreen · Process the tab audio stream during listening and keep playback audible.
- nativeMessaging and 127.0.0.1 · Start and pair with the optional local transcription and dubbing companion.
- www.youtube.com · Read the player and caption tracks and display subtitles.
- generativelanguage.googleapis.com, api.anthropic.com, api.openai.com, api.groq.com, api.deepseek.com and openrouter.ai · Translate text with configured providers. Groq also processes audio for speech recognition.
- api.gumroad.com · Verify optional Pro licenses.
- subvideo-pay.minhloi8385.workers.dev · Create and check VietQR orders and verify licenses using an installation ID.

## Trước khi gửi duyệt

Đối chiếu biểu mẫu quyền riêng tư với nội dung trang, âm thanh, thông tin xác thực, mã cài đặt, thông tin giao dịch và email mua hàng. Cung cấp hướng dẫn kiểm thử và tài khoản hoặc giấy phép thử nếu cần qua phần riêng dành cho người duyệt. Không đưa khóa thật vào mô tả hoặc mã nguồn.
