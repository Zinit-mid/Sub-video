// Giao diện tối giản trên trình phát YouTube: nút bật/tắt, dòng phụ đề Việt, và thông báo trạng thái/lỗi.

window.SubVideoOverlay = (() => {
  const ROOT_ID = "sv-overlay-root";
  const BTN_ID = "sv-player-toggle-btn";
  const HIDE_NATIVE_CLASS = "sv-hide-native-cc";

  let onToggleCallback = null;
  let rootEl = null;
  let textEl = null;
  let statusEl = null;
  let toggleBtn = null;
  let statusTimer = null;

  function ensureMounted(onToggle) {
    if (typeof onToggle === "function") {
      onToggleCallback = onToggle;
    }

    const player = document.querySelector(".html5-video-player");
    if (!player) return false;

    if (!rootEl || !player.contains(rootEl)) {
      const existing = player.querySelector(`#${ROOT_ID}`);
      if (existing) existing.remove();

      rootEl = document.createElement("div");
      rootEl.id = ROOT_ID;
      rootEl.className = "sv-overlay";

      statusEl = document.createElement("div");
      statusEl.className = "sv-status sv-hidden";

      textEl = document.createElement("div");
      textEl.className = "sv-subtitle-line sv-hidden";

      rootEl.appendChild(statusEl);
      rootEl.appendChild(textEl);
      player.appendChild(rootEl);
    }

    const controls = player.querySelector(".ytp-right-controls");
    if (controls && (!toggleBtn || !controls.contains(toggleBtn))) {
      const existingBtn = controls.querySelector(`#${BTN_ID}`);
      if (existingBtn) existingBtn.remove();

      toggleBtn = document.createElement("button");
      toggleBtn.id = BTN_ID;
      toggleBtn.type = "button";
      toggleBtn.className = "ytp-button sv-toggle-btn";
      toggleBtn.title = "Bật/tắt phụ đề tiếng Việt (SubVideo)";
      toggleBtn.setAttribute("aria-label", "Bật/tắt phụ đề tiếng Việt");
      toggleBtn.innerHTML = '<span class="sv-btn-pill">VI</span>';
      toggleBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (onToggleCallback) onToggleCallback();
      });

      controls.insertBefore(toggleBtn, controls.firstChild);
    }

    return true;
  }

  function setEnabledState(enabled, state = "idle") {
    const player = document.querySelector(".html5-video-player");
    if (player) {
      player.classList.toggle(HIDE_NATIVE_CLASS, Boolean(enabled));
    }
    if (toggleBtn) {
      toggleBtn.classList.toggle("sv-active", Boolean(enabled));
      toggleBtn.classList.toggle("sv-loading", Boolean(enabled && state === "loading"));
      toggleBtn.classList.toggle("sv-error", Boolean(enabled && state === "error"));
      toggleBtn.setAttribute("aria-pressed", enabled ? "true" : "false");
    }
    if (!enabled) {
      setSubtitle("");
      clearStatus();
    }
  }

  function setSubtitle(text) {
    if (!textEl) return;
    const clean = String(text || "").trim();
    if (!clean) {
      textEl.textContent = "";
      textEl.classList.add("sv-hidden");
      return;
    }
    textEl.textContent = clean;
    textEl.classList.remove("sv-hidden");
  }

  function setStatus(message, { isError = false, autoHideMs = 0 } = {}) {
    if (!statusEl) return;
    if (statusTimer) {
      clearTimeout(statusTimer);
      statusTimer = null;
    }
    const clean = String(message || "").trim();
    if (!clean) {
      statusEl.textContent = "";
      statusEl.className = "sv-status sv-hidden";
      return;
    }
    statusEl.textContent = clean;
    statusEl.className = isError ? "sv-status sv-status-error" : "sv-status sv-status-info";
    if (autoHideMs > 0) {
      statusTimer = setTimeout(() => {
        if (statusEl) {
          statusEl.textContent = "";
          statusEl.className = "sv-status sv-hidden";
        }
      }, autoHideMs);
    }
  }

  function clearStatus() {
    setStatus("");
  }

  return {
    ensureMounted,
    setEnabledState,
    setSubtitle,
    setStatus,
    clearStatus,
  };
})();
