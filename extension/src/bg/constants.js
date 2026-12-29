// Hằng số, cấu hình nhà cung cấp LLM, danh sách DRM và các hàm thuần dùng trong Service Worker.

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
    defaultModel: "deepseek-chat",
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
  vi: { name: "Tiếng Việt", promptName: "Vietnamese", native: "Tiếng Việt", unit: "âm tiết", ratePerSec: 4.8 },
  en: { name: "English", promptName: "English", native: "English", unit: "từ", ratePerSec: 2.8 },
  ja: { name: "Japanese", promptName: "Japanese", native: "日本語 (Tiếng Nhật)", unit: "ký tự", ratePerSec: 5.5 },
  ko: { name: "Korean", promptName: "Korean", native: "한국어 (Tiếng Hàn)", unit: "ký tự", ratePerSec: 4.8 },
  zh: { name: "Simplified Chinese", promptName: "Simplified Chinese", native: "中文 (Tiếng Trung)", unit: "ký tự", ratePerSec: 4.5 },
  fr: { name: "French", promptName: "French", native: "Français (Tiếng Pháp)", unit: "từ", ratePerSec: 2.7 },
  de: { name: "German", promptName: "German", native: "Deutsch (Tiếng Đức)", unit: "từ", ratePerSec: 2.5 },
  es: { name: "Spanish", promptName: "Spanish", native: "Español (Tiếng Tây Ban Nha)", unit: "từ", ratePerSec: 2.9 },
  th: { name: "Thai", promptName: "Thai", native: "ภาษาไทย (Tiếng Thái)", unit: "ký tự", ratePerSec: 12.0 },
};

const GUMROAD_PRODUCT_ID = "Vk4IbRd0NGFDvRNnIWfL0Q==";
const GUMROAD_CHECKOUT_URL = "https://minhloi5.gumroad.com/l/subvideo-pro?wanted=true";
const VIETQR_API_BASE = "https://subvideo-pay.minhloi8385.workers.dev";
const FREE_TARGET_LANGS = new Set(["vi", "en"]);
const MAX_LICENSE_USES = 5;
const PRO_REQUIRED_ERROR =
  "Tính năng này dành cho SubVideo Pro ($2.99 trọn đời). Mở popup tiện ích để nâng cấp hoặc nhập License Key.";
const PROMPT_VERSION = "v2";

const GEMINI_FALLBACK_MODELS = [
  "gemini-2.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemini-2.5-flash",
  "gemini-3-flash-preview",
];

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
  autoListen: false,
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

function maskLicenseKey(rawKey) {
  const clean = String(rawKey || "").trim();
  if (clean.length <= 12) return "••••";
  return `${clean.slice(0, 8)}-••••-${clean.slice(-8)}`;
}

function isVietQrKey(rawKey) {
  return /^SVVN-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/i.test(String(rawKey || "").trim());
}

function getVietQrApiBase() {
  return String(VIETQR_API_BASE || "").trim().replace(/\/+$/, "");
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
    preset = PROVIDERS.groq;
    model = PROVIDERS.groq.defaultModel;
  }
  if (apiKey.startsWith("sk-ant-") && provider === "gemini") {
    provider = "claude";
    preset = PROVIDERS.claude;
    if (!model || model.startsWith("gemini-")) model = preset.defaultModel;
  }
  if (apiKey.startsWith("sk-or-") && provider === "gemini") {
    provider = "openrouter";
    preset = PROVIDERS.openrouter;
    if (!model || model.startsWith("gemini-")) model = preset.defaultModel;
  }
  if (apiKey.startsWith("AIza") && provider !== "gemini" && provider !== "custom") {
    provider = "gemini";
    preset = PROVIDERS.gemini;
    model = preset.defaultModel;
  }

  return {
    id: typeof raw?.id === "string" && raw.id.trim() ? raw.id.trim() : `p_${idx + 1}`,
    provider,
    apiKey,
    model,
    customBaseUrl,
  };
}

function resolveProfileConfig(profile) {
  const norm = normalizeProfile(profile);
  const preset = PROVIDERS[norm.provider] || PROVIDERS.gemini;
  const fallbackBase = typeof profile?.baseUrl === "string" ? profile.baseUrl.trim() : "";
  const baseUrl = norm.provider === "custom" ? (norm.customBaseUrl || fallbackBase) : preset.baseUrl;
  return {
    id: norm.id,
    provider: norm.provider,
    apiKey: norm.apiKey,
    baseUrl,
    customBaseUrl: norm.provider === "custom" ? baseUrl : norm.customBaseUrl,
    model: norm.model || preset.defaultModel,
    protocol: preset.protocol,
  };
}

function isLocalEndpoint(rawUrl) {
  try {
    const u = new URL(String(rawUrl || "").trim());
    return u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "::1";
  } catch (_e) {
    return false;
  }
}

function isProfileConfigured(profile) {
  if (!profile) return false;
  const norm = resolveProfileConfig(profile);
  if (!norm.baseUrl || !norm.model) return false;
  // Local AI / Custom OpenAI-compatible (Ollama, LM Studio...) không bắt buộc API key
  if (norm.provider === "custom") return true;
  return Boolean(norm.apiKey);
}

function findGroqApiKeys(cfg) {
  const list = Array.isArray(cfg && cfg.apiProfiles) ? cfg.apiProfiles : [];
  const seen = new Set();
  const keys = [];
  for (const p of list) {
    const k = String((p && p.apiKey) || "").trim();
    if (!k || seen.has(k)) continue;
    if (p.provider === "groq" || k.startsWith("gsk_")) {
      seen.add(k);
      keys.push(k);
    }
  }
  return keys;
}

function findGroqApiKey(cfg) {
  return findGroqApiKeys(cfg)[0] || "";
}

function isWhisperHallucination(rawText, segments) {
  const text = String(rawText || "").trim();
  if (!text || text.length < 2) return true;

  if (Array.isArray(segments) && segments.length > 0) {
    const avgNoSpeech =
      segments.reduce((acc, s) => acc + Number((s && s.no_speech_prob) || 0), 0) / segments.length;
    if (avgNoSpeech >= 0.78) return true;
  }

  for (const re of WHISPER_HALLUCINATION_PATTERNS) {
    if (re.test(text)) return true;
  }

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
