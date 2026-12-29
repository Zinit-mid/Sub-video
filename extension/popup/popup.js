// Popup 2 lớp + Đa ngôn ngữ giao diện tiện ích (9 ngôn ngữ)

const uiLangSelect = document.getElementById("uiLang");
const openGuideBtn = document.getElementById("openGuideBtn");
const appVersionEl = document.getElementById("appVersion");
if (appVersionEl && chrome.runtime && typeof chrome.runtime.getManifest === "function") {
  appVersionEl.textContent = `v${chrome.runtime.getManifest().version}`;
}
const apiStatus = document.getElementById("apiStatus");
const targetLangSelect = document.getElementById("targetLang");
const bilingualToggle = document.getElementById("bilingualToggle");
const activateSiteBtn = document.getElementById("activateSiteBtn");
const whisperBtn = document.getElementById("whisperBtn");
const pageActionMsg = document.getElementById("pageActionMsg");

const quickApiKeyInput = document.getElementById("quickApiKey");
const quickSaveBtn = document.getElementById("quickSaveBtn");
const keyLinksToggle = document.getElementById("keyLinksToggle");
const keyLinksMenu = document.getElementById("keyLinksMenu");
const statusDetail = document.getElementById("statusDetail");
const quickSaveMsg = document.getElementById("quickSaveMsg");

const stVieneu = document.getElementById("stVieneu");
const dubLangNote = document.getElementById("dubLangNote");
const dubControls = document.getElementById("dubControls");
const dubReadyBox = document.getElementById("dubReadyBox");
const dubInstallBox = document.getElementById("dubInstallBox");
const voiceLink = document.getElementById("downloadVoiceLink");
const vieneuVoiceSelect = document.getElementById("vieneuVoice");
const previewVoiceBtn = document.getElementById("previewVoiceBtn");
const checkLocalBtn = document.getElementById("checkLocalBtn");
const quickTokenBox = document.getElementById("quickTokenBox");
const quickServerTokenInput = document.getElementById("quickServerToken");
const quickTokenBtn = document.getElementById("quickTokenBtn");
const localDetail = document.getElementById("localDetail");

// Pro License
const proCard = document.getElementById("proCard");
const proBadge = document.getElementById("proBadge");
const proFreeBox = document.getElementById("proFreeBox");
const proCheckoutLink = document.getElementById("proCheckoutLink");
const proVietQrBtn = document.getElementById("proVietQrBtn");
const proKeyInput = document.getElementById("proKeyInput");
const proActivateBtn = document.getElementById("proActivateBtn");
const proActiveBox = document.getElementById("proActiveBox");
const proMaskedKey = document.getElementById("proMaskedKey");
const proDeactivateBtn = document.getElementById("proDeactivateBtn");
const proMsg = document.getElementById("proMsg");

// Advanced
const advancedForm = document.getElementById("advancedForm");
const profilesListEl = document.getElementById("profilesList");
const addProfileBtn = document.getElementById("addProfileBtn");
const translationStyleSelect = document.getElementById("translationStyle");
const prefetchModeSelect = document.getElementById("prefetchMode");
const glossaryInput = document.getElementById("glossary");
const serverPortInput = document.getElementById("serverPort");
const extIdInput = document.getElementById("extId");
const copyExtIdBtn = document.getElementById("copyExtId");
const serverTokenInput = document.getElementById("serverToken");
const saveAdvBtn = document.getElementById("saveAdvBtn");
const advSaveMsg = document.getElementById("advSaveMsg");
const cacheInfo = document.getElementById("cacheInfo");
const clearCacheBtn = document.getElementById("clearCacheBtn");

let currentUiLang = "vi";
let providersMap = {};
let profiles = [];
let profileStatusMap = new Map();
let whisperActive = false;
let savedVoice = "";
let loadedVoices = [];
let cachedVideoCount = 0;
let lastApiState = { kind: "unchecked" };
let lastLocalState = { kind: "idle" };
let isPro = false;
let proLicense = null;
let freeTargetLangs = new Set(["vi", "en"]);
let lastValidTargetLang = "vi";

function tr(key, vars = null) {
  return window.SubVideoI18n ? window.SubVideoI18n.t(currentUiLang, key, vars) : key;
}

function getProviderOptions() {
  return [
    ["gemini", tr("provGemini")],
    ["groq", tr("provGroq")],
    ["claude", "Anthropic Claude"],
    ["openai", "OpenAI"],
    ["deepseek", "DeepSeek"],
    ["openrouter", "OpenRouter"],
    ["custom", tr("provCustom")],
  ];
}

function sendMsg(msg) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(msg, (resp) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }
      resolve(resp || { ok: false, error: tr("msgNoResponse") });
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

function detectProviderFromKey(key) {
  const k = String(key || "").trim();
  if (k.startsWith("sk-ant-")) return "claude";
  if (k.startsWith("AIza")) return "gemini";
  if (k.startsWith("gsk_")) return "groq";
  if (k.startsWith("sk-or-")) return "openrouter";
  return "";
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

function renderApiBadge() {
  const s = lastApiState;
  if (s.kind === "checking") setBadge(apiStatus, tr("badgeChecking"), "warn");
  else if (s.kind === "readyCount") setBadge(apiStatus, tr("badgeReadyCount", { ok: s.ok, total: s.total }), "ok");
  else if (s.kind === "readySimple") setBadge(apiStatus, tr("badgeReadySimple", { count: s.count }), "ok");
  else if (s.kind === "noKey") setBadge(apiStatus, tr("badgeNoKey"), "warn");
  else if (s.kind === "notReady") setBadge(apiStatus, tr("badgeNotReady"), "err");
  else setBadge(apiStatus, tr("badgeUnchecked"), "");
}

function renderLocalBadge() {
  if ((targetLangSelect.value || "vi") !== "vi") {
    setBadge(stVieneu, tr("dubOnlyViBadge"), "warn");
    return;
  }
  const s = lastLocalState;
  if (s.kind === "checking") setBadge(stVieneu, tr("badgeChecking"), "");
  else if (s.kind === "disconnected") setBadge(stVieneu, tr("localNotConnected"), "");
  else if (s.kind === "readyVoice") setBadge(stVieneu, tr("localReadyVoice", { voice: s.voice }), "ok");
  else if (s.kind === "loading") setBadge(stVieneu, tr("localLoadingVoice"), "warn");
  else if (s.kind === "autoLoad") setBadge(stVieneu, tr("localAutoLoad"), "ok");
  else if (s.kind === "notInstalled") setBadge(stVieneu, tr("localNotInstalled"), "");
  else setBadge(stVieneu, "...", "");
}

function renderProState() {
  document.querySelectorAll("[data-pro-tag]").forEach((el) => {
    el.classList.toggle("hidden", isPro);
  });

  Array.from(targetLangSelect.options).forEach((opt) => {
    if (!opt.dataset.baseLabel) opt.dataset.baseLabel = opt.textContent;
    const isFree = freeTargetLangs.has(opt.value);
    opt.textContent = isPro || isFree ? opt.dataset.baseLabel : `${opt.dataset.baseLabel} [PRO]`;
  });

  Array.from(prefetchModeSelect.options).forEach((opt) => {
    const key = opt.dataset.i18n;
    const baseText = key ? tr(key) : opt.textContent;
    opt.textContent = isPro || opt.value === "1m" ? baseText : `${baseText} [PRO]`;
  });

  proCard.classList.toggle("pro-active", isPro);
  if (isPro) {
    setBadge(proBadge, tr("proBadgeActive"), "ok");
    proFreeBox.classList.add("hidden");
    proActiveBox.classList.remove("hidden");
    proMaskedKey.textContent = (proLicense && proLicense.keyMasked) || "Gumroad Pro";
  } else {
    setBadge(proBadge, tr("proBadgeFree"), "warn");
    proFreeBox.classList.remove("hidden");
    proActiveBox.classList.add("hidden");
    proMaskedKey.textContent = "";
  }
}

function focusProCard(message) {
  showBox(proMsg, message || tr("proNeedKeyMsg"), true);
  proCard.classList.add("pro-highlight");
  proCard.scrollIntoView({ behavior: "smooth", block: "center" });
  if (!isPro && proKeyInput) proKeyInput.focus();
  setTimeout(() => proCard.classList.remove("pro-highlight"), 1800);
}

function applyUiLanguage(lang) {
  currentUiLang = window.SubVideoI18n ? window.SubVideoI18n.normalizeLang(lang) : "vi";
  document.documentElement.lang = currentUiLang;
  const audioDiscEl = document.getElementById("audioDisclosure");
  if (audioDiscEl) audioDiscEl.textContent = tr("audioDisclosure");
  const autoListenEl = document.getElementById("autoListenLabel");
  if (autoListenEl) autoListenEl.textContent = tr("autoListenLabel");
  const privacyEl = document.getElementById("privacyLink");
  if (privacyEl) privacyEl.textContent = tr("privacyLink");
  uiLangSelect.value = currentUiLang;

  document.querySelectorAll("[data-i18n]").forEach((el) => {
    el.textContent = tr(el.dataset.i18n);
  });
  document.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
    el.placeholder = tr(el.dataset.i18nPlaceholder);
  });
  document.querySelectorAll("[data-i18n-title]").forEach((el) => {
    el.title = tr(el.dataset.i18nTitle);
  });

  updateWhisperButton();
  renderApiBadge();
  renderLocalBadge();
  renderProState();
  populateVoices(loadedVoices, savedVoice);
  cacheInfo.textContent = tr("cacheInfo", { count: cachedVideoCount });
  renderProfiles();
}

function updateDubSectionForLang(lang) {
  const isVi = (lang || "vi") === "vi";
  dubLangNote.classList.toggle("hidden", isVi);
  dubControls.classList.toggle("hidden", !isVi);
  renderLocalBadge();
}

function updateWhisperButton() {
  const labelEl = whisperBtn.querySelector("span[data-i18n]") || whisperBtn;
  if (whisperActive) {
    labelEl.textContent = tr("btnWhisperStop");
    whisperBtn.classList.add("active-danger");
  } else {
    labelEl.textContent = tr("btnWhisperStart");
    whisperBtn.classList.remove("active-danger");
  }
}

function renderProfiles() {
  profilesListEl.innerHTML = "";
  if (profiles.length === 0) {
    profiles.push(makeNewProfile("gemini"));
  }

  const providerOptions = getProviderOptions();

  profiles.forEach((prof, idx) => {
    const card = document.createElement("div");
    card.className = "profile-card";

    const st = profileStatusMap.get(prof.id);
    const badgeHtml = st
      ? `<span class="badge ${st.ok ? "ok" : "err"}">${st.ok ? tr("profileReady") : tr("profileError")}</span>`
      : "";

    const head = document.createElement("div");
    head.className = "profile-head";
    head.innerHTML = `
      <div class="profile-title">
        <span>#${idx + 1} ${idx === 0 ? tr("profilePrimary") : tr("profileBackup")}</span>
        ${badgeHtml}
      </div>
      <div class="profile-actions">
        <button type="button" class="btn-mini up">▲</button>
        <button type="button" class="btn-mini down">▼</button>
        <button type="button" class="btn-mini del">✕</button>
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
      syncQuickKeyFromPrimary();
      renderProfiles();
    });
    downBtn.addEventListener("click", () => {
      if (idx >= profiles.length - 1) return;
      [profiles[idx + 1], profiles[idx]] = [profiles[idx], profiles[idx + 1]];
      syncQuickKeyFromPrimary();
      renderProfiles();
    });
    delBtn.addEventListener("click", () => {
      if (profiles.length <= 1) return;
      profiles.splice(idx, 1);
      profileStatusMap.delete(prof.id);
      syncQuickKeyFromPrimary();
      renderProfiles();
    });

    const grid = document.createElement("div");
    grid.className = "profile-grid";

    const sel = document.createElement("select");
    for (const [val, label] of providerOptions) {
      const opt = document.createElement("option");
      opt.value = val;
      opt.textContent = label;
      sel.appendChild(opt);
    }
    sel.value = prof.provider || "gemini";

    const modelInp = document.createElement("input");
    modelInp.type = "text";
    modelInp.placeholder = tr("profileModelPlaceholder");
    modelInp.value = prof.model || defaultModelFor(sel.value);

    const keyInp = document.createElement("input");
    keyInp.type = "password";
    const keyPlaceholderFor = (prov) =>
      prov === "custom"
        ? "API key (có thể để trống nếu dùng Ollama / Local AI)"
        : tr("profileKeyPlaceholder");
    keyInp.placeholder = keyPlaceholderFor(sel.value);
    keyInp.autocomplete = "off";
    keyInp.value = prof.apiKey || "";

    const urlInp = document.createElement("input");
    urlInp.type = "url";
    urlInp.placeholder = tr("profileBaseUrlPlaceholder");
    urlInp.value = prof.customBaseUrl || "";
    urlInp.style.marginTop = "6px";
    urlInp.classList.toggle("hidden", sel.value !== "custom");

    sel.addEventListener("change", () => {
      prof.provider = sel.value;
      prof.model = defaultModelFor(sel.value);
      modelInp.value = prof.model;
      keyInp.placeholder = keyPlaceholderFor(sel.value);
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
      const detected = detectProviderFromKey(key);
      if (detected && prof.provider !== detected) {
        prof.provider = detected;
        prof.model = defaultModelFor(detected);
        sel.value = detected;
        modelInp.value = prof.model;
        urlInp.classList.add("hidden");
      }
      if (idx === 0) quickApiKeyInput.value = key;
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

function syncQuickKeyFromPrimary() {
  quickApiKeyInput.value = (profiles[0] && profiles[0].apiKey) || "";
}

async function testAllApis() {
  lastApiState = { kind: "checking" };
  renderApiBadge();
  showBox(statusDetail, "");
  profileStatusMap.clear();

  const res = await sendMsg({ type: "SUBVIDEO_TEST_API" });
  for (const item of res.results || []) {
    profileStatusMap.set(item.id, { ok: item.ok, error: item.error || "" });
  }
  renderProfiles();

  if (res.ok) {
    lastApiState = { kind: "readyCount", ok: res.okCount, total: res.totalCount };
    renderApiBadge();
    showBox(statusDetail, "");
  } else {
    lastApiState = { kind: "notReady" };
    renderApiBadge();
    showBox(statusDetail, res.error || tr("apiConnectError"), true);
  }
}

function populateVoices(voices, selected) {
  loadedVoices = Array.isArray(voices) ? voices.slice() : [];
  vieneuVoiceSelect.innerHTML = "";
  const defOpt = document.createElement("option");
  defOpt.value = "";
  defOpt.textContent = tr("voiceDefault");
  vieneuVoiceSelect.appendChild(defOpt);

  for (const v of loadedVoices) {
    const opt = document.createElement("option");
    opt.value = v;
    opt.textContent = v;
    vieneuVoiceSelect.appendChild(opt);
  }
  if (selected) vieneuVoiceSelect.value = selected;
}

let previewAudioEl = null;

function applyLocalHealthData(data) {
  quickTokenBox.classList.add("hidden");
  showBox(localDetail, "");
  const vn = (data && data.vieneu) || {};
  if (vn.ready) lastLocalState = { kind: "readyVoice", voice: vn.voice || vn.mode };
  else if (vn.loading) lastLocalState = { kind: "loading" };
  else if (vn.installed) lastLocalState = { kind: "autoLoad" };
  else lastLocalState = { kind: "notInstalled" };
  renderLocalBadge();

  const installed = Boolean(vn.installed || vn.ready || vn.loading);
  dubReadyBox.classList.toggle("hidden", !installed);
  dubInstallBox.classList.toggle("hidden", installed);

  if (Array.isArray(vn.voices) && vn.voices.length > 0) {
    populateVoices(vn.voices, savedVoice);
  }
  if (vn.error) showBox(localDetail, vn.error, true);
}

async function refreshLocalHealth() {
  if (targetLangSelect.value !== "vi") {
    updateDubSectionForLang(targetLangSelect.value);
    return;
  }
  lastLocalState = { kind: "checking" };
  renderLocalBadge();
  showBox(localDetail, "");

  const res = await sendMsg({ type: "SUBVIDEO_LOCAL_HEALTH" });
  if (!res.ok) {
    lastLocalState = { kind: "disconnected" };
    renderLocalBadge();
    dubReadyBox.classList.add("hidden");
    dubInstallBox.classList.toggle("hidden", Boolean(res.needsManualToken));
    quickTokenBox.classList.toggle("hidden", !res.needsManualToken);
    if (res.needsManualToken) {
      showBox(localDetail, res.error || "", true);
    }
    return;
  }

  applyLocalHealthData(res.data);
}

// --- Sự kiện màn hình chính ---

openGuideBtn.addEventListener("click", () => {
  const url = chrome.runtime.getURL(`guide/guide.html?lang=${encodeURIComponent(currentUiLang)}`);
  chrome.tabs.create({ url });
});

keyLinksToggle.addEventListener("click", () => {
  keyLinksMenu.classList.toggle("hidden");
});

let checkingVoice = false;
async function watchSetup() {
  const {voiceSetupUntil} = await chrome.storage.local.get("voiceSetupUntil");
  if (!voiceSetupUntil || Date.now() >= voiceSetupUntil || checkingVoice) return;
  checkingVoice = true;
  const progress = document.getElementById("voiceProgress");
  progress.textContent = tr("voiceSetupWaiting");
  try {
    const res = await sendMsg({type:"SUBVIDEO_LOCAL_HEALTH"});
    if (res.ok && res.data?.vieneu?.installed) {
      await chrome.storage.local.remove("voiceSetupUntil");
      progress.textContent = "";
      applyLocalHealthData(res.data);
      return;
    }
  } finally { checkingVoice = false; }
  setTimeout(watchSetup, 5000);
}
voiceLink.addEventListener("click", () => {
  void chrome.storage.local.set({voiceSetupUntil:Date.now()+3600000}).then(watchSetup);
});

uiLangSelect.addEventListener("change", async () => {
  const nextLang = uiLangSelect.value;
  applyUiLanguage(nextLang);
  await sendMsg({ type: "SUBVIDEO_SAVE_SETTINGS", uiLang: nextLang });
});

targetLangSelect.addEventListener("change", async () => {
  const lang = targetLangSelect.value;
  if (!isPro && !freeTargetLangs.has(lang)) {
    targetLangSelect.value = lastValidTargetLang;
    updateDubSectionForLang(lastValidTargetLang);
    focusProCard(tr("stProRequired"));
    return;
  }
  lastValidTargetLang = lang;
  updateDubSectionForLang(lang);
  await sendMsg({ type: "SUBVIDEO_SAVE_SETTINGS", targetLang: lang });
  if (lang === "vi") void refreshLocalHealth();
});

bilingualToggle.addEventListener("change", async () => {
  if (!isPro && bilingualToggle.checked) {
    bilingualToggle.checked = false;
    focusProCard(tr("stProRequired"));
    return;
  }
  await sendMsg({ type: "SUBVIDEO_SAVE_SETTINGS", bilingual: bilingualToggle.checked });
});

quickSaveBtn.addEventListener("click", async () => {
  const key = quickApiKeyInput.value.trim();
  if (!profiles[0]) profiles.push(makeNewProfile("gemini"));
  profiles[0].apiKey = key;
  const detected = detectProviderFromKey(key);
  if (detected && profiles[0].provider !== detected) {
    profiles[0].provider = detected;
    profiles[0].model = defaultModelFor(detected);
  }

  quickSaveBtn.disabled = true;
  await sendMsg({ type: "SUBVIDEO_SAVE_SETTINGS", apiProfiles: profiles });
  quickSaveMsg.textContent = tr("savedMsg");
  quickSaveMsg.classList.remove("hidden");
  await testAllApis();
  setTimeout(() => quickSaveMsg.classList.add("hidden"), 2200);
  quickSaveBtn.disabled = false;
});

vieneuVoiceSelect.addEventListener("change", async () => {
  savedVoice = vieneuVoiceSelect.value;
  await sendMsg({ type: "SUBVIDEO_SAVE_SETTINGS", vieneuVoice: savedVoice });
});

previewVoiceBtn.addEventListener("click", async () => {
  if (!isPro) {
    showBox(localDetail, tr("stProRequired"), true);
    focusProCard(tr("stProRequired"));
    return;
  }

  previewVoiceBtn.disabled = true;
  previewVoiceBtn.textContent = tr("btnPreviewLoading");
  showBox(localDetail, "");

  try {
    if (previewAudioEl) {
      previewAudioEl.pause();
      previewAudioEl = null;
    }
    const res = await sendMsg({
      type: "SUBVIDEO_PREVIEW_VOICE",
      voice: vieneuVoiceSelect.value || "",
    });
    if (!res.ok || !res.wavBase64) {
      quickTokenBox.classList.toggle("hidden", !res.needsManualToken);
      showBox(localDetail, res.error || tr("previewError"), true);
      if (res.requiresPro) focusProCard(res.error || tr("stProRequired"));
      return;
    }

    if (res.health) {
      applyLocalHealthData(res.health);
    } else if (Array.isArray(res.voices) && res.voices.length > 0) {
      populateVoices(res.voices, savedVoice);
    }

    previewAudioEl = new Audio(`data:audio/wav;base64,${res.wavBase64}`);
    await previewAudioEl.play();
  } catch (err) {
    showBox(localDetail, (err && err.message) || tr("previewError"), true);
  } finally {
    previewVoiceBtn.disabled = false;
    previewVoiceBtn.textContent = tr("btnPreviewVoice");
  }
});

quickTokenBtn.addEventListener("click", async () => {
  const tok = quickServerTokenInput.value.trim();
  serverTokenInput.value = tok;
  await sendMsg({ type: "SUBVIDEO_SAVE_SETTINGS", serverToken: tok });
  await refreshLocalHealth();
});

checkLocalBtn.addEventListener("click", () => void refreshLocalHealth());

const autoListenToggle = document.getElementById("autoListen");
if (autoListenToggle) {
  autoListenToggle.addEventListener("change", async () => {
    await sendMsg({ type: "SUBVIDEO_SAVE_SETTINGS", autoListen: autoListenToggle.checked });
  });
}

activateSiteBtn.addEventListener("click", async () => {
  if (!isPro) {
    showBox(pageActionMsg, tr("stProRequired"), true);
    focusProCard(tr("stProRequired"));
    return;
  }
  showBox(pageActionMsg, tr("msgActivatingSite"));
  const res = await sendMsg({ type: "SUBVIDEO_INJECT_GENERIC", auto: Boolean(autoListenToggle && autoListenToggle.checked) });
  if (!res.ok) {
    showBox(pageActionMsg, res.error || tr("msgActivateFailed"), true);
    if (res.requiresPro) focusProCard(res.error || tr("stProRequired"));
  } else if (res.isYouTube) {
    showBox(pageActionMsg, res.auto ? tr("msgCheckingYouTube") : tr("msgYouTubeReady"));
  } else {
    showBox(pageActionMsg, tr("msgInjectedSite"));
  }
});

whisperBtn.addEventListener("click", async () => {
  if (!isPro && !whisperActive) {
    showBox(pageActionMsg, tr("stProRequired"), true);
    focusProCard(tr("stProRequired"));
    return;
  }

  whisperBtn.disabled = true;
  if (whisperActive) {
    await sendMsg({ type: "SUBVIDEO_STOP_WHISPER" });
    whisperActive = false;
    updateWhisperButton();
    showBox(pageActionMsg, tr("msgWhisperStopped"));
  } else {
    showBox(pageActionMsg, tr("msgWhisperStarting"));
    const res = await sendMsg({ type: "SUBVIDEO_START_WHISPER" });
    if (res.ok) {
      whisperActive = true;
      updateWhisperButton();
      showBox(pageActionMsg, tr("msgWhisperRunning"));
    } else {
      showBox(pageActionMsg, res.error || tr("msgWhisperFailed"), true);
      if (res.requiresPro) focusProCard(res.error || tr("stProRequired"));
    }
  }
  whisperBtn.disabled = false;
});

// --- Bản quyền SubVideo Pro ---

async function activateProKey() {
  const licenseKey = proKeyInput.value.trim();
  if (!licenseKey) {
    showBox(proMsg, tr("proNeedKeyMsg"), true);
    proKeyInput.focus();
    return;
  }

  proActivateBtn.disabled = true;
  proActivateBtn.textContent = tr("proActivating");
  showBox(proMsg, "");

  const res = await sendMsg({ type: "SUBVIDEO_ACTIVATE_PRO", licenseKey });
  if (res.ok && res.settings) {
    isPro = Boolean(res.settings.isPro);
    proLicense = res.settings.proLicense || null;
    proKeyInput.value = "";
    renderProState();
    showBox(proMsg, tr("proActivatedMsg"), false);
  } else {
    showBox(proMsg, res.error || tr("proNeedKeyMsg"), true);
  }

  proActivateBtn.disabled = false;
  proActivateBtn.textContent = tr("proBtnActivate");
}

if (proVietQrBtn) {
  proVietQrBtn.addEventListener("click", () => {
    chrome.tabs.create({ url: chrome.runtime.getURL("pay/vietqr.html") });
  });
}

proActivateBtn.addEventListener("click", () => void activateProKey());
proKeyInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    void activateProKey();
  }
});

proDeactivateBtn.addEventListener("click", async () => {
  proDeactivateBtn.disabled = true;
  const res = await sendMsg({ type: "SUBVIDEO_DEACTIVATE_PRO" });
  if (res.ok && res.settings) {
    isPro = false;
    proLicense = null;
    bilingualToggle.checked = Boolean(res.settings.bilingual);
    targetLangSelect.value = res.settings.targetLang || "vi";
    lastValidTargetLang = freeTargetLangs.has(targetLangSelect.value) ? targetLangSelect.value : "vi";
    prefetchModeSelect.value = res.settings.prefetchMode || "1m";
    updateDubSectionForLang(targetLangSelect.value);
    renderProState();
    showBox(proMsg, tr("savedMsg"), false);
  }
  proDeactivateBtn.disabled = false;
});

// --- Sự kiện Cài đặt nâng cao ---

addProfileBtn.addEventListener("click", () => {
  if (!isPro) {
    focusProCard(tr("stProRequired"));
    return;
  }
  const used = new Set(profiles.map((p) => p.provider));
  const nextProv = ["gemini", "groq", "claude", "openai", "deepseek", "openrouter"].find(
    (k) => !used.has(k)
  ) || "gemini";
  profiles.push(makeNewProfile(nextProv));
  renderProfiles();
  profilesListEl.scrollTop = profilesListEl.scrollHeight;
});

prefetchModeSelect.addEventListener("change", () => {
  if (!isPro && prefetchModeSelect.value !== "1m") {
    prefetchModeSelect.value = "1m";
    focusProCard(tr("stProRequired"));
  }
});

async function requestCustomHostPermissions(profileList) {
  if (!chrome.permissions || typeof chrome.permissions.request !== "function") return;
  const origins = new Set();
  for (const p of profileList || []) {
    if (p.provider !== "custom" || !p.customBaseUrl) continue;
    try {
      const u = new URL(p.customBaseUrl);
      if (u.protocol === "https:" || u.hostname === "localhost" || u.hostname === "127.0.0.1") {
        origins.add(`${u.origin}/*`);
      }
    } catch (_e) {}
  }
  if (origins.size === 0) return;
  try {
    await chrome.permissions.request({ origins: Array.from(origins) });
  } catch (_e) {}
}

advancedForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  saveAdvBtn.disabled = true;
  advSaveMsg.textContent = "";

  const profilesToSave = isPro ? profiles : profiles.slice(0, 1);
  await requestCustomHostPermissions(profilesToSave);

  const glossary = glossaryInput.value
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);

  const saved = await sendMsg({
    type: "SUBVIDEO_SAVE_SETTINGS",
    apiProfiles: profilesToSave,
    translationStyle: translationStyleSelect.value,
    prefetchMode: isPro ? prefetchModeSelect.value : "1m",
    glossary,
    serverPort: parseInt(serverPortInput.value, 10) || 18765,
    serverToken: serverTokenInput.value.trim(),
  });

  if (saved.ok) {
    if (saved.settings && Array.isArray(saved.settings.apiProfiles)) {
      profiles = saved.settings.apiProfiles.map((p) => ({ ...p }));
      syncQuickKeyFromPrimary();
    }
    if (saved.settings) {
      prefetchModeSelect.value = saved.settings.prefetchMode || "1m";
    }
    quickServerTokenInput.value = serverTokenInput.value.trim();
    advSaveMsg.textContent = tr("savedMsg");
    await testAllApis();
    await refreshLocalHealth();
    setTimeout(() => {
      advSaveMsg.textContent = "";
    }, 2500);
  }
  saveAdvBtn.disabled = false;
});

translationStyleSelect.addEventListener("change", async () => {
  await sendMsg({ type: "SUBVIDEO_SAVE_SETTINGS", translationStyle: translationStyleSelect.value });
});

copyExtIdBtn.addEventListener("click", async () => {
  if (!extIdInput.value) return;
  try {
    await navigator.clipboard.writeText(extIdInput.value);
    copyExtIdBtn.textContent = tr("btnCopied");
    setTimeout(() => {
      copyExtIdBtn.textContent = tr("btnCopy");
    }, 1500);
  } catch (_e) {}
});

clearCacheBtn.addEventListener("click", async () => {
  const res = await sendMsg({ type: "SUBVIDEO_CLEAR_CACHE" });
  if (res.ok) {
    cachedVideoCount = 0;
    cacheInfo.textContent = tr("cacheInfo", { count: 0 });
  }
});

// --- Khởi tạo ---

async function loadInitial() {
  const res = await sendMsg({ type: "SUBVIDEO_GET_SETTINGS" });
  if (!res.ok || !res.settings) return;

  const s = res.settings;
  providersMap = res.providers || {};
  whisperActive = Boolean(res.whisperActive);
  savedVoice = s.vieneuVoice || "";
  cachedVideoCount = res.cachedVideos || 0;

  isPro = Boolean(s.isPro);
  proLicense = s.proLicense || null;
  if (Array.isArray(res.freeTargetLangs) && res.freeTargetLangs.length > 0) {
    freeTargetLangs = new Set(res.freeTargetLangs);
  }
  if (res.checkoutUrl && proCheckoutLink) {
    proCheckoutLink.href = res.checkoutUrl;
  }

  targetLangSelect.value = s.targetLang || "vi";
  lastValidTargetLang = freeTargetLangs.has(targetLangSelect.value) ? targetLangSelect.value : "vi";
  bilingualToggle.checked = Boolean(s.bilingual);
  if (autoListenToggle) autoListenToggle.checked = Boolean(s.autoListen);

  profiles = Array.isArray(s.apiProfiles) && s.apiProfiles.length > 0
    ? s.apiProfiles.map((p) => ({ ...p }))
    : [makeNewProfile("gemini")];
  syncQuickKeyFromPrimary();

  translationStyleSelect.value = s.translationStyle || "auto";
  prefetchModeSelect.value = s.prefetchMode || "1m";
  glossaryInput.value = (s.glossary || []).join("\n");

  extIdInput.value = res.extensionId || chrome.runtime.id;
  serverPortInput.value = s.serverPort || 18765;
  serverTokenInput.value = s.serverToken || "";
  quickServerTokenInput.value = s.serverToken || "";
  loadedVoices = savedVoice ? [savedVoice] : [];

  const activeCount = profiles.filter((p) => p.apiKey || (p.provider === "custom" && p.customBaseUrl && p.model)).length;
  lastApiState = activeCount > 0 ? { kind: "readySimple", count: activeCount } : { kind: "noKey" };

  applyUiLanguage(s.uiLang || "vi");
  updateDubSectionForLang(s.targetLang || "vi");

  if ((s.targetLang || "vi") === "vi") {
    void refreshLocalHealth();
  }
}

async function showAudioStats() {
  const {stats, active} = await sendMsg({type:"SV_STATS"});
  const box = document.getElementById("audioStats");
  if (typeof active === "boolean" && active !== whisperActive) {
    whisperActive = active;
    updateWhisperButton();
  }
  if (!stats) { box.textContent = ""; return; }
  const level = stats.db == null ? tr("statsNoSample") :
    stats.db < -68 ? tr("statsTabSilent") : tr("statsAudioDb", { db: stats.db });
  const messages = [];
  for (const [key,label] of [["asr","Whisper"],["chat","Groq Chat"]]) {
    const seconds = Math.ceil(((stats.limits?.[key] || 0)-Date.now())/1000);
    if (seconds>0) messages.push(tr("statsWaiting", { label, sec: seconds }));
    const left = stats.quota?.[key];
    if (left != null) messages.push(tr("statsQuotaLeft", { label, left }));
  }
  box.textContent = [
    ...messages,
    active && Number.isFinite(stats.lag) ? tr("statsLag", { lag: stats.lag }) : "",
    stats.skipped ? tr("statsSkipped", { count: stats.skipped }) : "",
    active ? level : tr("statsNotCapturing"),
    tr("statsSummary", { chunks: stats.chunks, translated: stats.translated, shown: stats.shown || 0 }),
    active ? stats.status : "", stats.error ? tr("statsLastError", { err: stats.error }) : ""
  ].filter(Boolean).join(" | ");
}
void loadInitial().then(() => { void showAudioStats(); void watchSetup(); });
setInterval(showAudioStats, 1200);
