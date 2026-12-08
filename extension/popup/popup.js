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
const profilesListEl = document.getElementById("profilesList");
const addProfileBtn = document.getElementById("addProfileBtn");
const prefetchModeSelect = document.getElementById("prefetchMode");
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

const PROVIDER_OPTIONS = [
  ["gemini", "Google Gemini (miễn phí)"],
  ["groq", "Groq (nhanh, miễn phí)"],
  ["claude", "Anthropic Claude"],
  ["openai", "OpenAI"],
  ["deepseek", "DeepSeek"],
  ["openrouter", "OpenRouter"],
  ["custom", "Tùy chỉnh (OpenAI)"],
];

let providersMap = {};
let profiles = []; // [{ id, provider, apiKey, model, customBaseUrl }]
let profileStatusMap = new Map(); // id -> { ok, text, error }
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

function defaultModelFor(providerKey) {
  return (providersMap[providerKey] && providersMap[providerKey].defaultModel) || "";
}

function makeNewProfile(providerKey = "groq") {
  return {
    id: `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    provider: providerKey,
    apiKey: "",
    model: defaultModelFor(providerKey),
    customBaseUrl: "",
  };
}

function renderProfiles() {
  profilesListEl.innerHTML = "";
  if (profiles.length === 0) {
    profiles.push(makeNewProfile("gemini"));
  }

  profiles.forEach((prof, idx) => {
    const card = document.createElement("div");
    card.className = "profile-card";

    const st = profileStatusMap.get(prof.id);
    const badgeHtml = st
      ? `<span class="badge ${st.ok ? "ok" : "err"}">${st.ok ? "Sẵn sàng" : "Lỗi"}</span>`
      : "";

    const head = document.createElement("div");
    head.className = "profile-head";
    head.innerHTML = `
      <div class="profile-title">
        <span>#${idx + 1} ${idx === 0 ? "(Ưu tiên chính)" : "(Dự phòng)"}</span>
        ${badgeHtml}
      </div>
      <div class="profile-actions">
        <button type="button" class="btn-mini up" title="Đưa lên ưu tiên cao hơn">▲</button>
        <button type="button" class="btn-mini down" title="Đưa xuống">▼</button>
        <button type="button" class="btn-mini del" title="Xóa API này">✕</button>
      </div>
    `;

    const upBtn = head.querySelector(".up");
    const downBtn = head.querySelector(".down");
    const delBtn = head.querySelector(".del");

    upBtn.disabled = idx === 0;
    downBtn.disabled = idx === profiles.length - 1;
    delBtn.disabled = profiles.length <= 1;

    upBtn.addEventListener("click", () => {
      if (idx === 0) return;
      [profiles[idx - 1], profiles[idx]] = [profiles[idx], profiles[idx - 1]];
      renderProfiles();
    });
    downBtn.addEventListener("click", () => {
      if (idx >= profiles.length - 1) return;
      [profiles[idx + 1], profiles[idx]] = [profiles[idx], profiles[idx + 1]];
      renderProfiles();
    });
    delBtn.addEventListener("click", () => {
      if (profiles.length <= 1) return;
      profiles.splice(idx, 1);
      profileStatusMap.delete(prof.id);
      renderProfiles();
    });

    const grid = document.createElement("div");
    grid.className = "profile-grid";

    const sel = document.createElement("select");
    for (const [val, label] of PROVIDER_OPTIONS) {
      const opt = document.createElement("option");
      opt.value = val;
      opt.textContent = label;
      sel.appendChild(opt);
    }
    sel.value = prof.provider || "gemini";

    const modelInp = document.createElement("input");
    modelInp.type = "text";
    modelInp.placeholder = "Tên model";
    modelInp.value = prof.model || defaultModelFor(sel.value);

    const keyInp = document.createElement("input");
    keyInp.type = "password";
    keyInp.placeholder = "Dán API key (tự nhận Claude / Gemini / Groq)";
    keyInp.autocomplete = "off";
    keyInp.value = prof.apiKey || "";

    const urlInp = document.createElement("input");
    urlInp.type = "url";
    urlInp.placeholder = "Base URL (https://.../v1)";
    urlInp.value = prof.customBaseUrl || "";
    urlInp.style.marginTop = "6px";
    urlInp.classList.toggle("hidden", sel.value !== "custom");

    sel.addEventListener("change", () => {
      prof.provider = sel.value;
      prof.model = defaultModelFor(sel.value);
      modelInp.value = prof.model;
      urlInp.classList.toggle("hidden", sel.value !== "custom");
    });

    modelInp.addEventListener("input", () => {
      prof.model = modelInp.value.trim();
    });

    urlInp.addEventListener("input", () => {
      prof.customBaseUrl = urlInp.value.trim();
    });

    keyInp.addEventListener("input", () => {
      const key = keyInp.value.trim();
      prof.apiKey = key;
      let detected = "";
      if (key.startsWith("sk-ant-")) detected = "claude";
      else if (key.startsWith("AIza")) detected = "gemini";
      else if (key.startsWith("gsk_")) detected = "groq";
      else if (key.startsWith("sk-or-")) detected = "openrouter";

      if (detected && prof.provider !== detected) {
        prof.provider = detected;
        prof.model = defaultModelFor(detected);
        sel.value = detected;
        modelInp.value = prof.model;
        urlInp.classList.add("hidden");
      }
    });

    grid.appendChild(sel);
    grid.appendChild(modelInp);

    card.appendChild(head);
    card.appendChild(grid);
    card.appendChild(keyInp);
    card.appendChild(urlInp);

    if (st && !st.ok && st.error) {
      const errDiv = document.createElement("div");
      errDiv.className = "profile-err";
      errDiv.textContent = st.error;
      card.appendChild(errDiv);
    }

    profilesListEl.appendChild(card);
  });
}

addProfileBtn.addEventListener("click", () => {
  // Gợi ý nhà cung cấp chưa có trong danh sách
  const used = new Set(profiles.map((p) => p.provider));
  const nextProv = ["gemini", "groq", "claude", "openai", "deepseek", "openrouter"].find(
    (k) => !used.has(k)
  ) || "gemini";
  profiles.push(makeNewProfile(nextProv));
  renderProfiles();
  profilesListEl.scrollTop = profilesListEl.scrollHeight;
});

function updateWhisperButton() {
  if (whisperActive) {
    whisperBtn.textContent = "Dừng Whisper (đang nghe tab này)";
    whisperBtn.classList.add("active-danger");
  } else {
    whisperBtn.textContent = "Bật Whisper (video không có phụ đề)";
    whisperBtn.classList.remove("active-danger");
  }
}

async function testAllApis() {
  setBadge(apiStatus, "Đang kiểm tra...", "warn");
  showBox(statusDetail, "");
  profileStatusMap.clear();

  const res = await sendMsg({ type: "SUBVIDEO_TEST_API" });
  for (const item of res.results || []) {
    profileStatusMap.set(item.id, { ok: item.ok, error: item.error || "" });
  }
  renderProfiles();

  if (res.ok) {
    setBadge(apiStatus, `Sẵn sàng (${res.okCount}/${res.totalCount} API)`, "ok");
    if (res.okCount < res.totalCount) {
      showBox(statusDetail, "Một số API dự phòng đang lỗi (xem chi tiết màu đỏ ở từng mục).", true);
    }
  } else {
    setBadge(apiStatus, "Chưa sẵn sàng", "err");
    showBox(statusDetail, res.error || "Không kết nối được API dịch nào.", true);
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
  if (selected) vieneuVoiceSelect.value = selected;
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
  if (vn.ready) setBadge(stVieneu, `Sẵn sàng (${vn.voice || vn.mode})`, "ok");
  else if (vn.loading) setBadge(stVieneu, "Đang nạp model...", "warn");
  else if (vn.installed) setBadge(stVieneu, "Đã cài (chưa nạp)", "warn");
  else setBadge(stVieneu, "Chưa cài", "err");

  if (Array.isArray(vn.voices) && vn.voices.length > 0) {
    populateVoices(vn.voices, savedVoice);
  }

  const wh = d.whisper || {};
  if (wh.ready) setBadge(stWhisper, `Sẵn sàng (${wh.model})`, "ok");
  else if (wh.installed) setBadge(stWhisper, `Đã cài (${wh.model})`, "ok");
  else setBadge(stWhisper, "Chưa cài (tùy chọn)", "warn");

  if (vn.error) showBox(localDetail, vn.error, true);
}

async function loadInitial() {
  const res = await sendMsg({ type: "SUBVIDEO_GET_SETTINGS" });
  if (res.ok && res.settings) {
    const s = res.settings;
    providersMap = res.providers || {};
    whisperActive = Boolean(res.whisperActive);
    savedVoice = s.vieneuVoice || "";

    profiles = Array.isArray(s.apiProfiles) && s.apiProfiles.length > 0
      ? s.apiProfiles.map((p) => ({ ...p }))
      : [makeNewProfile("gemini")];
    renderProfiles();

    prefetchModeSelect.value = s.prefetchMode || "1m";
    glossaryInput.value = (s.glossary || []).join("\n");
    cacheInfo.textContent = `Đã lưu cache: ${res.cachedVideos || 0} video`;

    extIdInput.value = res.extensionId || chrome.runtime.id;
    serverPortInput.value = s.serverPort || 18765;
    serverTokenInput.value = s.serverToken || "";
    populateVoices(savedVoice ? [savedVoice] : [], savedVoice);
    updateWhisperButton();

    const activeCount = profiles.filter((p) => p.apiKey).length;
    if (activeCount > 0) {
      setBadge(apiStatus, `Đã cấu hình (${activeCount} API)`, "ok");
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
    apiProfiles: profiles,
    prefetchMode: prefetchModeSelect.value,
    glossary,
  });

  if (saved.ok) {
    if (saved.settings && Array.isArray(saved.settings.apiProfiles)) {
      profiles = saved.settings.apiProfiles.map((p) => ({ ...p }));
    }
    saveMsg.textContent = "Đã lưu!";
    await testAllApis();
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
