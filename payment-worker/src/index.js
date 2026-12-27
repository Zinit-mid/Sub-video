/**
 * SubVideo VietQR Automatic Payment Worker (Cloudflare Workers + KV + SePay Webhook)
 *
 * Endpoints:
 *  - GET  /health
 *  - POST /api/orders/create        -> Tạo mã đơn SVPROxxxxxx + link ảnh QR SePay/VietQR
 *  - GET  /api/orders/status?code=  -> Extension hỏi trạng thái đơn (pending / paid + licenseKey)
 *  - POST /api/webhook/sepay        -> Nhận webhook tự động từ SePay khi tiền vào tài khoản
 *  - POST /api/license/verify       -> Xác thực key SVVN-XXXX-XXXX-XXXX-XXXX (tối đa 5 thiết bị)
 */

const ORDER_TTL_SECONDS = 3600; // Lưu đơn chờ 60 phút trong KV
const ORDER_EXPIRE_MS = 15 * 60 * 1000; // Hiển thị đếm ngược 15 phút trên trang thanh toán
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // Bỏ 0/O/1/I tránh gõ nhầm

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-SubVideo-Device-Id",
    "Content-Type": "application/json; charset=utf-8",
  };
}

function timingSafeEqualStr(a, b) {
  const enc = new TextEncoder();
  const ba = enc.encode(String(a || ""));
  const bb = enc.encode(String(b || ""));
  const len = Math.max(ba.length, bb.length);
  let diff = ba.length ^ bb.length;
  for (let i = 0; i < len; i += 1) {
    diff |= (ba[i] || 0) ^ (bb[i] || 0);
  }
  return diff === 0;
}

function jsonResp(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: corsHeaders() });
}

function randomChars(len) {
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < len; i += 1) {
    out += ALPHABET[bytes[i] % ALPHABET.length];
  }
  return out;
}

function generateOrderCode(prefix) {
  const cleanPrefix = String(prefix || "SVPRO").toUpperCase().replace(/[^A-Z0-9]/g, "") || "SVPRO";
  return `${cleanPrefix}${randomChars(6)}`;
}

function generateLicenseKey() {
  return `SVVN-${randomChars(4)}-${randomChars(4)}-${randomChars(4)}-${randomChars(4)}`;
}

function maskKey(key) {
  const s = String(key || "").trim();
  if (s.length <= 10) return "****";
  return `${s.slice(0, 9)}••••${s.slice(-4)}`;
}

function buildQrUrl(bankCode, bankAccount, amount, orderCode) {
  const params = new URLSearchParams({
    acc: bankAccount,
    bank: bankCode,
    amount: String(amount),
    des: orderCode,
    template: "compact",
  });
  return `https://qr.sepay.vn/img?${params.toString()}`;
}

function getConfig(env) {
  const bankCode = String(env.BANK_CODE || "").trim().toUpperCase();
  const bankAccount = String(env.BANK_ACCOUNT || "").trim();
  const bankOwner = String(env.BANK_OWNER || "").trim();
  const priceVnd = Math.max(1000, parseInt(env.PRO_PRICE_VND || "75000", 10) || 75000);
  const orderPrefix = String(env.ORDER_PREFIX || "SVPRO").trim().toUpperCase().replace(/[^A-Z0-9]/g, "") || "SVPRO";
  const maxUses = Math.max(1, parseInt(env.MAX_LICENSE_USES || "5", 10) || 5);
  const sepayApiKey = String(env.SEPAY_API_KEY || "").trim();
  const configured = Boolean(
    bankCode &&
      bankAccount &&
      !bankAccount.startsWith("REPLACE_") &&
      bankOwner &&
      !bankOwner.startsWith("REPLACE_")
  );
  return { bankCode, bankAccount, bankOwner, priceVnd, orderPrefix, maxUses, sepayApiKey, configured };
}

async function handleCreateOrder(request, env) {
  const cfg = getConfig(env);
  if (!cfg.configured) {
    return jsonResp(
      { ok: false, error: "Máy chủ VietQR chưa cấu hình số tài khoản ngân hàng." },
      503
    );
  }
  if (!env.SUBVIDEO_KV) {
    return jsonResp({ ok: false, error: "Thiếu KV Namespace SUBVIDEO_KV." }, 503);
  }

  let body = {};
  try {
    body = await request.json();
  } catch (_e) {}

  let orderCode = generateOrderCode(cfg.orderPrefix);
  for (let i = 0; i < 3; i += 1) {
    const existing = await env.SUBVIDEO_KV.get(`order:${orderCode}`);
    if (!existing) break;
    orderCode = generateOrderCode(cfg.orderPrefix);
  }

  const now = Date.now();
  const orderData = {
    orderCode,
    status: "pending",
    amount: cfg.priceVnd,
    createdAt: now,
    expiresAt: now + ORDER_EXPIRE_MS,
    deviceId: String(body.deviceId || "").trim().slice(0, 64),
    licenseKey: null,
    paidAt: null,
  };

  await env.SUBVIDEO_KV.put(`order:${orderCode}`, JSON.stringify(orderData), {
    expirationTtl: ORDER_TTL_SECONDS,
  });

  return jsonResp({
    ok: true,
    orderCode,
    amount: cfg.priceVnd,
    bankCode: cfg.bankCode,
    bankAccount: cfg.bankAccount,
    bankOwner: cfg.bankOwner,
    qrUrl: buildQrUrl(cfg.bankCode, cfg.bankAccount, cfg.priceVnd, orderCode),
    expiresAt: orderData.expiresAt,
  });
}

async function handleOrderStatus(request, url, env) {
  if (!env.SUBVIDEO_KV) {
    return jsonResp({ ok: false, error: "Thiếu KV Namespace SUBVIDEO_KV." }, 503);
  }
  const code = String(url.searchParams.get("code") || "").trim().toUpperCase();
  if (!code || !/^[A-Z0-9]{6,20}$/.test(code)) {
    return jsonResp({ ok: false, error: "Mã đơn hàng không hợp lệ." }, 400);
  }

  const raw = await env.SUBVIDEO_KV.get(`order:${code}`);
  if (!raw) {
    return jsonResp({ ok: true, status: "expired" });
  }

  const order = JSON.parse(raw);
  const reqDeviceId = String(
    request.headers.get("X-SubVideo-Device-Id") || url.searchParams.get("deviceId") || ""
  )
    .trim()
    .slice(0, 64);

  if (order.deviceId && (!reqDeviceId || !timingSafeEqualStr(order.deviceId, reqDeviceId))) {
    return jsonResp({ ok: false, error: "Thiết bị không khớp đơn hàng này." }, 403);
  }

  if (order.status === "paid" && order.licenseKey) {
    return jsonResp({
      ok: true,
      status: "paid",
      orderCode: order.orderCode,
      licenseKey: order.licenseKey,
      paidAt: order.paidAt,
    });
  }

  if (Date.now() > Number(order.expiresAt || 0)) {
    return jsonResp({ ok: true, status: "expired", orderCode: order.orderCode });
  }

  return jsonResp({
    ok: true,
    status: "pending",
    orderCode: order.orderCode,
    expiresAt: order.expiresAt,
  });
}

async function handleSepayWebhook(request, env) {
  const cfg = getConfig(env);
  if (!env.SUBVIDEO_KV) {
    return jsonResp({ success: false, message: "KV missing" }, 500);
  }

  // Bắt buộc cấu hình SEPAY_API_KEY (fail-closed) để ngăn giả mạo webhook
  if (!cfg.sepayApiKey) {
    return jsonResp({ success: false, message: "Webhook secret not configured" }, 503);
  }

  // Xác thực Authorization header từ SePay: "Apikey <SEPAY_API_KEY>" bằng so sánh constant-time
  const auth = String(request.headers.get("Authorization") || "").trim();
  const expected = `Apikey ${cfg.sepayApiKey}`;
  if (!timingSafeEqualStr(auth, expected)) {
    return jsonResp({ success: false, message: "Unauthorized" }, 401);
  }

  let payload;
  try {
    payload = await request.json();
  } catch (_e) {
    return jsonResp({ success: false, message: "Invalid JSON" }, 400);
  }

  // Chỉ xử lý giao dịch tiền VÀO
  const transferType = String(payload.transferType || "").toLowerCase();
  if (transferType !== "in") {
    return jsonResp({ success: true, ignored: "not_incoming" });
  }

  // Kiểm tra đúng số tài khoản nhận (nếu SePay gửi kèm)
  const incomingAcc = String(payload.accountNumber || "").replace(/\s+/g, "");
  const expectedAcc = cfg.bankAccount.replace(/\s+/g, "");
  if (incomingAcc && expectedAcc && incomingAcc !== expectedAcc) {
    return jsonResp({ success: true, ignored: "account_mismatch" });
  }

  // Chống xử lý trùng lặp theo mã giao dịch SePay
  const sepayTxId = payload.id != null && String(payload.id).trim() ? String(payload.id).trim() : "";
  if (sepayTxId) {
    const seenTx = await env.SUBVIDEO_KV.get(`sepay_tx:${sepayTxId}`);
    if (seenTx) {
      return jsonResp({ success: true, duplicate: true, sepayId: sepayTxId });
    }
  }

  const amount = Number(payload.transferAmount || 0);
  if (!Number.isFinite(amount) || amount <= 0) {
    return jsonResp({ success: true, ignored: "invalid_amount", amount });
  }

  const haystack = `${payload.code || ""} ${payload.content || ""} ${payload.description || ""}`.toUpperCase();
  const re = new RegExp(`\\b${cfg.orderPrefix}[A-Z0-9]{6}\\b`);
  const match = haystack.match(re);
  if (!match) {
    return jsonResp({ success: true, ignored: "no_order_code" });
  }

  const orderCode = match[0];
  const orderKey = `order:${orderCode}`;
  const rawOrder = await env.SUBVIDEO_KV.get(orderKey);
  if (!rawOrder) {
    return jsonResp({ success: true, ignored: "order_not_found", orderCode });
  }

  const order = JSON.parse(rawOrder);
  const requiredAmount = Math.max(1000, Number(order.amount || cfg.priceVnd));
  if (amount < requiredAmount) {
    return jsonResp({ success: true, ignored: "amount_too_low", amount, requiredAmount });
  }

  if (order.status === "paid" && order.licenseKey) {
    return jsonResp({ success: true, duplicate: true, orderCode });
  }

  const licenseKey = generateLicenseKey();
  const now = Date.now();
  const licenseRecord = {
    active: true,
    key: licenseKey,
    keyMasked: maskKey(licenseKey),
    orderCode,
    amount,
    sepayId: payload.id || null,
    referenceCode: payload.referenceCode || "",
    createdAt: now,
    maxUses: cfg.maxUses,
    devices: [],
  };

  // Lưu vĩnh viễn bản quyền trong KV (không đặt TTL)
  await env.SUBVIDEO_KV.put(`lic:${licenseKey}`, JSON.stringify(licenseRecord));

  if (sepayTxId) {
    await env.SUBVIDEO_KV.put(`sepay_tx:${sepayTxId}`, orderCode, { expirationTtl: 30 * 86400 });
  }

  // Cập nhật đơn hàng để Extension đang mở nhận được ngay (giữ 24 giờ để khách kịp chép key)
  order.status = "paid";
  order.licenseKey = licenseKey;
  order.paidAt = now;
  order.paidAmount = amount;
  await env.SUBVIDEO_KV.put(orderKey, JSON.stringify(order), { expirationTtl: 86400 });

  return jsonResp({ success: true, orderCode, issued: true });
}

async function handleVerifyLicense(request, env) {
  const cfg = getConfig(env);
  if (!env.SUBVIDEO_KV) {
    return jsonResp({ ok: false, error: "Thiếu KV Namespace SUBVIDEO_KV." }, 503);
  }

  let body = {};
  try {
    body = await request.json();
  } catch (_e) {
    return jsonResp({ ok: false, error: "Yêu cầu không hợp lệ." }, 400);
  }

  const rawKey = String(body.licenseKey || "").trim().toUpperCase();
  const deviceId = String(body.deviceId || "").trim().slice(0, 64);
  const incrementUses = body.incrementUses !== false;

  if (!/^SVVN-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(rawKey)) {
    return jsonResp({ ok: false, error: "Mã bản quyền VietQR không đúng định dạng." }, 400);
  }

  const rawLic = await env.SUBVIDEO_KV.get(`lic:${rawKey}`);
  if (!rawLic) {
    return jsonResp({ ok: false, error: "Mã bản quyền không tồn tại hoặc chưa được kích hoạt." }, 404);
  }

  const lic = JSON.parse(rawLic);
  if (!lic.active) {
    return jsonResp({ ok: false, revoked: true, error: "Mã bản quyền này đã bị thu hồi." }, 403);
  }

  const maxUses = Number(lic.maxUses || cfg.maxUses || 5);
  const devices = Array.isArray(lic.devices) ? lic.devices : [];

  if (incrementUses && deviceId) {
    if (!devices.includes(deviceId)) {
      if (devices.length >= maxUses) {
        return jsonResp(
          {
            ok: false,
            error: `Mã bản quyền đã dùng tối đa ${maxUses} thiết bị.`,
          },
          403
        );
      }
      devices.push(deviceId);
      lic.devices = devices;
      lic.lastVerifiedAt = Date.now();
      await env.SUBVIDEO_KV.put(`lic:${rawKey}`, JSON.stringify(lic));
    }
  }

  return jsonResp({
    ok: true,
    active: true,
    key: rawKey,
    keyMasked: lic.keyMasked || maskKey(rawKey),
    uses: devices.length,
    maxUses,
    orderCode: lic.orderCode || "",
  });
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    if (request.method === "GET" && path === "/health") {
      const cfg = getConfig(env);
      return jsonResp({ ok: true, configured: cfg.configured, priceVnd: cfg.priceVnd, bankCode: cfg.bankCode });
    }
    if (request.method === "POST" && path === "/api/orders/create") {
      return handleCreateOrder(request, env);
    }
    if (request.method === "GET" && path === "/api/orders/status") {
      return handleOrderStatus(request, url, env);
    }
    if (request.method === "POST" && path === "/api/webhook/sepay") {
      return handleSepayWebhook(request, env);
    }
    if (request.method === "POST" && path === "/api/license/verify") {
      return handleVerifyLicense(request, env);
    }

    return jsonResp({ ok: false, error: "Not found" }, 404);
  },
};
