// Service Worker: dịch phụ đề trực tiếp từ Chrome (không cần máy chủ cục bộ)
// và lưu cache bản dịch theo từng videoId trong IndexedDB.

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

const DEFAULT_SETTINGS = {
  provider: "gemini",
  apiKey: "",
  model: "gemini-3.1-flash-lite",
  customBaseUrl: "",
  glossary: [],
  enabled: false,
};

const DB_NAME = "SubVideoCacheDB";
const DB_VERSION = 1;
const STORE_VIDEOS = "videos";
const MAX_CACHED_VIDEOS = 100;

let dbPromise = null;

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

  // Giữ gọn cache tối đa MAX_CACHED_VIDEOS video gần nhất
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
      for (const item of toDelete) {
        store.delete(item.videoId);
      }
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
  };
}

function resolveProviderConfig(cfg) {
  let provider = cfg.provider;
  let preset = PROVIDERS[provider] || PROVIDERS.gemini;
  let baseUrl = provider === "custom" ? cfg.customBaseUrl : preset.baseUrl;
  let model = cfg.model || preset.defaultModel;
  let protocol = preset.protocol;

  // Tự bảo vệ nếu người dùng dán key Claude (sk-ant-) nhưng quên chọn lại dropdown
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
  if (fence) {
    text = fence[1].trim();
  }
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
  if (!Array.isArray(parsed)) {
    throw new Error("Phản hồi không phải mảng JSON.");
  }
  return parsed;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function callLlmRaw(cfg, { systemPrompt, userContent, maxTokens = 2048 }) {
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
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userContent },
      ],
    };
  }

  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let resp;
    try {
      resp = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      });
    } catch (_err) {
      return {
        ok: false,
        status: 0,
        error: "Không kết nối được tới API dịch. Kiểm tra kết nối Internet hoặc tên miền API.",
      };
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
        error: `Model "${resolved.model}" không tồn tại hoặc tài khoản chưa hỗ trợ. Hãy đổi tên model trong popup.`,
      };
    }

    if (resp.status === 429) {
      lastError = {
        ok: false,
        status: 429,
        error: "API dịch đang chạm giới hạn tốc độ (HTTP 429). Vui lòng đợi ít giây rồi thử lại.",
      };
      if (attempt === 0) {
        await sleep(2200);
        continue;
      }
      return lastError;
    }

    if (resp.status >= 500) {
      lastError = {
        ok: false,
        status: resp.status,
        error: `Máy chủ API dịch tạm lỗi (HTTP ${resp.status}).`,
      };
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
      return {
        ok: false,
        status: resp.status,
        error: `API dịch từ chối (HTTP ${resp.status}): ${shortErr}`,
      };
    }

    try {
      const data = JSON.parse(rawText);
      let content = "";
      if (resolved.protocol === "anthropic") {
        const blocks = Array.isArray(data.content) ? data.content : [];
        content = blocks
          .filter((b) => b && b.type === "text")
          .map((b) => b.text || "")
          .join("");
      } else {
        content = data?.choices?.[0]?.message?.content || "";
      }
      return { ok: true, content, model: resolved.model, usage: data.usage || {} };
    } catch (_err) {
      return { ok: false, status: 502, error: "Không đọc được JSON trả về từ API dịch." };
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
      "Bạn là biên dịch viên lồng tiếng Việt chuyên nghiệp cho video YouTube. " +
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
        maxTokens: 2048,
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
    for (const entry of parsed || []) {
      if (entry && entry.id !== undefined && typeof entry.vi === "string") {
        byId.set(Number(entry.id), entry.vi.trim());
      }
    }

    const toStore = {};
    for (const item of missing) {
      const vi = byId.get(Number(item.id)) || "";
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

    if (Object.keys(toStore).length > 0) {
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

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg.type !== "string") return false;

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
          extensionId: chrome.runtime.id,
        });
        return;
      }

      case "SUBVIDEO_SAVE_SETTINGS": {
        const next = {};
        if (typeof msg.provider === "string" && PROVIDERS[msg.provider]) {
          next.provider = msg.provider;
        }
        if (typeof msg.apiKey === "string") {
          next.apiKey = msg.apiKey.trim();
        }
        if (typeof msg.model === "string") {
          next.model = msg.model.trim();
        }
        if (typeof msg.customBaseUrl === "string") {
          next.customBaseUrl = msg.customBaseUrl.trim();
        }
        if (Array.isArray(msg.glossary)) {
          next.glossary = msg.glossary.map((s) => String(s).trim()).filter(Boolean);
        }
        if (typeof msg.enabled === "boolean") {
          next.enabled = msg.enabled;
        }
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
        if (!res.ok) {
          sendResponse(res);
          return;
        }
        sendResponse({ ok: true, model: res.model });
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
            if (data.isNativeVi || !gHash || seg.glossaryHash === gHash) {
              filtered[k] = seg;
            }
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
        const res = await handleTranslate(msg.payload || {});
        sendResponse(res);
        return;
      }

      case "SUBVIDEO_CLEAR_CACHE": {
        await idbClearAll();
        sendResponse({ ok: true, cachedVideos: 0 });
        return;
      }

      default:
        sendResponse({ ok: false, error: "Loại thông điệp không hỗ trợ." });
    }
  })();

  return true;
});
