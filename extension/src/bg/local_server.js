// Giao tiếp máy chủ cục bộ 127.0.0.1 (VieNeu-TTS & local Whisper) qua HTTP và Native Messaging.

const NATIVE_HOST_NAME = "com.subvideo.voice";

function tryNativeEnsureRunning() {
  return new Promise((resolve) => {
    if (!chrome.runtime || typeof chrome.runtime.sendNativeMessage !== "function") {
      resolve({ ok: false });
      return;
    }
    try {
      chrome.runtime.sendNativeMessage(NATIVE_HOST_NAME, { cmd: "ensure_running" }, (resp) => {
        if (chrome.runtime.lastError || !resp || !resp.ok) {
          resolve({ ok: false });
          return;
        }
        resolve({
          ok: true,
          port: Number(resp.port) || 18765,
          token: String(resp.token || "").trim(),
          started: Boolean(resp.started),
        });
      });
    } catch (_e) {
      resolve({ ok: false });
    }
  });
}

async function tryAutoPairLocal(port) {
  try {
    const resp = await fetch(`http://127.0.0.1:${port}/pair`, {
      method: "POST",
      mode: "cors",
      headers: {
        "X-SubVideo-Extension-Id": chrome.runtime.id,
      },
    });
    if (!resp.ok) {
      let errMsg = "";
      try {
        const j = await resp.json();
        if (j && j.error) errMsg = j.error;
      } catch (_e) {}
      return { ok: false, reachable: true, status: resp.status, error: errMsg };
    }
    const data = await resp.json();
    if (data && data.ok && data.token) {
      return { ok: true, reachable: true, token: String(data.token).trim(), port: Number(data.port) || port };
    }
    return { ok: false, reachable: true };
  } catch (_e) {
    return { ok: false, reachable: false };
  }
}

async function autoConnectLocalServer(cfg, { forceWake = false } = {}) {
  let port = cfg.serverPort || 18765;
  let token = cfg.serverToken || "";

  if (!forceWake) {
    const paired = await tryAutoPairLocal(port);
    if (paired.ok && paired.token) {
      token = paired.token;
      port = paired.port || port;
      await chrome.storage.local.set({ serverToken: token, serverPort: port });
      return { ok: true, port, token };
    }
    if (paired.reachable) {
      return { ok: false, error: paired.error || "" };
    }
  }

  const native = await tryNativeEnsureRunning();
  if (native.ok && native.token) {
    port = native.port || port;
    token = native.token;
    await chrome.storage.local.set({ serverToken: token, serverPort: port });
    return { ok: true, port, token };
  }

  return { ok: false };
}

async function callLocalServer(
  path,
  { method = "GET", jsonBody = null, binaryBody = null, expectBinary = false, _retried = false } = {}
) {
  let cfg = await getSettings();

  if (!cfg.serverToken) {
    const connected = await autoConnectLocalServer(cfg, { forceWake: false });
    if (connected.ok) {
      cfg = { ...cfg, serverPort: connected.port, serverToken: connected.token };
    } else if (connected.error) {
      return { ok: false, status: 403, error: connected.error, needsManualToken: true };
    } else {
      return {
        ok: false,
        status: 0,
        error: `Máy chủ giọng đọc (127.0.0.1:${cfg.serverPort}) chưa chạy. Nhấp đúp run_server_hidden.vbs hoặc chạy connect_chrome.bat 1 lần để tự bật.`,
      };
    }
  }

  const baseUrl = `http://127.0.0.1:${cfg.serverPort}`;
  const headers = {
    "X-SubVideo-Token": cfg.serverToken,
    "X-SubVideo-Extension-Id": chrome.runtime.id,
  };
  let body;
  if (jsonBody !== null) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(jsonBody);
  } else if (binaryBody !== null) {
    headers["Content-Type"] = "audio/wav";
    body = binaryBody;
  }

  let resp;
  try {
    resp = await fetch(`${baseUrl}${path}`, {
      method,
      mode: "cors",
      headers,
      body,
    });
  } catch (_err) {
    if (!_retried) {
      const woken = await autoConnectLocalServer(cfg, { forceWake: true });
      if (woken.ok) {
        return callLocalServer(path, { method, jsonBody, binaryBody, expectBinary, _retried: true });
      }
    }
    return {
      ok: false,
      status: 0,
      error: `Máy chủ giọng đọc (127.0.0.1:${cfg.serverPort}) chưa chạy. Nhấp đúp run_server_hidden.vbs hoặc chạy connect_chrome.bat 1 lần để tự bật.`,
    };
  }

  if (resp.status === 401 && !_retried) {
    const refreshed = await autoConnectLocalServer(cfg, { forceWake: false });
    if (refreshed.ok) {
      return callLocalServer(path, { method, jsonBody, binaryBody, expectBinary, _retried: true });
    }
  }

  if (!resp.ok) {
    let errMsg = `Máy chủ cục bộ báo lỗi HTTP ${resp.status}.`;
    try {
      const j = await resp.json();
      if (j && j.error) errMsg = j.error;
    } catch (_e) {}
    return { ok: false, status: resp.status, error: errMsg, needsManualToken: resp.status === 401 || resp.status === 403 };
  }

  if (expectBinary) {
    const buf = await resp.arrayBuffer();
    let decodedVoice = resp.headers.get("X-SubVideo-Voice") || "";
    try {
      decodedVoice = decodeURIComponent(decodedVoice);
    } catch (_e) {}
    return {
      ok: true,
      status: resp.status,
      wavBase64: arrayBufferToBase64(buf),
      durationMs: Number(resp.headers.get("X-SubVideo-Duration-Ms")) || 0,
      cached: resp.headers.get("X-SubVideo-Cached") === "1",
      voice: decodedVoice,
    };
  }

  try {
    const data = await resp.json();
    return { ok: true, status: resp.status, data };
  } catch (_e) {
    return { ok: false, status: 502, error: "Phản hồi từ máy chủ cục bộ không hợp lệ." };
  }
}
