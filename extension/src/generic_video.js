// Mốc 3.1 & 3.2 — Hỗ trợ video HTML5 trên các trang web khác ngoài YouTube (Coursera, Udemy, TED, Vimeo...).
// Tự chặn tuyệt đối Netflix và các trang/video có bảo vệ chống sao chép (DRM / EME).

(() => {
  if (window.__SUBVIDEO_GENERIC_LOADED__) return;
  window.__SUBVIDEO_GENERIC_LOADED__ = true;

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

  function isBlockedHost() {
    const h = window.location.hostname.toLowerCase();
    return DRM_BLOCKED_HOSTS.some((d) => h === d || h.endsWith(`.${d}`));
  }

  if (isBlockedHost()) {
    return;
  }

  const PREFETCH_AHEAD_MS = 55000;
  const PREFETCH_BEHIND_MS = 2000;
  const BATCH_SIZE = 12;

  let settings = {
    glossary: [],
    enabled: true,
    dubbingEnabled: false,
    dubVolume: 1.0,
    duckRatio: 0.2,
    baseSpeed: 1.0,
    offsetMs: 0,
    vieneuVoice: "",
  };

  let videoEl = null;
  let pageVideoId = "";
  let sentences = [];
  let translations = new Map();
  let inFlightKeys = new Set();
  let isNativeVi = false;
  let sourceLang = "en";
  let runToken = 0;
  let prefetchRunning = false;
  let retryAfterTs = 0;
  let lastPrefetchCheck = 0;
  let lastRenderedKey = "";
  let whisperActive = false;

  function sendRuntimeMessage(msg, timeoutMs = 32000) {
    return new Promise((resolve) => {
      let settled = false;
      const done = (val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(val);
      };
      const timer = setTimeout(() => {
        done({ ok: false, error: "Hết thời gian chờ phản hồi dịch (>32 giây)." });
      }, timeoutMs);
      try {
        chrome.runtime.sendMessage(msg, (resp) => {
          if (chrome.runtime.lastError) {
            done({ ok: false, error: chrome.runtime.lastError.message || "Lỗi kết nối tiện ích." });
            return;
          }
          done(resp || { ok: false, error: "Không nhận được phản hồi." });
        });
      } catch (err) {
        done({ ok: false, error: String(err) });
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

  function makePageVideoId() {
    const raw = `${window.location.hostname}${window.location.pathname}`;
    let h = 0x811c9dc5;
    for (let i = 0; i < raw.length; i += 1) {
      h ^= raw.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return `web_${(h >>> 0).toString(16).padStart(8, "0")}`;
  }

  function findMainVideo() {
    const videos = Array.from(document.querySelectorAll("video"));
    if (videos.length === 0) return null;
    videos.sort((a, b) => {
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      return rb.width * rb.height - ra.width * ra.height;
    });
    return videos[0];
  }

  function isVietnameseLang(lang) {
    const code = String(lang || "").toLowerCase();
    return code === "vi" || code.startsWith("vi-") || code.includes("viet");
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

  async function extractCuesFromVideo(v) {
    // 1. Thử đọc <track kind="subtitles|captions" src="...">
    const trackEls = Array.from(v.querySelectorAll("track")).filter((el) => {
      const k = (el.kind || "subtitles").toLowerCase();
      return k === "subtitles" || k === "captions" || !el.kind;
    });

    if (trackEls.length > 0) {
      const viEl = trackEls.find((el) => isVietnameseLang(el.srclang || el.label));
      const chosenEl = viEl || trackEls.find((el) => (el.srclang || "").toLowerCase().startsWith("en")) || trackEls[0];
      if (chosenEl && chosenEl.src) {
        try {
          const resp = await fetch(chosenEl.src, { credentials: "include" });
          if (resp.ok) {
            const text = await resp.text();
            const cues = window.SubVideoMerger.parseVttOrSrt(text);
            if (cues.length > 0) {
              return {
                cues,
                lang: chosenEl.srclang || "en",
                nativeVi: isVietnameseLang(chosenEl.srclang || chosenEl.label),
              };
            }
          }
        } catch (_e) {}
      }
    }

    // 2. Thử đọc trực tiếp video.textTracks (VTTCue đã nạp bởi trình phát như Coursera/Udemy/Vimeo)
    const tracks = Array.from(v.textTracks || []).filter(
      (t) => t.kind === "subtitles" || t.kind === "captions"
    );
    if (tracks.length > 0) {
      const viTrack = tracks.find((t) => isVietnameseLang(t.language || t.label));
      const chosen = viTrack || tracks.find((t) => (t.language || "").toLowerCase().startsWith("en")) || tracks[0];

      if (chosen.mode === "disabled") {
        chosen.mode = "hidden";
        // Chờ ngắn để trình duyệt tải cues
        await new Promise((r) => setTimeout(r, 900));
      } else if (chosen.mode === "showing") {
        chosen.mode = "hidden";
      }

      const cueList = Array.from(chosen.cues || []);
      const cues = [];
      for (const c of cueList) {
        const text = String(c.text || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
        if (!text) continue;
        cues.push({
          startMs: Math.max(0, Math.round((c.startTime || 0) * 1000)),
          endMs: Math.max(300, Math.round((c.endTime || 0) * 1000)),
          text,
        });
      }
      if (cues.length > 0) {
        return {
          cues,
          lang: chosen.language || "en",
          nativeVi: isVietnameseLang(chosen.language || chosen.label),
        };
      }
    }

    return null;
  }

  function findSentenceIndexAt(timeMs) {
    let lo = 0;
    let hi = sentences.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const s = sentences[mid];
      if (timeMs < s.startMs) hi = mid - 1;
      else if (timeMs > s.endMs) lo = mid + 1;
      else return mid;
    }
    return -1;
  }

  function renderCurrentSubtitle() {
    if (whisperActive) return;
    if (!settings.enabled || !videoEl || sentences.length === 0) {
      if (lastRenderedKey !== "") {
        lastRenderedKey = "";
        window.SubVideoOverlay.setSubtitle("");
      }
      return;
    }
    const nowMs = Math.round(videoEl.currentTime * 1000) - settings.offsetMs;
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
    const key = `${s.key}:${displayText}`;
    if (key !== lastRenderedKey) {
      lastRenderedKey = key;
      window.SubVideoOverlay.setSubtitle(displayText);
    }
  }

  function getNextBatch() {
    if (!videoEl || sentences.length === 0) return [];
    const nowMs = Math.round(videoEl.currentTime * 1000);
    const winStart = Math.max(0, nowMs - PREFETCH_BEHIND_MS);
    const winEnd = nowMs + PREFETCH_AHEAD_MS;
    const batch = [];
    for (let i = 0; i < sentences.length; i += 1) {
      const s = sentences[i];
      if (s.endMs < winStart) continue;
      if (s.startMs > winEnd) break;
      if (!translations.has(s.key) && !inFlightKeys.has(s.key)) {
        batch.push({ index: i, sentence: s });
        if (batch.length >= BATCH_SIZE) break;
      }
    }
    return batch;
  }

  async function runPrefetchLoop(token) {
    if (prefetchRunning || isNativeVi || !settings.enabled || whisperActive) return;
    if (Date.now() < retryAfterTs) return;
    prefetchRunning = true;
    try {
      while (token === runToken && settings.enabled && !isNativeVi && !whisperActive) {
        const batch = getNextBatch();
        if (batch.length === 0) {
          window.SubVideoOverlay.clearStatus();
          break;
        }
        batch.forEach((b) => inFlightKeys.add(b.sentence.key));
        const ctx = [];
        for (let i = Math.max(0, batch[0].index - 4); i < batch[0].index; i += 1) {
          const vi = translations.get(sentences[i].key);
          if (vi) ctx.push(vi);
        }

        const resp = await sendRuntimeMessage({
          type: "SUBVIDEO_TRANSLATE",
          payload: {
            video_id: pageVideoId,
            video_title: document.title || window.location.hostname,
            source_lang: sourceLang,
            glossary: settings.glossary || [],
            context: ctx,
            items: batch.map((b) => ({
              id: b.sentence.id,
              key: b.sentence.key,
              start_ms: b.sentence.startMs,
              end_ms: b.sentence.endMs,
              text: b.sentence.text,
            })),
          },
        });

        batch.forEach((b) => inFlightKeys.delete(b.sentence.key));
        if (token !== runToken || !settings.enabled) break;
        if (!resp.ok) {
          const isRateLimit = resp.status === 429 || String(resp.error || "").includes("429");
          retryAfterTs = Date.now() + (isRateLimit ? 10000 : 5000);
          window.SubVideoOverlay.setEnabledState(true, "error");
          window.SubVideoOverlay.setStatus(resp.error || "Lỗi dịch phụ đề.", { isError: true });
          break;
        }
        retryAfterTs = 0;
        for (const item of (resp.data && resp.data.items) || []) {
          if (item && item.key && item.vi) translations.set(item.key, item.vi);
        }
        window.SubVideoOverlay.setEnabledState(true, "ready");
        window.SubVideoOverlay.clearStatus();
        renderCurrentSubtitle();
        if (settings.dubbingEnabled) {
          audioSync.prefetchWindow(sentences, translations);
          audioSync.tick(sentences, translations);
        }
      }
    } finally {
      if (token === runToken) prefetchRunning = false;
    }
  }

  async function toggleDubbing() {
    const nextDub = !settings.dubbingEnabled;
    if (nextDub) {
      window.SubVideoOverlay.setDubState(true, "loading");
      const res = await sendRuntimeMessage({ type: "SUBVIDEO_LOCAL_HEALTH" });
      if (!res.ok || !(res.data && res.data.vieneu && res.data.vieneu.installed)) {
        settings.dubbingEnabled = false;
        audioSync.setEnabled(false);
        window.SubVideoOverlay.setDubState(false, "idle");
        window.SubVideoOverlay.setStatus(
          (res && res.error) || "Máy chủ VieNeu-TTS cục bộ (127.0.0.1) chưa sẵn sàng.",
          { isError: true }
        );
        return;
      }
      settings.dubbingEnabled = true;
      audioSync.resetForVideo(pageVideoId);
      audioSync.setEnabled(true);
      window.SubVideoOverlay.setDubState(true, "ready");
      if (sentences.length > 0) {
        audioSync.prefetchWindow(sentences, translations);
        audioSync.tick(sentences, translations);
      }
    } else {
      settings.dubbingEnabled = false;
      audioSync.setEnabled(false);
      window.SubVideoOverlay.setDubState(false, "idle");
    }
  }

  function toggleSubtitles() {
    settings.enabled = !settings.enabled;
    if (!settings.enabled) {
      settings.dubbingEnabled = false;
      audioSync.setEnabled(false);
      window.SubVideoOverlay.setDubState(false, "idle");
    }
    window.SubVideoOverlay.setEnabledState(settings.enabled, settings.enabled ? "ready" : "idle");
    if (settings.enabled && sentences.length > 0) {
      renderCurrentSubtitle();
      if (!isNativeVi) void runPrefetchLoop(runToken);
    }
  }

  function handleTuningChange(nextTuning) {
    settings = { ...settings, ...nextTuning };
    audioSync.updateOptions(nextTuning);
    void sendRuntimeMessage({ type: "SUBVIDEO_SAVE_SETTINGS", ...nextTuning });
  }

  async function initGeneric() {
    const resp = await sendRuntimeMessage({ type: "SUBVIDEO_GET_SETTINGS" });
    if (resp && resp.ok && resp.settings) {
      settings = { ...settings, ...resp.settings, enabled: true };
    }

    videoEl = findMainVideo();
    if (!videoEl) {
      return;
    }

    // Kiểm tra EME/DRM ngay trên phần tử video
    if (videoEl.mediaKeys) {
      window.SubVideoOverlay.ensureMounted({ container: videoEl.parentElement || document.body });
      window.SubVideoOverlay.setStatus("Video có bảo vệ chống sao chép (DRM) — tiện ích không hỗ trợ.", {
        isError: true,
      });
      return;
    }

    pageVideoId = makePageVideoId();
    const container = videoEl.parentElement || document.body;

    window.SubVideoOverlay.ensureMounted({
      container,
      onToggleSub: toggleSubtitles,
      onToggleDub: toggleDubbing,
      onTuningChange: handleTuningChange,
    });
    window.SubVideoOverlay.setTuning({
      dubVolume: settings.dubVolume,
      duckRatio: settings.duckRatio,
      baseSpeed: settings.baseSpeed,
      offsetMs: settings.offsetMs,
    });
    audioSync.bindVideo(videoEl);
    audioSync.resetForVideo(pageVideoId);
    audioSync.updateOptions({
      dubVolume: settings.dubVolume,
      duckRatio: settings.duckRatio,
      baseSpeed: settings.baseSpeed,
      offsetMs: settings.offsetMs,
      voice: settings.vieneuVoice,
    });

    videoEl.addEventListener("timeupdate", () => {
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
    });
    videoEl.addEventListener("seeked", () => {
      audioSync.handleSeek();
      lastRenderedKey = "";
      renderCurrentSubtitle();
      if (!isNativeVi && !whisperActive && sentences.length > 0) void runPrefetchLoop(runToken);
    });
    videoEl.addEventListener("pause", () => audioSync.handlePause());
    videoEl.addEventListener("play", () => audioSync.handlePlay());
    videoEl.addEventListener("ratechange", () => audioSync.handleRateChange());

    window.SubVideoOverlay.setEnabledState(true, "loading");
    window.SubVideoOverlay.setStatus("Đang tìm phụ đề trên trang này...");

    const extracted = await extractCuesFromVideo(videoEl);
    if (!extracted || extracted.cues.length === 0) {
      window.SubVideoOverlay.setEnabledState(true, "ready");
      window.SubVideoOverlay.setStatus(
        "Không thấy tệp phụ đề trên video này — hãy bật Whisper trong popup để nghe & dịch trực tiếp.",
        { autoHideMs: 6000 }
      );
      return;
    }

    sentences = window.SubVideoMerger.mergeIntoSentences(extracted.cues);
    isNativeVi = extracted.nativeVi;
    sourceLang = extracted.lang || "en";

    if (isNativeVi) {
      sentences.forEach((s) => translations.set(s.key, s.text));
      window.SubVideoOverlay.setEnabledState(true, "ready");
      window.SubVideoOverlay.setStatus("Đang dùng phụ đề tiếng Việt có sẵn.", { autoHideMs: 3000 });
      renderCurrentSubtitle();
      return;
    }

    const ready = await sendRuntimeMessage({ type: "SUBVIDEO_CHECK_READY" });
    if (!ready.ok) {
      window.SubVideoOverlay.setEnabledState(true, "error");
      window.SubVideoOverlay.setStatus(ready.error || "Chưa cấu hình API dịch.", { isError: true });
      return;
    }

    const gHash = await computeGlossaryHash(settings.glossary);
    const cacheResp = await sendRuntimeMessage({
      type: "SUBVIDEO_GET_CACHE",
      videoId: pageVideoId,
      glossaryHash: gHash,
    });
    if (cacheResp.ok && cacheResp.data && cacheResp.data.segments) {
      for (const s of sentences) {
        if (cacheResp.data.segments[s.key] && cacheResp.data.segments[s.key].vi) {
          translations.set(s.key, cacheResp.data.segments[s.key].vi);
        }
      }
    }

    window.SubVideoOverlay.setEnabledState(true, "ready");
    renderCurrentSubtitle();
    void runPrefetchLoop(runToken);
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || typeof msg.type !== "string") return;
    if (msg.type === "SUBVIDEO_WHISPER_STATE") {
      whisperActive = Boolean(msg.active);
      if (whisperActive) {
        window.SubVideoOverlay.setEnabledState(true, "ready");
        window.SubVideoOverlay.setStatus("Whisper đang nghe giọng nói trực tiếp...", { autoHideMs: 4000 });
      } else {
        window.SubVideoOverlay.setStatus("Đã dừng Whisper.", { autoHideMs: 2500 });
        window.SubVideoOverlay.setSubtitle("");
      }
    } else if (msg.type === "SUBVIDEO_LIVE_CAPTION") {
      whisperActive = true;
      if (msg.error) {
        window.SubVideoOverlay.setStatus(msg.error, { isError: true });
        return;
      }
      if (msg.vi) {
        window.SubVideoOverlay.clearStatus();
        window.SubVideoOverlay.setSubtitle(msg.vi);
        if (settings.dubbingEnabled) {
          audioSync.enqueueLiveSpeech(`live_${Date.now()}`, msg.vi);
        }
      }
    }
  });

  void initGeneric();
})();
