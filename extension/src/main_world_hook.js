// Chạy ở world: MAIN từ document_start để bắt dữ liệu phụ đề (/api/timedtext) kèm pot token
// và danh sách track từ player YouTube mà không cần hack hay gọi API ngoài luồng.

(() => {
  if (window.__SUBVIDEO_MAIN_HOOK_INSTALLED__) return;
  window.__SUBVIDEO_MAIN_HOOK_INSTALLED__ = true;

  const MSG_SOURCE = "subvideo-main";
  const CMD_SOURCE = "subvideo-content";

  // Lưu pot token mới nhất theo từng videoId
  const potByVideo = new Map();
  // Lưu phản hồi timedtext mới nhất để gửi lại nếu content script khởi tạo sau
  const lastTimedtextByKey = new Map();

  function postToContent(type, payload) {
    window.postMessage({ source: MSG_SOURCE, type, payload }, window.location.origin);
  }

  function getCurrentVideoIdFromUrl() {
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

  function extractPlayerMeta(playerResp) {
    if (!playerResp || typeof playerResp !== "object") return null;
    const videoId = playerResp.videoDetails && playerResp.videoDetails.videoId;
    if (!videoId) return null;
    const title = (playerResp.videoDetails && playerResp.videoDetails.title) || "";
    const rawTracks =
      playerResp.captions &&
      playerResp.captions.playerCaptionsTracklistRenderer &&
      playerResp.captions.playerCaptionsTracklistRenderer.captionTracks;

    const tracks = Array.isArray(rawTracks)
      ? rawTracks.map((t) => ({
          baseUrl: t.baseUrl || "",
          languageCode: t.languageCode || "",
          kind: t.kind || "",
          vssId: t.vssId || "",
          name: (t.name && (t.name.simpleText || (t.name.runs && t.name.runs[0] && t.name.runs[0].text))) || t.languageCode || "",
        }))
      : [];

    return { videoId, title, tracks };
  }

  function handleTimedtextResponse(urlStr, bodyText) {
    if (!urlStr || !bodyText || !bodyText.trim()) return;
    let parsedUrl;
    try {
      parsedUrl = new URL(urlStr, window.location.origin);
    } catch (_e) {
      return;
    }

    const videoId = parsedUrl.searchParams.get("v") || getCurrentVideoIdFromUrl();
    const lang = parsedUrl.searchParams.get("lang") || "";
    const kind = parsedUrl.searchParams.get("kind") || "";
    const tlang = parsedUrl.searchParams.get("tlang") || "";
    const pot = parsedUrl.searchParams.get("pot") || "";
    const potc = parsedUrl.searchParams.get("potc") || "";

    if (videoId && pot) {
      potByVideo.set(videoId, { pot, potc, ts: Date.now() });
    }

    const payload = {
      videoId,
      lang,
      kind,
      tlang,
      url: parsedUrl.toString(),
      body: bodyText,
    };

    const key = `${videoId}:${tlang || lang}:${kind}`;
    lastTimedtextByKey.set(key, payload);
    if (lastTimedtextByKey.size > 15) {
      const oldest = lastTimedtextByKey.keys().next().value;
      lastTimedtextByKey.delete(oldest);
    }

    postToContent("SUBVIDEO_TIMEDTEXT", payload);
  }

  // 1. Hook window.fetch
  const origFetch = window.fetch;
  if (typeof origFetch === "function") {
    window.fetch = function (...args) {
      const req = args[0];
      const urlStr = typeof req === "string" ? req : req && req.url ? req.url : "";
      const promise = origFetch.apply(this, args);

      if (urlStr.includes("/api/timedtext")) {
        promise
          .then((resp) => {
            if (!resp || !resp.ok) return;
            return resp.clone().text().then((text) => handleTimedtextResponse(resp.url || urlStr, text));
          })
          .catch(() => {});
      } else if (urlStr.includes("/youtubei/v1/player")) {
        promise
          .then((resp) => {
            if (!resp || !resp.ok) return;
            return resp.clone().json().then((json) => {
              const meta = extractPlayerMeta(json);
              if (meta) postToContent("SUBVIDEO_PLAYER_DATA", meta);
            });
          })
          .catch(() => {});
      }

      return promise;
    };
  }

  // 2. Hook XMLHttpRequest
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__subvideoUrl = typeof url === "string" ? url : String(url || "");
    return origOpen.call(this, method, url, ...rest);
  };

  XMLHttpRequest.prototype.send = function (...args) {
    const urlStr = this.__subvideoUrl || "";
    if (urlStr.includes("/api/timedtext") || urlStr.includes("/youtubei/v1/player")) {
      this.addEventListener("load", function () {
        try {
          if (this.status < 200 || this.status >= 300) return;
          const text = typeof this.responseText === "string" ? this.responseText : "";
          if (!text) return;
          if (urlStr.includes("/api/timedtext")) {
            handleTimedtextResponse(this.responseURL || urlStr, text);
          } else if (urlStr.includes("/youtubei/v1/player")) {
            const meta = extractPlayerMeta(JSON.parse(text));
            if (meta) postToContent("SUBVIDEO_PLAYER_DATA", meta);
          }
        } catch (_e) {}
      });
    }
    return origSend.apply(this, args);
  };

  // 3. Đọc metadata từ player YouTube hiện tại theo yêu cầu của content script
  function readCurrentPlayerMeta() {
    const currentVid = getCurrentVideoIdFromUrl();
    const player = document.getElementById("movie_player");

    if (player && typeof player.getPlayerResponse === "function") {
      const meta = extractPlayerMeta(player.getPlayerResponse());
      if (meta && (!currentVid || meta.videoId === currentVid)) {
        return meta;
      }
    }

    if (window.ytInitialPlayerResponse) {
      const meta = extractPlayerMeta(window.ytInitialPlayerResponse);
      if (meta && (!currentVid || meta.videoId === currentVid)) {
        return meta;
      }
    }

    return null;
  }

  async function fetchTrackWithBestEffort({ videoId, baseUrl, lang, kind }) {
    // Kiểm tra xem đã bắt được sẵn đúng track này trong phiên chưa
    for (const item of lastTimedtextByKey.values()) {
      if (
        item.videoId === videoId &&
        !item.tlang &&
        item.lang === lang &&
        (item.kind || "") === (kind || "")
      ) {
        postToContent("SUBVIDEO_TIMEDTEXT", item);
        return;
      }
    }

    if (baseUrl) {
      try {
        const u = new URL(baseUrl, window.location.origin);
        u.searchParams.set("fmt", "json3");
        const potInfo = potByVideo.get(videoId);
        if (potInfo && potInfo.pot && !u.searchParams.get("pot")) {
          u.searchParams.set("pot", potInfo.pot);
          if (potInfo.potc) u.searchParams.set("potc", potInfo.potc);
        }
        const resp = await origFetch(u.toString(), { credentials: "include" });
        if (resp.ok) {
          const text = await resp.text();
          if (text && text.trim().length > 2) {
            handleTimedtextResponse(u.toString(), text);
            return;
          }
        }
      } catch (_e) {}
    }

    // Nếu gọi trực tiếp trả rỗng (thiếu pot), nhờ chính player YouTube nạp module captions
    const player = document.getElementById("movie_player");
    if (player) {
      try {
        if (typeof player.loadModule === "function") {
          player.loadModule("captions");
        }
        if (typeof player.setOption === "function" && lang) {
          const trackObj = { languageCode: lang };
          if (kind) trackObj.kind = kind;
          player.setOption("captions", "track", trackObj);
        }
      } catch (_e) {}
    }

    postToContent("SUBVIDEO_TRACK_TRIGGERED", { videoId, lang, kind });
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || !event.data || event.data.source !== CMD_SOURCE) return;
    const { type, payload } = event.data;

    if (type === "SUBVIDEO_QUERY_PLAYER") {
      const meta = readCurrentPlayerMeta();
      if (meta) {
        postToContent("SUBVIDEO_PLAYER_DATA", meta);
      }
      // Gửi lại timedtext đã bắt được trước đó cho video hiện tại (nếu có)
      const currentVid = (meta && meta.videoId) || getCurrentVideoIdFromUrl();
      for (const item of lastTimedtextByKey.values()) {
        if (item.videoId === currentVid) {
          postToContent("SUBVIDEO_TIMEDTEXT", item);
        }
      }
    } else if (type === "SUBVIDEO_FETCH_TRACK" && payload) {
      fetchTrackWithBestEffort(payload);
    }
  });
})();
