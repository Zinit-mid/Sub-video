const providerSelect = document.getElementById("provider");
const apiKeyInput = document.getElementById("apiKey");
const modelInput = document.getElementById("model");
const customUrlWrap = document.getElementById("customUrlWrap");
const customBaseUrlInput = document.getElementById("customBaseUrl");
const glossaryInput = document.getElementById("glossary");
const form = document.getElementById("settingsForm");
const saveBtn = document.getElementById("saveBtn");
const saveMsg = document.getElementById("saveMsg");
const apiStatus = document.getElementById("apiStatus");
const statusDetail = document.getElementById("statusDetail");
const cacheInfo = document.getElementById("cacheInfo");
const clearCacheBtn = document.getElementById("clearCacheBtn");

let providersMap = {};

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

function setBadge(text, cls) {
  apiStatus.textContent = text;
  apiStatus.className = `badge ${cls || ""}`.trim();
}

function showDetail(text) {
  if (!text) {
    statusDetail.textContent = "";
    statusDetail.classList.add("hidden");
  } else {
    statusDetail.textContent = text;
    statusDetail.classList.remove("hidden");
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

// Tự nhận diện nhà cung cấp ngay khi người dùng dán API key
apiKeyInput.addEventListener("input", () => {
  const key = apiKeyInput.value.trim();
  if (key.startsWith("sk-ant-")) {
    applyProviderDefault("claude");
  } else if (key.startsWith("AIza")) {
    applyProviderDefault("gemini");
  } else if (key.startsWith("gsk_")) {
    applyProviderDefault("groq");
  } else if (key.startsWith("sk-or-")) {
    applyProviderDefault("openrouter");
  }
});

providerSelect.addEventListener("change", () => {
  const preset = providersMap[providerSelect.value];
  if (preset) {
    modelInput.value = preset.defaultModel || "";
  }
  toggleCustomUrl();
});

async function testApiConnection() {
  setBadge("Đang kiểm tra...", "warn");
  showDetail("");
  const res = await sendMsg({ type: "SUBVIDEO_TEST_API" });
  if (res.ok) {
    setBadge(`Sẵn sàng (${res.model || modelInput.value})`, "ok");
    showDetail("");
  } else {
    setBadge("Chưa sẵn sàng", "err");
    showDetail(res.error || "Không kết nối được API dịch.");
  }
}

async function loadInitial() {
  const res = await sendMsg({ type: "SUBVIDEO_GET_SETTINGS" });
  if (res.ok && res.settings) {
    providersMap = res.providers || {};
    providerSelect.value = res.settings.provider || "gemini";
    apiKeyInput.value = res.settings.apiKey || "";
    modelInput.value = res.settings.model || "";
    customBaseUrlInput.value = res.settings.customBaseUrl || "";
    glossaryInput.value = (res.settings.glossary || []).join("\n");
    cacheInfo.textContent = `Đã lưu cache: ${res.cachedVideos || 0} video`;
    toggleCustomUrl();

    if (res.settings.apiKey) {
      setBadge(`Đã cấu hình (${res.settings.model})`, "ok");
    } else {
      setBadge("Chưa nhập API key", "warn");
    }
  }
}

form.addEventListener("submit", async (e) => {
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
  if (res.ok) {
    cacheInfo.textContent = "Đã lưu cache: 0 video";
  }
});

void loadInitial();
