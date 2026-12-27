// Tiện ích dùng chung giữa YouTube (content.js) và trang web HTML5 ngoài YouTube (generic_video.js).

window.SubVideoShared ??= (() => {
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

  function isBlockedHost(hostname = window.location.hostname) {
    const h = String(hostname || "").toLowerCase();
    return DRM_BLOCKED_HOSTS.some((d) => h === d || h.endsWith(`.${d}`));
  }

  function matchesLang(langCode, target) {
    const code = String(langCode || "").toLowerCase().trim();
    const tgt = String(target || "vi").toLowerCase().trim();
    if (!code || !tgt) return false;
    if (code === tgt || code.startsWith(`${tgt}-`) || code.startsWith(`${tgt}_`)) return true;
    if (tgt === "vi" && code.includes("viet")) return true;
    return false;
  }

  function findSentenceIndexAt(sentences, timeMs) {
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

  function getPrefetchProfile(prefetchMode) {
    if (prefetchMode === "full") {
      return { aheadMs: 60000, batchSize: 20, fullScan: true, paceMs: 1100 };
    }
    if (prefetchMode === "5m") {
      return { aheadMs: 300000, batchSize: 18, fullScan: false, paceMs: 700 };
    }
    return { aheadMs: 60000, batchSize: 15, fullScan: false, paceMs: 300 };
  }

  function pickNextBatch(sentences, translations, inFlightKeys, nowMs, prefetchMode, behindMs = 2000) {
    if (!Array.isArray(sentences) || sentences.length === 0) {
      return { items: [], isBackground: false, profile: getPrefetchProfile(prefetchMode) };
    }
    const profile = getPrefetchProfile(prefetchMode);
    const windowStart = Math.max(0, nowMs - behindMs);
    const windowEnd = nowMs + profile.aheadMs;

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
      return { items: urgent, isBackground: !isImmediate, profile };
    }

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
      if (forward.length > 0) return { items: forward, isBackground: true, profile };

      const earlier = [];
      for (let i = 0; i < sentences.length; i += 1) {
        const s = sentences[i];
        if (s.endMs >= windowStart) break;
        if (!translations.has(s.key) && !inFlightKeys.has(s.key)) {
          earlier.push({ index: i, sentence: s });
          if (earlier.length >= profile.batchSize) break;
        }
      }
      if (earlier.length > 0) return { items: earlier, isBackground: true, profile };
    }

    return { items: [], isBackground: false, profile };
  }

  function buildContext(sentences, translations, firstIndex, lastIndex) {
    const context = [];
    for (let i = Math.max(0, firstIndex - 8); i < firstIndex; i += 1) {
      const s = sentences[i];
      const vi = translations.get(s.key);
      context.push(vi ? { orig: s.text, trans: vi } : { orig: s.text });
    }
    const upcoming = [];
    for (let i = lastIndex + 1; i < Math.min(sentences.length, lastIndex + 5); i += 1) {
      upcoming.push(sentences[i].text);
    }
    return { context, upcoming };
  }

  return {
    DRM_BLOCKED_HOSTS,
    isBlockedHost,
    matchesLang,
    findSentenceIndexAt,
    getPrefetchProfile,
    pickNextBatch,
    buildContext,
  };
})();
