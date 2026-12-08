// Điều phối chính trên YouTube: nhận diện đổi video (SPA), chọn track phụ đề,
// dùng luôn phụ đề Việt có sẵn, prefetch dịch trước 55 giây (trong khung 30–60s), và đồng bộ hiển thị.

(() => {
  if (window.__SUBVIDEO_CONTENT_LOADED__) return;
  window.__SUBVIDEO_CONTENT_LOADED__ = true;

  const MAIN_SOURCE = "subvideo-main";
  const CMD_SOURCE = "subvideo-content";

  const PREFETCH_AHEAD_MS = 55000; // Dịch trước ~55 giây (nằm trong khung 30–60 giây)
  const PREFETCH_BEHIND_MS = 2000;
  const BATCH_SIZE = 6;

  let settings = {
    serverPort: 18765,
    authToken: "",
    glossary: [],
    enabled: false,
  };

  let videoEl = null;
  let currentVideoId = "";
  let currentTitle = "";
  let currentTracks = [];
  let selectedTrack = null;
  let isNativeVi = false;
  let sentences = []; // [{ id, key, startMs, endMs, text }]
  let translations = new Map(); // key -> vi string
  let inFlightKeys = new Set();
  let runToken = 0; // Tăng mỗi khi đổi video hoặc tắt để hủy tác vụ cũ
  let prefetchRunning = false;
  let lastPrefetchCheck = 0;
  let trackFallbackTimer = null;
  let lastRenderedKey = "";

  function sendRuntimeMessage(msg) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (resp) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message || "Lỗi kết nối tiện ích." });
            return;
          }
          resolve(resp || { ok: false, error: "Không nhận được phản hồi từ tiện ích." });
        });
      } catch (err) {
        resolve({ ok: false, error: String(err) });
      }
    });
  }

  function postToMain(type, payload = {}) {
    window.postMessage({ source: CMD_SOURCE, type, payload }, window.location.origin);
  }

  function getVideoIdFromUrl() {
    try {
      const url = new URL(window.location.href);
      if (url.pathname === "/watch") {
        return url.searchParams.get("v") || "";
      }
      const m = url.pathname.match(/^\/shorts\/([A-Za-z0-9_-]{6,20})/);
      return m ? m[1] : "";
    } catch (_e) {
      return "";
    }
  }

  async function computeGlossaryHash(glossary) {
    const normalized = Array.from(
      new Set((glossary || []).map((t) => String(t).trim().toLowerCase()).filter(Boolean))
    ).sort();
    const data = new TextEncoder().encode(normalized.join("|"));
    const digest = await crypto.subtle.digest("SHA-256", data);
    const hex = Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    return hex.slice(0, 12);
  }

  function isVietnameseLang(langCode) {
    const code = String(langCode || "").toLowerCase();
    return code === "vi" || code.startsWith("vi-");
  }

  // Ưu tiên: (1) Việt thủ công -> (2) Việt tự động -> (3) Gốc thủ công (ưu tiên en) -> (4) Tự động
  function pickBestTrack(tracks) {
    if (!Array.isArray(tracks) || tracks.length === 0) return null;

    const viManual = tracks.find((t) => isVietnameseLang(t.languageCode) && t.kind !== "asr");
    if (viManual) return { track: viManual, nativeVi: true };

    const viAuto = tracks.find((t) => isVietnameseLang(t.languageCode) && t.kind === "asr");
    if (viAuto) return { track: viAuto, nativeVi: true };

    const enManual = tracks.find((t) => String(t.languageCode || "").toLowerCase().startsWith("en") && t.kind !== "asr");
    if (enManual) return { track: enManual, nativeVi: false };

    const anyManual = tracks.find((t) => t.kind !== "asr");
    if (anyManual) return { track: anyManual, nativeVi: false };

    const enAuto = tracks.find((t) => String(t.languageCode || "").toLowerCase().startsWith("en"));
    if (enAuto) return { track: enAuto, nativeVi: false };

    return { track: tracks[0], nativeVi: false };
  }

  function clearVideoState() {
    runToken += 1;
    currentTracks = [];
    selectedTrack = null;
    isNativeVi = false;
    sentences = [];
    translations = new Map();
    inFlightKeys = new Set();
    prefetchRunning = false;
    lastRenderedKey = "";
    if (trackFallbackTimer) {
      clearTimeout(trackFallbackTimer);
      trackFallbackTimer = null;
    }
    window.SubVideoOverlay.setSubtitle("");
    window.SubVideoOverlay.clearStatus();
  }

  async function loadSettings() {
    const resp = await sendRuntimeMessage({ type: "SUBVIDEO_GET_SETTINGS" });
    if (resp && resp.ok && resp.settings) {
      settings = resp.settings;
    }
  }

  async function toggleEnabled() {
    const nextEnabled = !settings.enabled;
    settings.enabled = nextEnabled;
    await sendRuntimeMessage({ type: "SUBVIDEO_SAVE_SETTINGS", enabled: nextEnabled });
    window.SubVideoOverlay.setEnabledState(nextEnabled, nextEnabled ? "loading" : "idle");

    if (nextEnabled) {
      await startForCurrentVideo();
    } else {
      runToken += 1;
      inFlightKeys.clear();
      prefetchRunning = false;
      window.SubVideoOverlay.setSubtitle("");
      window.SubVideoOverlay.clearStatus();
    }
  }

  async function checkServerHealth() {
    const res = await sendRuntimeMessage({ type: "SUBVIDEO_HEALTH" });
    if (!res.ok) {
      return { ok: false, error: res.error || "Máy chủ cục bộ chưa sẵn sàng." };
    }
    const api = res.data && res.data.translation_api;
    if (api && !api.ready) {
      return {
        ok: false,
        error: api.error || "Chưa cấu hình API dịch trong server/.env.",
      };
    }
    return { ok: true, data: res.data };
  }

  async function startForCurrentVideo() {
    if (!settings.enabled) return;

    const vid = getVideoIdFromUrl();
    if (!vid) return;

    if (vid !== currentVideoId) {
      currentVideoId = vid;
      clearVideoState();
    }

    const token = runToken;
    window.SubVideoOverlay.setEnabledState(true, "loading");
    window.SubVideoOverlay.setStatus("Đang lấy danh sách phụ đề YouTube...");

    // Yêu cầu main_world_hook đọc metadata của video hiện tại
    postToMain("SUBVIDEO_QUERY_PLAYER");

    // Nếu đã có tracks rồi thì kích hoạt tải phụ đề luôn
    if (currentTracks.length > 0 && sentences.length === 0) {
      await requestSelectedTrack(token);
    } else if (sentences.length > 0) {
      window.SubVideoOverlay.setEnabledState(true, "ready");
      window.SubVideoOverlay.clearStatus();
      renderCurrentSubtitle();
      if (!isNativeVi) {
        void runPrefetchLoop(token);
      }
    }
  }

  async function requestSelectedTrack(token) {
    if (token !== runToken || !settings.enabled) return;
    const pick = pickBestTrack(currentTracks);
    if (!pick) {
      window.SubVideoOverlay.setEnabledState(true, "error");
      window.SubVideoOverlay.setStatus("Video này không có phụ đề.", { isError: true });
      return;
    }

    selectedTrack = pick.track;
    isNativeVi = pick.nativeVi;

    if (!isNativeVi) {
      const health = await checkServerHealth();
      if (token !== runToken) return;
      if (!health.ok) {
        window.SubVideoOverlay.setEnabledState(true, "error");
        window.SubVideoOverlay.setStatus(health.error, { isError: true });
        return;
      }
    }

    window.SubVideoOverlay.setStatus(
      isNativeVi
        ? "Đang nạp phụ đề tiếng Việt có sẵn..."
        : `Đang nạp phụ đề gốc (${selectedTrack.languageCode})...`
    );

    postToMain("SUBVIDEO_FETCH_TRACK", {
      videoId: currentVideoId,
      baseUrl: selectedTrack.baseUrl,
      lang: selectedTrack.languageCode,
      kind: selectedTrack.kind || "",
    });

    if (trackFallbackTimer) clearTimeout(trackFallbackTimer);
    trackFallbackTimer = setTimeout(() => {
      if (token !== runToken || !settings.enabled || sentences.length > 0) return;
      window.SubVideoOverlay.setStatus(
        "YouTube đang chặn tải phụ đề tự động — hãy bấm bật nút CC trên trình phát 1 lần.",
        { isError: false }
      );
    }, 3500);
  }

  async function handleTimedtextPayload(payload) {
    if (!payload || !payload.body) return;
    const vid = getVideoIdFromUrl();
    if (!vid || (payload.videoId && payload.videoId !== vid)) return;

    // Bỏ qua bản tự dịch tlang của YouTube nếu ta đang muốn phụ đề gốc để dịch bằng LLM
    if (payload.tlang && !isVietnameseLang(payload.tlang)) return;

    const rawCues = window.SubVideoMerger.parseTimedtext(payload.body);
    if (rawCues.length === 0) return;

    // Nếu người dùng/player trả về đúng track tiếng Việt, dùng luôn không dịch lại
    const payloadIsVi =
      isVietnameseLang(payload.tlang) || (!payload.tlang && isVietnameseLang(payload.lang));

    // Nếu đã có phụ đề đang dùng mà payload mới không tốt hơn thì bỏ qua
    if (sentences.length > 0 && isNativeVi && !payloadIsVi) return;
    if (sentences.length > 0 && selectedTrack && payload.lang !== selectedTrack.languageCode && !payloadIsVi) {
      return;
    }

    if (trackFallbackTimer) {
      clearTimeout(trackFallbackTimer);
      trackFallbackTimer = null;
    }

    const merged = window.SubVideoMerger.mergeIntoSentences(rawCues);
    if (merged.length === 0) return;

    const token = runToken;
    sentences = merged;
    isNativeVi = payloadIsVi;
    translations = new Map();
    inFlightKeys.clear();
    lastRenderedKey = "";

    if (isNativeVi) {
      for (const s of sentences) {
        translations.set(s.key, s.text);
      }
      // Lưu cache bản Việt gốc lên server (nếu server đang chạy, không bắt buộc)
      if (settings.authToken) {
        void sendRuntimeMessage({
          type: "SUBVIDEO_SAVE_NATIVE",
          videoId: currentVideoId,
          sourceLang: payload.lang || "vi",
          items: sentences.map((s) => ({
            id: s.id,
            key: s.key,
            start_ms: s.startMs,
            end_ms: s.endMs,
            vi: s.text,
          })),
        });
      }
      window.SubVideoOverlay.setEnabledState(true, "ready");
      window.SubVideoOverlay.setStatus("Đang dùng phụ đề tiếng Việt có sẵn (không dịch lại).", {
        autoHideMs: 3000,
      });
      renderCurrentSubtitle();
      return;
    }

    if (!settings.enabled) return;

    // Kiểm tra sức khỏe server & API dịch trước khi dịch
    const health = await checkServerHealth();
    if (token !== runToken || !settings.enabled) return;
    if (!health.ok) {
      window.SubVideoOverlay.setEnabledState(true, "error");
      window.SubVideoOverlay.setStatus(health.error, { isError: true });
      return;
    }

    // Nạp trước cache đã dịch của video này (nếu có)
    const gHash = await computeGlossaryHash(settings.glossary);
    const cacheResp = await sendRuntimeMessage({
      type: "SUBVIDEO_GET_CACHE",
      videoId: currentVideoId,
      glossaryHash: gHash,
    });
    if (token !== runToken || !settings.enabled) return;

    if (cacheResp.ok && cacheResp.data && cacheResp.data.segments) {
      const segs = cacheResp.data.segments;
      for (const s of sentences) {
        if (segs[s.key] && segs[s.key].vi) {
          translations.set(s.key, segs[s.key].vi);
        }
      }
    }

    window.SubVideoOverlay.setEnabledState(true, "ready");
    renderCurrentSubtitle();
    void runPrefetchLoop(token);
  }

  function findSentenceIndexAt(timeMs) {
    let lo = 0;
    let hi = sentences.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const s = sentences[mid];
      if (timeMs < s.startMs) {
        hi = mid - 1;
      } else if (timeMs > s.endMs) {
        lo = mid + 1;
      } else {
        return mid;
      }
    }
    return -1;
  }

  function renderCurrentSubtitle() {
    if (!settings.enabled || !videoEl || sentences.length === 0) {
      if (lastRenderedKey !== "") {
        lastRenderedKey = "";
        window.SubVideoOverlay.setSubtitle("");
      }
      return;
    }

    const nowMs = Math.round(videoEl.currentTime * 1000);
    const idx = findSentenceIndexAt(nowMs);
    if (idx === -1) {
      if (lastRenderedKey !== "") {
        lastRenderedKey = "";
        window.SubVideoOverlay.setSubtitle("");
      }
      return;
    }

    const s = sentences[idx];
    const vi = translations.get(s.key);
    const displayText = vi || "...";
    const renderKey = `${s.key}:${displayText}`;
    if (renderKey !== lastRenderedKey) {
      lastRenderedKey = renderKey;
      window.SubVideoOverlay.setSubtitle(displayText);
    }
  }

  function getNextBatchToTranslate() {
    if (!videoEl || sentences.length === 0) return [];
    const nowMs = Math.round(videoEl.currentTime * 1000);
    const windowStart = Math.max(0, nowMs - PREFETCH_BEHIND_MS);
    const windowEnd = nowMs + PREFETCH_AHEAD_MS;

    const batch = [];
    for (let i = 0; i < sentences.length; i += 1) {
      const s = sentences[i];
      if (s.endMs < windowStart) continue;
      if (s.startMs > windowEnd) break;
      if (!translations.has(s.key) && !inFlightKeys.has(s.key)) {
        batch.push({ index: i, sentence: s });
        if (batch.length >= BATCH_SIZE) break;
      }
    }
    return batch;
  }

  function getContextBeforeIndex(firstIndex) {
    const ctx = [];
    for (let i = Math.max(0, firstIndex - 5); i < firstIndex; i += 1) {
      const vi = translations.get(sentences[i].key);
      if (vi) ctx.push(vi);
    }
    return ctx.slice(-4);
  }

  async function runPrefetchLoop(token) {
    if (prefetchRunning || isNativeVi || !settings.enabled) return;
    prefetchRunning = true;

    try {
      while (token === runToken && settings.enabled && !isNativeVi) {
        const batch = getNextBatchToTranslate();
        if (batch.length === 0) {
          window.SubVideoOverlay.clearStatus();
          break;
        }

        const keys = batch.map((b) => b.sentence.key);
        keys.forEach((k) => inFlightKeys.add(k));

        const nowMs = videoEl ? Math.round(videoEl.currentTime * 1000) : 0;
        const needNow = batch.some(
          (b) => b.sentence.startMs <= nowMs + 4000 && b.sentence.endMs >= nowMs
        );
        if (needNow) {
          window.SubVideoOverlay.setStatus("Đang dịch phụ đề...");
        }

        const context = getContextBeforeIndex(batch[0].index);
        const resp = await sendRuntimeMessage({
          type: "SUBVIDEO_TRANSLATE",
          payload: {
            video_id: currentVideoId,
            video_title: currentTitle || document.title.replace(/\s*-\s*YouTube$/, ""),
            source_lang: (selectedTrack && selectedTrack.languageCode) || "en",
            glossary: settings.glossary || [],
            context,
            items: batch.map((b) => ({
              id: b.sentence.id,
              key: b.sentence.key,
              start_ms: b.sentence.startMs,
              end_ms: b.sentence.endMs,
              text: b.sentence.text,
            })),
          },
        });

        keys.forEach((k) => inFlightKeys.delete(k));

        if (token !== runToken || !settings.enabled) break;

        if (!resp.ok) {
          window.SubVideoOverlay.setEnabledState(true, "error");
          window.SubVideoOverlay.setStatus(resp.error || "Lỗi khi dịch phụ đề.", { isError: true });
          break;
        }

        const items = (resp.data && resp.data.items) || [];
        for (const item of items) {
          if (item && item.key && item.vi) {
            translations.set(item.key, item.vi);
          }
        }

        window.SubVideoOverlay.setEnabledState(true, "ready");
        window.SubVideoOverlay.clearStatus();
        renderCurrentSubtitle();
      }
    } finally {
      if (token === runToken) {
        prefetchRunning = false;
      }
    }
  }

  function bindVideoElement() {
    const v = document.querySelector("video.html5-main-video");
    if (!v || v === videoEl) return;

    if (videoEl) {
      videoEl.removeEventListener("timeupdate", onTimeUpdate);
      videoEl.removeEventListener("seeked", onSeeked);
      videoEl.removeEventListener("ratechange", onRateChange);
    }

    videoEl = v;
    videoEl.addEventListener("timeupdate", onTimeUpdate);
    videoEl.addEventListener("seeked", onSeeked);
    videoEl.addEventListener("ratechange", onRateChange);
  }

  function onTimeUpdate() {
    if (!settings.enabled) return;
    renderCurrentSubtitle();

    const now = Date.now();
    if (!isNativeVi && sentences.length > 0 && now - lastPrefetchCheck >= 700) {
      lastPrefetchCheck = now;
      void runPrefetchLoop(runToken);
    }
  }

  function onSeeked() {
    if (!settings.enabled) return;
    lastRenderedKey = "";
    renderCurrentSubtitle();
    if (!isNativeVi && sentences.length > 0) {
      void runPrefetchLoop(runToken);
    }
  }

  function onRateChange() {
    if (!settings.enabled) return;
    renderCurrentSubtitle();
  }

  function handleNavigation() {
    window.SubVideoOverlay.ensureMounted(toggleEnabled);
    bindVideoElement();

    const vid = getVideoIdFromUrl();
    if (!vid) {
      currentVideoId = "";
      clearVideoState();
      return;
    }

    if (vid !== currentVideoId) {
      currentVideoId = vid;
      clearVideoState();
      window.SubVideoOverlay.setEnabledState(settings.enabled, settings.enabled ? "loading" : "idle");
      if (settings.enabled) {
        void startForCurrentVideo();
      } else {
        postToMain("SUBVIDEO_QUERY_PLAYER");
      }
    }
  }

  // Lắng nghe dữ liệu từ main_world_hook.js
  window.addEventListener("message", (event) => {
    if (event.source !== window || !event.data || event.data.source !== MAIN_SOURCE) return;
    const { type, payload } = event.data;

    if (type === "SUBVIDEO_PLAYER_DATA" && payload) {
      const vid = getVideoIdFromUrl();
      if (!vid || payload.videoId !== vid) return;
      currentVideoId = payload.videoId;
      currentTitle = payload.title || "";
      currentTracks = Array.isArray(payload.tracks) ? payload.tracks : [];
      if (settings.enabled) {
        const pick = pickBestTrack(currentTracks);
        if (sentences.length === 0 || (!isNativeVi && pick && pick.nativeVi)) {
          void requestSelectedTrack(runToken);
        }
      }
    } else if (type === "SUBVIDEO_TIMEDTEXT" && payload) {
      void handleTimedtextPayload(payload);
    }
  });

  // Cập nhật ngay nếu người dùng sửa cài đặt (token / glossary) trong popup
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    let glossaryChanged = false;
    if (changes.serverPort) settings.serverPort = Number(changes.serverPort.newValue) || 18765;
    if (changes.authToken) settings.authToken = String(changes.authToken.newValue || "").trim();
    if (changes.glossary) {
      settings.glossary = Array.isArray(changes.glossary.newValue) ? changes.glossary.newValue : [];
      glossaryChanged = true;
    }
    if (changes.enabled) {
      settings.enabled = Boolean(changes.enabled.newValue);
      window.SubVideoOverlay.setEnabledState(settings.enabled, settings.enabled ? "loading" : "idle");
    }

    if (settings.enabled && (glossaryChanged || changes.authToken || changes.serverPort)) {
      if (glossaryChanged && !isNativeVi) {
        translations.clear();
        inFlightKeys.clear();
      }
      if (sentences.length > 0 && !isNativeVi) {
        void runPrefetchLoop(runToken);
      } else if (currentVideoId) {
        void startForCurrentVideo();
      }
    }
  });

  async function init() {
    await loadSettings();
    window.SubVideoOverlay.ensureMounted(toggleEnabled);
    window.SubVideoOverlay.setEnabledState(settings.enabled, settings.enabled ? "loading" : "idle");
    bindVideoElement();

    window.addEventListener("yt-navigate-finish", handleNavigation);
    window.addEventListener("yt-page-data-updated", handleNavigation);

    // Đảm bảo nút và overlay luôn gắn lại khi YouTube dựng lại DOM trình phát
    setInterval(() => {
      window.SubVideoOverlay.ensureMounted(toggleEnabled);
      bindVideoElement();
      const vid = getVideoIdFromUrl();
      if (vid && vid !== currentVideoId) {
        handleNavigation();
      }
    }, 1500);

    handleNavigation();
  }

  void init();
})();
