// Service Worker:
// - Mốc 1: Dịch phụ đề độc lập trong Chrome (Gemini / Claude / Groq / OpenAI / DeepSeek / OpenRouter) + cache IndexedDB.
// - Mốc 2: Gọi máy chủ cục bộ 127.0.0.1 (/tts) khi người dùng bật Lồng tiếng VieNeu-TTS.
// - Mốc 3: Hỗ trợ trang web HTML5 khác (trừ Netflix/DRM) và Whisper trực tiếp (tabCapture + offscreen -> /asr).

importScripts("bg/constants.js", "bg/cache.js", "bg/license.js", "bg/local_server.js");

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
const groqKeyLimits = { asr: new Map(), chat: new Map() };
const quota = {};
const liveCache = new Map();
let localWhisperAvailCache = { checkedAt: 0, ready: false };
let clockEpoch = 0, aheadUntil = 0;
let sessionId = 0, nextAsr = 0, retryTimer, chatTimer;
let pendingChatRetry = null;

function saveProfileCooldowns() {
  const now = Date.now();
  const obj = {};
  for (const [k, v] of profileCooldownUntil.entries()) {
    if (v > now) obj[k] = v;
  }
  void chrome.storage?.session?.set({ svProfileCooldowns: obj }).catch(() => {});
}
function setProfileCooldown(id, until) {
  profileCooldownUntil.set(id, until);
  saveProfileCooldowns();
}
function clearProfileCooldown(id) {
  if (id === undefined) {
    profileCooldownUntil.clear();
    groqKeyLimits.chat.clear();
    groqKeyLimits.asr.clear();
    limits.chat = 0;
    limits.asr = 0;
    void chrome.storage?.session?.set({ svRateLimits: { ...limits } }).catch(() => {});
  } else {
    profileCooldownUntil.delete(id);
  }
  saveProfileCooldowns();
}

const limitsReady = chrome.storage?.session?.get(["svRateLimits", "svProfileCooldowns"]).then(data => {
  for (const name of ["asr","chat"]) limits[name] = Math.max(limits[name], Number(data?.svRateLimits?.[name]) || 0);
  const now = Date.now();
  const savedCooldowns = data?.svProfileCooldowns;
  if (savedCooldowns && typeof savedCooldowns === "object") {
    for (const [k, v] of Object.entries(savedCooldowns)) {
      const ts = Number(v) || 0;
      if (ts > now) profileCooldownUntil.set(k, Math.max(profileCooldownUntil.get(k) || 0, ts));
    }
  }
}).catch(() => {});

const ALARM_ASR_RETRY = "sv_asr_retry";
const ALARM_CHAT_RETRY = "sv_chat_retry";
function scheduleAlarmBackup(name, delayMs) {
  if (!chrome.alarms?.create || delayMs < 20000) return;
  try {
    chrome.alarms.create(name, { when: Date.now() + delayMs });
  } catch (_e) {}
}
function clearAlarmBackup(name) {
  if (!chrome.alarms?.clear) return;
  try {
    void chrome.alarms.clear(name);
  } catch (_e) {}
}
if (chrome.alarms?.onAlarm?.addListener) {
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === ALARM_ASR_RETRY && retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
      drainAudio();
    } else if (alarm.name === ALARM_CHAT_RETRY && pendingChatRetry) {
      const job = pendingChatRetry;
      pendingChatRetry = null;
      if (chatTimer) { clearTimeout(chatTimer); chatTimer = null; }
      if (job.session === sessionId && job.seq === lastDisplayedLiveSeq) {
        void translateAndDisplayLive(job.tabId, job.seq, job.text, job.lang);
      }
    }
  });
}
function retryDelay(resp) {
  const raw = resp.headers?.get("retry-after")?.trim();
  if (!raw) return 60000;
  const delay = /^\d+(\.\d+)?$/.test(raw) ? Number(raw)*1000 : Date.parse(raw)-Date.now();
  return Number.isFinite(delay) && delay>0 ? Math.max(1000,Math.ceil(delay)) : 60000;
}
function noteGroq(kind, resp, apiKey = "") {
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
    const until = Date.now() + delay;
    if (apiKey) {
      groqKeyLimits[kind].set(apiKey, Math.max(groqKeyLimits[kind].get(apiKey) || 0, until));
    } else {
      limits[kind] = Math.max(limits[kind], until);
      void chrome.storage?.session?.set({svRateLimits:{...limits}}).catch(()=>{});
    }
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
function groqAsrAvailableAt(apiKey) {
  const byKey = apiKey ? (groqKeyLimits.asr.get(apiKey) || 0) : 0;
  const legacyGlobal = groqKeyLimits.asr.size === 0 ? limits.asr : 0;
  return Math.max(byKey, legacyGlobal);
}
function availableAt(p) {
  const byProfile = profileCooldownUntil.get(p.id) || 0;
  if (p.provider !== "groq") return byProfile;
  const byKey = p.apiKey ? (groqKeyLimits.chat.get(p.apiKey) || 0) : 0;
  const legacyGlobal = groqKeyLimits.chat.size === 0 ? limits.chat : 0;
  return Math.max(byProfile, byKey, legacyGlobal);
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
  } else if (legacyApiKey || (provider === "custom" && legacyCustomUrl)) {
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

  const primary = apiProfiles.find((p) => isProfileConfigured(p)) || apiProfiles[0];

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
    autoListen: Boolean(stored.autoListen),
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
    };
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }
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
  const localMode = isLocalEndpoint(url);
  const timeoutMs = localMode ? 60000 : 28000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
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
        ? `API dịch phản hồi quá lâu (>${Math.round(timeoutMs / 1000)} giây).`
        : localMode
          ? `Không kết nối được tới Local AI (${cleanBase}). Hãy kiểm tra Ollama đang chạy và đã bật OLLAMA_ORIGINS=*.`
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
  if (resolved.provider === "groq") noteGroq("chat", resp, apiKey);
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
    .filter((p) => isProfileConfigured(p));

  if (activeProfiles.length === 0) {
    return {
      ok: false,
      status: 0,
      error: "Chưa nhập API key dịch (hoặc Base URL + model cho Local AI) trong popup tiện ích SubVideo.",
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
  let rateLimitedCount = 0;
  let nonRateError = null;

  for (const profile of ordered) {
    if (availableAt(profile)>Date.now()) continue;
    // Nếu có API dự phòng khác, chỉ thử nhanh 1 lần rồi chuyển ngay sang API khác khi bị 429/503; nếu chỉ có 1 API thì thử tối đa 3 lần
    const maxAttempts = hasMultiple ? 1 : 3;
    const backoffMs = [1500, 3500];
    const isLocal = isLocalEndpoint(profile.baseUrl);

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const res = await callLlmOnce(profile, profile.apiKey, {
        systemPrompt,
        userContent,
        maxTokens,
      });
      if (res.ok) {
        clearProfileCooldown(profile.id);
        return { ...res, provider: profile.provider, profileId: profile.id };
      }

      lastError = res;
      if (res.status === 429) {
        rateLimitedCount += 1;
        setProfileCooldown(profile.id,Date.now()+res.retryAfterMs);
        break;
      }

      nonRateError = { profile, res };

      // Nếu là lỗi quá tải / giới hạn tốc độ / timeout -> đặt cooldown (15s với Local AI, 45s với Cloud) và tự chuyển sang API kế tiếp
      if (res.retryable && res.status !== 429) {
        if (hasMultiple) {
          setProfileCooldown(profile.id, Date.now() + (isLocal ? 15000 : 45000));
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
              setProfileCooldown(profile.id, Date.now()+altRes.retryAfterMs);
              return altRes;
            }
            if (altRes.ok) return { ...altRes, provider: profile.provider, profileId: profile.id };
          }
        }
        if (attempt < maxAttempts - 1) {
          await sleep(backoffMs[attempt]);
        }
      } else {
        // Lỗi 401/403/404 hoặc không kết nối được của riêng profile này -> tạm nghỉ (15s với Local AI, 120s với Cloud) và thử sang API dự phòng khác nếu có
        if (hasMultiple) {
          setProfileCooldown(profile.id, Date.now() + (isLocal ? 15000 : 120000));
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
        setProfileCooldown(profile.id, Date.now()+altRes.retryAfterMs);
        lastError = altRes;
        break;
      }
      if (altRes.ok) {
        clearProfileCooldown(profile.id);
        return { ...altRes, provider: profile.provider, profileId: profile.id };
      }
    }
  }

  // Nếu API chính 429 và API dự phòng (VD: Local AI) bị lỗi thật (mất kết nối/sai model/timeout), báo rõ lỗi đó thay vì giấu sau thông báo 429
  if (nonRateError && rateLimitedCount > 0) {
    const label = PROVIDERS[nonRateError.profile.provider]?.label || nonRateError.profile.provider;
    return {
      ok: false,
      status: nonRateError.res.status || 503,
      error: `API chính đã đạt hạn mức; API dự phòng (${label}) lỗi: ${nonRateError.res.error}`,
    };
  }
  if (nonRateError) return nonRateError.res;
  if (earliest() > Date.now() && (lastError?.status === 429 || rateLimitedCount > 0)) return rateError(earliest());
  return lastError || { ok: false, status: 503, error: "Tất cả API dịch đều đang quá tải." };
}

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
    "src/i18n.js", "src/shared.js", "src/subtitle_merger.js", "src/audio_sync.js",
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
  retryTimer = chatTimer = pendingChatRetry = null;
  clearAlarmBackup(ALARM_ASR_RETRY);
  clearAlarmBackup(ALARM_CHAT_RETRY);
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

  noteGroq("asr", res, groqKey);
  if (res.status === 429) return rateError(groqAsrAvailableAt(groqKey));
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
  const langName = langInfo.promptName || langInfo.name || "Vietnamese";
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

  noteGroq("chat", res, groqKey);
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
                seq,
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
        seq,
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
      await sendLive(tabId,{type:"SUBVIDEO_LIVE_CAPTION",seq,source:text,vi:liveCache.get(cacheKey),final:true});
      return;
    }
    // Hiển thị ngay câu gốc lên màn hình trong lúc chờ stream bản dịch
    await sendLive(tabId, {
        type: "SUBVIDEO_LIVE_CAPTION",
        seq,
        source: text,
        vi: "",
        streaming: true,
        final: false,
      })
      .catch(() => {});

    // Tôn trọng đúng thứ tự ưu tiên API người dùng xếp (nếu #1 là Local AI/Gemini thì không ép gọi Groq trước)
    let liveProfiles = (cfg.apiProfiles || [])
      .map((p) => resolveProfileConfig(p))
      .filter((p) => isProfileConfigured(p));
    if (!cfg.isPro && liveProfiles.length > 1) {
      liveProfiles = liveProfiles.slice(0, 1);
    }
    await limitsReady;
    const firstAvailable = liveProfiles.find((p) => availableAt(p) <= Date.now());
    if (firstAvailable && firstAvailable.provider === "groq" && firstAvailable.apiKey) {
      const streamRes = await streamTranslateWithGroq(firstAvailable.apiKey, tabId, seq, text, targetLang, cfg).catch(() => ({ok:false}));
      if (seq < lastDisplayedLiveSeq || streamRes.aborted || !whisperTabId || tabId !== whisperTabId) return;
      if (streamRes.ok && streamRes.text) {
        if (seq < lastDisplayedLiveSeq) return;
        rememberLive(cacheKey,streamRes.text);
        whisperContext.push({ orig: text, trans: streamRes.text });
        if (whisperContext.length > 8) whisperContext = whisperContext.slice(-8);
        await sendLive(tabId, {
          type: "SUBVIDEO_LIVE_CAPTION",
          seq,
          source: text,
          vi: streamRes.text,
          streaming: false,
          final: true,
        });
        return;
      }
    }

    // Dùng bộ dịch đa API chuẩn (tự động chuyển sang Local AI / API dự phòng khi API chính 429 hoặc lỗi)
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
      const delayMs = Math.min(trRes.retryAfterMs || 60000, 2147483000);
      if (chatTimer) clearTimeout(chatTimer);
      pendingChatRetry = { session, tabId, seq, text, lang };
      scheduleAlarmBackup(ALARM_CHAT_RETRY, delayMs);
      chatTimer = setTimeout(() => {
        chatTimer = null;
        pendingChatRetry = null;
        clearAlarmBackup(ALARM_CHAT_RETRY);
        if (session === sessionId && seq === lastDisplayedLiveSeq) void translateAndDisplayLive(tabId,seq,text,lang);
      }, delayMs);
      await liveStatus(tabId,{info:trRes.error});
      return;
    }
    if (!trRes.ok) {
      await sendLive(tabId, {
        type: "SUBVIDEO_LIVE_CAPTION",
        seq,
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
      seq,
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
  retryTimer = chatTimer = pendingAsrChunk = pendingChatRetry = null;
  clearAlarmBackup(ALARM_ASR_RETRY);
  clearAlarmBackup(ALARM_CHAT_RETRY);
  asrBusy = false;
  whisperContext = [];
  void chrome.runtime.sendMessage({target:"offscreen",type:"SV_CLEAR_AUDIO",epoch}).catch(()=>{});
}

async function tryLocalWhisperFallback(bytes) {
  try {
    const now = Date.now();
    if (now - localWhisperAvailCache.checkedAt > 30000) {
      const health = await callLocalServer("/health");
      const installed = Boolean(health && health.ok && health.data && health.data.whisper && health.data.whisper.installed);
      localWhisperAvailCache = { checkedAt: now, ready: installed };
    }
    if (!localWhisperAvailCache.ready) return { ok: false };
    const asrRes = await callLocalServer("/asr?language=auto", {
      method: "POST",
      binaryBody: bytes,
    });
    if (!asrRes || !asrRes.ok) {
      localWhisperAvailCache = { checkedAt: Date.now(), ready: false };
      return { ok: false };
    }
    return {
      ok: true,
      text: String((asrRes.data && asrRes.data.text) || "").trim(),
      language: normalizeWhisperLangCode(asrRes.data && asrRes.data.language),
      segments: Array.isArray(asrRes.data && asrRes.data.segments) ? asrRes.data.segments : [],
    };
  } catch (_e) {
    localWhisperAvailCache = { checkedAt: Date.now(), ready: false };
    return { ok: false };
  }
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
    const groqKeys = findGroqApiKeys(cfg);

    let text = "";
    let lang = "";
    let segments = [];

    if (session !== sessionId) return;
    if (whisperAsrMode === "groq") {
      if (groqKeys.length === 0) throw Error("Hãy lưu lại khóa Groq để tiếp tục nghe.");
      await limitsReady;
      if (session !== sessionId) return;

      const now = Date.now();
      const readyKeys = groqKeys.filter((k) => groqAsrAvailableAt(k) <= now);
      const earliestAsr = Math.min(...groqKeys.map((k) => groqAsrAvailableAt(k)));
      const wait = readyKeys.length > 0 ? nextAsr - now : Math.max(earliestAsr, nextAsr) - now;

      if (wait > 0) {
        // Nếu tất cả key Groq Whisper đều đang cooldown 429, thử chuyển sang Whisper cục bộ nếu đang chạy
        if (readyKeys.length === 0 && earliestAsr > now) {
          const localFallback = await tryLocalWhisperFallback(bytes);
          if (!whisperTabId || tabId !== whisperTabId || session !== sessionId) return;
          if (localFallback.ok) {
            text = localFallback.text;
            lang = localFallback.language;
            segments = localFallback.segments;
          }
        }
        if (!text) {
          if (!pendingAsrChunk) pendingAsrChunk = {tabId,wavBase64,timing};
          const delayMs = Math.min(wait, 2147483000);
          scheduleAlarmBackup(ALARM_ASR_RETRY, delayMs);
          retryTimer = setTimeout(() => {
            retryTimer = null;
            clearAlarmBackup(ALARM_ASR_RETRY);
            if (session === sessionId) drainAudio();
          }, delayMs);
          if (readyKeys.length === 0 && earliestAsr > now) {
            void liveStatus(tabId,{info:rateError(earliestAsr).error});
          }
          return;
        }
      }

      if (!text) {
        nextAsr = Date.now() + 4100;
        let groqRes = null;
        let allRateLimited = true;
        for (const k of readyKeys) {
          groqRes = await transcribeWithGroq(k, bytes, !!timing);
          if (!whisperTabId || tabId !== whisperTabId || session !== sessionId) return;
          if (groqRes.ok) {
            allRateLimited = false;
            break;
          }
          if (groqRes.status !== 429) {
            allRateLimited = false;
            break;
          }
        }

        if (!groqRes || !groqRes.ok) {
          if (allRateLimited) {
            const localFallback = await tryLocalWhisperFallback(bytes);
            if (!whisperTabId || tabId !== whisperTabId || session !== sessionId) return;
            if (localFallback.ok) {
              text = localFallback.text;
              lang = localFallback.language;
              segments = localFallback.segments;
            } else {
              if (!pendingAsrChunk) pendingAsrChunk = {tabId,wavBase64,timing};
              return;
            }
          } else {
            await sendLive(tabId, {
              type: "SUBVIDEO_LIVE_CAPTION",
              error: (groqRes && groqRes.error) || "Groq Whisper lỗi khi nhận dạng.",
            });
            return;
          }
        } else {
          text = groqRes.text;
          lang = groqRes.language;
          segments = groqRes.segments;
        }
      }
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
            .filter((p, idx) => isProfileConfigured(p) || p.apiKey || (p.provider === "custom" && p.customBaseUrl) || idx === 0);
          next.apiProfiles = cleaned;
          clearProfileCooldown();
          const primary = cleaned.find((p) => isProfileConfigured(p)) || cleaned[0];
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
        if (typeof msg.autoListen === "boolean") next.autoListen = msg.autoListen;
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
          .filter((p) => isProfileConfigured(p) || (p.provider === "custom" && p.baseUrl));

        if (active.length === 0) {
          sendResponse({
            ok: false,
            error: "Chưa nhập API key (hoặc Base URL + model Local AI) nào.",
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
        const active = (cfg.apiProfiles || []).filter((p) => isProfileConfigured(p));
        if (active.length === 0) {
          sendResponse({
            ok: false,
            error: "Chưa nhập API key dịch (hoặc Local AI Base URL + model) trong popup SubVideo.",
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
