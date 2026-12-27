// Đồng bộ giọng đọc VieNeu-TTS với video: prefetch 30-60s, tăng tốc tự động <= 1.3x giữ cao độ,
// giảm tiếng gốc mượt (ducking), xử lý tua / tạm dừng / đổi tốc độ / đổi video.

window.SubVideoAudioSync = (() => {
  const PREFETCH_AHEAD_MS = 50000;
  const PREFETCH_BEHIND_MS = 1000;
  const MAX_FIT_FACTOR = 1.3;
  const MAX_CONCURRENT_TTS = 2;

  function base64ToBlobUrl(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    const blob = new Blob([bytes], { type: "audio/wav" });
    return URL.createObjectURL(blob);
  }

  function createController({ sendMessage, onError }) {
    let videoEl = null;
    let videoId = "";
    let enabled = false;
    let runId = 0;

    let options = {
      dubVolume: 1.0, // 0.0 .. 1.0 (tối đa 100% qua HTMLAudioElement)
      duckRatio: 0.2, // Mức tiếng gốc khi đang đọc (20%)
      baseSpeed: 1.0, // 0.8 .. 1.3
      offsetMs: 0, // -1000 .. +1000 ms
      voice: "",
    };

    // key -> { url, durationMs }
    const audioMap = new Map();
    const inFlight = new Set();
    const playedKeys = new Set();

    let activeAudio = null;
    let activeSentence = null;
    let activeKey = "";

    // Quản lý ducking tiếng gốc mượt
    let isDucking = false;
    let internalVolChange = false;
    let savedOriginalVolume = 1.0;
    let restoreTimer = null;

    // Hàng đợi đọc trực tiếp cho chế độ Whisper (không có timeline trước)
    const liveQueue = [];
    let livePlaying = false;

    function clamp(val, lo, hi) {
      return Math.min(hi, Math.max(lo, val));
    }

    function setVideoVolumeSafe(vol) {
      if (!videoEl) return;
      internalVolChange = true;
      try {
        videoEl.volume = clamp(vol, 0, 1);
      } catch (_e) {}
      setTimeout(() => {
        internalVolChange = false;
      }, 40);
    }

    function applyDucking(active) {
      if (!videoEl) return;
      if (restoreTimer) {
        clearTimeout(restoreTimer);
        restoreTimer = null;
      }

      if (active) {
        if (!isDucking) {
          savedOriginalVolume = videoEl.volume;
          isDucking = true;
        }
        setVideoVolumeSafe(savedOriginalVolume * clamp(options.duckRatio, 0, 1));
      } else if (isDucking) {
        restoreTimer = setTimeout(() => {
          restoreTimer = null;
          if (!activeAudio && !livePlaying && isDucking) {
            isDucking = false;
            setVideoVolumeSafe(savedOriginalVolume);
          }
        }, 260);
      }
    }

    function restoreVolumeImmediately() {
      if (restoreTimer) {
        clearTimeout(restoreTimer);
        restoreTimer = null;
      }
      if (isDucking && videoEl) {
        isDucking = false;
        setVideoVolumeSafe(savedOriginalVolume);
      }
    }

    function onVideoVolumeChange() {
      if (!videoEl || internalVolChange) return;
      // Người dùng tự chỉnh thanh âm lượng của trình phát -> cập nhật mức gốc mới
      if (!isDucking) {
        savedOriginalVolume = videoEl.volume;
      } else {
        const ratio = clamp(options.duckRatio, 0.05, 1);
        savedOriginalVolume = clamp(videoEl.volume / ratio, 0, 1);
      }
    }

    function stopCurrentAudio({ keepDucking = false } = {}) {
      if (activeAudio) {
        try {
          activeAudio.onended = null;
          activeAudio.onerror = null;
          activeAudio.pause();
          activeAudio.src = "";
        } catch (_e) {}
        activeAudio = null;
        activeSentence = null;
        activeKey = "";
      }
      if (!keepDucking) {
        applyDucking(false);
      }
    }

    function revokeAllUrls() {
      for (const item of audioMap.values()) {
        if (item && item.url) {
          try {
            URL.revokeObjectURL(item.url);
          } catch (_e) {}
        }
      }
      audioMap.clear();
    }

    function computePlaybackRate(audioDurMs, sentence) {
      const videoRate = (videoEl && videoEl.playbackRate) || 1.0;
      const baseSpeed = clamp(options.baseSpeed, 0.8, 1.3);
      let fitFactor = 1.0;

      if (sentence && audioDurMs > 0) {
        const slotMs = Math.max(700, sentence.endMs - sentence.startMs);
        const effectiveSlotMs = slotMs / videoRate;
        const naturalPlayMs = audioDurMs / baseSpeed;
        if (naturalPlayMs > effectiveSlotMs) {
          fitFactor = clamp(naturalPlayMs / effectiveSlotMs, 1.0, MAX_FIT_FACTOR);
        }
      }

      return clamp(baseSpeed * fitFactor * videoRate, 0.7, 2.0);
    }

    function playEntry(sentence, entry) {
      if (!enabled || !videoEl || videoEl.paused) return;
      stopCurrentAudio({ keepDucking: true });

      const audio = new Audio(entry.url);
      audio.preservesPitch = true;
      audio.mozPreservesPitch = true;
      audio.webkitPreservesPitch = true;
      audio.volume = clamp(options.dubVolume, 0, 1);
      audio.playbackRate = computePlaybackRate(entry.durationMs, sentence);

      activeAudio = audio;
      activeSentence = sentence;
      activeKey = sentence.key;
      playedKeys.add(sentence.key);

      applyDucking(true);

      audio.onended = () => {
        if (activeAudio === audio) {
          activeAudio = null;
          activeSentence = null;
          activeKey = "";
          applyDucking(false);
        }
      };
      audio.onerror = () => {
        if (activeAudio === audio) {
          activeAudio = null;
          activeSentence = null;
          activeKey = "";
          applyDucking(false);
        }
      };

      audio.play().catch(() => {
        if (activeAudio === audio) {
          activeAudio = null;
          activeSentence = null;
          activeKey = "";
          applyDucking(false);
        }
      });
    }

    async function fetchOneAudio(token, sentence, viText) {
      if (token !== runId || !enabled || !videoId) return;
      if (audioMap.has(sentence.key) || inFlight.has(sentence.key)) return;
      const speakable = String(viText || "").replace(/>>+/g, " ").trim();
      if (!speakable || !/[\p{L}\p{N}]/u.test(speakable)) {
        playedKeys.add(sentence.key);
        return;
      }

      inFlight.add(sentence.key);
      try {
        const resp = await sendMessage({
          type: "SUBVIDEO_TTS",
          payload: {
            video_id: videoId,
            key: sentence.key,
            text: speakable,
            voice: options.voice || undefined,
          },
        });
        if (token !== runId || !enabled) return;
        if (!resp || !resp.ok) {
          if (onError) onError((resp && resp.error) || "Lỗi tạo giọng VieNeu-TTS.");
          return;
        }
        const url = base64ToBlobUrl(resp.wavBase64);
        audioMap.set(sentence.key, {
          url,
          durationMs: Number(resp.durationMs) || 0,
          endMs: Number(sentence.endMs) || 0,
        });
      } finally {
        inFlight.delete(sentence.key);
      }
    }

    function pruneAudioMap(nowMs) {
      if (audioMap.size <= 16) return;
      const cutoff = nowMs - 30000;
      for (const [k, item] of audioMap.entries()) {
        if (k === activeKey) continue;
        if (item.endMs > 0 && item.endMs < cutoff) {
          try { URL.revokeObjectURL(item.url); } catch (_e) {}
          audioMap.delete(k);
        }
      }
      while (audioMap.size > 60) {
        let evicted = false;
        for (const [k, item] of audioMap.entries()) {
          if (k === activeKey) continue;
          try { URL.revokeObjectURL(item.url); } catch (_e) {}
          audioMap.delete(k);
          evicted = true;
          break;
        }
        if (!evicted) break;
      }
    }

    function prefetchWindow(sentences, translationsMap) {
      if (!enabled || !videoEl || !videoId || !sentences.length) return;
      const nowMs = Math.round(videoEl.currentTime * 1000) - options.offsetMs;
      pruneAudioMap(nowMs);
      if (inFlight.size >= MAX_CONCURRENT_TTS) return;

      const winStart = Math.max(0, nowMs - PREFETCH_BEHIND_MS);
      const winEnd = nowMs + PREFETCH_AHEAD_MS;
      const token = runId;

      for (let i = 0; i < sentences.length; i += 1) {
        if (inFlight.size >= MAX_CONCURRENT_TTS) break;
        const s = sentences[i];
        if (s.endMs < winStart) continue;
        if (s.startMs > winEnd) break;

        const viText = translationsMap.get(s.key);
        if (!viText || audioMap.has(s.key) || inFlight.has(s.key)) continue;

        void fetchOneAudio(token, s, viText).then(() => {
          if (token === runId && enabled) {
            prefetchWindow(sentences, translationsMap);
          }
        });
      }
    }

    function tick(sentences, translationsMap) {
      if (!enabled || !videoEl || videoEl.paused || !sentences.length) return;

      prefetchWindow(sentences, translationsMap);

      if (activeAudio) return;

      const nowMs = Math.round(videoEl.currentTime * 1000);
      for (let i = 0; i < sentences.length; i += 1) {
        const s = sentences[i];
        const adjStart = s.startMs + options.offsetMs;
        const adjEnd = s.endMs + options.offsetMs;

        if (nowMs < adjStart - 120) break;
        if (playedKeys.has(s.key)) continue;

        // Cho phép trễ tối đa 1200ms nếu vừa tải xong câu hiện tại, quá hạn thì bỏ để không dồn trễ
        if (nowMs <= Math.max(adjEnd, adjStart + 1200)) {
          const entry = audioMap.get(s.key);
          if (entry) {
            playEntry(s, entry);
          }
          break;
        }
      }
    }

    function enqueueLiveSpeech(key, viText) {
      if (!enabled || !viText || !videoId) return;
      const token = runId;
      liveQueue.push({ key, text: viText });
      if (liveQueue.length > 3) {
        liveQueue.splice(0, liveQueue.length - 3);
      }
      if (!livePlaying) {
        void drainLiveQueue(token);
      }
    }

    async function drainLiveQueue(token) {
      if (livePlaying) return;
      livePlaying = true;
      try {
        while (token === runId && enabled && liveQueue.length > 0) {
          const item = liveQueue.shift();
          const resp = await sendMessage({
            type: "SUBVIDEO_TTS",
            payload: {
              video_id: videoId,
              key: item.key,
              text: item.text,
              voice: options.voice || undefined,
            },
          });
          if (token !== runId || !enabled) break;
          if (!resp || !resp.ok) {
            if (onError) onError((resp && resp.error) || "Lỗi tạo giọng VieNeu-TTS.");
            break;
          }
          const url = base64ToBlobUrl(resp.wavBase64);
          await new Promise((resolve) => {
            const audio = new Audio(url);
            audio.preservesPitch = true;
            audio.volume = clamp(options.dubVolume, 0, 1);
            audio.playbackRate = clamp(options.baseSpeed, 0.8, 1.3);
            activeAudio = audio;
            applyDucking(true);
            const done = () => {
              if (activeAudio === audio) activeAudio = null;
              try {
                URL.revokeObjectURL(url);
              } catch (_e) {}
              resolve();
            };
            audio.onended = done;
            audio.onerror = done;
            audio.play().catch(done);
          });
        }
      } finally {
        livePlaying = false;
        applyDucking(false);
      }
    }

    function bindVideo(v) {
      if (v === videoEl) return;
      if (videoEl) {
        videoEl.removeEventListener("volumechange", onVideoVolumeChange);
        restoreVolumeImmediately();
      }
      videoEl = v;
      if (videoEl) {
        savedOriginalVolume = videoEl.volume;
        videoEl.addEventListener("volumechange", onVideoVolumeChange);
      }
    }

    function handleSeek() {
      stopCurrentAudio();
      restoreVolumeImmediately();
      playedKeys.clear();
      liveQueue.length = 0;
    }

    function handlePause() {
      if (activeAudio && !activeAudio.paused) {
        try {
          activeAudio.pause();
        } catch (_e) {}
      }
      restoreVolumeImmediately();
    }

    function handlePlay() {
      if (!enabled) return;
      if (activeAudio && activeAudio.paused) {
        applyDucking(true);
        activeAudio.play().catch(() => {});
      }
    }

    function handleRateChange() {
      if (activeAudio && activeSentence) {
        const entry = audioMap.get(activeKey);
        if (entry) {
          activeAudio.playbackRate = computePlaybackRate(entry.durationMs, activeSentence);
        }
      }
    }

    function updateOptions(next) {
      const voiceChanged = next.voice !== undefined && next.voice !== options.voice;
      options = { ...options, ...next };
      if (voiceChanged) {
        stopCurrentAudio();
        revokeAllUrls();
        inFlight.clear();
      }
      if (activeAudio) {
        activeAudio.volume = clamp(options.dubVolume, 0, 1);
        if (activeSentence) {
          const entry = audioMap.get(activeKey);
          if (entry) {
            activeAudio.playbackRate = computePlaybackRate(entry.durationMs, activeSentence);
          }
        }
      }
      if (isDucking && videoEl) {
        setVideoVolumeSafe(savedOriginalVolume * clamp(options.duckRatio, 0, 1));
      }
    }

    function setEnabled(nextEnabled) {
      enabled = Boolean(nextEnabled);
      if (!enabled) {
        runId += 1;
        inFlight.clear();
        liveQueue.length = 0;
        stopCurrentAudio();
        restoreVolumeImmediately();
      }
    }

    function resetForVideo(newVideoId) {
      runId += 1;
      videoId = String(newVideoId || "");
      stopCurrentAudio();
      restoreVolumeImmediately();
      revokeAllUrls();
      inFlight.clear();
      playedKeys.clear();
      liveQueue.length = 0;
    }

    return {
      bindVideo,
      setEnabled,
      updateOptions,
      resetForVideo,
      prefetchWindow,
      tick,
      enqueueLiveSpeech,
      handleSeek,
      handlePause,
      handlePlay,
      handleRateChange,
    };
  }

  return { createController };
})();
