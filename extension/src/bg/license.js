// Xác thực bản quyền SubVideo Pro (Gumroad + VietQR Cloudflare Worker).

async function getOrCreateDeviceId() {
  const stored = await chrome.storage.local.get(["subvideoDeviceId"]);
  if (stored.subvideoDeviceId && typeof stored.subvideoDeviceId === "string") {
    return stored.subvideoDeviceId;
  }
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  const id = `dv_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
  await chrome.storage.local.set({ subvideoDeviceId: id });
  return id;
}

async function verifyGumroadKey(rawKey, { incrementUses = true } = {}) {
  const licenseKey = String(rawKey || "").trim();
  if (!licenseKey || licenseKey.length < 8) {
    return { ok: false, error: "Vui lòng nhập đúng mã License Key nhận từ Gumroad." };
  }

  const form = new URLSearchParams();
  form.set("product_id", GUMROAD_PRODUCT_ID);
  form.set("license_key", licenseKey);
  form.set("increment_uses_count", incrementUses ? "true" : "false");

  let resp;
  try {
    resp = await fetch("https://api.gumroad.com/v2/licenses/verify", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
  } catch (err) {
    return {
      ok: false,
      networkError: true,
      error: `Không kết nối được máy chủ xác thực Gumroad: ${err.message || err}`,
    };
  }

  let data = null;
  try {
    data = await resp.json();
  } catch (_e) {
    return { ok: false, error: `Phản hồi từ Gumroad không hợp lệ (HTTP ${resp.status}).` };
  }

  if (!data || !data.success) {
    return {
      ok: false,
      invalid: true,
      error: (data && data.message) || "Mã License Key không hợp lệ hoặc không thuộc SubVideo Pro.",
    };
  }

  const purchase = data.purchase || {};
  if (purchase.refunded || purchase.chargebacked || purchase.disputed) {
    return {
      ok: false,
      invalid: true,
      error: "Mã License Key này đã bị hoàn tiền hoặc vô hiệu hóa.",
    };
  }

  const uses = Number(data.uses) || 1;
  if (incrementUses && uses > MAX_LICENSE_USES) {
    return {
      ok: false,
      invalid: true,
      error: `Mã License Key đã vượt quá giới hạn kích hoạt (${MAX_LICENSE_USES} thiết bị).`,
    };
  }

  const licenseObj = {
    active: true,
    key: licenseKey,
    keyMasked: maskLicenseKey(licenseKey),
    email: String(purchase.email || ""),
    verifiedAt: Date.now(),
    uses,
  };
  await chrome.storage.local.set({ proLicense: licenseObj });
  return { ok: true, isPro: true, proLicense: licenseObj };
}

async function verifyVietQrKey(rawKey, { incrementUses = true } = {}) {
  const licenseKey = String(rawKey || "").trim().toUpperCase();
  const base = getVietQrApiBase();
  if (!base) {
    return {
      ok: false,
      error: "Chưa cấu hình máy chủ VietQR (VIETQR_API_BASE). Hãy deploy payment-worker lên Cloudflare trước.",
    };
  }

  const deviceId = await getOrCreateDeviceId();
  let resp;
  try {
    resp = await fetch(`${base}/api/license/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ licenseKey, deviceId, incrementUses }),
    });
  } catch (err) {
    return {
      ok: false,
      networkError: true,
      error: `Không kết nối được máy chủ xác thực VietQR: ${err.message || err}`,
    };
  }

  let data = null;
  try {
    data = await resp.json();
  } catch (_e) {
    return { ok: false, error: `Phản hồi máy chủ VietQR không hợp lệ (HTTP ${resp.status}).` };
  }

  if (!resp.ok || !data || !data.ok || !data.active) {
    return {
      ok: false,
      invalid: resp.status === 403 || resp.status === 404 || Boolean(data && data.revoked),
      error: (data && data.error) || "Mã bản quyền VietQR không hợp lệ.",
    };
  }

  const licenseObj = {
    active: true,
    provider: "vietqr",
    key: licenseKey,
    keyMasked: data.keyMasked || maskLicenseKey(licenseKey),
    email: data.orderCode ? `VietQR · ${data.orderCode}` : "VietQR",
    verifiedAt: Date.now(),
    uses: Number(data.uses) || 1,
  };
  await chrome.storage.local.set({ proLicense: licenseObj });
  return { ok: true, isPro: true, proLicense: licenseObj };
}

async function verifyProLicenseKey(rawKey, opts = { incrementUses: true }) {
  if (isVietQrKey(rawKey)) {
    return verifyVietQrKey(rawKey, opts);
  }
  return verifyGumroadKey(rawKey, opts);
}

async function createVietQrOrder() {
  const base = getVietQrApiBase();
  if (!base) {
    return {
      ok: false,
      notConfigured: true,
      error:
        "Thanh toán VietQR tự động chưa được gắn URL Cloudflare Worker. Chủ tiện ích hãy deploy thư mục payment-worker/ rồi dán URL vào VIETQR_API_BASE.",
    };
  }

  const deviceId = await getOrCreateDeviceId();
  try {
    const resp = await fetch(`${base}/api/orders/create`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deviceId }),
    });
    const data = await resp.json().catch(() => null);
    if (!resp.ok || !data || !data.ok) {
      return { ok: false, error: (data && data.error) || `Không tạo được đơn VietQR (HTTP ${resp.status}).` };
    }
    return data;
  } catch (err) {
    return { ok: false, error: `Lỗi kết nối máy chủ VietQR: ${err.message || err}` };
  }
}

async function checkVietQrOrder(orderCode) {
  const base = getVietQrApiBase();
  if (!base) return { ok: false, notConfigured: true, error: "Chưa cấu hình máy chủ VietQR." };
  const code = String(orderCode || "").trim().toUpperCase();
  if (!code) return { ok: false, error: "Thiếu mã đơn hàng." };

  const deviceId = await getOrCreateDeviceId();
  try {
    const resp = await fetch(`${base}/api/orders/status?code=${encodeURIComponent(code)}`, {
      headers: { "X-SubVideo-Device-Id": deviceId },
    });
    const data = await resp.json().catch(() => null);
    if (!resp.ok || !data || !data.ok) {
      return { ok: false, error: (data && data.error) || `Lỗi kiểm tra đơn (HTTP ${resp.status}).` };
    }
    return data;
  } catch (err) {
    return { ok: false, error: `Lỗi kết nối máy chủ VietQR: ${err.message || err}` };
  }
}

async function refreshProLicenseIfNeeded() {
  try {
    const stored = await chrome.storage.local.get(["proLicense"]);
    const lic = stored.proLicense;
    if (!lic || !lic.active || !lic.key) return;
    const verifiedAt = Number(lic.verifiedAt) || 0;
    const ageMs = Date.now() - verifiedAt;
    if (ageMs >= -5 * 60 * 1000 && ageMs < 24 * 60 * 60 * 1000) return;

    const res = await verifyProLicenseKey(lic.key, { incrementUses: false });
    if (!res.ok && res.invalid) {
      await chrome.storage.local.set({
        proLicense: null,
        bilingual: false,
        dubbingEnabled: false,
        prefetchMode: "1m",
      });
    }
  } catch (_e) {}
}
