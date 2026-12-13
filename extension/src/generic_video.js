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
    uiLang: "vi",
    targetLang: "vi",
    bilingual: false,
    glossary: [],
    enabled: true,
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
        done({ ok: false, error: "Hết thời gian chờ phản hồi dịch (>60 giây)." });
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
    const raw = `${window.location.hostname}${window.location.pathname}|${lastSource}`;
    let h = 0x811c9dc5;
    for (let i = 0; i < raw.length; i += 1) {
      h ^= raw.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return `web_${(h >>> 0).toString(16).padStart(8, "0")}`;
  }

  let lastSource = "", lastParent, listeners, generation = 0;
  async function refreshVideo(force = false) {
    const {video, protectedMedia} = window.svProbe();
    const source = video?.currentSrc || video?.src || "";
    const parent = video?.parentElement || video?.getRootNode()?.host || document.body;
    if (protectedMedia) {
      generation++;
      runToken++;
      listeners?.abort();
      videoEl = null;
      stopLive();
      window.SubVideoOverlay.setStatus(tr("stDrmBlocked"), {isError:true});
      return;
    }
    if (!force && video === videoEl && lastSource === source && lastParent === parent) return;
    if (videoEl && (videoEl !== video || (lastSource && source !== lastSource))) {
      stopLive();
      for (const id of ["sv-overlay-root", "sv-floating-controls"]) {
        lastParent?.querySelector?.("#" + id)?.remove();
      }
    }
    listeners?.abort();
    listeners = new AbortController();
    generation++;
    runToken++;
    translations = new Map();
    sentences = [];
    inFlightKeys = new Set();
    prefetchRunning = isNativeVi = false;
    lastRenderedKey = "";
    retryAfterTs = 0;
    videoEl = video;
    timing?.bind(videoEl);
    lastParent = parent;
    lastSource = source;
    window.SubVideoOverlay.setSubtitle("", "");
    if (!video) return;
    video.addEventListener("encrypted", () => {
      video.dataset.svEncrypted = "1";
      stopLive();
      window.SubVideoOverlay.setStatus(tr("stDrmBlocked"), {isError:true});
    }, {signal:listeners.signal});
    try { await initGeneric(generation); }
    catch (err) { window.SubVideoOverlay.setStatus("Lỗi trình phát: " + err.message, {isError:true}); }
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
          const resp = await fetch(chosenEl.src, { credentials: "include", signal:AbortSignal.timeout(6000) });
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
      else if (timeMs >= s.endMs) lo = mid + 1;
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
    const origText = settings.bilingual && !isNativeVi ? s.text : "";
    const key = `${s.key}:${displayText}:${origText}`;
    if (key !== lastRenderedKey) {
      lastRenderedKey = key;
      window.SubVideoOverlay.setSubtitle(displayText, origText);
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
        for (let i = Math.max(0, batch[0].index - 8); i < batch[0].index; i += 1) {
          const s = sentences[i];
          const vi = translations.get(s.key);
          ctx.push(vi ? { orig: s.text, trans: vi } : { orig: s.text });
        }
        const upcoming = [];
        const lastIdx = batch[batch.length - 1].index;
        for (let i = lastIdx + 1; i < Math.min(sentences.length, lastIdx + 5); i += 1) {
          upcoming.push(sentences[i].text);
        }

        const resp = await sendRuntimeMessage({
          type: "SUBVIDEO_TRANSLATE",
          payload: {
            video_id: pageVideoId,
            video_title: document.title || window.location.hostname,
            source_lang: sourceLang,
            target_lang: settings.targetLang || "vi",
            translation_style: settings.translationStyle || "auto",
            glossary: settings.glossary || [],
            context: ctx,
            upcoming_context: upcoming,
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
          retryAfterTs = Date.now() + (resp.retryAfterMs || (isRateLimit ? 10000 : 5000));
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
        if (settings.dubbingEnabled && (settings.targetLang || "vi") === "vi") {
          audioSync.prefetchWindow(sentences, translations);
          audioSync.tick(sentences, translations);
        }
      }
    } finally {
      if (token === runToken) prefetchRunning = false;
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

  function toggleSubtitles() {
    settings.enabled = !settings.enabled;
    if (!settings.enabled) stopLive();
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

  async function initGeneric(epoch) {
    const resp = await sendRuntimeMessage({ type: "SUBVIDEO_GET_SETTINGS" });
    if (epoch !== generation) return;
    if (resp && resp.ok && resp.settings) {
      settings = { ...settings, ...resp.settings, enabled: true };
    }

    const listen = (type, cb) => videoEl.addEventListener(type, cb, {signal:listeners.signal});
    if (!videoEl) {
      return;
    }

    // Kiểm tra EME/DRM ngay trên phần tử video
    if (videoEl.mediaKeys) {
      window.SubVideoOverlay.ensureMounted({ container: videoEl.parentElement || document.body });
      window.SubVideoOverlay.setUiLang(settings.uiLang || "vi");
      window.SubVideoOverlay.setStatus(tr("stDrmBlocked"), {
        isError: true,
      });
      return;
    }

    pageVideoId = makePageVideoId();
    const container = lastParent;

    window.SubVideoOverlay.ensureMounted({
      container,
      video: videoEl,
      onToggleSub: toggleSubtitles,
      onToggleDub: toggleDubbing,
      onTuningChange: handleTuningChange,
      onBilingualChange: handleBilingualChange,
    });
    window.SubVideoOverlay.setUiLang(settings.uiLang || "vi");
    window.SubVideoOverlay.setTargetLang(settings.targetLang || "vi");
    window.SubVideoOverlay.setTuning({
      dubVolume: settings.dubVolume,
      duckRatio: settings.duckRatio,
      baseSpeed: settings.baseSpeed,
      offsetMs: settings.offsetMs,
      bilingual: Boolean(settings.bilingual),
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

    listen("timeupdate", () => {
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
    listen("seeked", () => {
      audioSync.handleSeek();
      lastRenderedKey = "";
      renderCurrentSubtitle();
      if (!isNativeVi && !whisperActive && sentences.length > 0) void runPrefetchLoop(runToken);
    });
    listen("pause", () => audioSync.handlePause());
    listen("play", () => audioSync.handlePlay());
    listen("ratechange", () => audioSync.handleRateChange());

    if (whisperActive) {
      window.SubVideoOverlay.setEnabledState(true, "ready");
      window.SubVideoOverlay.setStatus(tr("stWhisperListening"), {autoHideMs:4000});
      return;
    }
    window.SubVideoOverlay.setEnabledState(true, "loading");
    window.SubVideoOverlay.setStatus(tr("stFindingSubs"));

    let extracted = await extractCuesFromVideo(videoEl);
    if (epoch !== generation || whisperActive) return;
    if (!extracted) {
      await new Promise(resolve => setTimeout(resolve, 1500));
      if (epoch !== generation || whisperActive) return;
      extracted = await extractCuesFromVideo(videoEl);
      if (epoch !== generation || whisperActive) return;
    }
    if (!extracted || extracted.cues.length === 0) {
      window.SubVideoOverlay.setEnabledState(true, "ready");
      if (autoRequested) return tryAuto();
      window.SubVideoOverlay.setStatus(tr("stNoSubsWhisper"), { autoHideMs: 6000 });
      return;
    }

    sentences = window.SubVideoMerger.mergeIntoSentences(extracted.cues);
    isNativeVi = extracted.nativeVi;
    sourceLang = extracted.lang || "en";

    if (isNativeVi) {
      sentences.forEach((s) => translations.set(s.key, s.text));
      window.SubVideoOverlay.setEnabledState(true, "ready");
      window.SubVideoOverlay.setStatus(tr("stNativeSubs"), { autoHideMs: 3000 });
      renderCurrentSubtitle();
      return;
    }

    const ready = await sendRuntimeMessage({ type: "SUBVIDEO_CHECK_READY" });
    if (epoch !== generation || whisperActive) return;
    if (!ready.ok) {
      window.SubVideoOverlay.setEnabledState(true, "error");
      window.SubVideoOverlay.setStatus(ready.error || tr("apiConnectError"), { isError: true });
      return;
    }

    const gHash = await computeGlossaryHash(settings.glossary);
    const cacheResp = await sendRuntimeMessage({
      type: "SUBVIDEO_GET_CACHE",
      videoId: pageVideoId,
      targetLang: settings.targetLang || "vi",
      glossaryHash: gHash,
    });
    if (epoch !== generation || whisperActive) return;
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

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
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
    if (changes.bilingual) {
      settings.bilingual = Boolean(changes.bilingual.newValue);
      window.SubVideoOverlay.setTuning({ bilingual: settings.bilingual });
      lastRenderedKey = "";
      renderCurrentSubtitle();
    }
    if (changes.targetLang) {
      settings.targetLang = String(changes.targetLang.newValue || "vi");
      window.SubVideoOverlay.setTargetLang(settings.targetLang);
      if (settings.targetLang !== "vi" && settings.dubbingEnabled) {
        settings.dubbingEnabled = false;
        audioSync.setEnabled(false);
        window.SubVideoOverlay.setDubState(false, "idle");
      }
      if (!whisperActive && sentences.length > 0) {
        runToken += 1;
        translations.clear();
        inFlightKeys.clear();
        prefetchRunning = false;
        isNativeVi = false;
        void runPrefetchLoop(runToken);
      }
    }
  });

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
      void refreshVideo(true);
      return;
    }
    if (msg.type === "SUBVIDEO_WHISPER_STATE" || (msg.type === "SUBVIDEO_LIVE_CAPTION" && (msg.error || msg.info || !(msg.vi || msg.source)))) reply({ok:true});
    if (msg.type === "SUBVIDEO_WHISPER_STATE") {
      autoRequested = false;
      whisperActive = Boolean(msg.active);
      timing?.bind(videoEl);
      timing?.state(whisperActive,msg.mode);
      if (whisperActive) {
        window.SubVideoOverlay.setEnabledState(true, "ready");
        window.SubVideoOverlay.setStatus(tr("stWhisperListening"), { autoHideMs: 4000 });
      } else {
        window.SubVideoOverlay.setStatus(tr("stWhisperStopped"), { autoHideMs: 2500 });
        window.SubVideoOverlay.setSubtitle("", "");
      }
    } else if (msg.type === "SUBVIDEO_LIVE_CAPTION") {
      whisperActive = true;
      if (msg.error) {
        window.SubVideoOverlay.setStatus(msg.error, { isError: true });
        return;
      }
      if (msg.info) {
        window.SubVideoOverlay.setStatus(msg.info, { isError: false });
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

  void refreshVideo();
  setInterval(() => {
    if (chrome.runtime?.id && (!document.hidden || whisperActive) && settings.enabled) void refreshVideo();
  }, 1500);
})();
