// Phân tích phụ đề YouTube (json3 / XML), WebVTT / SRT và ghép các mảnh phụ đề cắt vụn thành câu trọn ý.

window.SubVideoMerger = (() => {
  const TERMINAL_PUNCT_RE = /[.?!…。？！]["'”’)\]]*$/;
  const SOFT_PUNCT_RE = /[,;:、，；：]$/;
  const NOISE_ONLY_RE = /^(\[[^\]]+\]|\([^)]+\)|♪+|♫+|\s)+$/;
  const INLINE_NOISE_RE = /\[(music|applause|laughter|cheering|âm nhạc|vỗ tay|tiếng cười|nhạc)\]/gi;
  const HTML_TAG_RE = /<[^>]+>/g;

  function fnv1aHex(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i += 1) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16).padStart(8, "0");
  }

  function cleanText(raw) {
    return String(raw || "")
      .replace(HTML_TAG_RE, " ")
      .replace(/>>+/g, " ")
      .replace(/\r?\n/g, " ")
      .replace(INLINE_NOISE_RE, " ")
      .replace(/[♪♫]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function decodeHtmlEntities(str) {
    const el = document.createElement("textarea");
    el.innerHTML = str;
    return el.value;
  }

  function parseTimestampToMs(raw) {
    const clean = String(raw || "").trim().replace(",", ".");
    const parts = clean.split(":").map((p) => parseFloat(p));
    if (parts.some((n) => Number.isNaN(n))) return -1;
    if (parts.length === 3) {
      return Math.round((parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000);
    }
    if (parts.length === 2) {
      return Math.round((parts[0] * 60 + parts[1]) * 1000);
    }
    return -1;
  }

  function parseVttOrSrt(bodyText) {
    const lines = String(bodyText || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
    const cues = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i].trim();
      if (!line || line === "WEBVTT" || line.startsWith("NOTE") || line.startsWith("STYLE")) {
        i += 1;
        continue;
      }

      if (line.includes("-->")) {
        const arrowIdx = line.indexOf("-->");
        const startStr = line.slice(0, arrowIdx).trim();
        const endStr = line.slice(arrowIdx + 3).trim().split(/\s+/)[0];
        const startMs = parseTimestampToMs(startStr);
        const endMs = parseTimestampToMs(endStr);

        const textLines = [];
        i += 1;
        while (i < lines.length && lines[i].trim() !== "") {
          textLines.push(lines[i].trim());
          i += 1;
        }

        const text = cleanText(decodeHtmlEntities(textLines.join(" ")));
        if (startMs >= 0 && endMs > startMs && text && !NOISE_ONLY_RE.test(text)) {
          cues.push({ startMs, endMs, text });
        }
        continue;
      }

      i += 1;
    }

    return cues;
  }

  function parseJson3(bodyText) {
    const data = JSON.parse(bodyText);
    const events = Array.isArray(data.events) ? data.events : [];
    const cues = [];

    for (let i = 0; i < events.length; i += 1) {
      const ev = events[i];
      if (!ev || !Array.isArray(ev.segs) || typeof ev.tStartMs !== "number") continue;

      const rawText = ev.segs.map((s) => (s && typeof s.utf8 === "string" ? s.utf8 : "")).join("");
      const text = cleanText(rawText);
      if (!text || NOISE_ONLY_RE.test(text)) continue;

      const startMs = Math.max(0, Math.round(ev.tStartMs));
      let durMs = typeof ev.dDurationMs === "number" && ev.dDurationMs > 0 ? Math.round(ev.dDurationMs) : 0;

      if (!durMs) {
        const nextEv = events[i + 1];
        if (nextEv && typeof nextEv.tStartMs === "number" && nextEv.tStartMs > startMs) {
          durMs = Math.min(4000, Math.round(nextEv.tStartMs - startMs));
        } else {
          durMs = 2000;
        }
      }

      cues.push({
        startMs,
        endMs: startMs + durMs,
        text,
      });
    }

    return cues;
  }

  function parseXml(bodyText) {
    const doc = new DOMParser().parseFromString(bodyText, "text/xml");
    const cues = [];

    const textNodes = doc.querySelectorAll("text");
    if (textNodes.length > 0) {
      textNodes.forEach((node) => {
        const start = parseFloat(node.getAttribute("start") || "0");
        const dur = parseFloat(node.getAttribute("dur") || "2");
        const text = cleanText(decodeHtmlEntities(node.textContent || ""));
        if (!text || NOISE_ONLY_RE.test(text)) return;
        const startMs = Math.max(0, Math.round(start * 1000));
        const endMs = startMs + Math.max(300, Math.round(dur * 1000));
        cues.push({ startMs, endMs, text });
      });
      return cues;
    }

    const pNodes = doc.querySelectorAll("p");
    pNodes.forEach((node) => {
      const t = parseInt(node.getAttribute("t") || "0", 10);
      const d = parseInt(node.getAttribute("d") || "2000", 10);
      const text = cleanText(decodeHtmlEntities(node.textContent || ""));
      if (!text || NOISE_ONLY_RE.test(text)) return;
      cues.push({
        startMs: Math.max(0, t),
        endMs: Math.max(0, t) + Math.max(300, d),
        text,
      });
    });

    return cues;
  }

  function parseTimedtext(bodyText) {
    const trimmed = String(bodyText || "").trim();
    if (!trimmed) return [];
    if (trimmed.startsWith("{")) {
      try {
        return parseJson3(trimmed);
      } catch (_e) {
        return [];
      }
    }
    if (trimmed.startsWith("<")) {
      try {
        return parseXml(trimmed);
      } catch (_e) {
        return [];
      }
    }
    if (trimmed.includes("-->")) {
      return parseVttOrSrt(trimmed);
    }
    return [];
  }

  function appendTextSmart(base, addition) {
    if (!base) return addition;
    if (!addition) return base;

    const baseLower = base.toLowerCase();
    const addLower = addition.toLowerCase();
    if (baseLower.endsWith(addLower)) return base;

    const baseWords = base.split(" ");
    const addWords = addition.split(" ");
    const maxOverlap = Math.min(4, baseWords.length, addWords.length);

    for (let k = maxOverlap; k >= 1; k -= 1) {
      const tail = baseWords.slice(-k).join(" ").toLowerCase();
      const head = addWords.slice(0, k).join(" ").toLowerCase();
      if (tail === head) {
        const rest = addWords.slice(k).join(" ");
        return rest ? `${base} ${rest}` : base;
      }
    }

    return `${base} ${addition}`;
  }

  function mergeIntoSentences(rawCues) {
    if (!Array.isArray(rawCues) || rawCues.length === 0) return [];

    const sorted = [...rawCues].sort((a, b) => a.startMs - b.startMs);
    const deduped = [];
    for (const cue of sorted) {
      const prev = deduped[deduped.length - 1];
      if (prev && prev.text.toLowerCase() === cue.text.toLowerCase() && cue.startMs - prev.startMs < 1200) {
        prev.endMs = Math.max(prev.endMs, cue.endMs);
        continue;
      }
      if (prev && prev.endMs > cue.startMs && cue.startMs > prev.startMs) {
        prev.endMs = cue.startMs;
      }
      deduped.push({ ...cue });
    }

    const sentences = [];
    let current = null;

    function flushCurrent() {
      if (!current) return;
      const text = cleanText(current.text);
      if (text) {
        const startMs = current.startMs;
        const endMs = Math.max(startMs + 600, current.endMs);
        sentences.push({
          id: sentences.length + 1,
          key: `${startMs}_${endMs}_${fnv1aHex(text)}`,
          startMs,
          endMs,
          text,
        });
      }
      current = null;
    }

    for (let i = 0; i < deduped.length; i += 1) {
      const cue = deduped[i];
      if (!current) {
        current = { startMs: cue.startMs, endMs: cue.endMs, text: cue.text };
      } else {
        const gapMs = cue.startMs - current.endMs;
        const projectedDurMs = cue.endMs - current.startMs;
        const projectedLen = current.text.length + 1 + cue.text.length;

        const endsSentence = TERMINAL_PUNCT_RE.test(current.text);
        const endsClause = SOFT_PUNCT_RE.test(current.text);

        const shouldBreakBefore =
          gapMs >= 600 ||
          (endsSentence && (current.text.length >= 22 || gapMs >= 200)) ||
          (endsClause && current.text.length >= 28 && projectedDurMs >= 5000) ||
          projectedDurMs >= 6200 ||
          projectedLen >= 135;

        if (shouldBreakBefore) {
          flushCurrent();
          current = { startMs: cue.startMs, endMs: cue.endMs, text: cue.text };
        } else {
          current.text = appendTextSmart(current.text, cue.text);
          current.endMs = Math.max(current.endMs, cue.endMs);
        }
      }

      if (current && TERMINAL_PUNCT_RE.test(current.text) && current.text.length >= 35) {
        flushCurrent();
      }
    }

    flushCurrent();

    for (let i = 0; i < sentences.length - 1; i += 1) {
      if (sentences[i].endMs > sentences[i + 1].startMs) {
        sentences[i].endMs = Math.max(sentences[i].startMs + 400, sentences[i + 1].startMs - 20);
      }
    }

    return sentences;
  }

  return {
    parseTimedtext,
    parseVttOrSrt,
    mergeIntoSentences,
  };
})();
