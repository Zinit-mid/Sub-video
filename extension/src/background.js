// Service Worker:
// - Mốc 1: Dịch phụ đề độc lập trong Chrome (Gemini / Claude / Groq / OpenAI / DeepSeek / OpenRouter) + cache IndexedDB.
// - Mốc 2: Gọi máy chủ cục bộ 127.0.0.1 (/tts) khi người dùng bật Lồng tiếng VieNeu-TTS.
// - Mốc 3: Hỗ trợ trang web HTML5 khác (trừ Netflix/DRM) và Whisper trực tiếp (tabCapture + offscreen -> /asr).

const PROVIDERS = {
  gemini: {
    label: "Google Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    defaultModel: "gemini-3.1-flash-lite",
    protocol: "openai",
  },
  claude: {
    label: "Anthropic Claude",
    baseUrl: "https://api.anthropic.com/v1",
    defaultModel: "claude-haiku-4-5-20251001",
    protocol: "anthropic",
  },
  groq: {
    label: "Groq",
    baseUrl: "https://api.groq.com/openai/v1",
    defaultModel: "openai/gpt-oss-20b",
    protocol: "openai",
  },
  openai: {
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4.1-mini",
    protocol: "openai",
  },
  deepseek: {
    label: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-flash",
    protocol: "openai",
  },
  openrouter: {
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "google/gemini-2.5-flash-lite",
    protocol: "openai",
  },
  custom: {
    label: "Tùy chỉnh (OpenAI-compatible)",
    baseUrl: "",
    defaultModel: "",
    protocol: "openai",
  },
};

const DRM_BLOCKED_HOSTS = [
  "netflix.com",
  "disneyplus.com",
  "hbomax.com",
  "max.com",
  "primevideo.com",
  "tv.apple.com",
  "hulu.com",
  "peacocktv.com",
  "paramountplus.com",
  "crunchyroll.com",
  "fptplay.vn",
  "vieon.vn",
  "tv360.vn",
  "kplus.vn",
  "galaxyplay.vn",
  "spotify.com",
];

const TARGET_LANGUAGES = {
  vi: { name: "Tiếng Việt", native: "Tiếng Việt", unit: "âm tiết", ratePerSec: 4.8 },
  en: { name: "English", native: "English", unit: "từ", ratePerSec: 2.8 },
  ja: { name: "Japanese", native: "日本語 (Tiếng Nhật)", unit: "ký tự", ratePerSec: 5.5 },
  ko: { name: "Korean", native: "한국어 (Tiếng Hàn)", unit: "ký tự", ratePerSec: 4.8 },
  zh: { name: "Simplified Chinese", native: "中文 (Tiếng Trung)", unit: "ký tự", ratePerSec: 4.5 },
  fr: { name: "French", native: "Français (Tiếng Pháp)", unit: "từ", ratePerSec: 2.7 },
  de: { name: "German", native: "Deutsch (Tiếng Đức)", unit: "từ", ratePerSec: 2.5 },
  es: { name: "Spanish", native: "Español (Tiếng Tây Ban Nha)", unit: "từ", ratePerSec: 2.9 },
  th: { name: "Thai", native: "ภาษาไทย (Tiếng Thái)", unit: "ký tự", ratePerSec: 12.0 },
};

const GUMROAD_PRODUCT_ID = "Vk4IbRd0NGFDvRNnIWfL0Q==";
const GUMROAD_CHECKOUT_URL = "https://minhloi5.gumroad.com/l/subvideo-pro?wanted=true";
const FREE_TARGET_LANGS = new Set(["vi", "en"]);
const MAX_LICENSE_USES = 5;

const DEFAULT_SETTINGS = {
  provider: "gemini",
  apiKey: "",
  model: "gemini-3.1-flash-lite",
  customBaseUrl: "",
  apiProfiles: [],
  uiLang: "vi",
  targetLang: "vi",
  translationStyle: "auto",
  bilingual: false,
  glossary: [],
  prefetchMode: "1m",
  enabled: false,
  dubbingEnabled: false,
  dubVolume: 1.0,
  duckRatio: 0.2,
  baseSpeed: 1.0,
  offsetMs: 0,
  serverPort: 18765,
  serverToken: "",
  vieneuVoice: "",
  proLicense: null,
};

const DB_NAME = "SubVideoCacheDB";
const DB_VERSION = 1;
const STORE_VIDEOS = "videos";
const MAX_CACHED_VIDEOS = 100;

let dbPromise = null;
let whisperTabId = null;
let liveDocument;
let liveStats = {};
function resetStats(id) {
  liveStats = {id, chunks:0, translated:0, shown:0, status:"Đang kiểm tra quyền và Whisper…"};
}
function sendLive(tabId, payload) {
  if (tabId !== whisperTabId || !liveDocument) return Promise.resolve();
  if (payload.seq != null && payload.seq < lastDisplayedLiveSeq) return Promise.resolve();
  if (payload.type === "SUBVIDEO_LIVE_CAPTION") payload.epoch = clockEpoch;
  if (payload.error) liveStats.error = payload.error;
  if (payload.active) liveStats.status = "Đã bật thu âm, chờ tín hiệu…";
  if (payload.info) liveStats.status = payload.info;
  if (payload.source && !payload.vi) liveStats.status = "Đang dịch…";
  if (payload.vi && payload.final) {
    liveStats.error = "";
    liveStats.translated++;
    liveStats.status = "Đã nhận bản dịch";
  }
  return chrome.tabs.sendMessage(tabId, payload, {documentId:liveDocument}).then(reply => {
    if (payload.vi && payload.final && tabId === whisperTabId) {
      if (reply?.shown) {
        liveStats.shown++;
        liveStats.status = "Đã hiển thị phụ đề";
      } else if (!reply?.queued) liveStats.status = "Đã dịch nhưng chưa hiển thị được trên video";
    }
    return reply;
  }).catch(err => {
    liveStats.error = "Mất kết nối trình phát. Tải lại trang và bật nghe lại.";
    throw err;
  });
}
function liveStatus(tabId, data) {
  return sendLive(tabId, {type:"SUBVIDEO_LIVE_CAPTION", ...data}).catch(() => {});
}
let whisperTitle = "";
let whisperContext = [];
let asrBusy = false;
// Lưu thời điểm tạm nghỉ (cooldown) theo từng profile khi gặp 429/503 quá tải
const profileCooldownUntil = new Map();
const limits = {asr:0, chat:0};
const quota = {};
const liveCache = new Map();
let clockEpoch = 0, aheadUntil = 0;
let sessionId = 0, nextAsr = 0, retryTimer, chatTimer;
const limitsReady = chrome.storage?.session?.get("svRateLimits").then(data => {
  for (const name of ["asr","chat"]) limits[name] = Math.max(limits[name], Number(data?.svRateLimits?.[name]) || 0);
}).catch(() => {});
function retryDelay(resp) {
  const raw = resp.headers?.get("retry-after")?.trim();
  if (!raw) return 60000;
  const delay = /^\d+(\.\d+)?$/.test(raw) ? Number(raw)*1000 : Date.parse(raw)-Date.now();
  return Number.isFinite(delay) && delay>0 ? Math.max(1000,Math.ceil(delay)) : 60000;
}
function noteGroq(kind, resp) {
  const left = resp.headers?.get("x-ratelimit-remaining-requests");
  if (left != null && /^\d+$/.test(left)) quota[kind] = Number(left);
  if (resp.status === 429 || left === "0") {
    let delay = retryDelay(resp);
    const reset = resp.headers?.get("x-ratelimit-reset-requests");
    if (left === "0" && reset) {
      const scale = {d:86400000,h:3600000,m:60000,s:1000,ms:1};
      const resetMs = Array.from(reset.matchAll(/([\d.]+)(ms|d|h|m|s)/g))
        .reduce((sum,m)=>sum+Number(m[1])*scale[m[2]],0);
      if (Number.isFinite(resetMs)) delay = Math.max(delay,resetMs);
    }
    limits[kind] = Math.max(limits[kind],Date.now()+delay);
    void chrome.storage?.session?.set({svRateLimits:{...limits}}).catch(()=>{});
  }
}
function rateError(until) {
  const retryAfterMs = Math.max(1000, until-Date.now());
  return {ok:false,status:429,retryAfterMs,error:"Đã đạt hạn mức. Tự thử lại sau " + Math.ceil(retryAfterMs/1000) + " giây."};
}
function rememberLive(key, value) {
  if (!value) return;
  if (liveCache.size >= 128) liveCache.delete(liveCache.keys().next().value);
  liveCache.set(key,value);
}
function availableAt(p) {
  return Math.max(profileCooldownUntil.get(p.id)||0,p.provider==="groq" ? limits.chat : 0);
}

function isBlockedDrmUrl(rawUrl) {
  try {
    const u = new URL(rawUrl || "");
    if (u.protocol !== "http:" && u.protocol !== "https:") return true;
    const h = u.hostname.toLowerCase();
    return DRM_BLOCKED_HOSTS.some((d) => h === d || h.endsWith(`.${d}`));
  } catch (_e) {
    return true;
  }
}

function isYouTubeUrl(rawUrl) {
  try {
    const u = new URL(rawUrl || "");
    return u.hostname === "www.youtube.com" || u.hostname === "youtube.com";
  } catch (_e) {
    return false;
  }
}

function openCacheDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_VIDEOS)) {
        const store = db.createObjectStore(STORE_VIDEOS, { keyPath: "videoId" });
        store.createIndex("updatedAt", "updatedAt", { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function idbGetVideo(videoId) {
  const db = await openCacheDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_VIDEOS, "readonly");
    const req = tx.objectStore(STORE_VIDEOS).get(videoId);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

async function idbSaveSegments(videoId, { sourceLang, isNativeVi, model, glossaryHash, newSegments }) {
  const db = await openCacheDb();
  const existing = (await idbGetVideo(videoId)) || {
    videoId,
    sourceLang: sourceLang || "",
    isNativeVi: Boolean(isNativeVi),
    model: model || "",
    updatedAt: 0,
    segments: {},
  };

  existing.sourceLang = sourceLang || existing.sourceLang;
  existing.isNativeVi = Boolean(isNativeVi);
  existing.model = model || existing.model;
  existing.glossaryHash = glossaryHash || existing.glossaryHash || "";
  existing.updatedAt = Date.now();
  existing.segments = Object.assign({}, existing.segments, newSegments);

  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_VIDEOS, "readwrite");
    tx.objectStore(STORE_VIDEOS).put(existing);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  await trimOldCacheVideos(db);
}

async function trimOldCacheVideos(db) {
  try {
    const all = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_VIDEOS, "readonly");
      const req = tx.objectStore(STORE_VIDEOS).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
    if (all.length <= MAX_CACHED_VIDEOS) return;
    all.sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0));
    const toDelete = all.slice(0, all.length - MAX_CACHED_VIDEOS);
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_VIDEOS, "readwrite");
      const store = tx.objectStore(STORE_VIDEOS);
      for (const item of toDelete) store.delete(item.videoId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (_e) {}
}

async function idbClearAll() {
  const db = await openCacheDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_VIDEOS, "readwrite");
    tx.objectStore(STORE_VIDEOS).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function idbStats() {
  try {
    const db = await openCacheDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_VIDEOS, "readonly");
      const req = tx.objectStore(STORE_VIDEOS).count();
      req.onsuccess = () => resolve(req.result || 0);
      req.onerror = () => reject(req.error);
    });
  } catch (_e) {
    return 0;
  }
}

function normalizeProfile(raw, idx = 0) {
  const apiKey = typeof raw?.apiKey === "string" ? raw.apiKey.trim() : "";
  let provider = PROVIDERS[raw?.provider] ? raw.provider : "gemini";
  let preset = PROVIDERS[provider];
  let model =
    typeof raw?.model === "string" && raw.model.trim() ? raw.model.trim() : preset.defaultModel;
  const customBaseUrl = typeof raw?.customBaseUrl === "string" ? raw.customBaseUrl.trim() : "";

  if (apiKey.startsWith("gsk_") && provider === "gemini") {
    provider = "groq";
    model = PROVIDERS.groq.defaultModel;
  }
  // Tự bảo vệ nếu dán key Claude mà đang để mặc định Gemini
  if (apiKey.startsWith("sk-ant-") && provider === "gemini") {
    provider = "claude";
    preset = PROVIDERS.claude;
    if (!model || model.startsWith("gemini-")) model = preset.defaultModel;
  }

  return {
    id: typeof raw?.id === "string" && raw.id.trim() ? raw.id.trim() : `p_${idx + 1}`,
    provider,
    apiKey,
    model,
    customBaseUrl,
  };
}

async function getSettings() {
  const stored = await chrome.storage.local.get(Object.keys(DEFAULT_SETTINGS));
  const provider = PROVIDERS[stored.provider] ? stored.provider : DEFAULT_SETTINGS.provider;
  const preset = PROVIDERS[provider];
  const legacyApiKey = typeof stored.apiKey === "string" ? stored.apiKey.trim() : "";
  const legacyModel =
    typeof stored.model === "string" && stored.model.trim()
      ? stored.model.trim()
      : preset.defaultModel;
  const legacyCustomUrl = typeof stored.customBaseUrl === "string" ? stored.customBaseUrl.trim() : "";

  let apiProfiles = [];
  if (Array.isArray(stored.apiProfiles) && stored.apiProfiles.length > 0) {
    apiProfiles = stored.apiProfiles.map((p, idx) => normalizeProfile(p, idx));
  } else if (legacyApiKey) {
    apiProfiles = [
      normalizeProfile(
        {
          id: "p_1",
          provider,
          apiKey: legacyApiKey,
          model: legacyModel,
          customBaseUrl: legacyCustomUrl,
        },
        0
      ),
    ];
  } else {
    apiProfiles = [
      normalizeProfile(
        { id: "p_1", provider: "gemini", apiKey: "", model: PROVIDERS.gemini.defaultModel },
        0
      ),
    ];
  }

  const primary = apiProfiles.find((p) => p.apiKey) || apiProfiles[0];

  const rawLic = stored.proLicense && typeof stored.proLicense === "object" ? stored.proLicense : null;
  const isPro = Boolean(rawLic && rawLic.active && rawLic.key);
  const proLicense = isPro
    ? {
        active: true,
        key: String(rawLic.key),
        keyMasked: String(rawLic.keyMasked || maskLicenseKey(rawLic.key)),
        email: String(rawLic.email || ""),
        verifiedAt: Number(rawLic.verifiedAt) || 0,
        uses: Number(rawLic.uses) || 1,
      }
    : null;

  const rawTargetLang = TARGET_LANGUAGES[stored.targetLang] ? stored.targetLang : "vi";
  const effectiveTargetLang = isPro || FREE_TARGET_LANGS.has(rawTargetLang) ? rawTargetLang : "vi";

  return {
    provider: primary.provider,
    apiKey: primary.apiKey,
    model: primary.model,
    customBaseUrl: primary.customBaseUrl,
    apiProfiles,
    uiLang: TARGET_LANGUAGES[stored.uiLang] ? stored.uiLang : "vi",
    targetLang: effectiveTargetLang,
    translationStyle: ["auto", "movie", "vlog", "formal"].includes(stored.translationStyle)
      ? stored.translationStyle
      : "auto",
    bilingual: isPro ? Boolean(stored.bilingual) : false,
    glossary: Array.isArray(stored.glossary) ? stored.glossary : [],
    prefetchMode:
      isPro && ["1m", "5m", "full"].includes(stored.prefetchMode) ? stored.prefetchMode : "1m",
    enabled: Boolean(stored.enabled),
    dubbingEnabled: isPro ? Boolean(stored.dubbingEnabled) : false,
    dubVolume: stored.dubVolume !== undefined ? Number(stored.dubVolume) : DEFAULT_SETTINGS.dubVolume,
    duckRatio: stored.duckRatio !== undefined ? Number(stored.duckRatio) : DEFAULT_SETTINGS.duckRatio,
    baseSpeed: stored.baseSpeed !== undefined ? Number(stored.baseSpeed) : DEFAULT_SETTINGS.baseSpeed,
    offsetMs: stored.offsetMs !== undefined ? Number(stored.offsetMs) : DEFAULT_SETTINGS.offsetMs,
    serverPort: Number(stored.serverPort) || DEFAULT_SETTINGS.serverPort,
    serverToken: typeof stored.serverToken === "string" ? stored.serverToken.trim() : "",
    vieneuVoice: typeof stored.vieneuVoice === "string" ? stored.vieneuVoice.trim() : "",
    isPro,
    proLicense,
  };
}

function maskLicenseKey(rawKey) {
  const clean = String(rawKey || "").trim();
  if (clean.length <= 12) return "••••";
  return `${clean.slice(0, 8)}-••••-${clean.slice(-8)}`;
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

// Sau khi deploy Cloudflare Worker trong thư mục payment-worker/, dán URL Worker vào đây (không có dấu / cuối):
// Ví dụ: "https://subvideo-pay.minhloi.workers.dev"
const VIETQR_API_BASE = "https://subvideo-pay.minhloi8385.workers.dev";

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

function isVietQrKey(rawKey) {
  return /^SVVN-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/i.test(String(rawKey || "").trim());
}

function getVietQrApiBase() {
  return String(VIETQR_API_BASE || "").trim().replace(/\/+$/, "");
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

  try {
    const resp = await fetch(`${base}/api/orders/status?code=${encodeURIComponent(code)}`);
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
    const ageMs = Date.now() - (Number(lic.verifiedAt) || 0);
    if (ageMs < 24 * 60 * 60 * 1000) return;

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

function resolveProfileConfig(profile) {
  const norm = normalizeProfile(profile);
  const preset = PROVIDERS[norm.provider] || PROVIDERS.gemini;
  const baseUrl = norm.provider === "custom" ? norm.customBaseUrl : preset.baseUrl;
  return {
    id: norm.id,
    provider: norm.provider,
    apiKey: norm.apiKey,
    baseUrl,
    model: norm.model || preset.defaultModel,
    protocol: preset.protocol,
  };
}

function extractJsonArray(rawText) {
  let text = String(rawText || "").trim();
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) text = fence[1].trim();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (_e) {
    const bracket = text.match(/\[[\s\S]*\]/);
    if (!bracket) throw new Error("Phản hồi không chứa mảng JSON hợp lệ.");
    parsed = JSON.parse(bracket[0]);
  }
  if (parsed && !Array.isArray(parsed) && Array.isArray(parsed.items)) {
    parsed = parsed.items;
  }
  if (!Array.isArray(parsed)) throw new Error("Phản hồi không phải mảng JSON.");
  return parsed;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function arrayBufferToBase64(buf) {
  const bytes = new Uint8Array(buf);
  let bin = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  }
  return btoa(bin);
}

function base64ToUint8Array(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

// --- 1. Gọi LLM API dịch trực tiếp từ Chrome ---

const GEMINI_FALLBACK_MODELS = [
  "gemini-2.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemini-2.5-flash",
  "gemini-3-flash-preview",
];

async function callLlmOnce(resolved, apiKey, { systemPrompt, userContent, maxTokens, modelOverride }) {
  const activeModel = modelOverride || resolved.model;
  const cleanBase = resolved.baseUrl.replace(/\/+$/, "");
  let url;
  let headers;
  let body;

  if (resolved.protocol === "anthropic") {
    url = cleanBase.endsWith("/messages") ? cleanBase : `${cleanBase}/messages`;
    headers = {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true",
    };
    body = {
      model: activeModel,
      max_tokens: maxTokens,
      system: systemPrompt,
      messages: [{ role: "user", content: userContent }],
    };
  } else {
    url = cleanBase.endsWith("/chat/completions") ? cleanBase : `${cleanBase}/chat/completions`;
    headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    };
    body = {
      model: activeModel,
      temperature: 0.2,
      max_tokens: maxTokens,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userContent },
      ],
    };
  }

  let resp;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 28000);
  try {
    resp = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    const isTimeout = err && err.name === "AbortError";
    return {
      ok: false,
      retryable: isTimeout,
      status: isTimeout ? 504 : 0,
      error: isTimeout
        ? "API dịch phản hồi quá lâu (>28 giây)."
        : "Không kết nối được tới API dịch. Kiểm tra kết nối Internet.",
    };
  } finally {
    clearTimeout(timer);
  }

  if (resp.status === 401 || resp.status === 403) {
    return {
      ok: false,
      retryable: false,
      status: resp.status,
      error: `API key ${PROVIDERS[resolved.provider]?.label || ""} không hợp lệ hoặc không có quyền dùng model "${activeModel}".`,
    };
  }
  if (resp.status === 404) {
    return {
      ok: false,
      retryable: false,
      status: 404,
      error: `Model "${activeModel}" không tồn tại. Hãy đổi tên model trong popup.`,
    };
  }
  if (resolved.provider === "groq") noteGroq("chat",resp);
  if (resp.status === 429) {
    return rateError(Date.now()+retryDelay(resp));

  }
  if (resp.status === 503 || resp.status === 529 || resp.status >= 500) {
    return {
      ok: false,
      retryable: true,
      overloaded: resp.status === 503 || resp.status === 529,
      status: resp.status,
      error: `Máy chủ ${PROVIDERS[resolved.provider]?.label || "API dịch"} đang quá tải (HTTP ${resp.status}).`,
    };
  }

  const rawText = await resp.text();
  if (!resp.ok) {
    let shortErr = rawText.replace(/\s+/g, " ").slice(0, 220);
    try {
      const errJson = JSON.parse(rawText);
      const msg =
        (errJson.error && errJson.error.message) ||
        (Array.isArray(errJson) && errJson[0]?.error?.message);
      if (msg) shortErr = msg;
    } catch (_e) {}
    return { ok: false, retryable: false, status: resp.status, error: `API dịch từ chối (HTTP ${resp.status}): ${shortErr}` };
  }

  try {
    const data = JSON.parse(rawText);
    let content = "";
    if (resolved.protocol === "anthropic") {
      const blocks = Array.isArray(data.content) ? data.content : [];
      content = blocks.filter((b) => b && b.type === "text").map((b) => b.text || "").join("");
    } else {
      content = data?.choices?.[0]?.message?.content || "";
    }
    return { ok: true, content, model: activeModel, usage: data.usage || {} };
  } catch (_err) {
    return { ok: false, retryable: false, status: 502, error: "Không đọc được JSON từ API dịch." };
  }
}

async function callLlmRaw(cfg, { systemPrompt, userContent, maxTokens = 4096 }) {
  let activeProfiles = (cfg.apiProfiles || [])
    .map((p) => resolveProfileConfig(p))
    .filter((p) => p.apiKey && p.baseUrl && p.model);

  if (activeProfiles.length === 0) {
    return {
      ok: false,
      status: 0,
      error: "Chưa nhập API key dịch trong popup tiện ích SubVideo.",
    };
  }

  if (!cfg.isPro && activeProfiles.length > 1) {
    activeProfiles = activeProfiles.slice(0, 1);
  }

  await limitsReady;
  const ordered = activeProfiles.filter(p => availableAt(p)<=Date.now());
  const hasMultiple = ordered.length > 1;
  const earliest = () => Math.min(...activeProfiles.map(availableAt));
  if (!ordered.length) return rateError(earliest());

  let lastError = null;

  for (const profile of ordered) {
    if (availableAt(profile)>Date.now()) continue;
    // Nếu có API dự phòng khác, chỉ thử nhanh 1 lần rồi chuyển ngay sang API khác khi bị 429/503; nếu chỉ có 1 API thì thử tối đa 3 lần
    const maxAttempts = hasMultiple ? 1 : 3;
    const backoffMs = [1500, 3500];

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const res = await callLlmOnce(profile, profile.apiKey, {
        systemPrompt,
        userContent,
        maxTokens,
      });
      if (res.ok) {
        profileCooldownUntil.delete(profile.id);
        return { ...res, provider: profile.provider, profileId: profile.id };
      }

      lastError = res;
      if (res.status === 429) {
        profileCooldownUntil.set(profile.id,Date.now()+res.retryAfterMs);
        break;
      }

      // Nếu là lỗi quá tải / giới hạn tốc độ / timeout -> đặt cooldown 45s và tự chuyển sang API kế tiếp
      if (res.retryable && res.status !== 429) {
        if (hasMultiple) {
          profileCooldownUntil.set(profile.id, Date.now() + 45000);
          break;
        }
        // Chỉ có 1 API và là Gemini bị 503 -> thử chuyển sang model Gemini khác đang rảnh
        if (profile.provider === "gemini" && res.overloaded && attempt >= 1) {
          for (const altModel of GEMINI_FALLBACK_MODELS) {
            if (altModel === profile.model) continue;
            const altRes = await callLlmOnce(profile, profile.apiKey, {
              systemPrompt,
              userContent,
              maxTokens,
              modelOverride: altModel,
            });
            if (altRes.status === 429) {
              profileCooldownUntil.set(profile.id, Date.now()+altRes.retryAfterMs);
              return altRes;
            }
            if (altRes.ok) return { ...altRes, provider: profile.provider, profileId: profile.id };
          }
        }
        if (attempt < maxAttempts - 1) {
          await sleep(backoffMs[attempt]);
        }
      } else {
        // Lỗi 401/403/404 của riêng profile này -> tạm nghỉ 120s và thử sang API dự phòng khác nếu có
        if (hasMultiple) {
          profileCooldownUntil.set(profile.id, Date.now() + 120000);
          break;
        }
        return res;
      }
    }
  }

  // Nếu tất cả API đều quá tải và trong đó có Gemini bị 503, thử thêm 1 vòng model dự phòng của Gemini
  for (const profile of ordered) {
    if (profile.provider !== "gemini" || availableAt(profile)>Date.now() || !lastError?.overloaded) continue;
    for (const altModel of GEMINI_FALLBACK_MODELS) {
      if (altModel === profile.model) continue;
      const altRes = await callLlmOnce(profile, profile.apiKey, {
        systemPrompt,
        userContent,
        maxTokens,
        modelOverride: altModel,
      });
      if (altRes.status === 429) {
        profileCooldownUntil.set(profile.id, Date.now()+altRes.retryAfterMs);
        lastError = altRes;
        break;
      }
      if (altRes.ok) {
        profileCooldownUntil.delete(profile.id);
        return { ...altRes, provider: profile.provider, profileId: profile.id };
      }
    }
  }

  if (earliest() > Date.now() && (lastError?.status === 429 || activeProfiles.some(p=>p.provider==="groq" && limits.chat>Date.now()))) return rateError(earliest());
  return lastError || { ok: false, status: 503, error: "Tất cả API dịch đều đang quá tải." };
}

const PROMPT_VERSION = "v2";

async function computeGlossaryHash(glossary, translationStyle = "auto") {
  const normalized = Array.from(
    new Set((glossary || []).map((t) => String(t).trim().toLowerCase()).filter(Boolean))
  ).sort();
  const style = String(translationStyle || "auto").trim().toLowerCase();
  const data = new TextEncoder().encode(`${PROMPT_VERSION}::${style}::${normalized.join("|")}`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 12);
}

function buildSystemPrompt(targetLang, langMeta, translationStyle) {
  if (targetLang === "vi") {
    let styleDirective = "";
    if (translationStyle === "movie") {
      styleDirective =
        "- Chế độ ưu tiên: PHIM / HỘI THOẠI ĐỜI THƯỜNG. Ưu tiên xưng hô giàu sắc thái như anh – em, anh – tôi, em – anh, cậu – tớ, ông – tôi, cháu – chú/bác, con – bố/mẹ (hoặc mày – tao khi cãi vã/quá thân). Tuyệt đối tránh dùng 'bạn' trong lời thoại nhân vật.\n";
    } else if (translationStyle === "vlog") {
      styleDirective =
        "- Chế độ ưu tiên: VLOG / REVIEW / CHIA SẺ. Người nói xưng 'mình' (hoặc 'tôi'), gọi khán giả là 'mọi người', 'các bạn' hoặc 'anh em'; giọng gần gũi, đời thường.\n";
    } else if (translationStyle === "formal") {
      styleDirective =
        "- Chế độ ưu tiên: HỌC THUẬT / TIN TỨC / THUYẾT TRÌNH. Dùng văn phong rõ ràng, lịch sự (tôi – quý vị / các bạn / anh chị), giữ chính xác thuật ngữ chuyên môn.\n";
    } else {
      styleDirective =
        "- Chế độ TỰ ĐỘNG THEO NGỮ CẢNH: Dựa vào video_title, previous_context, upcoming_context và mạch thoại trong items để đoán đúng thể loại video và mối quan hệ giữa người nói – người nghe:\n" +
        "  • Phim, drama, anime, tình cảm, hội thoại 2 người: dùng anh – em, anh – tôi, em – anh, cậu – tớ, mình – cậu, ông – tôi, cháu – chú/bác/cô, con – bố/mẹ, ta – ngươi (cổ trang) hoặc mày – tao (thân mật/căng thẳng).\n" +
        "  • Phỏng vấn, podcast, talkshow: dùng anh/chị – em hoặc anh/chị – tôi tùy vai vế.\n" +
        "  • Vlog, hướng dẫn, review một người nói trước ống kính: người nói xưng 'mình' (hoặc 'tôi'), gọi người xem là 'mọi người' / 'anh em' / 'các bạn'.\n" +
        "  • Tin tức, bài giảng trang trọng: dùng tôi – quý vị / các bạn.\n";
    }

    return (
      "Bạn là biên dịch viên phụ đề phim và video tiếng Việt chuyên nghiệp (phong cách tự nhiên như phụ đề rạp/streaming, nói như người Việt ngoài đời).\n" +
      "QUY TẮC BẮT BUỘC:\n" +
      "1. XƯNG HÔ TỰ NHIÊN — KHÔNG DỊCH MÁY 'BẠN – TÔI': Tránh tuyệt đối lối dịch máy móc luôn đổi 'you' thành 'bạn' và 'I' thành 'tôi'. Hãy giữ nhất quán cặp xưng hô xuyên suốt với previous_context.\n" +
      styleDirective +
      "2. LƯỢC CHỦ NGỮ TỰ NHIÊN: Khi ngữ cảnh đã rõ ai đang nói với ai, hãy lược đại từ thừa cho giống khẩu ngữ Việt (VD: 'Are you okay?' -> 'Em ổn không?' hoặc 'Ổn chứ?', KHÔNG dịch cứng 'Bạn có ổn không?'; 'I don't know' -> 'Em không biết' hoặc 'Chịu thôi').\n" +
      "3. DỊCH THEO Ý & GỌN GÀNG: Truyền tải đúng cảm xúc, sắc thái câu gốc, không dịch sát từng chữ (word-for-word). Viết ngắn gọn vừa khung duration_sec (cố gắng không vượt quá max_length).\n" +
      "4. Giữ nguyên các tên riêng và thuật ngữ nằm trong glossary_keep_original.\n" +
      "5. Giữ đúng số lượng câu và đúng id trong items; không gộp hoặc bỏ sót câu nào.\n" +
      '6. CHỈ trả về duy nhất một mảng JSON hợp lệ dạng [{"id": 1, "vi": "..."}], không giải thích, không markdown.'
    );
  }

  return (
    `You are a professional video subtitle localizer. Translate each subtitle line into natural, idiomatic, spoken ${langMeta.name} (${targetLang}) ` +
    `that fits comfortably within duration_sec (aim not to exceed max_length).\n` +
    "Rules:\n" +
    "1. Use video_title, previous_context, and upcoming_context to keep register, pronouns, relationships, and terminology natural and consistent (avoid stiff textbook/literal phrasing).\n" +
    "2. Keep proper nouns and terms in glossary_keep_original unchanged.\n" +
    "3. Preserve exact item count and id; do not merge or skip items.\n" +
    '4. Return ONLY a valid JSON array like [{"id": 1, "vi": "..."}] (always use the key name "vi" for the translated text), with no extra text or markdown.'
  );
}

async function handleTranslate(payload) {
  const cfg = await getSettings();
  const videoId = String(payload.video_id || "").trim();
  const items = Array.isArray(payload.items) ? payload.items : [];
  if (!videoId || items.length === 0) {
    return { ok: false, error: "Thiếu dữ liệu phụ đề cần dịch." };
  }

  const requestedLang = TARGET_LANGUAGES[payload.target_lang]
    ? payload.target_lang
    : cfg.targetLang || "vi";
  if (!cfg.isPro && !FREE_TARGET_LANGS.has(requestedLang)) {
    return { ok: false, requiresPro: true, error: PRO_REQUIRED_ERROR };
  }
  const targetLang = requestedLang;
  const translationStyle = ["auto", "movie", "vlog", "formal"].includes(payload.translation_style)
    ? payload.translation_style
    : cfg.translationStyle || "auto";
  const langMeta = TARGET_LANGUAGES[targetLang] || TARGET_LANGUAGES.vi;
  const cacheVideoKey = videoId === "__live__" ? "__live__" : `${videoId}__${targetLang}`;

  const glossary = Array.isArray(payload.glossary) ? payload.glossary : cfg.glossary;
  const gHash = await computeGlossaryHash(glossary, translationStyle);

  let cachedVideo = null;
  if (cacheVideoKey !== "__live__") {
    try {
      cachedVideo = await idbGetVideo(cacheVideoKey);
    } catch (_e) {}
  }
  const cachedSegs = (cachedVideo && cachedVideo.segments) || {};

  const missing = [];
  const resultsByKey = new Map();

  for (const item of items) {
    const hit = cachedSegs[item.key];
    if (hit && hit.glossaryHash === gHash && hit.vi) {
      resultsByKey.set(item.key, { id: item.id, key: item.key, vi: hit.vi, cached: true });
    } else {
      missing.push(item);
    }
  }

  if (missing.length > 0) {
    const promptItems = missing.map((item) => {
      const durSec = Math.max(1.0, (Number(item.end_ms) - Number(item.start_ms)) / 1000.0);
      const maxBudget = Math.max(5, Math.round(durSec * langMeta.ratePerSec));
      return {
        id: Number(item.id),
        duration_sec: Number(durSec.toFixed(1)),
        max_length: `${maxBudget} ${langMeta.unit}`,
        text: String(item.text || ""),
      };
    });

    const systemPrompt = buildSystemPrompt(targetLang, langMeta, translationStyle);

    const userPayload = {
      video_title: String(payload.video_title || "").slice(0, 200),
      source_lang: String(payload.source_lang || "auto"),
      target_language: `${langMeta.name} (${targetLang})`,
      glossary_keep_original: glossary.map((g) => String(g).trim()).filter(Boolean).slice(0, 80),
      previous_context: (payload.context || []).slice(-8),
      upcoming_context: (payload.upcoming_context || []).slice(0, 4),
      items: promptItems,
    };

    let parsed = null;
    let usedModel = cfg.model;

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const apiRes = await callLlmRaw(cfg, {
        systemPrompt,
        userContent: JSON.stringify(userPayload),
        maxTokens: 4096,
      });
      if (!apiRes.ok) return apiRes;
      usedModel = apiRes.model || usedModel;

      try {
        parsed = extractJsonArray(apiRes.content);
        break;
      } catch (_err) {
        if (attempt === 1) {
          return { ok: false, error: "Phản hồi từ API dịch không đúng định dạng JSON." };
        }
      }
    }

    const byId = new Map();
    const parsedList = Array.isArray(parsed) ? parsed : [];
    for (const entry of parsedList) {
      if (entry && entry.id !== undefined) {
        const translated = entry.vi ?? entry.text ?? entry.translation;
        if (typeof translated === "string") {
          byId.set(Number(entry.id), translated.trim());
        }
      }
    }

    const toStore = {};
    for (let idx = 0; idx < missing.length; idx += 1) {
      const item = missing[idx];
      let vi = byId.get(Number(item.id)) || "";
      if (!vi && parsedList.length === missing.length) {
        const posEntry = parsedList[idx];
        const fallbackText = posEntry && (posEntry.vi ?? posEntry.text ?? posEntry.translation);
        if (typeof fallbackText === "string") {
          vi = fallbackText.trim();
        }
      }
      if (vi) {
        resultsByKey.set(item.key, { id: item.id, key: item.key, vi, cached: false });
        toStore[item.key] = {
          id: item.id,
          startMs: item.start_ms,
          endMs: item.end_ms,
          source: item.text,
          vi,
          glossaryHash: gHash,
        };
      } else {
        resultsByKey.set(item.key, { id: item.id, key: item.key, vi: item.text, cached: false });
      }
    }

    if (Object.keys(toStore).length > 0 && cacheVideoKey !== "__live__") {
      try {
        await idbSaveSegments(cacheVideoKey, {
          sourceLang: payload.source_lang || "auto",
          isNativeVi: false,
          model: usedModel,
          glossaryHash: gHash,
          newSegments: toStore,
        });
      } catch (_e) {}
    }
  }

  return {
    ok: true,
    data: {
      items: items.map((item) => resultsByKey.get(item.key)),
      glossary_hash: gHash,
      target_lang: targetLang,
    },
  };
}

// --- 2. Gọi máy chủ cục bộ 127.0.0.1 (chỉ dùng cho Lồng tiếng VieNeu-TTS & Whisper) ---

const NATIVE_HOST_NAME = "com.subvideo.voice";

function tryNativeEnsureRunning() {
  return new Promise((resolve) => {
    if (!chrome.runtime || typeof chrome.runtime.sendNativeMessage !== "function") {
      resolve({ ok: false });
      return;
    }
    try {
      chrome.runtime.sendNativeMessage(NATIVE_HOST_NAME, { cmd: "ensure_running" }, (resp) => {
        if (chrome.runtime.lastError || !resp || !resp.ok) {
          resolve({ ok: false });
          return;
        }
        resolve({
          ok: true,
          port: Number(resp.port) || 18765,
          token: String(resp.token || "").trim(),
          started: Boolean(resp.started),
        });
      });
    } catch (_e) {
      resolve({ ok: false });
    }
  });
}

async function tryAutoPairLocal(port) {
  try {
    const resp = await fetch(`http://127.0.0.1:${port}/pair`, {
      method: "POST",
      mode: "cors",
      headers: {
        "X-SubVideo-Extension-Id": chrome.runtime.id,
      },
    });
    if (!resp.ok) {
      let errMsg = "";
      try {
        const j = await resp.json();
        if (j && j.error) errMsg = j.error;
      } catch (_e) {}
      return { ok: false, reachable: true, status: resp.status, error: errMsg };
    }
    const data = await resp.json();
    if (data && data.ok && data.token) {
      return { ok: true, reachable: true, token: String(data.token).trim(), port: Number(data.port) || port };
    }
    return { ok: false, reachable: true };
  } catch (_e) {
    return { ok: false, reachable: false };
  }
}

async function autoConnectLocalServer(cfg, { forceWake = false } = {}) {
  let port = cfg.serverPort || 18765;
  let token = cfg.serverToken || "";

  // 1. Nếu chưa cần đánh thức (chỉ thiếu/sai token), thử bắt tay nhanh với máy chủ đang chạy
  if (!forceWake) {
    const paired = await tryAutoPairLocal(port);
    if (paired.ok && paired.token) {
      token = paired.token;
      port = paired.port || port;
      await chrome.storage.local.set({ serverToken: token, serverPort: port });
      return { ok: true, port, token };
    }
    if (paired.reachable) {
      return { ok: false, error: paired.error || "" };
    }
  }

  // 2. Máy chủ chưa chạy hoặc cần đánh thức -> gọi Native Messaging để tự bật ẩn & lấy token
  const native = await tryNativeEnsureRunning();
  if (native.ok && native.token) {
    port = native.port || port;
    token = native.token;
    await chrome.storage.local.set({ serverToken: token, serverPort: port });
    return { ok: true, port, token };
  }

  return { ok: false };
}

async function callLocalServer(
  path,
  { method = "GET", jsonBody = null, binaryBody = null, expectBinary = false, _retried = false } = {}
) {
  let cfg = await getSettings();

  if (!cfg.serverToken) {
    const connected = await autoConnectLocalServer(cfg, { forceWake: false });
    if (connected.ok) {
      cfg = { ...cfg, serverPort: connected.port, serverToken: connected.token };
    } else if (connected.error) {
      return { ok: false, status: 403, error: connected.error, needsManualToken: true };
    } else {
      return {
        ok: false,
        status: 0,
        error: `Máy chủ giọng đọc (127.0.0.1:${cfg.serverPort}) chưa chạy. Nhấp đúp run_server_hidden.vbs hoặc chạy connect_chrome.bat 1 lần để tự bật.`,
      };
    }
  }

  const baseUrl = `http://127.0.0.1:${cfg.serverPort}`;
  const headers = {
    "X-SubVideo-Token": cfg.serverToken,
    "X-SubVideo-Extension-Id": chrome.runtime.id,
  };
  let body;
  if (jsonBody !== null) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(jsonBody);
  } else if (binaryBody !== null) {
    headers["Content-Type"] = "audio/wav";
    body = binaryBody;
  }

  let resp;
  try {
    resp = await fetch(`${baseUrl}${path}`, {
      method,
      mode: "cors",
      headers,
      body,
    });
  } catch (_err) {
    if (!_retried) {
      const woken = await autoConnectLocalServer(cfg, { forceWake: true });
      if (woken.ok) {
        return callLocalServer(path, { method, jsonBody, binaryBody, expectBinary, _retried: true });
      }
    }
    return {
      ok: false,
      status: 0,
      error: `Máy chủ giọng đọc (127.0.0.1:${cfg.serverPort}) chưa chạy. Nhấp đúp run_server_hidden.vbs hoặc chạy connect_chrome.bat 1 lần để tự bật.`,
    };
  }

  // Nếu token cũ bị lệch (ví dụ vừa dời thư mục hoặc đổi máy), tự ghép nối lại 1 lần
  if (resp.status === 401 && !_retried) {
    const refreshed = await autoConnectLocalServer(cfg, { forceWake: false });
    if (refreshed.ok) {
      return callLocalServer(path, { method, jsonBody, binaryBody, expectBinary, _retried: true });
    }
  }

  if (!resp.ok) {
    let errMsg = `Máy chủ cục bộ báo lỗi HTTP ${resp.status}.`;
    try {
      const j = await resp.json();
      if (j && j.error) errMsg = j.error;
    } catch (_e) {}
    return { ok: false, status: resp.status, error: errMsg, needsManualToken: resp.status === 401 || resp.status === 403 };
  }

  if (expectBinary) {
    const buf = await resp.arrayBuffer();
    let decodedVoice = resp.headers.get("X-SubVideo-Voice") || "";
    try {
      decodedVoice = decodeURIComponent(decodedVoice);
    } catch (_e) {}
    return {
      ok: true,
      status: resp.status,
      wavBase64: arrayBufferToBase64(buf),
      durationMs: Number(resp.headers.get("X-SubVideo-Duration-Ms")) || 0,
      cached: resp.headers.get("X-SubVideo-Cached") === "1",
      voice: decodedVoice,
    };
  }

  try {
    const data = await resp.json();
    return { ok: true, status: resp.status, data };
  } catch (_e) {
    return { ok: false, status: 502, error: "Phản hồi từ máy chủ cục bộ không hợp lệ." };
  }
}

// --- 3. Tiêm script cho trang web khác (Mốc 3.1) & Quản lý Whisper (Mốc 3.2) ---

const PRO_REQUIRED_ERROR =
  "Tính năng này dành cho SubVideo Pro ($2.99 trọn đời). Mở popup tiện ích để nâng cấp hoặc nhập License Key.";

async function injectGenericIntoTab(tab) {
  if (!tab || !tab.id || !tab.url) {
    return { ok: false, error: "Không xác định được tab hiện tại." };
  }
  if (isBlockedDrmUrl(tab.url)) {
    return {
      ok: false,
      error: "Không hỗ trợ Netflix và các trang có chống sao chép (DRM) hoặc trang hệ thống Chrome.",
    };
  }
  if (isYouTubeUrl(tab.url)) {
    return { ok: true, isYouTube: true };
  }
  const cfg = await getSettings();
  if (!cfg.isPro) {
    return { ok: false, requiresPro: true, error: PRO_REQUIRED_ERROR };
  }

  const frame = await locatePlayer(tab);
  if (!frame.ok) return frame;
  const target = { tabId: tab.id, documentIds: [frame.documentId] };
  await chrome.scripting.insertCSS({ target, files: ["src/styles.css"] });
  await chrome.scripting.executeScript({ target, files: [
    "src/i18n.js", "src/subtitle_merger.js", "src/audio_sync.js",
    "src/overlay.js", "src/timing.js", "src/generic_video.js"
  ] });
  return frame;
}

async function locatePlayer(tab, wait = true) {
  for (let i = 0; i < (wait ? 30 : 1); i++) {
    const frames = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: !isYouTubeUrl(tab.url) }, files: ["src/video_probe.js"]
    });
    if (frames.some(f => f.result?.protectedMedia ||
        (f.result?.score >= 0 && isBlockedDrmUrl(f.result.url)))) {
      return { ok: false, error: "Không hỗ trợ video được bảo vệ (DRM)." };
    }
    const best = frames.filter(f => f.result?.score >= 0)
      .sort((a,b) => b.result.score - a.result.score)[0];
    if (best) return { ok: true, documentId: best.documentId };
    if (wait) await new Promise(resolve => setTimeout(resolve, 500));
  }
  return { ok: false, error: "Chưa tìm thấy video. Hãy phát video hoặc mở trực tiếp trang của trình phát nhúng rồi thử lại." };
}

async function activatePage(tab, auto) {
  const frame = await injectGenericIntoTab(tab);
  if (!frame.ok) return frame;
  if (frame.isYouTube && !auto) return frame;
  if (frame.isYouTube) {
    const found = await locatePlayer(tab);
    if (!found.ok) return found;
    frame.documentId = found.documentId;
  }
  const key = "auto:" + tab.id;
  await chrome.storage.session.set({ [key]: auto ? frame.documentId : null });
  const reply = await chrome.tabs.sendMessage(tab.id, { type: "SV_ACTIVATE", auto },
    { documentId: frame.documentId });
  if (!reply?.ok) throw Error("Hãy tải lại trang video rồi thử lại.");
  return { ...frame, auto };
}

let starting = false;
async function beginListening(tab, doc) {
  if (starting) return { ok: false, error: "Đang khởi động Whisper." };
  starting = true;
  resetStats(tab?.id);
  try {
    const result = await startWhisperForTab(tab, doc);
    if (!result.ok) liveStats.error = result.error;
    return result;
  } catch (err) {
    liveStats.error = err.message;
    throw err;
  }
  finally { starting = false; }
}

async function ensureOffscreenDocument() {
  const path = "offscreen/offscreen.html";
  if (typeof chrome.runtime.getContexts === "function") {
    const existing = await chrome.runtime.getContexts({
      contextTypes: ["OFFSCREEN_DOCUMENT"],
      documentUrls: [chrome.runtime.getURL(path)],
    });
    if (existing.length > 0) return;
  }
  await chrome.offscreen.createDocument({
    url: path,
    reasons: ["USER_MEDIA"],
    justification: "Thu âm thanh tab để nhận dạng giọng nói bằng Whisper cục bộ cho video không có phụ đề.",
  });
}

async function stopWhisper() {
  clockEpoch = 0;
  aheadUntil = 0;
  sessionId++;
  if (retryTimer) clearTimeout(retryTimer);
  if (chatTimer) clearTimeout(chatTimer);
  retryTimer = chatTimer = null;
  liveCache.clear();
  const prevTab = whisperTabId;
  whisperTabId = null;
  pendingAsrChunk = null;
  whisperContext = [];
  asrBusy = false;

  try {
    await chrome.runtime.sendMessage({
      target: "offscreen",
      type: "SUBVIDEO_OFFSCREEN_STOP",
    });
  } catch (_e) {}

  try {
    await chrome.offscreen.closeDocument();
  } catch (_e) {}

  if (prevTab) {
    try {
      await chrome.tabs.sendMessage(prevTab, { type: "SUBVIDEO_WHISPER_STATE", active: false }, {documentId:liveDocument});
    } catch (_e) {}
  }
  return { ok: true, active: false };
}

async function startWhisperForTab(tab, doc) {
  if (!tab || !tab.id || !tab.url) {
    return { ok: false, error: "Không tìm thấy tab đang mở." };
  }
  if (isBlockedDrmUrl(tab.url)) {
    return {
      ok: false,
      error: "Không hỗ trợ Whisper trên Netflix / trang chống sao chép (DRM) hoặc trang hệ thống.",
    };
  }
  const cfg = await getSettings();
  if (!cfg.isPro) {
    return { ok: false, requiresPro: true, error: PRO_REQUIRED_ERROR };
  }

  // Ưu tiên Groq BYOK (chạy thẳng trên Chrome, không cần cài công cụ Windows)
  const groqKey = findGroqApiKey(cfg);
  let selectedMode = groqKey ? "groq" : "local";

  await limitsReady;
  if (groqKey && Date.now() >= limits.asr) {
    const check = await fetch("https://api.groq.com/openai/v1/models/whisper-large-v3-turbo", {
      headers: { Authorization: "Bearer " + groqKey }, signal: AbortSignal.timeout(9000)
    });
    if (check.status === 429) noteGroq("asr",check);
    if (!check.ok && ![404,405,429].includes(check.status)) return { ok: false, error: "Groq Whisper HTTP " + check.status +
      ([401,403].includes(check.status) ? " — kiểm tra khóa và quyền dùng mô hình." :
       check.status === 429 ? " — đã chạm giới hạn, hãy thử lại sau." : " — không kiểm tra được mô hình.") };
  }
  if (selectedMode === "local") {
    // Fallback sang máy chủ cục bộ nếu người dùng chưa nhập Groq API key
    const health = await callLocalServer("/health");
    if (!health.ok) {
      return {
        ok: false,
        error:
          "Hãy dán 1 API key Groq miễn phí (gsk_...) để nghe & dịch siêu tốc ngay trên Chrome, hoặc cài công cụ SubVideo Voice cục bộ.",
      };
    }
    const wh = (health.data && health.data.whisper) || {};
    if (!wh.installed) {
      const inst = await callLocalServer("/asr/install", { method: "POST" });
      if (!inst.ok) {
        return {
          ok: false,
          error: inst.error || "Không tự cài được Whisper. Hãy nhập Groq API key (miễn phí) hoặc cài lại SubVideo Voice.",
        };
      }
    }
  }

  // Đảm bảo overlay đã gắn trên trang (YouTube đã có sẵn; trang khác thì tiêm generic)
  if (!doc && !isYouTubeUrl(tab.url)) {
    const inj = await injectGenericIntoTab(tab);
    if (!inj.ok) return inj;
    doc = inj.documentId;
  }
  const current = await chrome.tabs.get(tab.id);
  if (!current.active || current.url !== tab.url) throw Error("Tab đã thay đổi, hãy thử lại.");
  const player = await locatePlayer(tab, false); // Recheck DRM after network requests.
  if (!player.ok) return player;
  if (doc && doc !== player.documentId) throw Error("Trình phát đã thay đổi. Hãy bấm dịch lại.");
  doc = player.documentId;

  await stopWhisper();

  let streamId;
  try {
    streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
  } catch (err) {
    return { ok: false, error: `Không lấy được quyền thu âm tab: ${err.message || err}` };
  }

  await ensureOffscreenDocument();
  const started = await chrome.runtime.sendMessage({
    target: "offscreen",
    type: "SUBVIDEO_OFFSCREEN_START",
    cloud: selectedMode === "groq",
    streamId,
    tabId: tab.id,
  });

  if (!started || !started.ok) {
    await stopWhisper();
    return { ok: false, error: (started && started.error) || "Không khởi chạy được thu âm tab." };
  }

  liveDocument = doc;
  whisperTabId = tab.id;
  whisperTitle = tab.title || "";
  whisperContext = [];
  whisperAsrMode = selectedMode;
  lastDisplayedLiveSeq = 0;

  try {
    await sendLive(tab.id, {
      type: "SUBVIDEO_WHISPER_STATE",
      active: true,
      mode: selectedMode,
      vadEngine: started.vadEngine || "silero-v5",
    });
  } catch (err) {
    await stopWhisper();
    throw Error("Không kết nối được trình phát. Tải lại trang rồi thử lại.");
  }

  return { ok: true, active: true, tabId: tab.id, mode: selectedMode, vadEngine: started.vadEngine || "silero-v5" };
}

let whisperAsrMode = "groq";
let pendingAsrChunk = null;
let liveSeqCounter = 0;
let lastDisplayedLiveSeq = 0;

const WHISPER_HALLUCINATION_PATTERNS = [
  /^[\s.,!?…\-–—~*♪♫()[\]{}]+$/,
  /^(thank you|thanks)( very much| so much)?( for watching| for listening| for joining)?[.!?\s]*$/i,
  /^(subtitles?|captions?|translated|transcribed)\s+(by|courtesy of)\b/i,
  /\bamara\.org\b/i,
  /^(please\s+)?(like(\s+and)?\s+)?subscribe[.!?\s]*$/i,
  /^(you|bye|bye-bye|okay|ok|oh|uh|um|hmm|huh|music|applause|laughter)[.!?\s]*$/i,
  /^(\[|\().*(music|applause|laughter|silence|inaudible|nhạc|vỗ tay).*(\]|\))$/i,
  /^(cảm ơn (các bạn |mọi người )?(đã xem|đã theo dõi|đã lắng nghe)|hãy đăng ký kênh|phụ đề bởi)[.!?\s]*$/i,
  /^(ご視聴ありがとうございました|チャンネル登録お願いします|字幕|お疲れ様でした)[。！？.\s]*$/,
  /^(시청해\s*주셔서\s*감사합니다|구독과\s*좋아요|자막)[.!?\s]*$/,
  /^(感谢观看|谢谢观看|请订阅|字幕)[。！？.\s]*$/,
];

function findGroqApiKey(cfg) {
  const list = Array.isArray(cfg && cfg.apiProfiles) ? cfg.apiProfiles : [];
  for (const p of list) {
    const k = String((p && p.apiKey) || "").trim();
    if (!k) continue;
    if (p.provider === "groq" || k.startsWith("gsk_")) return k;
  }
  return "";
}

function isWhisperHallucination(rawText, segments) {
  const text = String(rawText || "").trim();
  if (!text || text.length < 2) return true;

  // Nếu mọi segment từ Whisper verbose_json đều báo không có tiếng người
  if (Array.isArray(segments) && segments.length > 0) {
    const avgNoSpeech =
      segments.reduce((acc, s) => acc + Number((s && s.no_speech_prob) || 0), 0) / segments.length;
    if (avgNoSpeech >= 0.78) return true;
  }

  for (const re of WHISPER_HALLUCINATION_PATTERNS) {
    if (re.test(text)) return true;
  }

  // Lọc câu lặp vô nghĩa kiểu "a a a a a" hoặc "Thank you. Thank you. Thank you."
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length >= 4 && new Set(words).size === 1) return true;

  return false;
}

function normalizeWhisperLangCode(rawLang) {
  const s = String(rawLang || "").trim().toLowerCase();
  const map = {
    vietnamese: "vi",
    english: "en",
    japanese: "ja",
    korean: "ko",
    chinese: "zh",
    french: "fr",
    german: "de",
    spanish: "es",
    thai: "th",
  };
  return map[s] || s;
}

async function transcribeWithGroq(groqKey, wavBytes, webm = false) {
  const form = new FormData();
  const blob = new Blob([wavBytes], { type: webm ? "audio/webm" : "audio/wav" });
  form.append("file", blob, webm ? "speech.webm" : "speech.wav");
  if (webm) form.append("timestamp_granularities[]","segment");
  form.append("model", "whisper-large-v3-turbo");
  form.append("response_format", "verbose_json");
  form.append("temperature", "0");

  const res = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
    method: "POST",
    headers: { Authorization: `Bearer ${groqKey}` },
    body: form,
    signal: AbortSignal.timeout(25000),
  });

  noteGroq("asr",res);
  if (res.status === 429) return rateError(limits.asr);
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    let detail = `Groq Whisper lỗi HTTP ${res.status}`;
    try {
      const parsed = JSON.parse(errText);
      if (parsed && parsed.error && parsed.error.message) detail = parsed.error.message;
    } catch (_e) {}
    return { ok: false, status: res.status, error: detail };
  }

  const data = await res.json();
  return {
    ok: true,
    text: String((data && data.text) || "").trim(),
    language: normalizeWhisperLangCode(data && data.language),
    segments: Array.isArray(data && data.segments) ? data.segments : [],
  };
}

function buildLiveStreamSystemPrompt(targetLang, cfg) {
  const langInfo = TARGET_LANGUAGES[targetLang] || TARGET_LANGUAGES.vi;
  const langName = langInfo.promptName || "Vietnamese";
  const styleHint =
    targetLang === "vi"
      ? "Translate naturally into fluent spoken Vietnamese with context-appropriate pronouns (avoid robotic 'bạn/tôi' unless formal). "
      : `Translate naturally into fluent spoken ${langName}. `;
  const glossaryList = Array.isArray(cfg && cfg.glossary) ? cfg.glossary.filter(Boolean) : [];
  const glossaryNote =
    glossaryList.length > 0 ? `Keep these terms unchanged: ${glossaryList.slice(0, 20).join(", ")}. ` : "";
  const recentCtx = whisperContext
    .slice(-3)
    .map((c) => `- ${c.orig} => ${c.trans}`)
    .join("\n");
  const ctxBlock = recentCtx ? `\nRecent context:\n${recentCtx}\n` : "";

  return (
    `You are a real-time video subtitle translator. ${styleHint}${glossaryNote}` +
    `Output ONLY the translated subtitle line in ${langName}, with no quotes, no explanation, and no prefix.${ctxBlock}`
  );
}

async function streamTranslateWithGroq(groqKey, tabId, seq, text, targetLang, cfg) {
  const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    signal: AbortSignal.timeout(25000),
    method: "POST",
    headers: {
      Authorization: `Bearer ${groqKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: "llama-3.1-8b-instant",
      temperature: 0.2,
      max_tokens: 256,
      stream: true,
      messages: [
        { role: "system", content: buildLiveStreamSystemPrompt(targetLang, cfg) },
        { role: "user", content: text },
      ],
    }),
  });

  noteGroq("chat",res);
  if (!res.ok || !res.body) {
    return { ok: false, status: res.status };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let sseBuffer = "";
  let accumulated = "";
  let lastPushTs = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!whisperTabId || tabId !== whisperTabId || seq < lastDisplayedLiveSeq) {
      try {
        await reader.cancel();
      } catch (_e) {}
      return { ok: true, aborted: true };
    }

    sseBuffer += decoder.decode(value, { stream: true });
    const lines = sseBuffer.split("\n");
    sseBuffer = lines.pop() || "";

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      try {
        const chunk = JSON.parse(payload);
        const delta =
          chunk && chunk.choices && chunk.choices[0] && chunk.choices[0].delta
            ? chunk.choices[0].delta.content
            : "";
        if (delta) {
          accumulated += delta;
          const now = Date.now();
          if (now - lastPushTs >= 45) {
            lastPushTs = now;
            await sendLive(tabId, {
                type: "SUBVIDEO_LIVE_CAPTION",
                source: text,
                vi: accumulated.trim(),
                streaming: true,
                final: false,
              })
              .catch(() => {});
          }
        }
      } catch (_e) {}
    }
  }

  const finalText = accumulated.trim().replace(/^["'“”]+|["'“”]+$/g, "");
  if (!finalText) return { ok: false };
  return { ok: true, text: finalText };
}

async function translateAndDisplayLive(tabId, seq, text, lang) {
  if (!whisperTabId || tabId !== whisperTabId) return;
  try {
    const cfg = await getSettings();
    const targetLang = cfg.targetLang || "vi";

    // Nếu giọng nói gốc đã trùng đúng ngôn ngữ đích thì hiển thị luôn, không dịch lại
    if (lang === targetLang || lang.startsWith(`${targetLang}-`)) {
      if (seq < lastDisplayedLiveSeq) return;
      lastDisplayedLiveSeq = seq;
      whisperContext.push({ orig: text, trans: text });
      if (whisperContext.length > 8) whisperContext = whisperContext.slice(-8);
      await sendLive(tabId, {
        type: "SUBVIDEO_LIVE_CAPTION",
        source: text,
        vi: text,
        streaming: false,
        final: true,
      });
      return;
    }

    if (seq < lastDisplayedLiveSeq) return;
    lastDisplayedLiveSeq = seq;

    // A seek invalidates older responses.
    const cacheKey = JSON.stringify([lang,targetLang,cfg.translationStyle,cfg.glossary,text.trim()]);
    if (liveCache.has(cacheKey)) {
      await sendLive(tabId,{type:"SUBVIDEO_LIVE_CAPTION",source:text,vi:liveCache.get(cacheKey),final:true});
      return;
    }
    // Hiển thị ngay câu gốc lên màn hình trong lúc chờ stream bản dịch
    await sendLive(tabId, {
        type: "SUBVIDEO_LIVE_CAPTION",
        source: text,
        vi: "",
        streaming: true,
        final: false,
      })
      .catch(() => {});

    // Ưu tiên dịch Streaming siêu tốc bằng Groq llama-3.1-8b-instant
    const groqKey = findGroqApiKey(cfg);
    if (groqKey && Date.now() >= limits.chat) {
      const streamRes = await streamTranslateWithGroq(groqKey, tabId, seq, text, targetLang, cfg).catch(() => ({ok:false}));
      if (seq < lastDisplayedLiveSeq || streamRes.aborted || !whisperTabId || tabId !== whisperTabId) return;
      if (streamRes.ok && streamRes.text) {
        if (seq < lastDisplayedLiveSeq) return;
        rememberLive(cacheKey,streamRes.text);
        whisperContext.push({ orig: text, trans: streamRes.text });
        if (whisperContext.length > 8) whisperContext = whisperContext.slice(-8);
        await sendLive(tabId, {
          type: "SUBVIDEO_LIVE_CAPTION",
          source: text,
          vi: streamRes.text,
          streaming: false,
          final: true,
        });
        return;
      }
    }

    // Fallback sang bộ dịch đa API chuẩn nếu không có Groq key hoặc Groq chat tạm lỗi
    const trRes = await handleTranslate({
      video_id: "__live__",
      video_title: whisperTitle,
      source_lang: lang || "auto",
      target_lang: targetLang,
      translation_style: cfg.translationStyle || "auto",
      context: whisperContext,
      items: [{ id: 1, key: `live_${seq}`, start_ms: 0, end_ms: 2500, text }],
    });

    if (!whisperTabId || tabId !== whisperTabId) return;
    if (seq < lastDisplayedLiveSeq) return;
    if (!trRes.ok && trRes.status === 429 && seq === lastDisplayedLiveSeq) {
      const session = sessionId;
      if (chatTimer) clearTimeout(chatTimer);
      chatTimer = setTimeout(() => {
        chatTimer = null;
        if (session === sessionId && seq === lastDisplayedLiveSeq) void translateAndDisplayLive(tabId,seq,text,lang);
      },Math.min(trRes.retryAfterMs || 60000,2147483000));
      await liveStatus(tabId,{info:trRes.error});
      return;
    }
    if (!trRes.ok) {
      await sendLive(tabId, {
        type: "SUBVIDEO_LIVE_CAPTION",
        error: trRes.error || "Lỗi dịch phụ đề Whisper.",
      });
      return;
    }

    if (seq < lastDisplayedLiveSeq) return;
    lastDisplayedLiveSeq = seq;

    const vi = (trRes.data && trRes.data.items && trRes.data.items[0] && trRes.data.items[0].vi) || text;
    if (vi !== text) rememberLive(cacheKey,vi);
    whisperContext.push({ orig: text, trans: vi });
    if (whisperContext.length > 8) whisperContext = whisperContext.slice(-8);

    await sendLive(tabId, {
      type: "SUBVIDEO_LIVE_CAPTION",
      source: text,
      vi,
      streaming: false,
      final: true,
    });
  } catch (err) {
    await liveStatus(tabId, {error:"Lỗi dịch trực tiếp: " + err.message});
  }
}

function timedItems(timing,text,segments) {
  const {start,end,duration} = timing;
  const scale = (end-start)/duration;
  const valid = (segments || []).filter(s=>Number.isFinite(s.start) && Number.isFinite(s.end) &&
    s.start>=0 && s.start<duration && s.end>s.start && String(s.text||"").trim());
  const list = valid.length ? valid : [{start:0,end:duration,text}];
  return list.map((s,i)=>({
    id:i+1,key:"cue_"+i,text:s.text.trim(),
    start_ms:Math.round(1000*(start+s.start*scale)),
    end_ms:Math.round(1000*Math.min(end,start+s.end*scale))
  }));
}

async function translateTimed(tabId,timing,text,segments,lang,session) {
  const items = timedItems(timing,text,segments);
  const cfg = await getSettings();
  if (session!==sessionId || timing.epoch!==clockEpoch) return;
  const target = cfg.targetLang || "vi";
  const key = item=>JSON.stringify([lang,target,cfg.translationStyle,cfg.glossary,item.text]);
  const missing = items.filter(item=>!liveCache.has(key(item)) && lang!==target);
  if (missing.length) {
    const tr = await handleTranslate({video_id:"__live__",target_lang:target,source_lang:lang||"auto",
      translation_style:cfg.translationStyle,items:missing,context:whisperContext});
    if (session!==sessionId || timing.epoch!==clockEpoch) return;
    if (!tr.ok) throw Error(tr.error||"Không nhận được bản dịch.");
    for (const item of missing) {
      const vi = tr.data.items.find(x=>x?.key===item.key)?.vi;
      if (vi) rememberLive(key(item),vi);
    }
  }
  const cues = items.map(item=>({start:item.start_ms/1000,end:item.end_ms/1000,
    source:item.text,vi:liveCache.get(key(item))||item.text}));
  const reply = await sendLive(tabId,{type:"SV_CUES",epoch:timing.epoch,cues});
  if (session===sessionId && reply?.ok) {
    liveStats.translated+=cues.length;
    liveStats.status="Đã đồng bộ theo thời gian video";
    liveStats.error="";
  }
}

function resetClock(epoch) {
  sessionId++;
  clockEpoch = epoch;
  aheadUntil = 0;
  lastDisplayedLiveSeq = ++liveSeqCounter;
  if (retryTimer) clearTimeout(retryTimer);
  if (chatTimer) clearTimeout(chatTimer);
  retryTimer = chatTimer = pendingAsrChunk = null;
  asrBusy = false;
  whisperContext = [];
  void chrome.runtime.sendMessage({target:"offscreen",type:"SV_CLEAR_AUDIO",epoch}).catch(()=>{});
}

async function handleAsrChunk(tabId, wavBase64, timing = null) {
  if (!whisperTabId || tabId !== whisperTabId) return;
  if (asrBusy || retryTimer) {
    if (pendingAsrChunk) liveStats.skipped = (liveStats.skipped||0)+1;
    pendingAsrChunk = { tabId, wavBase64, timing };
    return;
  }
  const session = sessionId;
  asrBusy = true;
  try {
    void liveStatus(tabId, {info:"Đang nhận dạng giọng nói…"});
    const bytes = base64ToUint8Array(wavBase64);
    const cfg = await getSettings();
    const groqKey = findGroqApiKey(cfg);

    let text = "";
    let lang = "";
    let segments = [];

    if (session !== sessionId) return;
    if (whisperAsrMode === "groq") {
      if (!groqKey) throw Error("Hãy lưu lại khóa Groq để tiếp tục nghe.");
      await limitsReady;
      if (session !== sessionId) return;
      const wait = Math.max(limits.asr, nextAsr) - Date.now();
      if (wait>0) {
        if (!pendingAsrChunk) pendingAsrChunk = {tabId,wavBase64,timing};
        retryTimer = setTimeout(() => {
          retryTimer = null;
          if (session === sessionId) drainAudio();
        }, Math.min(wait, 2147483000));
        if (limits.asr>Date.now()) void liveStatus(tabId,{info:rateError(limits.asr).error});
        return;
      }
      nextAsr = Date.now()+4100;
      const groqRes = await transcribeWithGroq(groqKey, bytes, !!timing);
      if (!whisperTabId || tabId !== whisperTabId) return;
      if (session !== sessionId) return;
      if (groqRes.status === 429) {
        if (!pendingAsrChunk) pendingAsrChunk = {tabId,wavBase64,timing};
        return;
      }
      if (!groqRes.ok) {
        await sendLive(tabId, {
          type: "SUBVIDEO_LIVE_CAPTION",
          error: groqRes.error || "Groq Whisper lỗi khi nhận dạng.",
        });
        return;
      }
      text = groqRes.text;
      lang = groqRes.language;
      segments = groqRes.segments;
    } else {
      const asrRes = await callLocalServer("/asr?language=auto", {
        method: "POST",
        binaryBody: bytes,
      });
      if (!whisperTabId || tabId !== whisperTabId) return;
      if (!asrRes.ok) {
        await sendLive(tabId, {
          type: "SUBVIDEO_LIVE_CAPTION",
          error: asrRes.error || "Whisper lỗi khi nhận dạng.",
        });
        return;
      }
      text = String((asrRes.data && asrRes.data.text) || "").trim();
      lang = normalizeWhisperLangCode(asrRes.data && asrRes.data.language);
    }

    if (isWhisperHallucination(text, segments)) {
      void liveStatus(tabId, {info:"Đang chờ lời thoại rõ hơn…"});
      return;
    }

    if (session !== sessionId) return;
    if (timing) {
      void translateTimed(tabId,timing,text,segments,lang,session).catch(err=>{
        if (session === sessionId) {
          aheadUntil = 0;
          void liveStatus(tabId,{error:"Lỗi đồng bộ: "+err.message});
        }
      });
      return;
    }
    liveSeqCounter += 1;
    const seq = liveSeqCounter;
    // Chạy dịch streaming song song để Silero VAD xử lý câu tiếp theo không bị nghẽn
    void translateAndDisplayLive(tabId, seq, text, lang);
  } catch (err) {
    await liveStatus(tabId, {error:"Lỗi nhận dạng Whisper: " + err.message});
  } finally {
    if (session === sessionId) {
      asrBusy = false;
      drainAudio();
    }
  }
}

// Keep only the newest pending audio so recovery does not replay a long backlog.
function drainAudio() {
  if (retryTimer || asrBusy || !pendingAsrChunk) return;
  const next = pendingAsrChunk;
  pendingAsrChunk = null;
  if (whisperTabId === next.tabId) void handleAsrChunk(next.tabId, next.wavBase64, next.timing);
}

chrome.tabs.onUpdated.addListener((id, change) => {
  if (change.status === "loading") {
    void chrome.storage.session.remove("auto:" + id);
    if (id === whisperTabId) void stopWhisper();
  }
});
chrome.tabs.onRemoved.addListener((closedTabId) => {
  void chrome.storage.session.remove("auto:" + closedTabId);
  if (whisperTabId && closedTabId === whisperTabId) {
    void stopWhisper();
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg.type !== "string" || msg.target === "offscreen") return false;

  (async () => {
    switch (msg.type) {
      case "SUBVIDEO_GET_SETTINGS": {
        void refreshProLicenseIfNeeded();
        const settings = await getSettings();
        const cachedVideos = await idbStats();
        sendResponse({
          ok: true,
          settings,
          providers: PROVIDERS,
          targetLanguages: TARGET_LANGUAGES,
          freeTargetLangs: Array.from(FREE_TARGET_LANGS),
          checkoutUrl: GUMROAD_CHECKOUT_URL,
          cachedVideos,
          whisperActive: Boolean(whisperTabId),
          whisperTabId,
          extensionId: chrome.runtime.id,
        });
        return;
      }

      case "SUBVIDEO_ACTIVATE_PRO": {
        const res = await verifyProLicenseKey(msg.licenseKey, { incrementUses: true });
        if (res.ok) {
          const settings = await getSettings();
          sendResponse({ ...res, settings });
        } else {
          sendResponse(res);
        }
        return;
      }

      case "SUBVIDEO_CREATE_VIETQR_ORDER": {
        const res = await createVietQrOrder();
        sendResponse(res);
        return;
      }

      case "SUBVIDEO_CHECK_VIETQR_ORDER": {
        const res = await checkVietQrOrder(msg.orderCode);
        sendResponse(res);
        return;
      }

      case "SUBVIDEO_DEACTIVATE_PRO": {
        await chrome.storage.local.set({
          proLicense: null,
          bilingual: false,
          dubbingEnabled: false,
          prefetchMode: "1m",
        });
        const settings = await getSettings();
        sendResponse({ ok: true, settings });
        return;
      }

      case "SUBVIDEO_SAVE_SETTINGS": {
        const cur = await getSettings();
        const isPro = Boolean(cur.isPro);
        const next = {};
        if (Array.isArray(msg.apiProfiles)) {
          const cleaned = msg.apiProfiles
            .map((p, idx) => normalizeProfile(p, idx))
            .filter((p, idx) => p.apiKey || idx === 0);
          next.apiProfiles = cleaned;
          profileCooldownUntil.clear();
          const primary = cleaned.find((p) => p.apiKey) || cleaned[0];
          if (primary) {
            next.provider = primary.provider;
            next.apiKey = primary.apiKey;
            next.model = primary.model;
            next.customBaseUrl = primary.customBaseUrl;
          }
        }
        if (typeof msg.provider === "string" && PROVIDERS[msg.provider]) next.provider = msg.provider;
        if (typeof msg.apiKey === "string") next.apiKey = msg.apiKey.trim();
        if (typeof msg.model === "string") next.model = msg.model.trim();
        if (typeof msg.customBaseUrl === "string") next.customBaseUrl = msg.customBaseUrl.trim();
        if (typeof msg.uiLang === "string" && TARGET_LANGUAGES[msg.uiLang]) {
          next.uiLang = msg.uiLang;
        }
        if (typeof msg.targetLang === "string" && TARGET_LANGUAGES[msg.targetLang]) {
          if (isPro || FREE_TARGET_LANGS.has(msg.targetLang)) {
            next.targetLang = msg.targetLang;
          }
          if ((next.targetLang || cur.targetLang) !== "vi") {
            next.dubbingEnabled = false;
          }
        }
        if (typeof msg.translationStyle === "string" && ["auto", "movie", "vlog", "formal"].includes(msg.translationStyle)) {
          next.translationStyle = msg.translationStyle;
        }
        if (typeof msg.bilingual === "boolean") {
          next.bilingual = isPro ? msg.bilingual : false;
        }
        if (Array.isArray(msg.glossary)) {
          next.glossary = msg.glossary.map((s) => String(s).trim()).filter(Boolean);
        }
        if (typeof msg.prefetchMode === "string" && ["1m", "5m", "full"].includes(msg.prefetchMode)) {
          next.prefetchMode = isPro ? msg.prefetchMode : "1m";
        }
        if (typeof msg.enabled === "boolean") next.enabled = msg.enabled;
        if (typeof msg.dubbingEnabled === "boolean") {
          next.dubbingEnabled = isPro ? msg.dubbingEnabled : false;
        }
        if (msg.dubVolume !== undefined) next.dubVolume = Number(msg.dubVolume);
        if (msg.duckRatio !== undefined) next.duckRatio = Number(msg.duckRatio);
        if (msg.baseSpeed !== undefined) next.baseSpeed = Number(msg.baseSpeed);
        if (msg.offsetMs !== undefined) next.offsetMs = Number(msg.offsetMs);
        if (msg.serverPort !== undefined) {
          const p = parseInt(msg.serverPort, 10);
          if (p >= 1024 && p <= 65535) next.serverPort = p;
        }
        if (typeof msg.serverToken === "string") next.serverToken = msg.serverToken.trim();
        if (typeof msg.vieneuVoice === "string") next.vieneuVoice = msg.vieneuVoice.trim();

        await chrome.storage.local.set(next);
        const settings = await getSettings();
        sendResponse({ ok: true, settings });
        return;
      }

      case "SUBVIDEO_TEST_API": {
        const cfg = await getSettings();
        const active = (cfg.apiProfiles || [])
          .map((p) => resolveProfileConfig(p))
          .filter((p) => p.apiKey);

        if (active.length === 0) {
          sendResponse({
            ok: false,
            error: "Chưa nhập API key nào.",
            results: [],
          });
          return;
        }

        const results = await Promise.all(
          active.map(async (prof) => {
            if (!prof.baseUrl || !prof.model) {
              return { id: prof.id, provider: prof.provider, model: prof.model, ok: false, error: "Thiếu Base URL hoặc tên model." };
            }
            const r = await callLlmOnce(prof, prof.apiKey, {
              systemPrompt: 'Trả lời duy nhất JSON: [{"id":1,"vi":"OK"}]',
              userContent: '[{"id":1,"text":"Hello"}]',
              maxTokens: 64,
            });
            return {
              id: prof.id,
              provider: prof.provider,
              model: r.model || prof.model,
              ok: Boolean(r.ok),
              error: r.ok ? "" : r.error || "Lỗi kết nối",
            };
          })
        );

        const okList = results.filter((r) => r.ok);
        sendResponse({
          ok: okList.length > 0,
          okCount: okList.length,
          totalCount: results.length,
          model: okList[0] ? okList[0].model : "",
          error: okList.length > 0 ? "" : results[0]?.error || "Không kết nối được API nào.",
          results,
        });
        return;
      }

      case "SUBVIDEO_CHECK_READY": {
        const cfg = await getSettings();
        const active = (cfg.apiProfiles || []).filter((p) => p.apiKey);
        if (active.length === 0) {
          sendResponse({
            ok: false,
            error: "Chưa nhập API key dịch trong popup SubVideo (bấm icon tiện ích trên Chrome).",
          });
          return;
        }
        const first = resolveProfileConfig(active[0]);
        sendResponse({
          ok: true,
          provider: first.provider,
          model: first.model,
          profileCount: active.length,
        });
        return;
      }

      case "SUBVIDEO_GET_CACHE": {
        const cfg = await getSettings();
        const videoId = String(msg.videoId || "");
        const targetLang = TARGET_LANGUAGES[msg.targetLang] ? msg.targetLang : cfg.targetLang || "vi";
        const cacheKey = `${videoId}__${targetLang}`;
        const gHash = await computeGlossaryHash(cfg.glossary, cfg.translationStyle);
        try {
          const data = await idbGetVideo(cacheKey);
          if (!data || !data.segments) {
            sendResponse({ ok: true, data: { video_id: videoId, segments: {} } });
            return;
          }
          const filtered = {};
          for (const [k, seg] of Object.entries(data.segments)) {
            if (data.isNativeVi || seg.glossaryHash === gHash) filtered[k] = seg;
          }
          sendResponse({
            ok: true,
            data: { video_id: videoId, is_native_vi: Boolean(data.isNativeVi), segments: filtered },
          });
        } catch (_e) {
          sendResponse({ ok: true, data: { video_id: videoId, segments: {} } });
        }
        return;
      }

      case "SUBVIDEO_SAVE_NATIVE": {
        const videoId = String(msg.videoId || "");
        const targetLang = TARGET_LANGUAGES[msg.targetLang] ? msg.targetLang : "vi";
        const cacheKey = `${videoId}__${targetLang}`;
        const items = Array.isArray(msg.items) ? msg.items : [];
        if (videoId && items.length > 0) {
          const toStore = {};
          for (const item of items) {
            toStore[item.key] = {
              id: item.id,
              startMs: item.start_ms,
              endMs: item.end_ms,
              source: item.vi,
              vi: item.vi,
              glossaryHash: "native",
            };
          }
          try {
            await idbSaveSegments(cacheKey, {
              sourceLang: msg.sourceLang || targetLang,
              isNativeVi: true,
              model: `native-${targetLang}`,
              glossaryHash: "native",
              newSegments: toStore,
            });
          } catch (_e) {}
        }
        sendResponse({ ok: true });
        return;
      }

      case "SUBVIDEO_TRANSLATE": {
        sendResponse(await handleTranslate(msg.payload || {}));
        return;
      }

      case "SUBVIDEO_CLEAR_CACHE": {
        await idbClearAll();
        sendResponse({ ok: true, cachedVideos: 0 });
        return;
      }

      case "SUBVIDEO_LOCAL_HEALTH": {
        sendResponse(await callLocalServer("/health", { method: "GET" }));
        return;
      }

      case "SUBVIDEO_TTS": {
        const cfg = await getSettings();
        if (!cfg.isPro) {
          sendResponse({ ok: false, requiresPro: true, error: PRO_REQUIRED_ERROR });
          return;
        }
        sendResponse(
          await callLocalServer("/tts", {
            method: "POST",
            jsonBody: msg.payload || {},
            expectBinary: true,
          })
        );
        return;
      }

      case "SUBVIDEO_PREVIEW_VOICE": {
        const cfg = await getSettings();
        if (!cfg.isPro) {
          sendResponse({ ok: false, requiresPro: true, error: PRO_REQUIRED_ERROR });
          return;
        }
        const ttsRes = await callLocalServer("/tts/preview", {
          method: "POST",
          jsonBody: { voice: String(msg.voice || "").trim() || null },
          expectBinary: true,
        });
        if (!ttsRes.ok) {
          sendResponse(ttsRes);
          return;
        }
        const health = await callLocalServer("/health", { method: "GET" });
        const voices =
          health && health.ok && health.data && health.data.vieneu && Array.isArray(health.data.vieneu.voices)
            ? health.data.vieneu.voices
            : [];
        sendResponse({
          ...ttsRes,
          voices,
          health: health && health.ok ? health.data : null,
        });
        return;
      }

      case "SUBVIDEO_INJECT_GENERIC": {
        const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
        sendResponse(await activatePage(activeTab, !!msg.auto));
        return;
      }

      case "SV_AUTO": {
        const tab = _sender.tab;
        const key = "auto:" + tab?.id;
        if (!tab?.active || !_sender.documentId ||
            (await chrome.storage.session.get(key))[key] !== _sender.documentId) {
          sendResponse({ ok:false, error:"Mở tiện ích và bật tự nghe cho tab này." });
          return;
        }
        await chrome.storage.session.remove(key);
        sendResponse(await beginListening(tab, _sender.documentId));
        return;
      }
      case "SV_RESET_CLOCK":
      case "SV_PAUSE_CLOCK":
      case "SV_SHOWN":
      case "SV_AHEAD": {
        if (!_sender.tab || _sender.tab.id !== whisperTabId || _sender.documentId !== liveDocument ||
            !Number.isInteger(msg.epoch) || (msg.type !== "SV_RESET_CLOCK" && msg.epoch !== clockEpoch)) {
          sendResponse({ok:false}); return;
        }
        if (msg.type==="SV_RESET_CLOCK") resetClock(msg.epoch);
        if (msg.type==="SV_PAUSE_CLOCK") {
          aheadUntil = 0;
          void chrome.runtime.sendMessage({target:"offscreen",type:"SV_CLEAR_AUDIO",epoch:clockEpoch}).catch(()=>{});
        }
        if (msg.type==="SV_SHOWN") {
          liveStats.shown++;
          liveStats.lag = msg.lag;
        }
        if (msg.type==="SV_AHEAD") {
          const {epoch,start,end,duration,wavBase64}=msg;
          if (whisperAsrMode!=="groq" || ![start,end,duration].every(Number.isFinite) ||
              start<0 || end<=start || end-start>16 || duration<=0 || duration>8 ||
              typeof wavBase64!=="string" || wavBase64.length>700000) {
            sendResponse({ok:false}); return;
          }
          aheadUntil = Date.now()+6500;
          liveStats.chunks++;
          void handleAsrChunk(whisperTabId,wavBase64,{epoch,start,end,duration});
        }
        sendResponse({ok:true});return;
      }
      case "SV_END": {
        if (_sender.tab?.id === whisperTabId) await stopWhisper();
        sendResponse({ok:true});
        return;
      }
      case "SUBVIDEO_START_WHISPER": {
        const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
        sendResponse(await beginListening(activeTab));
        return;
      }

      case "SUBVIDEO_STOP_WHISPER": {
        sendResponse(await stopWhisper());
        return;
      }

      case "SV_STATS": {
        const [tab] = await chrome.tabs.query({active:true,currentWindow:true});
        sendResponse({ok:true, active:!!whisperTabId, stats:tab?.id === liveStats.id ? {...liveStats,limits,quota} : null});
        return;
      }
      case "SV_LEVEL": {
        if (msg.tabId === whisperTabId) liveStats.db = msg.db;
        sendResponse({ok:true});
        return;
      }
      case "SV_CAPTURE_ENDED": {
        if (msg.tabId === whisperTabId) await stopWhisper();
        sendResponse({ok:true});
        return;
      }
      case "SV_CAPTURE_CHECK": {
        sendResponse({ok: starting || msg.tabId === whisperTabId});
        return;
      }
      case "SUBVIDEO_ASR_CHUNK": {
        if (msg.epoch!==clockEpoch || Date.now()<aheadUntil) {sendResponse({ok:true});return;}
        if (msg.tabId === whisperTabId) liveStats.chunks++;
        void handleAsrChunk(msg.tabId, msg.wavBase64);
        sendResponse({ ok: true });
        return;
      }

      default:
        sendResponse({ ok: false, error: "Loại thông điệp không hỗ trợ." });
    }
  })().catch(err => sendResponse({ok:false, error: "SubVideo: " + err.message}));

  return true;
});
