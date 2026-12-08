// Service Worker: cầu nối duy nhất gọi máy chủ cục bộ http://127.0.0.1:<port>

const DEFAULT_SETTINGS = {
  serverPort: 18765,
  authToken: "",
  glossary: [],
  enabled: false,
};

async function getSettings() {
  const stored = await chrome.storage.local.get(Object.keys(DEFAULT_SETTINGS));
  return {
    serverPort: Number(stored.serverPort) || DEFAULT_SETTINGS.serverPort,
    authToken: typeof stored.authToken === "string" ? stored.authToken.trim() : "",
    glossary: Array.isArray(stored.glossary) ? stored.glossary : [],
    enabled: Boolean(stored.enabled),
  };
}

async function callLocalServer(path, { method = "GET", body = null } = {}) {
  const cfg = await getSettings();
  const baseUrl = `http://127.0.0.1:${cfg.serverPort}`;

  if (!cfg.authToken) {
    return {
      ok: false,
      status: 0,
      error: "Chưa nhập Token bảo mật trong popup cài đặt tiện ích.",
    };
  }

  const headers = {
    "X-SubVideo-Token": cfg.authToken,
    "X-SubVideo-Extension-Id": chrome.runtime.id,
  };
  if (body !== null) {
    headers["Content-Type"] = "application/json";
  }

  let resp;
  try {
    resp = await fetch(`${baseUrl}${path}`, {
      method,
      mode: "cors",
      headers,
      body: body !== null ? JSON.stringify(body) : undefined,
    });
  } catch (_err) {
    return {
      ok: false,
      status: 0,
      error: `Không kết nối được máy chủ cục bộ (127.0.0.1:${cfg.serverPort}). Hãy kiểm tra máy chủ đã chạy chưa.`,
    };
  }

  let data = null;
  try {
    data = await resp.json();
  } catch (_err) {
    data = null;
  }

  if (!resp.ok) {
    return {
      ok: false,
      status: resp.status,
      error: (data && data.error) || `Máy chủ cục bộ trả lỗi HTTP ${resp.status}.`,
      data,
    };
  }

  return { ok: true, status: resp.status, data };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg.type !== "string") {
    return false;
  }

  (async () => {
    switch (msg.type) {
      case "SUBVIDEO_GET_SETTINGS": {
        const cfg = await getSettings();
        sendResponse({ ok: true, settings: cfg, extensionId: chrome.runtime.id });
        return;
      }

      case "SUBVIDEO_SAVE_SETTINGS": {
        const next = {};
        if (msg.serverPort !== undefined) {
          const p = parseInt(msg.serverPort, 10);
          if (p >= 1024 && p <= 65535) next.serverPort = p;
        }
        if (typeof msg.authToken === "string") {
          next.authToken = msg.authToken.trim();
        }
        if (Array.isArray(msg.glossary)) {
          next.glossary = msg.glossary.map((s) => String(s).trim()).filter(Boolean);
        }
        if (typeof msg.enabled === "boolean") {
          next.enabled = msg.enabled;
        }
        await chrome.storage.local.set(next);
        const cfg = await getSettings();
        sendResponse({ ok: true, settings: cfg });
        return;
      }

      case "SUBVIDEO_HEALTH": {
        const res = await callLocalServer("/health", { method: "GET" });
        sendResponse(res);
        return;
      }

      case "SUBVIDEO_GET_CACHE": {
        const vid = encodeURIComponent(msg.videoId || "");
        const gHash = encodeURIComponent(msg.glossaryHash || "");
        const res = await callLocalServer(`/cache/${vid}?glossary_hash=${gHash}`, {
          method: "GET",
        });
        sendResponse(res);
        return;
      }

      case "SUBVIDEO_SAVE_NATIVE": {
        const vid = encodeURIComponent(msg.videoId || "");
        const res = await callLocalServer(`/cache/${vid}/native`, {
          method: "POST",
          body: {
            source_lang: msg.sourceLang || "vi",
            items: msg.items || [],
          },
        });
        sendResponse(res);
        return;
      }

      case "SUBVIDEO_TRANSLATE": {
        const res = await callLocalServer("/translate", {
          method: "POST",
          body: msg.payload,
        });
        sendResponse(res);
        return;
      }

      default:
        sendResponse({ ok: false, error: "Loại thông điệp không hỗ trợ." });
    }
  })();

  return true;
});
