# SubVideo · Chính sách quyền riêng tư / Privacy policy

13/12/2026 · v0.4.9

## Tiếng Việt

SubVideo sử dụng nội dung video để tạo, dịch và hiển thị phụ đề theo yêu cầu của bạn.

- **Phụ đề và dịch thuật.** Tiện ích đọc tiêu đề, địa chỉ trang, thông tin trình phát và phụ đề trên YouTube hoặc trang HTML5 bạn kích hoạt. Khi cần dịch, tiện ích gửi tiêu đề, văn bản, ngữ cảnh, thuật ngữ và thông số ngôn ngữ đến dịch vụ đã cấu hình. Các dịch vụ có thể gồm Gemini, Groq, Claude, OpenAI, DeepSeek, OpenRouter và điểm cuối tùy chỉnh. Mỗi yêu cầu dùng khóa của dịch vụ tương ứng. Bản Pro có thể chuyển văn bản sang dịch vụ dự phòng bạn đã lưu.
- **Âm thanh.** Khi bạn bật nghe hoặc chọn tự nghe và kích hoạt dịch trang, SubVideo có thể thu mọi âm thanh phát trong tab, kể cả âm thanh khác ngoài video. Với khóa Groq đã lưu, kể cả khóa dự phòng, tiện ích gửi các đoạn âm thanh đến Groq để nhận dạng. Với video cùng nguồn tương thích, tiện ích có thể đọc và gửi trước đoạn sắp phát. Khi không có khóa Groq, Whisper cần ứng dụng cục bộ tại 127.0.0.1. Văn bản nhận dạng vẫn có thể được gửi đi để dịch. Bấm dừng nghe hoặc đóng tab để kết thúc thu. Tiện ích không yêu cầu micrô.
- **Lồng tiếng.** Ứng dụng Windows tùy chọn nhận văn bản qua kết nối cục bộ, tạo giọng đọc và có thể lưu âm thanh, mô hình và nhật ký trên máy. Khi thiết lập, ứng dụng tải thành phần cần thiết qua Internet.
- **Thanh toán và kích hoạt.** Gumroad nhận khóa để kiểm tra bản quyền. Với VietQR, dịch vụ SubVideo tại subvideo-pay.minhloi8385.workers.dev xử lý mã cài đặt ngẫu nhiên, mã đơn, trạng thái thanh toán và khóa kích hoạt khi cần. Tiện ích có thể định kỳ kiểm tra giấy phép. Các yêu cầu này không cần âm thanh, phụ đề hay khóa dịch.
- **Lưu trữ.** Chrome lưu tùy chọn, khóa API, mã kết nối, mã cài đặt và thông tin giấy phép (có thể gồm email mua hàng) trong hồ sơ máy. Phụ đề nằm trong IndexedDB. Hạn mức và trạng thái nghe được giữ trong phiên. Bạn có thể xóa bộ nhớ đệm trong cài đặt nâng cao, xóa hoặc thay khóa và gỡ tiện ích. Dữ liệu ứng dụng Windows được quản lý riêng.
- Dữ liệu được dùng để cung cấp tính năng và xác minh quyền sử dụng. SubVideo không bán dữ liệu. Nhà cung cấp bên ngoài áp dụng chính sách lưu trữ của họ. Việc gỡ tiện ích không xóa dữ liệu đã gửi cho họ.

## English

SubVideo processes video content to generate, translate and display captions at your request.

- **Translation.** The extension reads page addresses, video titles, player information and captions on YouTube and activated HTML5 pages. It sends titles, text, context, glossary and language settings to configured providers as needed. Supported services include Gemini, Groq, Claude, OpenAI, DeepSeek, OpenRouter and custom endpoints. Each request uses the corresponding API key. Pro can route text to a configured fallback.
- **Audio.** Starting listening, or enabling automatic listening and activating page translation, can capture all sound in the selected tab. If a Groq key is saved, even as a backup, audio chunks go to Groq for transcription. Supported same-origin video files may also supply upcoming audio before playback. Without a Groq key, Whisper requires the companion at 127.0.0.1. Transcripts may still go to translation providers. Stop listening or close the tab to end capture. No microphone is required.
- **Dubbing.** The optional Windows companion receives text locally and may store generated audio, models and logs on the device. Setup downloads dependencies over the internet.
- **Payment and licensing.** Gumroad receives license verification requests. The SubVideo VietQR service at subvideo-pay.minhloi8385.workers.dev processes a random installation identifier, order code, payment status and license key as needed. Periodic license verification can occur. These requests do not need captions, audio or translation keys.
- **Storage and control.** Chrome stores preferences, API keys, pairing token, installation ID and license details (possibly including purchase email) in your profile. IndexedDB holds the subtitle cache. Session state includes rate limits and listening status. Clear cached subtitles in advanced settings, remove or replace keys, or uninstall the extension. Windows companion data is managed separately.
- SubVideo uses data for these features and licensing and does not sell it. External services apply their own retention policies. Uninstalling does not remove information already sent to them.

## Liên hệ / Contact

[SubVideo support](https://github.com/Zinit-mid/Sub-video/issues) · Không đăng khóa, email hay thông tin thanh toán công khai. Never post keys, email addresses or payment data in a public issue.
