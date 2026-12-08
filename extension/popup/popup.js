const extIdInput = document.getElementById("extId");
const copyExtIdBtn = document.getElementById("copyExtId");
const portInput = document.getElementById("serverPort");
const tokenInput = document.getElementById("authToken");
const glossaryInput = document.getElementById("glossary");
const form = document.getElementById("settingsForm");
const saveMsg = document.getElementById("saveMsg");
const checkBtn = document.getElementById("checkBtn");

const stServer = document.getElementById("stServer");
const stTranslate = document.getElementById("stTranslate");
const stVieneu = document.getElementById("stVieneu");
const statusDetail = document.getElementById("statusDetail");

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

function showDetail(text) {
  if (!text) {
    statusDetail.textContent = "";
    statusDetail.classList.add("hidden");
  } else {
    statusDetail.textContent = text;
    statusDetail.classList.remove("hidden");
  }
}

async function refreshHealth() {
  setBadge(stServer, "Đang kiểm tra...", "");
  setBadge(stTranslate, "...", "");
  setBadge(stVieneu, "...", "");
  showDetail("");

  const res = await sendMsg({ type: "SUBVIDEO_HEALTH" });
  if (!res.ok) {
    setBadge(stServer, "Chưa kết nối", "err");
    setBadge(stTranslate, "Không rõ", "warn");
    setBadge(stVieneu, "Không rõ", "warn");
    showDetail(res.error || "Không kết nối được máy chủ cục bộ.");
    return;
  }

  const d = res.data || {};
  setBadge(stServer, `Đang chạy (:${d.port || portInput.value})`, "ok");

  const tr = d.translation_api || {};
  if (tr.ready) {
    setBadge(stTranslate, tr.model || "Sẵn sàng", "ok");
  } else {
    setBadge(stTranslate, "Chưa cấu hình", "err");
    showDetail(tr.error || "Thiếu TRANSLATE_API_KEY trong server/.env.");
  }

  const vn = d.vieneu || {};
  if (vn.installed) {
    setBadge(stVieneu, "Đã cài (Mốc 2)", "ok");
  } else {
    setBadge(stVieneu, "Chưa cài", "warn");
  }
}

async function loadInitial() {
  const res = await sendMsg({ type: "SUBVIDEO_GET_SETTINGS" });
  if (res.ok && res.settings) {
    extIdInput.value = res.extensionId || chrome.runtime.id;
    portInput.value = res.settings.serverPort || 18765;
    tokenInput.value = res.settings.authToken || "";
    glossaryInput.value = (res.settings.glossary || []).join("\n");
  }
  await refreshHealth();
}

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

checkBtn.addEventListener("click", () => {
  void refreshHealth();
});

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const glossary = glossaryInput.value
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);

  const res = await sendMsg({
    type: "SUBVIDEO_SAVE_SETTINGS",
    serverPort: parseInt(portInput.value, 10) || 18765,
    authToken: tokenInput.value.trim(),
    glossary,
  });

  if (res.ok) {
    saveMsg.textContent = "Đã lưu!";
    setTimeout(() => {
      saveMsg.textContent = "";
    }, 2000);
    await refreshHealth();
  } else {
    saveMsg.textContent = "Lỗi khi lưu";
  }
});

void loadInitial();
