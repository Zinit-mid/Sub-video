// Điều phối trên YouTube:
// - Mốc 1: Phụ đề tiếng Việt độc lập (ưu tiên Việt có sẵn, dịch gọn kèm ngữ cảnh + glossary, prefetch ~55s).
// - Mốc 2: Lồng tiếng VieNeu-TTS cục bộ (prefetch ~50s, tăng tốc <= 1.3x, ducking tiếng gốc, tua/pause/ratechange).
// - Mốc 3: Nhận phụ đề trực tiếp từ Whisper nếu người dùng bật chế độ nghe cho video không có phụ đề.

(() => {
  if (window.__SUBVIDEO_CONTENT_LOADED__) return;
  window.__SUBVIDEO_CONTENT_LOADED__ = true;

  const MAIN_SOURCE = "subvideo-main";
  const CMD_SOURCE = "subvideo-content";

  const PREFETCH_BEHIND_MS = 2000;

  let settings = {
    provider: "gemini",
    apiKey: "",
    model: "",
    uiLang: "vi",
    targetLang: "vi",
    bilingual: false,
    glossary: [],
    prefetchMode: "1m",
    enabled: false,
    dubbingEnabled: false,
    dubVolume: 1.0,
    duckRatio: 0.2,
    baseSpeed: 1.0,
    offsetMs: 0,
    vieneuVoice: "",
    isPro: false,
  };

  function tr(key) {
    return window.SubVideoI18n ? window.SubVideoI18n.t(settings.uiLang || "vi", key) : key;
  }

  let videoEl = null;
  let currentVideoId = "";
  let currentTitle = "";
  let currentTracks = [];
  let selectedTrack = null;
  let loadedTrackSig = "";
  let isNativeVi = false;
  let sentences = []; // [{ id, key, startMs, endMs, text }]
  let translations = new Map(); // key -> vi string
  let inFlightKeys = new Set();
  let runToken = 0;
  let prefetchRunning = false;
  let retryAfterTs = 0;
  let consecutiveErrors = 0;
  let lastPrefetchCheck = 0;
  let trackFallbackTimer = null;
  let lastRenderedKey = "";
  let whisperActive = false;
  const timing = window.SubVideoTiming?.create({
    render: renderCurrentSubtitle, send: sendRuntimeMessage, settings:()=>settings,
    live:()=>whisperActive, speak:text=>audioSync.enqueueLiveSpeech("timed_"+Date.now(),text)
  });
  let autoRequested = false;
  function stopLive() {
    timing?.state(false);
    autoRequested = false;
    if (whisperActive) void sendRuntimeMessage({type:"SV_END"});
    whisperActive = false;
  }
  async function tryAuto() {
    if (!autoRequested || whisperActive || sentences.length || !settings.enabled) return;
    autoRequested = false;
    window.SubVideoOverlay.setStatus("Đang kiểm tra Whisper và quyền thu âm…");
    const reply = await sendRuntimeMessage({type:"SV_AUTO"});
    if (!reply?.ok) window.SubVideoOverlay.setStatus(reply?.error || "Lỗi bật Whisper", {isError:true});
  }
  window.addEventListener("pagehide", stopLive);
  document.addEventListener("encrypted", stopLive, true);


  function formatRuntimeError(raw) {
    const str = String(raw || "");
    if (str.includes("Extension context invalidated")) {
      return tr("stReloadPage");
    }
    return str || tr("msgNoResponse");
  }

  function sendRuntimeMessage(msg, timeoutMs = 60000) {
    return new Promise((resolve) => {
      let settled = false;
      const done = (val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(val);
      };
      const timer = setTimeout(() => {
        done({ ok: false, error: tr("stTimeout") });
      }, timeoutMs);

      try {
        chrome.runtime.sendMessage(msg, (resp) => {
          if (chrome.runtime.lastError) {
            done({ ok: false, error: formatRuntimeError(chrome.runtime.lastError.message) });
            return;
          }
          done(resp || { ok: false, error: "Không nhận được phản hồi từ tiện ích." });
        });
      } catch (err) {
        done({ ok: false, error: formatRuntimeError(err && err.message ? err.message : err) });
      }
    });
  }

  const audioSync = window.SubVideoAudioSync.createController({
    sendMessage: sendRuntimeMessage,
    onError: (errMsg) => {
      window.SubVideoOverlay.setDubState(settings.dubbingEnabled, "error");
      window.SubVideoOverlay.setStatus(errMsg, { isError: true });
    },
  });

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
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("")
      .slice(0, 12);
  }

  function matchesLang(langCode, target) {
    const code = String(langCode || "").toLowerCase();
    const tgt = String(target || "vi").toLowerCase();
    return code === tgt || code.startsWith(`${tgt}-`);
  }

  function pickBestTrack(tracks) {
    if (!Array.isArray(tracks) || tracks.length === 0) return null;
    const tgt = settings.targetLang || "vi";

    // Nếu video đã có sẵn phụ đề đúng ngôn ngữ đích (thủ công hoặc tự động) -> dùng luôn không dịch lại
    const targetManual = tracks.find((t) => matchesLang(t.languageCode, tgt) && t.kind !== "asr");
    if (targetManual) return { track: targetManual, nativeTarget: true };

    const targetAuto = tracks.find((t) => matchesLang(t.languageCode, tgt) && t.kind === "asr");
    if (targetAuto) return { track: targetAuto, nativeTarget: true };

    // Ngược lại ưu tiên phụ đề gốc thủ công (bất kỳ ngôn ngữ nào), rồi phụ đề tự động
    const anyManual = tracks.find((t) => t.kind !== "asr");
    if (anyManual) return { track: anyManual, nativeTarget: false };

    return { track: tracks[0], nativeTarget: false };
  }

  function clearVideoState() {
    if (whisperActive) stopLive();
    runToken += 1;
    currentTracks = [];
    selectedTrack = null;
    loadedTrackSig = "";
    isNativeVi = false;
    sentences = [];
    translations = new Map();
    inFlightKeys = new Set();
    prefetchRunning = false;
    retryAfterTs = 0;
    lastRenderedKey = "";
    whisperActive = false;
    if (trackFallbackTimer) {
      clearTimeout(trackFallbackTimer);
      trackFallbackTimer = null;
    }
    audioSync.resetForVideo(currentVideoId);
    window.SubVideoOverlay.setSubtitle("");
    window.SubVideoOverlay.clearStatus();
  }

  function applyAudioOptionsFromSettings() {
    audioSync.updateOptions({
      dubVolume: settings.dubVolume,
      duckRatio: settings.duckRatio,
      baseSpeed: settings.baseSpeed,
      offsetMs: settings.offsetMs,
      voice: settings.vieneuVoice,
    });
    window.SubVideoOverlay.setTargetLang(settings.targetLang || "vi");
    window.SubVideoOverlay.setTuning({
      dubVolume: settings.dubVolume,
      duckRatio: settings.duckRatio,
      baseSpeed: settings.baseSpeed,
      offsetMs: settings.offsetMs,
      bilingual: Boolean(settings.bilingual),
    });
  }

  async function loadSettings() {
    const resp = await sendRuntimeMessage({ type: "SUBVIDEO_GET_SETTINGS" });
    if (resp && resp.ok && resp.settings) {
      settings = { ...settings, ...resp.settings };
      applyAudioOptionsFromSettings();
    }
  }

  async function verifyLocalTtsReady() {
    const res = await sendRuntimeMessage({ type: "SUBVIDEO_LOCAL_HEALTH" });
    if (!res.ok) {
      return { ok: false, error: res.error || "Máy chủ VieNeu-TTS cục bộ (127.0.0.1) chưa chạy." };
    }
    const vn = (res.data && res.data.vieneu) || {};
    if (!vn.installed) {
      return {
        ok: false,
        error: "Chưa cài VieNeu-TTS trên máy chủ cục bộ. Chạy install.bat rồi mở run_server_hidden.vbs.",
      };
    }
    if (vn.error) {
      return { ok: false, error: vn.error };
    }
    return { ok: true, loading: Boolean(vn.loading && !vn.ready), voice: vn.voice || "" };
  }

  async function toggleSubtitles() {
    const nextEnabled = !settings.enabled;
    settings.enabled = nextEnabled;
    if (!nextEnabled) stopLive();
    if (!nextEnabled && settings.dubbingEnabled) {
      settings.dubbingEnabled = false;
      audioSync.setEnabled(false);
      window.SubVideoOverlay.setDubState(false, "idle");
    }
    await sendRuntimeMessage({
      type: "SUBVIDEO_SAVE_SETTINGS",
      enabled: settings.enabled,
      dubbingEnabled: settings.dubbingEnabled,
    });
    window.SubVideoOverlay.setEnabledState(nextEnabled, nextEnabled ? "loading" : "idle");

    if (nextEnabled) {
      await startForCurrentVideo();
    } else {
      runToken += 1;
      inFlightKeys.clear();
      prefetchRunning = false;
      window.SubVideoOverlay.setSubtitle("", "");
      window.SubVideoOverlay.clearStatus();
    }
  }

  async function toggleDubbing() {
    if (!settings.isPro) {
      window.SubVideoOverlay.setDubState(false, "idle");
      window.SubVideoOverlay.setStatus(tr("stProRequired"), { autoHideMs: 4500 });
      return;
    }
    if ((settings.targetLang || "vi") !== "vi") {
      window.SubVideoOverlay.setStatus(tr("stDubOnlyVi"), {
        autoHideMs: 3500,
      });
      return;
    }

    const nextDub = !settings.dubbingEnabled;
    if (nextDub) {
      window.SubVideoOverlay.setDubState(true, "loading");
      const ttsCheck = await verifyLocalTtsReady();
      if (!ttsCheck.ok) {
        settings.dubbingEnabled = false;
        audioSync.setEnabled(false);
        window.SubVideoOverlay.setDubState(true, "error");
        window.SubVideoOverlay.setStatus(ttsCheck.error, { isError: true });
        setTimeout(() => {
          if (!settings.dubbingEnabled) window.SubVideoOverlay.setDubState(false, "idle");
        }, 4000);
        return;
      }

      settings.dubbingEnabled = true;
      if (!settings.enabled) {
        settings.enabled = true;
        window.SubVideoOverlay.setEnabledState(true, "loading");
      }
      await sendRuntimeMessage({
        type: "SUBVIDEO_SAVE_SETTINGS",
        enabled: settings.enabled,
        dubbingEnabled: true,
      });

      audioSync.resetForVideo(currentVideoId || "yt_live");
      audioSync.setEnabled(true);
      window.SubVideoOverlay.setDubState(true, "ready");
      if (ttsCheck.loading) {
        window.SubVideoOverlay.setStatus("VieNeu-TTS đang nạp model (~5-10 giây)...", { autoHideMs: 5000 });
      } else {
        window.SubVideoOverlay.setStatus("Đã bật lồng tiếng VieNeu-TTS.", { autoHideMs: 2500 });
      }

      if (sentences.length === 0 && !whisperActive) {
        await startForCurrentVideo();
      } else if (sentences.length > 0) {
        audioSync.prefetchWindow(sentences, translations);
        audioSync.tick(sentences, translations);
      }
    } else {
      settings.dubbingEnabled = false;
      audioSync.setEnabled(false);
      window.SubVideoOverlay.setDubState(false, "idle");
      await sendRuntimeMessage({ type: "SUBVIDEO_SAVE_SETTINGS", dubbingEnabled: false });
    }
  }

  function handleBilingualChange(nextBilingual) {
    if (!settings.isPro && nextBilingual) {
      settings.bilingual = false;
      window.SubVideoOverlay.setTuning({ bilingual: false });
      window.SubVideoOverlay.setStatus(tr("stProRequired"), { autoHideMs: 4500 });
      return;
    }
    settings.bilingual = Boolean(nextBilingual);
    lastRenderedKey = "";
    renderCurrentSubtitle();
    void sendRuntimeMessage({ type: "SUBVIDEO_SAVE_SETTINGS", bilingual: settings.bilingual });
  }

  function handleTuningChange(nextTuning) {
    settings.dubVolume = nextTuning.dubVolume;
    settings.duckRatio = nextTuning.duckRatio;
    settings.baseSpeed = nextTuning.baseSpeed;
    settings.offsetMs = nextTuning.offsetMs;
    audioSync.updateOptions(nextTuning);
    void sendRuntimeMessage({
      type: "SUBVIDEO_SAVE_SETTINGS",
      dubVolume: nextTuning.dubVolume,
      duckRatio: nextTuning.duckRatio,
      baseSpeed: nextTuning.baseSpeed,
      offsetMs: nextTuning.offsetMs,
    });
  }

  async function checkTranslationReady() {
    const res = await sendRuntimeMessage({ type: "SUBVIDEO_CHECK_READY" });
    if (!res.ok) {
      return { ok: false, error: res.error || "Chưa cấu hình API dịch." };
    }
    return { ok: true, data: res };
  }

  async function startForCurrentVideo() {
    if (!settings.enabled) return;

    const vid = getVideoIdFromUrl();
    if (!vid) return;

    if (vid !== currentVideoId) {
      currentVideoId = vid;
      clearVideoState();
    }

    if (settings.dubbingEnabled) {
      audioSync.resetForVideo(currentVideoId);
      audioSync.setEnabled(true);
      window.SubVideoOverlay.setDubState(true, "ready");
    }

    const token = runToken;
    window.SubVideoOverlay.setEnabledState(true, "loading");
    window.SubVideoOverlay.setStatus("Đang lấy danh sách phụ đề YouTube...");

    postToMain("SUBVIDEO_QUERY_PLAYER");

    if (currentTracks.length > 0 && sentences.length === 0) {
      await requestSelectedTrack(token);
    } else if (sentences.length > 0) {
      window.SubVideoOverlay.setEnabledState(true, "ready");
      window.SubVideoOverlay.clearStatus();
      renderCurrentSubtitle();
      if (!isNativeVi) {
        void runPrefetchLoop(token);
      } else if (settings.dubbingEnabled) {
        audioSync.prefetchWindow(sentences, translations);
      }
    }
  }

  async function requestSelectedTrack(token) {
    if (token !== runToken || !settings.enabled) return;
    const pick = pickBestTrack(currentTracks);
    if (!pick) {
      if (autoRequested) {
        setTimeout(() => {
          if (token === runToken && !currentTracks.length && !document.querySelector("video")?.mediaKeys) void tryAuto();
        }, 1400);
        return;
      }
      window.SubVideoOverlay.setEnabledState(true, "error");
      window.SubVideoOverlay.setStatus(
        "Video này không có phụ đề — bạn có thể mở popup tiện ích để bật Whisper nghe trực tiếp.",
        { isError: true }
      );
      return;
    }

    selectedTrack = pick.track;
    isNativeVi = pick.nativeTarget;

    if (!isNativeVi) {
      const health = await checkTranslationReady();
      if (token !== runToken) return;
      if (!health.ok) {
        window.SubVideoOverlay.setEnabledState(true, "error");
        window.SubVideoOverlay.setStatus(health.error, { isError: true });
        return;
      }
    }

    window.SubVideoOverlay.setStatus(
      isNativeVi
        ? "Đang nạp phụ đề có sẵn (không cần dịch)..."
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

    const tgt = settings.targetLang || "vi";
    if (payload.tlang && !matchesLang(payload.tlang, tgt)) return;

    const rawCues = window.SubVideoMerger.parseTimedtext(payload.body);
    if (rawCues.length === 0) return;

    const payloadIsTarget =
      matchesLang(payload.tlang, tgt) || (!payload.tlang && matchesLang(payload.lang, tgt));

    if (sentences.length > 0 && isNativeVi && !payloadIsTarget) return;
    if (sentences.length > 0 && selectedTrack && payload.lang !== selectedTrack.languageCode && !payloadIsTarget) {
      return;
    }

    const trackSig = `${vid}:${tgt}:${payload.lang || ""}:${payload.kind || ""}:${payload.tlang || ""}:${rawCues.length}`;
    if (sentences.length > 0 && loadedTrackSig === trackSig) {
      return;
    }

    if (trackFallbackTimer) {
      clearTimeout(trackFallbackTimer);
      trackFallbackTimer = null;
    }

    const merged = window.SubVideoMerger.mergeIntoSentences(rawCues);
    if (merged.length === 0) return;

    runToken += 1;
    const token = runToken;
    loadedTrackSig = trackSig;
    sentences = merged;
    isNativeVi = payloadIsTarget;
    translations = new Map();
    inFlightKeys.clear();
    prefetchRunning = false;
    retryAfterTs = 0;
    lastRenderedKey = "";
    audioSync.resetForVideo(currentVideoId);
    if (settings.dubbingEnabled && tgt === "vi") audioSync.setEnabled(true);

    if (isNativeVi) {
      for (const s of sentences) {
        translations.set(s.key, s.text);
      }
      void sendRuntimeMessage({
        type: "SUBVIDEO_SAVE_NATIVE",
        videoId: currentVideoId,
        targetLang: tgt,
        sourceLang: payload.lang || tgt,
        items: sentences.map((s) => ({
          id: s.id,
          key: s.key,
          start_ms: s.startMs,
          end_ms: s.endMs,
          vi: s.text,
        })),
      });
      window.SubVideoOverlay.setEnabledState(true, "ready");
      window.SubVideoOverlay.setStatus("Đang dùng phụ đề có sẵn của video (không dịch lại).", {
        autoHideMs: 3000,
      });
      renderCurrentSubtitle();
      if (settings.dubbingEnabled && tgt === "vi") {
        audioSync.prefetchWindow(sentences, translations);
        audioSync.tick(sentences, translations);
      }
      return;
    }

    if (!settings.enabled) return;

    const health = await checkTranslationReady();
    if (token !== runToken || !settings.enabled) return;
    if (!health.ok) {
      window.SubVideoOverlay.setEnabledState(true, "error");
      window.SubVideoOverlay.setStatus(health.error, { isError: true });
      return;
    }

    const gHash = await computeGlossaryHash(settings.glossary);
    const cacheResp = await sendRuntimeMessage({
      type: "SUBVIDEO_GET_CACHE",
      videoId: currentVideoId,
      targetLang: tgt,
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
    if (settings.dubbingEnabled && tgt === "vi") {
      audioSync.prefetchWindow(sentences, translations);
      audioSync.tick(sentences, translations);
    }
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
      } else if (timeMs >= s.endMs) {
        lo = mid + 1;
      } else {
        return mid;
      }
    }
    return -1;
  }

  function renderCurrentSubtitle() {
    if (whisperActive) return;
    if (!settings.enabled || !videoEl || sentences.length === 0) {
      if (lastRenderedKey !== "") {
        lastRenderedKey = "";
        window.SubVideoOverlay.setSubtitle("", "");
      }
      return;
    }

    const nowMs = Math.round(videoEl.currentTime * 1000) - settings.offsetMs;
    const idx = findSentenceIndexAt(nowMs);
    if (idx === -1) {
      if (lastRenderedKey !== "") {
        lastRenderedKey = "";
        window.SubVideoOverlay.setSubtitle("", "");
      }
      return;
    }

    const s = sentences[idx];
    const vi = translations.get(s.key);
    const displayText = vi || "...";
    const origText = settings.bilingual && !isNativeVi ? s.text : "";
    const renderKey = `${s.key}:${displayText}:${origText}`;
    if (renderKey !== lastRenderedKey) {
      lastRenderedKey = renderKey;
      window.SubVideoOverlay.setSubtitle(displayText, origText);
    }
    if (!vi && prefetchRunning && !isNativeVi) {
      window.SubVideoOverlay.setStatus("Đang dịch phụ đề...");
    }
  }

  function getPrefetchProfile() {
    if (settings.prefetchMode === "full") {
      return { aheadMs: 60000, batchSize: 20, fullScan: true, paceMs: 1100 };
    }
    if (settings.prefetchMode === "5m") {
      return { aheadMs: 300000, batchSize: 18, fullScan: false, paceMs: 700 };
    }
    return { aheadMs: 60000, batchSize: 15, fullScan: false, paceMs: 300 };
  }

  function getNextBatchToTranslate() {
    if (!videoEl || sentences.length === 0) return { items: [], isBackground: false };
    const profile = getPrefetchProfile();
    const nowMs = Math.round(videoEl.currentTime * 1000);
    const windowStart = Math.max(0, nowMs - PREFETCH_BEHIND_MS);
    const windowEnd = nowMs + profile.aheadMs;

    // 1. Luôn ưu tiên dịch các câu trong cửa sổ gần chỗ đang xem trước
    const urgent = [];
    for (let i = 0; i < sentences.length; i += 1) {
      const s = sentences[i];
      if (s.endMs < windowStart) continue;
      if (s.startMs > windowEnd) break;
      if (!translations.has(s.key) && !inFlightKeys.has(s.key)) {
        urgent.push({ index: i, sentence: s });
        if (urgent.length >= profile.batchSize) break;
      }
    }
    if (urgent.length > 0) {
      const isImmediate = urgent.some((b) => b.sentence.startMs <= nowMs + 10000);
      return { items: urgent, isBackground: !isImmediate };
    }

    // 2. Nếu bật chế độ "Cả video (chạy nền)", dịch cuốn chiếu từ vị trí hiện tại tới hết phim, rồi quay lại phần đầu
    if (profile.fullScan) {
      const forward = [];
      for (let i = 0; i < sentences.length; i += 1) {
        const s = sentences[i];
        if (s.startMs <= windowEnd) continue;
        if (!translations.has(s.key) && !inFlightKeys.has(s.key)) {
          forward.push({ index: i, sentence: s });
          if (forward.length >= profile.batchSize) break;
        }
      }
      if (forward.length > 0) {
        return { items: forward, isBackground: true };
      }

      const earlier = [];
      for (let i = 0; i < sentences.length; i += 1) {
        const s = sentences[i];
        if (s.endMs >= windowStart) break;
        if (!translations.has(s.key) && !inFlightKeys.has(s.key)) {
          earlier.push({ index: i, sentence: s });
          if (earlier.length >= profile.batchSize) break;
        }
      }
      if (earlier.length > 0) {
        return { items: earlier, isBackground: true };
      }
    }

    return { items: [], isBackground: false };
  }

  function getContextBeforeIndex(firstIndex) {
    const ctx = [];
    for (let i = Math.max(0, firstIndex - 8); i < firstIndex; i += 1) {
      const s = sentences[i];
      const vi = translations.get(s.key);
      ctx.push(vi ? { orig: s.text, trans: vi } : { orig: s.text });
    }
    return ctx;
  }

  function getContextAfterIndex(lastIndex) {
    const upcoming = [];
    for (let i = lastIndex + 1; i < Math.min(sentences.length, lastIndex + 5); i += 1) {
      upcoming.push(sentences[i].text);
    }
    return upcoming;
  }

  function sleepMs(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function runPrefetchLoop(token) {
    if (prefetchRunning || isNativeVi || !settings.enabled) return;
    if (Date.now() < retryAfterTs) return;
    prefetchRunning = true;

    try {
      while (token === runToken && settings.enabled && !isNativeVi) {
        const profile = getPrefetchProfile();
        const picked = getNextBatchToTranslate();
        const batch = picked.items;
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
        } else if (profile.fullScan && picked.isBackground) {
          const pct = Math.min(99, Math.round((translations.size / Math.max(1, sentences.length)) * 100));
          window.SubVideoOverlay.setStatus(`Đang dịch nền cả video (${pct}%)...`);
        }

        const context = getContextBeforeIndex(batch[0].index);
        const upcomingContext = getContextAfterIndex(batch[batch.length - 1].index);
        const resp = await sendRuntimeMessage({
          type: "SUBVIDEO_TRANSLATE",
          payload: {
            video_id: currentVideoId,
            video_title: currentTitle || document.title.replace(/\s*-\s*YouTube$/, ""),
            source_lang: (selectedTrack && selectedTrack.languageCode) || "auto",
            target_lang: settings.targetLang || "vi",
            translation_style: settings.translationStyle || "auto",
            glossary: settings.glossary || [],
            context,
            upcoming_context: upcomingContext,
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
          consecutiveErrors += 1;
          const isRateOrOverload =
            resp.status === 429 ||
            resp.status === 503 ||
            resp.status === 529 ||
            String(resp.error || "").includes("429") ||
            String(resp.error || "").includes("503");
          retryAfterTs = Date.now() + (resp.retryAfterMs || (isRateOrOverload ? 12000 : 6000));

          // Nếu đang dịch nền cho đoạn tương lai (chỗ đang xem đã có phụ đề) và chỉ lỗi tạm thời, không hiện thanh đỏ làm phiền
          const showLoudError = needNow || !isRateOrOverload || consecutiveErrors >= 3;
          if (showLoudError) {
            window.SubVideoOverlay.setEnabledState(true, "error");
            window.SubVideoOverlay.setStatus(
              isRateOrOverload && !resp.retryAfterMs
                ? `${resp.error} (đang tự thử lại sau ít giây...)`
                : resp.error || "Lỗi khi dịch phụ đề.",
              { isError: true }
            );
          } else {
            window.SubVideoOverlay.clearStatus();
          }
          break;
        }

        consecutiveErrors = 0;
        retryAfterTs = 0;
        const items = (resp.data && resp.data.items) || [];
        for (const item of items) {
          if (item && item.key && item.vi) {
            translations.set(item.key, item.vi);
          }
        }

        window.SubVideoOverlay.setEnabledState(true, "ready");
        if (profile.fullScan && translations.size >= sentences.length) {
          window.SubVideoOverlay.setStatus("Đã dịch xong toàn bộ video!", { autoHideMs: 3000 });
        } else {
          window.SubVideoOverlay.clearStatus();
        }
        renderCurrentSubtitle();
        if (settings.dubbingEnabled) {
          audioSync.prefetchWindow(sentences, translations);
          audioSync.tick(sentences, translations);
        }

        if (picked.isBackground && profile.paceMs > 0) {
          await sleepMs(profile.paceMs);
        }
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
      videoEl.removeEventListener("pause", onPause);
      videoEl.removeEventListener("play", onPlay);
      videoEl.removeEventListener("ratechange", onRateChange);
    }

    videoEl = v;
    timing?.bind(videoEl);
    audioSync.bindVideo(videoEl);
    videoEl.addEventListener("timeupdate", onTimeUpdate);
    videoEl.addEventListener("seeked", onSeeked);
    videoEl.addEventListener("pause", onPause);
    videoEl.addEventListener("play", onPlay);
    videoEl.addEventListener("ratechange", onRateChange);
  }

  function onTimeUpdate() {
    if (!settings.enabled) return;
    renderCurrentSubtitle();

    if (settings.dubbingEnabled && sentences.length > 0 && !whisperActive) {
      audioSync.tick(sentences, translations);
    }

    const now = Date.now();
    if (!isNativeVi && !whisperActive && sentences.length > 0 && now - lastPrefetchCheck >= 700) {
      lastPrefetchCheck = now;
      void runPrefetchLoop(runToken);
    }
  }

  function onSeeked() {
    if (!settings.enabled) return;
    audioSync.handleSeek();
    lastRenderedKey = "";
    renderCurrentSubtitle();
    if (!isNativeVi && !whisperActive && sentences.length > 0) {
      // Nếu tua tới đoạn chưa dịch mà đang kẹt lô cũ ở vị trí khác, ưu tiên dịch ngay vị trí mới
      const nowMs = videoEl ? Math.round(videoEl.currentTime * 1000) : 0;
      const idx = findSentenceIndexAt(nowMs);
      const currentKey = idx >= 0 ? sentences[idx].key : "";
      if (prefetchRunning && (!currentKey || (!translations.has(currentKey) && !inFlightKeys.has(currentKey)))) {
        runToken += 1;
        inFlightKeys.clear();
        prefetchRunning = false;
      }
      retryAfterTs = 0;
      void runPrefetchLoop(runToken);
    }
    if (settings.dubbingEnabled && sentences.length > 0 && !whisperActive) {
      audioSync.prefetchWindow(sentences, translations);
      audioSync.tick(sentences, translations);
    }
  }

  function onPause() {
    audioSync.handlePause();
  }

  function onPlay() {
    audioSync.handlePlay();
  }

  function onRateChange() {
    audioSync.handleRateChange();
    if (settings.enabled) renderCurrentSubtitle();
  }

  function mountOverlay() {
    window.SubVideoOverlay.ensureMounted({
      onToggleSub: toggleSubtitles,
      onToggleDub: toggleDubbing,
      onTuningChange: handleTuningChange,
      onBilingualChange: handleBilingualChange,
    });
    window.SubVideoOverlay.setUiLang(settings.uiLang || "vi");
    window.SubVideoOverlay.setTargetLang(settings.targetLang || "vi");
  }

  function handleNavigation() {
    mountOverlay();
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
      window.SubVideoOverlay.setDubState(settings.dubbingEnabled, settings.dubbingEnabled ? "ready" : "idle");
      if (settings.enabled) {
        void startForCurrentVideo();
      } else {
        postToMain("SUBVIDEO_QUERY_PLAYER");
      }
    }
  }

  // Lắng nghe dữ liệu phụ đề từ main_world_hook.js
  window.addEventListener("message", (event) => {
    if (event.source !== window || !event.data || event.data.source !== MAIN_SOURCE) return;
    const { type, payload } = event.data;

    if (type === "SUBVIDEO_PLAYER_DATA" && payload) {
      const vid = getVideoIdFromUrl();
      if (!vid || payload.videoId !== vid) return;
      currentVideoId = payload.videoId;
      currentTitle = payload.title || "";
      currentTracks = Array.isArray(payload.tracks) ? payload.tracks : [];
      if (settings.enabled && !whisperActive) {
        const pick = pickBestTrack(currentTracks);
        if (sentences.length === 0 || (!isNativeVi && pick && pick.nativeTarget)) {
          void requestSelectedTrack(runToken);
        }
      }
    } else if (type === "SUBVIDEO_TIMEDTEXT" && payload) {
      if (!whisperActive) void handleTimedtextPayload(payload);
    }
  });

  // Lắng nghe phụ đề trực tiếp từ chế độ Whisper (Mốc 3.2)
  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (!msg || typeof msg.type !== "string") return;
    if (msg.type === "SV_CUES") {
      reply({ok:!!timing?.receive(msg)});
      return;
    }
    if (msg.type === "SV_ACTIVATE") {
      autoRequested = !!msg.auto;
      settings.enabled = true;
      reply({ok:true});
      void startForCurrentVideo();
      return;
    }
    if (msg.type === "SUBVIDEO_WHISPER_STATE" || (msg.type === "SUBVIDEO_LIVE_CAPTION" && (msg.error || msg.info || !(msg.vi || msg.source)))) reply({ok:true});
    if (msg.type === "SUBVIDEO_WHISPER_STATE") {
      autoRequested = false;
      whisperActive = Boolean(msg.active);
      timing?.bind(videoEl);
      timing?.state(whisperActive,msg.mode);
      mountOverlay();
      if (whisperActive) {
        settings.enabled = true;
        window.SubVideoOverlay.setEnabledState(true, "ready");
        window.SubVideoOverlay.setStatus(tr("stWhisperListening"), { autoHideMs: 4000 });
      } else {
        window.SubVideoOverlay.setStatus(tr("stWhisperStopped"), { autoHideMs: 2500 });
        window.SubVideoOverlay.setSubtitle("", "");
      }
    } else if (msg.type === "SUBVIDEO_LIVE_CAPTION") {
      whisperActive = true;
      mountOverlay();
      if (msg.info) { window.SubVideoOverlay.setStatus(msg.info); return; }
      if (msg.error) {
        window.SubVideoOverlay.setStatus(msg.error, { isError: true });
        return;
      }
      if (msg.vi || msg.source) {
        if (timing && !timing.direct(msg)) { reply({ok:true, queued:true}); return; }
        if (msg.streaming && !msg.vi) window.SubVideoOverlay.setStatus("Đang dịch…");
        else window.SubVideoOverlay.clearStatus();
        const mainText = msg.vi || msg.source || "";
        const subText = msg.vi && (settings.bilingual || msg.streaming) ? msg.source || "" : "";
        const shown = window.SubVideoOverlay.setSubtitle(mainText, subText);
        reply({ok:true, shown:!!shown});
        if (msg.vi && msg.final !== false && settings.dubbingEnabled && (settings.targetLang || "vi") === "vi") {
          audioSync.enqueueLiveSpeech(`live_${Date.now()}`, msg.vi);
        }
      }
    }
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    let glossaryChanged = false;
    let apiChanged = false;
    let targetLangChanged = false;

    if (changes.apiProfiles) {
      apiChanged = true;
    }
    if (changes.provider) {
      settings.provider = String(changes.provider.newValue || "gemini");
      apiChanged = true;
    }
    if (changes.apiKey) {
      settings.apiKey = String(changes.apiKey.newValue || "").trim();
      apiChanged = true;
    }
    if (changes.model) {
      settings.model = String(changes.model.newValue || "").trim();
      apiChanged = true;
    }
    if (changes.customBaseUrl) apiChanged = true;
    if (changes.proLicense) {
      const lic = changes.proLicense.newValue;
      settings.isPro = Boolean(lic && lic.active && lic.key);
      if (!settings.isPro) {
        settings.bilingual = false;
        settings.dubbingEnabled = false;
        audioSync.setEnabled(false);
        window.SubVideoOverlay.setDubState(false, "idle");
        window.SubVideoOverlay.setTuning({ bilingual: false });
        lastRenderedKey = "";
        renderCurrentSubtitle();
      }
    }
    if (changes.uiLang) {
      settings.uiLang = String(changes.uiLang.newValue || "vi");
      window.SubVideoOverlay.setUiLang(settings.uiLang);
    }
    if (changes.targetLang) {
      settings.targetLang = String(changes.targetLang.newValue || "vi");
      targetLangChanged = true;
      if (settings.targetLang !== "vi" && settings.dubbingEnabled) {
        settings.dubbingEnabled = false;
        audioSync.setEnabled(false);
        window.SubVideoOverlay.setDubState(false, "idle");
      }
      window.SubVideoOverlay.setTargetLang(settings.targetLang);
    }
    if (changes.bilingual) {
      settings.bilingual = Boolean(changes.bilingual.newValue);
      window.SubVideoOverlay.setTuning({ bilingual: settings.bilingual });
      lastRenderedKey = "";
      renderCurrentSubtitle();
    }
    if (apiChanged || targetLangChanged) {
      retryAfterTs = 0;
      consecutiveErrors = 0;
    }
    if (changes.glossary) {
      settings.glossary = Array.isArray(changes.glossary.newValue) ? changes.glossary.newValue : [];
      glossaryChanged = true;
    }
    if (changes.translationStyle) {
      settings.translationStyle = String(changes.translationStyle.newValue || "auto");
      glossaryChanged = true;
    }
    if (changes.prefetchMode) {
      settings.prefetchMode = String(changes.prefetchMode.newValue || "1m");
      apiChanged = true;
    }
    if (changes.vieneuVoice) {
      settings.vieneuVoice = String(changes.vieneuVoice.newValue || "");
      applyAudioOptionsFromSettings();
    }
    if (changes.dubVolume) settings.dubVolume = Number(changes.dubVolume.newValue);
    if (changes.duckRatio) settings.duckRatio = Number(changes.duckRatio.newValue);
    if (changes.baseSpeed) settings.baseSpeed = Number(changes.baseSpeed.newValue);
    if (changes.offsetMs) settings.offsetMs = Number(changes.offsetMs.newValue);
    if (changes.dubVolume || changes.duckRatio || changes.baseSpeed || changes.offsetMs) {
      applyAudioOptionsFromSettings();
    }

    if (settings.enabled && (glossaryChanged || apiChanged || targetLangChanged) && !whisperActive) {
      if (targetLangChanged) {
        runToken += 1;
        loadedTrackSig = "";
        translations.clear();
        inFlightKeys.clear();
        prefetchRunning = false;
        if (currentTracks.length > 0) {
          void requestSelectedTrack(runToken);
        } else if (sentences.length > 0) {
          isNativeVi = false;
          void runPrefetchLoop(runToken);
        }
        return;
      }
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
    mountOverlay();
    window.SubVideoOverlay.setEnabledState(settings.enabled, settings.enabled ? "loading" : "idle");
    window.SubVideoOverlay.setDubState(settings.dubbingEnabled, settings.dubbingEnabled ? "ready" : "idle");
    bindVideoElement();

    window.addEventListener("yt-navigate-finish", handleNavigation);
    window.addEventListener("yt-page-data-updated", handleNavigation);

    setInterval(() => {
      mountOverlay();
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
