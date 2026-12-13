# Hướng dẫn bật thanh toán VietQR tự động 24/7 (SePay + Cloudflare Worker — 0đ/tháng)

Hệ thống này giúp khách tại Việt Nam quét mã QR chuyển khoản ngân hàng → **sau 3–5 giây tiện ích SubVideo tự cấp License Key (`SVVN-...`) và tự kích hoạt Pro 24/7** mà bạn không cần trực nhắn tin.

---

## Bước 1: Tạo tài khoản SePay & liên kết ngân hàng (5 phút, miễn phí)
1. Truy cập https://my.sepay.vn → đăng ký tài khoản miễn phí.
2. Vào mục **Ngân hàng** → **Kết nối tài khoản ngân hàng** (hỗ trợ MBBank, ACB, TPBank, VPBank, BIDV, VietinBank, Techcombank, OCB...).
3. Vào mục **Tích hợp WebHooks** → bấm **Thêm WebHook** (để sẵn tab này, sau Bước 2 sẽ dán URL Worker vào).

---

## Bước 2: Triển khai Cloudflare Worker miễn phí (5 phút, không cần thẻ Visa)
1. Đăng ký/đăng nhập https://dash.cloudflare.com (chọn gói **Free**).
2. Vào **Storage & Databases → KV** → bấm **Create a namespace** → đặt tên `SUBVIDEO_KV` → sao chép **Namespace ID**.
3. Mở file `payment-worker/wrangler.toml`, điền thông tin của bạn:
   - `id = "..."`: dán **Namespace ID** vừa tạo.
   - `BANK_CODE`: mã ngân hàng (vd: `MB`, `ACB`, `VCB`, `TCB`, `TPB`, `VPB`, `BIDV`, `ICB`).
   - `BANK_ACCOUNT`: số tài khoản ngân hàng của bạn.
   - `BANK_OWNER`: tên chủ tài khoản viết hoa không dấu (vd: `NGUYEN MINH LOI`).
   - `PRO_PRICE_VND`: giá bán bằng VND (mặc định `"75000"`).
4. Deploy Worker bằng lệnh trên máy tính (cần Node.js):
   ```bash
   cd payment-worker
   npx wrangler login
   npx wrangler deploy
   ```
   Sau khi deploy xong, Cloudflare sẽ trả về đường dẫn dạng:
   `https://subvideo-pay.<ten-cua-ban>.workers.dev`
5. Đặt mã bí mật Webhook `SEPAY_API_KEY` (tự nghĩ ra 1 chuỗi dài bất kỳ, vd: `sv_sepay_9834kjhdf...`):
   ```bash
   npx wrangler secret put SEPAY_API_KEY
   ```

---

## Bước 3: Nối Webhook SePay tới Worker (2 phút)
Quay lại trang **SePay → Tích hợp WebHooks → Thêm WebHook**:
- **Sự kiện**: `Có tiền vào`
- **URL Webhook**: `https://subvideo-pay.<ten-cua-ban>.workers.dev/api/webhook/sepay`
- **Kiểu chứng thực**: `API Key` → nhập đúng chuỗi `SEPAY_API_KEY` bạn đặt ở Bước 2.
- **Request Content Type**: `application/json`
- Bấm **Lưu**.

---

## Bước 4: Gắn URL Worker vào tiện ích SubVideo
1. Mở `extension/src/background.js` → điền đường dẫn Worker vào hằng số `VIETQR_API_BASE` (không có dấu `/` ở cuối).
2. Mở `extension/manifest.json` → đảm bảo host `https://*.workers.dev/*` (hoặc đúng domain Worker của bạn) nằm trong `host_permissions`.
3. Kiểm tra nhanh bằng trình duyệt: mở `https://subvideo-pay.<ten-cua-ban>.workers.dev/health` → thấy `{"ok":true,"configured":true,...}` là hoàn tất 100%!
