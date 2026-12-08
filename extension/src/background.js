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
    defaultModel: "llama-3.3-70b-versatile",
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

const DEFAULT_SETTINGS = {
  provider: "gemini",
  apiKey: "",
  model: "gemini-3.1-flash-lite",
  customBaseUrl: "",
  glossary: [],
  enabled: false,
  dubbingEnabled: false,
  dubVolume: 1.0,
  duckRatio: 0.2,
  baseSpeed: 1.0,
  offsetMs: 0,
  serverPort: 18765,
  serverToken: "",
  vieneuVoice: "",
};

const DB_NAME = "SubVideoCacheDB";
const DB_VERSION = 1;
const STORE_VIDEOS = "videos";
const MAX_CACHED_VIDEOS = 100;

let dbPromise = null;
let whisperTabId = null;
let whisperTitle = "";
let whisperContext = [];
let asrBusy = false;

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

async function getSettings() {
  const stored = await chrome.storage.local.get(Object.keys(DEFAULT_SETTINGS));
  const provider = PROVIDERS[stored.provider] ? stored.provider : DEFAULT_SETTINGS.provider;
  const preset = PROVIDERS[provider];
  return {
    provider,
    apiKey: typeof stored.apiKey === "string" ? stored.apiKey.trim() : "",
    model:
      typeof stored.model === "string" && stored.model.trim()
        ? stored.model.trim()
        : preset.defaultModel,
    customBaseUrl: typeof stored.customBaseUrl === "string" ? stored.customBaseUrl.trim() : "",
    glossary: Array.isArray(stored.glossary) ? stored.glossary : [],
    enabled: Boolean(stored.enabled),
    dubbingEnabled: Boolean(stored.dubbingEnabled),
    dubVolume: stored.dubVolume !== undefined ? Number(stored.dubVolume) : DEFAULT_SETTINGS.dubVolume,
    duckRatio: stored.duckRatio !== undefined ? Number(stored.duckRatio) : DEFAULT_SETTINGS.duckRatio,
    baseSpeed: stored.baseSpeed !== undefined ? Number(stored.baseSpeed) : DEFAULT_SETTINGS.baseSpeed,
    offsetMs: stored.offsetMs !== undefined ? Number(stored.offsetMs) : DEFAULT_SETTINGS.offsetMs,
    serverPort: Number(stored.serverPort) || DEFAULT_SETTINGS.serverPort,
    serverToken: typeof stored.serverToken === "string" ? stored.serverToken.trim() : "",
    vieneuVoice: typeof stored.vieneuVoice === "string" ? stored.vieneuVoice.trim() : "",
  };
}

function resolveProviderConfig(cfg) {
  let provider = cfg.provider;
  let preset = PROVIDERS[provider] || PROVIDERS.gemini;
  let baseUrl = provider === "custom" ? cfg.customBaseUrl : preset.baseUrl;
  let model = cfg.model || preset.defaultModel;
  let protocol = preset.protocol;

  if (cfg.apiKey.startsWith("sk-ant-") && provider === "gemini") {
    provider = "claude";
    preset = PROVIDERS.claude;
    baseUrl = preset.baseUrl;
    if (!model || model.startsWith("gemini-")) model = preset.defaultModel;
    protocol = "anthropic";
  }

  return { provider, baseUrl, model, protocol };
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

async function callLlmRaw(cfg, { systemPrompt, userContent, maxTokens = 4096 }) {
  if (!cfg.apiKey) {
    return {
      ok: false,
      status: 0,
      error: "Chưa nhập API key dịch trong popup tiện ích SubVideo Việt.",
    };
  }

  const resolved = resolveProviderConfig(cfg);
  if (!resolved.baseUrl) {
    return { ok: false, status: 0, error: "Chưa nhập Base URL cho nhà cung cấp tùy chỉnh." };
  }
  if (!resolved.model) {
    return { ok: false, status: 0, error: "Chưa nhập tên model dịch." };
  }

  const cleanBase = resolved.baseUrl.replace(/\/+$/, "");
  let url;
  let headers;
  let body;

  if (resolved.protocol === "anthropic") {
    url = cleanBase.endsWith("/messages") ? cleanBase : `${cleanBase}/messages`;
    headers = {
      "Content-Type": "application/json",
      "x-api-key": cfg.apiKey,
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true",
    };
    body = {
      model: resolved.model,
      max_tokens: maxTokens,
      system: systemPrompt,
      messages: [{ role: "user", content: userContent }],
    };
  } else {
    url = cleanBase.endsWith("/chat/completions") ? cleanBase : `${cleanBase}/chat/completions`;
    headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${cfg.apiKey}`,
    };
    body = {
      model: resolved.model,
      temperature: 0.2,
      max_tokens: maxTokens,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userContent },
      ],
    };
  }

  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let resp;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25000);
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
      lastError = {
        ok: false,
        status: isTimeout ? 504 : 0,
        error: isTimeout
          ? "API dịch phản hồi quá lâu (>25 giây). Đang tự thử lại..."
          : "Không kết nối được tới API dịch. Kiểm tra kết nối Internet.",
      };
      if (attempt === 0 && isTimeout) continue;
      return lastError;
    } finally {
      clearTimeout(timer);
    }

    if (resp.status === 401 || resp.status === 403) {
      return {
        ok: false,
        status: resp.status,
        error: `API key ${PROVIDERS[resolved.provider]?.label || ""} không hợp lệ hoặc không có quyền dùng model "${resolved.model}".`,
      };
    }
    if (resp.status === 404) {
      return {
        ok: false,
        status: 404,
        error: `Model "${resolved.model}" không tồn tại. Hãy đổi tên model trong popup.`,
      };
    }
    if (resp.status === 429) {
      lastError = {
        ok: false,
        status: 429,
        error: "API dịch đang chạm giới hạn tốc độ (HTTP 429). Vui lòng đợi ít giây.",
      };
      if (attempt === 0) {
        await sleep(2200);
        continue;
      }
      return lastError;
    }
    if (resp.status >= 500) {
      lastError = { ok: false, status: resp.status, error: `API dịch tạm lỗi (HTTP ${resp.status}).` };
      if (attempt === 0) {
        await sleep(1200);
        continue;
      }
      return lastError;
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
      return { ok: false, status: resp.status, error: `API dịch từ chối (HTTP ${resp.status}): ${shortErr}` };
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
      return { ok: true, content, model: resolved.model, usage: data.usage || {} };
    } catch (_err) {
      return { ok: false, status: 502, error: "Không đọc được JSON từ API dịch." };
    }
  }

  return lastError || { ok: false, status: 502, error: "Lỗi gọi API dịch." };
}

async function computeGlossaryHash(glossary) {
  const normalized = Array.from(
    new Set((glossary || []).map((t) => String(t).trim().toLowerCase()).filter(Boolean))
  ).sort();
  const data = new TextEncoder().encode(normalized.join("|"));
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 12);
}

async function handleTranslate(payload) {
  const cfg = await getSettings();
  const videoId = String(payload.video_id || "").trim();
  const items = Array.isArray(payload.items) ? payload.items : [];
  if (!videoId || items.length === 0) {
    return { ok: false, error: "Thiếu dữ liệu phụ đề cần dịch." };
  }

  const glossary = Array.isArray(payload.glossary) ? payload.glossary : cfg.glossary;
  const gHash = await computeGlossaryHash(glossary);

  let cachedVideo = null;
  try {
    cachedVideo = await idbGetVideo(videoId);
  } catch (_e) {}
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
      const maxSyllables = Math.max(5, Math.round(durSec * 4.8));
      return {
        id: Number(item.id),
        duration_sec: Number(durSec.toFixed(1)),
        max_syllables: maxSyllables,
        text: String(item.text || ""),
      };
    });

    const systemPrompt =
      "Bạn là biên dịch viên lồng tiếng Việt chuyên nghiệp cho video. " +
      "Nhiệm vụ: dịch các câu phụ đề sang tiếng Việt tự nhiên, dễ nghe, ngắn gọn để người đọc kịp trong khung thời gian duration_sec " +
      "(cố gắng không vượt quá max_syllables âm tiết). " +
      "Quy tắc bắt buộc:\n" +
      "1. Dùng video_title và previous_vietnamese_context để giữ nhất quán xưng hô, ngữ cảnh và thuật ngữ.\n" +
      "2. Giữ nguyên chính tả các tên riêng và thuật ngữ trong glossary_keep_original.\n" +
      "3. Giữ đúng số lượng và id từng mục, không gộp hay bỏ sót.\n" +
      '4. Chỉ trả về mảng JSON hợp lệ dạng [{"id": 1, "vi": "..."}], không kèm giải thích hay markdown thừa.';

    const userPayload = {
      video_title: String(payload.video_title || "").slice(0, 200),
      source_lang: String(payload.source_lang || "en"),
      glossary_keep_original: glossary.map((g) => String(g).trim()).filter(Boolean).slice(0, 80),
      previous_vietnamese_context: (payload.context || []).slice(-5),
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
      if (entry && entry.id !== undefined && typeof entry.vi === "string") {
        byId.set(Number(entry.id), entry.vi.trim());
      }
    }

    const toStore = {};
    for (let idx = 0; idx < missing.length; idx += 1) {
      const item = missing[idx];
      let vi = byId.get(Number(item.id)) || "";
      if (!vi && parsedList.length === missing.length) {
        const posEntry = parsedList[idx];
        if (posEntry && typeof posEntry.vi === "string") {
          vi = posEntry.vi.trim();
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

    if (Object.keys(toStore).length > 0 && videoId !== "__live__") {
      try {
        await idbSaveSegments(videoId, {
          sourceLang: payload.source_lang || "en",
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
    },
  };
}

// --- 2. Gọi máy chủ cục bộ 127.0.0.1 (chỉ dùng cho Lồng tiếng VieNeu-TTS & Whisper) ---

async function callLocalServer(path, { method = "GET", jsonBody = null, binaryBody = null, expectBinary = false } = {}) {
  const cfg = await getSettings();
  const baseUrl = `http://127.0.0.1:${cfg.serverPort}`;

  if (!cfg.serverToken) {
    return {
      ok: false,
      status: 0,
      error: "Chưa nhập Token máy chủ cục bộ trong tab 'Lồng tiếng & Trang khác' của popup.",
    };
  }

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
    return {
      ok: false,
      status: 0,
      error: `Máy chủ cục bộ (127.0.0.1:${cfg.serverPort}) chưa chạy. Nhấp đúp run_server.bat để bật VieNeu-TTS / Whisper.`,
    };
  }

  if (!resp.ok) {
    let errMsg = `Máy chủ cục bộ báo lỗi HTTP ${resp.status}.`;
    try {
      const j = await resp.json();
      if (j && j.error) errMsg = j.error;
    } catch (_e) {}
    return { ok: false, status: resp.status, error: errMsg };
  }

  if (expectBinary) {
    const buf = await resp.arrayBuffer();
    return {
      ok: true,
      status: resp.status,
      wavBase64: arrayBufferToBase64(buf),
      durationMs: Number(resp.headers.get("X-SubVideo-Duration-Ms")) || 0,
      cached: resp.headers.get("X-SubVideo-Cached") === "1",
      voice: resp.headers.get("X-SubVideo-Voice") || "",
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

  try {
    await chrome.scripting.insertCSS({
      target: { tabId: tab.id },
      files: ["src/styles.css"],
    });
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: [
        "src/subtitle_merger.js",
        "src/audio_sync.js",
        "src/overlay.js",
        "src/generic_video.js",
      ],
    });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: `Không gắn được vào trang này: ${err.message || err}` };
  }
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
  const prevTab = whisperTabId;
  whisperTabId = null;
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
      await chrome.tabs.sendMessage(prevTab, { type: "SUBVIDEO_WHISPER_STATE", active: false });
    } catch (_e) {}
  }
  return { ok: true, active: false };
}

async function startWhisperForTab(tab) {
  if (!tab || !tab.id || !tab.url) {
    return { ok: false, error: "Không tìm thấy tab đang mở." };
  }
  if (isBlockedDrmUrl(tab.url)) {
    return {
      ok: false,
      error: "Không hỗ trợ Whisper trên Netflix / trang chống sao chép (DRM) hoặc trang hệ thống.",
    };
  }

  // Kiểm tra máy chủ cục bộ + faster-whisper trước khi thu âm
  const health = await callLocalServer("/health");
  if (!health.ok) return health;
  const wh = (health.data && health.data.whisper) || {};
  if (!wh.installed) {
    return {
      ok: false,
      error: "Chưa cài faster-whisper trên máy chủ cục bộ. Chạy `pip install faster-whisper` trong .venv rồi khởi động lại máy chủ.",
    };
  }

  // Đảm bảo overlay đã gắn trên trang (YouTube đã có sẵn; trang khác thì tiêm generic)
  if (!isYouTubeUrl(tab.url)) {
    const inj = await injectGenericIntoTab(tab);
    if (!inj.ok) return inj;
  }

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
    streamId,
    tabId: tab.id,
  });

  if (!started || !started.ok) {
    await stopWhisper();
    return { ok: false, error: (started && started.error) || "Không khởi chạy được thu âm tab." };
  }

  whisperTabId = tab.id;
  whisperTitle = tab.title || "";
  whisperContext = [];

  try {
    await chrome.tabs.sendMessage(tab.id, { type: "SUBVIDEO_WHISPER_STATE", active: true });
  } catch (_e) {}

  return { ok: true, active: true, tabId: tab.id };
}

async function handleAsrChunk(tabId, wavBase64) {
  if (!whisperTabId || tabId !== whisperTabId || asrBusy) return;
  asrBusy = true;
  try {
    const bytes = base64ToUint8Array(wavBase64);
    const asrRes = await callLocalServer("/asr?language=auto", {
      method: "POST",
      binaryBody: bytes,
    });
    if (!asrRes.ok) {
      await chrome.tabs.sendMessage(tabId, {
        type: "SUBVIDEO_LIVE_CAPTION",
        error: asrRes.error || "Whisper lỗi khi nhận dạng.",
      });
      return;
    }

    const text = String((asrRes.data && asrRes.data.text) || "").trim();
    const lang = String((asrRes.data && asrRes.data.language) || "").toLowerCase();
    if (!text) return;

    // Nếu giọng nói đã là tiếng Việt thì hiển thị luôn, không dịch lại
    if (lang === "vi" || lang.startsWith("vi-")) {
      whisperContext.push(text);
      if (whisperContext.length > 5) whisperContext = whisperContext.slice(-5);
      await chrome.tabs.sendMessage(tabId, {
        type: "SUBVIDEO_LIVE_CAPTION",
        source: text,
        vi: text,
      });
      return;
    }

    const trRes = await handleTranslate({
      video_id: "__live__",
      video_title: whisperTitle,
      source_lang: lang || "en",
      context: whisperContext,
      items: [{ id: 1, key: `live_${Date.now()}`, start_ms: 0, end_ms: 4000, text }],
    });

    if (!trRes.ok) {
      await chrome.tabs.sendMessage(tabId, {
        type: "SUBVIDEO_LIVE_CAPTION",
        error: trRes.error || "Lỗi dịch phụ đề Whisper.",
      });
      return;
    }

    const vi = (trRes.data && trRes.data.items && trRes.data.items[0] && trRes.data.items[0].vi) || text;
    whisperContext.push(vi);
    if (whisperContext.length > 5) whisperContext = whisperContext.slice(-5);

    await chrome.tabs.sendMessage(tabId, {
      type: "SUBVIDEO_LIVE_CAPTION",
      source: text,
      vi,
    });
  } catch (_e) {
  } finally {
    asrBusy = false;
  }
}

chrome.tabs.onRemoved.addListener((closedTabId) => {
  if (whisperTabId && closedTabId === whisperTabId) {
    void stopWhisper();
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg.type !== "string" || msg.target === "offscreen") return false;

  (async () => {
    switch (msg.type) {
      case "SUBVIDEO_GET_SETTINGS": {
        const settings = await getSettings();
        const cachedVideos = await idbStats();
        sendResponse({
          ok: true,
          settings,
          providers: PROVIDERS,
          cachedVideos,
          whisperActive: Boolean(whisperTabId),
          whisperTabId,
          extensionId: chrome.runtime.id,
        });
        return;
      }

      case "SUBVIDEO_SAVE_SETTINGS": {
        const next = {};
        if (typeof msg.provider === "string" && PROVIDERS[msg.provider]) next.provider = msg.provider;
        if (typeof msg.apiKey === "string") next.apiKey = msg.apiKey.trim();
        if (typeof msg.model === "string") next.model = msg.model.trim();
        if (typeof msg.customBaseUrl === "string") next.customBaseUrl = msg.customBaseUrl.trim();
        if (Array.isArray(msg.glossary)) {
          next.glossary = msg.glossary.map((s) => String(s).trim()).filter(Boolean);
        }
        if (typeof msg.enabled === "boolean") next.enabled = msg.enabled;
        if (typeof msg.dubbingEnabled === "boolean") next.dubbingEnabled = msg.dubbingEnabled;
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
        const res = await callLlmRaw(cfg, {
          systemPrompt: 'Trả lời duy nhất JSON: [{"id":1,"vi":"OK"}]',
          userContent: '[{"id":1,"text":"Hello"}]',
          maxTokens: 64,
        });
        sendResponse(res.ok ? { ok: true, model: res.model } : res);
        return;
      }

      case "SUBVIDEO_CHECK_READY": {
        const cfg = await getSettings();
        if (!cfg.apiKey) {
          sendResponse({
            ok: false,
            error: "Chưa nhập API key dịch trong popup SubVideo Việt (bấm icon tiện ích trên Chrome).",
          });
          return;
        }
        const resolved = resolveProviderConfig(cfg);
        sendResponse({ ok: true, provider: resolved.provider, model: resolved.model });
        return;
      }

      case "SUBVIDEO_GET_CACHE": {
        const videoId = String(msg.videoId || "");
        const gHash = String(msg.glossaryHash || "");
        try {
          const data = await idbGetVideo(videoId);
          if (!data || !data.segments) {
            sendResponse({ ok: true, data: { video_id: videoId, segments: {} } });
            return;
          }
          const filtered = {};
          for (const [k, seg] of Object.entries(data.segments)) {
            if (data.isNativeVi || !gHash || seg.glossaryHash === gHash) filtered[k] = seg;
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
            await idbSaveSegments(videoId, {
              sourceLang: msg.sourceLang || "vi",
              isNativeVi: true,
              model: "native-vi",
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
        sendResponse(
          await callLocalServer("/tts", {
            method: "POST",
            jsonBody: msg.payload || {},
            expectBinary: true,
          })
        );
        return;
      }

      case "SUBVIDEO_INJECT_GENERIC": {
        const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
        sendResponse(await injectGenericIntoTab(activeTab));
        return;
      }

      case "SUBVIDEO_START_WHISPER": {
        const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
        sendResponse(await startWhisperForTab(activeTab));
        return;
      }

      case "SUBVIDEO_STOP_WHISPER": {
        sendResponse(await stopWhisper());
        return;
      }

      case "SUBVIDEO_ASR_CHUNK": {
        void handleAsrChunk(msg.tabId, msg.wavBase64);
        sendResponse({ ok: true });
        return;
      }

      default:
        sendResponse({ ok: false, error: "Loại thông điệp không hỗ trợ." });
    }
  })();

  return true;
});
