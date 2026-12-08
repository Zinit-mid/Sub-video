// Tab switching
document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    const target = document.getElementById(btn.dataset.tab);
    if (target) target.classList.add("active");
    if (btn.dataset.tab === "tabDub") {
      void refreshLocalHealth();
    }
  });
});

// Tab 1 elements
const providerSelect = document.getElementById("provider");
const apiKeyInput = document.getElementById("apiKey");
const modelInput = document.getElementById("model");
const customUrlWrap = document.getElementById("customUrlWrap");
const customBaseUrlInput = document.getElementById("customBaseUrl");
const glossaryInput = document.getElementById("glossary");
const settingsForm = document.getElementById("settingsForm");
const saveBtn = document.getElementById("saveBtn");
const saveMsg = document.getElementById("saveMsg");
const apiStatus = document.getElementById("apiStatus");
const statusDetail = document.getElementById("statusDetail");
const cacheInfo = document.getElementById("cacheInfo");
const clearCacheBtn = document.getElementById("clearCacheBtn");

// Tab 2 elements
const activateSiteBtn = document.getElementById("activateSiteBtn");
const whisperBtn = document.getElementById("whisperBtn");
const pageActionMsg = document.getElementById("pageActionMsg");
const checkLocalBtn = document.getElementById("checkLocalBtn");
const stLocal = document.getElementById("stLocal");
const stVieneu = document.getElementById("stVieneu");
const stWhisper = document.getElementById("stWhisper");
const localDetail = document.getElementById("localDetail");
const extIdInput = document.getElementById("extId");
const copyExtIdBtn = document.getElementById("copyExtId");
const serverPortInput = document.getElementById("serverPort");
const serverTokenInput = document.getElementById("serverToken");
const vieneuVoiceSelect = document.getElementById("vieneuVoice");
const localForm = document.getElementById("localForm");
const localSaveMsg = document.getElementById("localSaveMsg");

let providersMap = {};
let whisperActive = false;
let savedVoice = "";

function sendMsg(msg) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(msg, (resp) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }
      resolve(resp || { ok: false, error: "Không nhận được phản hồi." });
    });
  });
}

function setBadge(el, text, cls) {
  el.textContent = text;
  el.className = `badge ${cls || ""}`.trim();
}

function showBox(el, text, isErr = false) {
  if (!text) {
    el.textContent = "";
    el.classList.add("hidden");
    return;
  }
  el.textContent = text;
  el.classList.remove("hidden");
  el.classList.toggle("err", Boolean(isErr));
}

function updateWhisperButton() {
  if (whisperActive) {
    whisperBtn.textContent = "Dừng Whisper (đang nghe tab này)";
    whisperBtn.classList.add("active-danger");
  } else {
    whisperBtn.textContent = "Bật Whisper (video không có phụ đề)";
    whisperBtn.classList.remove("active-danger");
  }
}

function toggleCustomUrl() {
  customUrlWrap.classList.toggle("hidden", providerSelect.value !== "custom");
}

function applyProviderDefault(providerKey) {
  providerSelect.value = providerKey;
  const preset = providersMap[providerKey];
  if (preset && preset.defaultModel) {
    modelInput.value = preset.defaultModel;
  }
  toggleCustomUrl();
}

apiKeyInput.addEventListener("input", () => {
  const key = apiKeyInput.value.trim();
  if (key.startsWith("sk-ant-")) applyProviderDefault("claude");
  else if (key.startsWith("AIza")) applyProviderDefault("gemini");
  else if (key.startsWith("gsk_")) applyProviderDefault("groq");
  else if (key.startsWith("sk-or-")) applyProviderDefault("openrouter");
});

providerSelect.addEventListener("change", () => {
  const preset = providersMap[providerSelect.value];
  if (preset) modelInput.value = preset.defaultModel || "";
  toggleCustomUrl();
});

async function testApiConnection() {
  setBadge(apiStatus, "Đang kiểm tra...", "warn");
  showBox(statusDetail, "");
  const res = await sendMsg({ type: "SUBVIDEO_TEST_API" });
  if (res.ok) {
    setBadge(apiStatus, `Sẵn sàng (${res.model || modelInput.value})`, "ok");
  } else {
    setBadge(apiStatus, "Chưa sẵn sàng", "err");
    showBox(statusDetail, res.error || "Không kết nối được API dịch.", true);
  }
}

function populateVoices(voices, selected) {
  vieneuVoiceSelect.innerHTML = '<option value="">Mặc định máy chủ</option>';
  for (const v of voices || []) {
    const opt = document.createElement("option");
    opt.value = v;
    opt.textContent = v;
    vieneuVoiceSelect.appendChild(opt);
  }
  if (selected) {
    vieneuVoiceSelect.value = selected;
  }
}

async function refreshLocalHealth() {
  setBadge(stLocal, "Đang kiểm tra...", "");
  setBadge(stVieneu, "...", "");
  setBadge(stWhisper, "...", "");
  showBox(localDetail, "");

  const res = await sendMsg({ type: "SUBVIDEO_LOCAL_HEALTH" });
  if (!res.ok) {
    setBadge(stLocal, "Chưa chạy", "err");
    setBadge(stVieneu, "Chưa rõ", "warn");
    setBadge(stWhisper, "Chưa rõ", "warn");
    showBox(localDetail, res.error || "Không kết nối được máy chủ cục bộ.", true);
    return;
  }

  const d = res.data || {};
  setBadge(stLocal, `Đang chạy (:${d.port || serverPortInput.value})`, "ok");

  const vn = d.vieneu || {};
  if (vn.ready) {
    setBadge(stVieneu, `Sẵn sàng (${vn.voice || vn.mode})`, "ok");
  } else if (vn.loading) {
    setBadge(stVieneu, "Đang nạp model...", "warn");
  } else if (vn.installed) {
    setBadge(stVieneu, "Đã cài (chưa nạp)", "warn");
  } else {
    setBadge(stVieneu, "Chưa cài", "err");
  }
  if (Array.isArray(vn.voices) && vn.voices.length > 0) {
    populateVoices(vn.voices, savedVoice);
  }

  const wh = d.whisper || {};
  if (wh.ready) {
    setBadge(stWhisper, `Sẵn sàng (${wh.model})`, "ok");
  } else if (wh.installed) {
    setBadge(stWhisper, `Đã cài (${wh.model})`, "ok");
  } else {
    setBadge(stWhisper, "Chưa cài (tùy chọn)", "warn");
  }

  if (vn.error) {
    showBox(localDetail, vn.error, true);
  }
}

async function loadInitial() {
  const res = await sendMsg({ type: "SUBVIDEO_GET_SETTINGS" });
  if (res.ok && res.settings) {
    const s = res.settings;
    providersMap = res.providers || {};
    whisperActive = Boolean(res.whisperActive);
    savedVoice = s.vieneuVoice || "";

    providerSelect.value = s.provider || "gemini";
    apiKeyInput.value = s.apiKey || "";
    modelInput.value = s.model || "";
    customBaseUrlInput.value = s.customBaseUrl || "";
    glossaryInput.value = (s.glossary || []).join("\n");
    cacheInfo.textContent = `Đã lưu cache: ${res.cachedVideos || 0} video`;
    toggleCustomUrl();

    extIdInput.value = res.extensionId || chrome.runtime.id;
    serverPortInput.value = s.serverPort || 18765;
    serverTokenInput.value = s.serverToken || "";
    populateVoices(savedVoice ? [savedVoice] : [], savedVoice);
    updateWhisperButton();

    if (s.apiKey) {
      setBadge(apiStatus, `Đã cấu hình (${s.model})`, "ok");
    } else {
      setBadge(apiStatus, "Chưa nhập API key", "warn");
    }
  }
}

settingsForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  saveBtn.disabled = true;
  saveMsg.textContent = "";

  const glossary = glossaryInput.value
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);

  const saved = await sendMsg({
    type: "SUBVIDEO_SAVE_SETTINGS",
    provider: providerSelect.value,
    apiKey: apiKeyInput.value.trim(),
    model: modelInput.value.trim(),
    customBaseUrl: customBaseUrlInput.value.trim(),
    glossary,
  });

  if (saved.ok) {
    saveMsg.textContent = "Đã lưu!";
    await testApiConnection();
    setTimeout(() => {
      saveMsg.textContent = "";
    }, 2500);
  } else {
    saveMsg.textContent = "Lỗi khi lưu";
  }
  saveBtn.disabled = false;
});

clearCacheBtn.addEventListener("click", async () => {
  const res = await sendMsg({ type: "SUBVIDEO_CLEAR_CACHE" });
  if (res.ok) cacheInfo.textContent = "Đã lưu cache: 0 video";
});

localForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  savedVoice = vieneuVoiceSelect.value;
  const res = await sendMsg({
    type: "SUBVIDEO_SAVE_SETTINGS",
    serverPort: parseInt(serverPortInput.value, 10) || 18765,
    serverToken: serverTokenInput.value.trim(),
    vieneuVoice: savedVoice,
  });
  if (res.ok) {
    localSaveMsg.textContent = "Đã lưu!";
    setTimeout(() => {
      localSaveMsg.textContent = "";
    }, 2000);
    await refreshLocalHealth();
  }
});

checkLocalBtn.addEventListener("click", () => {
  void refreshLocalHealth();
});

copyExtIdBtn.addEventListener("click", async () => {
  if (!extIdInput.value) return;
  try {
    await navigator.clipboard.writeText(extIdInput.value);
    copyExtIdBtn.textContent = "Đã chép";
    setTimeout(() => {
      copyExtIdBtn.textContent = "Chép";
    }, 1500);
  } catch (_e) {}
});

activateSiteBtn.addEventListener("click", async () => {
  showBox(pageActionMsg, "Đang gắn bộ dịch phụ đề lên trang hiện tại...");
  const res = await sendMsg({ type: "SUBVIDEO_INJECT_GENERIC" });
  if (!res.ok) {
    showBox(pageActionMsg, res.error || "Không kích hoạt được trên trang này.", true);
  } else if (res.isYouTube) {
    showBox(pageActionMsg, "YouTube đã tự gắn sẵn nút VI và ĐỌC ngay trên trình phát.");
  } else {
    showBox(pageActionMsg, "Đã gắn nút VI / ĐỌC lên video trên trang này!");
  }
});

whisperBtn.addEventListener("click", async () => {
  whisperBtn.disabled = true;
  if (whisperActive) {
    await sendMsg({ type: "SUBVIDEO_STOP_WHISPER" });
    whisperActive = false;
    updateWhisperButton();
    showBox(pageActionMsg, "Đã dừng Whisper.");
  } else {
    showBox(pageActionMsg, "Đang khởi động Whisper nghe âm thanh tab...");
    const res = await sendMsg({ type: "SUBVIDEO_START_WHISPER" });
    if (res.ok) {
      whisperActive = true;
      updateWhisperButton();
      showBox(pageActionMsg, "Whisper đang chạy! Hãy bấm phát video (phụ đề sẽ hiện sau ~4 giây).");
    } else {
      showBox(pageActionMsg, res.error || "Không bật được Whisper.", true);
    }
  }
  whisperBtn.disabled = false;
});

void loadInitial();
