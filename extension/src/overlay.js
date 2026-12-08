// Giao diện tối giản trên trình phát (YouTube & video HTML5 trang khác):
// nút bật/tắt phụ đề (VI), nút bật/tắt lồng tiếng (🔊), bảng chỉnh nhanh (⚙), phụ đề và thông báo.

window.SubVideoOverlay = (() => {
  const ROOT_ID = "sv-overlay-root";
  const BTN_SUB_ID = "sv-player-toggle-btn";
  const BTN_DUB_ID = "sv-player-dub-btn";
  const BTN_TUNE_ID = "sv-player-tune-btn";
  const FLOAT_BAR_ID = "sv-floating-controls";
  const HIDE_NATIVE_CLASS = "sv-hide-native-cc";

  let callbacks = {
    onToggleSub: null,
    onToggleDub: null,
    onTuningChange: null,
  };

  let containerEl = null;
  let rootEl = null;
  let textEl = null;
  let statusEl = null;
  let tunePanelEl = null;
  let subBtn = null;
  let dubBtn = null;
  let tuneBtn = null;
  let statusTimer = null;
  let isYouTubeMode = true;

  let currentTuning = {
    dubVolume: 1.0,
    duckRatio: 0.2,
    baseSpeed: 1.0,
    offsetMs: 0,
  };

  function buildTunePanel() {
    const panel = document.createElement("div");
    panel.className = "sv-tune-panel sv-hidden";
    panel.addEventListener("click", (e) => e.stopPropagation());
    panel.innerHTML = `
      <div class="sv-tune-title">Chỉnh lồng tiếng</div>
      <label class="sv-tune-row">
        <span>Âm lượng giọng đọc</span>
        <strong data-val="dubVolume">100%</strong>
        <input type="range" data-key="dubVolume" min="0" max="100" step="5" value="100" />
      </label>
      <label class="sv-tune-row">
        <span>Tiếng gốc khi đọc</span>
        <strong data-val="duckRatio">20%</strong>
        <input type="range" data-key="duckRatio" min="0" max="100" step="5" value="20" />
      </label>
      <label class="sv-tune-row">
        <span>Tốc độ giọng cơ sở</span>
        <strong data-val="baseSpeed">1.00x</strong>
        <input type="range" data-key="baseSpeed" min="80" max="130" step="5" value="100" />
      </label>
      <label class="sv-tune-row">
        <span>Độ lệch thời gian</span>
        <strong data-val="offsetMs">0 ms</strong>
        <input type="range" data-key="offsetMs" min="-1000" max="1000" step="100" value="0" />
      </label>
    `;

    panel.querySelectorAll("input[type='range']").forEach((input) => {
      input.addEventListener("input", () => {
        const key = input.dataset.key;
        const raw = Number(input.value);
        if (key === "dubVolume") currentTuning.dubVolume = raw / 100;
        else if (key === "duckRatio") currentTuning.duckRatio = raw / 100;
        else if (key === "baseSpeed") currentTuning.baseSpeed = raw / 100;
        else if (key === "offsetMs") currentTuning.offsetMs = raw;
        syncTuneInputs();
        if (callbacks.onTuningChange) callbacks.onTuningChange({ ...currentTuning });
      });
    });

    return panel;
  }

  function syncTuneInputs() {
    if (!tunePanelEl) return;
    const setPair = (key, inputVal, labelText) => {
      const inp = tunePanelEl.querySelector(`input[data-key="${key}"]`);
      const lbl = tunePanelEl.querySelector(`strong[data-val="${key}"]`);
      if (inp) inp.value = String(inputVal);
      if (lbl) lbl.textContent = labelText;
    };
    setPair("dubVolume", Math.round(currentTuning.dubVolume * 100), `${Math.round(currentTuning.dubVolume * 100)}%`);
    setPair("duckRatio", Math.round(currentTuning.duckRatio * 100), `${Math.round(currentTuning.duckRatio * 100)}%`);
    setPair("baseSpeed", Math.round(currentTuning.baseSpeed * 100), `${currentTuning.baseSpeed.toFixed(2)}x`);
    const off = Math.round(currentTuning.offsetMs);
    setPair("offsetMs", off, `${off > 0 ? "+" : ""}${off} ms`);
  }

  function toggleTunePanel() {
    if (!tunePanelEl) return;
    tunePanelEl.classList.toggle("sv-hidden");
    syncTuneInputs();
  }

  function createButton(id, labelHtml, title, onClick, isYoutube) {
    const btn = document.createElement("button");
    btn.id = id;
    btn.type = "button";
    btn.className = isYoutube ? "ytp-button sv-toggle-btn" : "sv-float-btn";
    btn.title = title;
    btn.setAttribute("aria-label", title);
    btn.innerHTML = labelHtml;
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (onClick) onClick();
    });
    return btn;
  }

  function ensureMounted(opts = {}) {
    if (typeof opts === "function") {
      callbacks.onToggleSub = opts;
    } else if (opts && typeof opts === "object") {
      if (typeof opts.onToggleSub === "function") callbacks.onToggleSub = opts.onToggleSub;
      if (typeof opts.onToggleDub === "function") callbacks.onToggleDub = opts.onToggleDub;
      if (typeof opts.onTuningChange === "function") callbacks.onTuningChange = opts.onTuningChange;
    }

    const ytPlayer = document.querySelector(".html5-video-player");
    const targetContainer = (opts && opts.container) || ytPlayer;
    if (!targetContainer) return false;

    isYouTubeMode = Boolean(ytPlayer && targetContainer === ytPlayer);
    containerEl = targetContainer;

    if (!isYouTubeMode) {
      const style = window.getComputedStyle(containerEl);
      if (style.position === "static") {
        containerEl.style.position = "relative";
      }
    }

    if (!rootEl || !containerEl.contains(rootEl)) {
      const existing = containerEl.querySelector(`#${ROOT_ID}`);
      if (existing) existing.remove();

      rootEl = document.createElement("div");
      rootEl.id = ROOT_ID;
      rootEl.className = isYouTubeMode ? "sv-overlay" : "sv-overlay sv-overlay-generic";

      tunePanelEl = buildTunePanel();
      statusEl = document.createElement("div");
      statusEl.className = "sv-status sv-hidden";

      textEl = document.createElement("div");
      textEl.className = "sv-subtitle-line sv-hidden";

      rootEl.appendChild(tunePanelEl);
      rootEl.appendChild(statusEl);
      rootEl.appendChild(textEl);
      containerEl.appendChild(rootEl);
      syncTuneInputs();
    }

    if (isYouTubeMode) {
      const controls = containerEl.querySelector(".ytp-right-controls");
      if (controls && (!subBtn || !controls.contains(subBtn))) {
        [BTN_SUB_ID, BTN_DUB_ID, BTN_TUNE_ID].forEach((id) => {
          const old = controls.querySelector(`#${id}`);
          if (old) old.remove();
        });

        subBtn = createButton(
          BTN_SUB_ID,
          '<span class="sv-btn-pill">VI</span>',
          "Bật/tắt phụ đề tiếng Việt (SubVideo)",
          () => callbacks.onToggleSub && callbacks.onToggleSub(),
          true
        );
        dubBtn = createButton(
          BTN_DUB_ID,
          '<span class="sv-btn-pill sv-btn-dub">ĐỌC</span>',
          "Bật/tắt lồng tiếng VieNeu-TTS cục bộ",
          () => callbacks.onToggleDub && callbacks.onToggleDub(),
          true
        );
        tuneBtn = createButton(
          BTN_TUNE_ID,
          '<span class="sv-btn-pill sv-btn-gear">⚙</span>',
          "Chỉnh âm lượng, tốc độ và độ lệch lồng tiếng",
          toggleTunePanel,
          true
        );

        const anchor = controls.firstChild;
        controls.insertBefore(subBtn, anchor);
        controls.insertBefore(dubBtn, anchor);
        controls.insertBefore(tuneBtn, anchor);
      }
    } else {
      let bar = containerEl.querySelector(`#${FLOAT_BAR_ID}`);
      if (!bar) {
        bar = document.createElement("div");
        bar.id = FLOAT_BAR_ID;
        bar.className = "sv-float-bar";

        subBtn = createButton(
          BTN_SUB_ID,
          '<span class="sv-btn-pill">VI</span>',
          "Bật/tắt phụ đề tiếng Việt",
          () => callbacks.onToggleSub && callbacks.onToggleSub(),
          false
        );
        dubBtn = createButton(
          BTN_DUB_ID,
          '<span class="sv-btn-pill sv-btn-dub">ĐỌC</span>',
          "Bật/tắt lồng tiếng VieNeu-TTS cục bộ",
          () => callbacks.onToggleDub && callbacks.onToggleDub(),
          false
        );
        tuneBtn = createButton(
          BTN_TUNE_ID,
          '<span class="sv-btn-pill sv-btn-gear">⚙</span>',
          "Chỉnh âm lượng, tốc độ và độ lệch lồng tiếng",
          toggleTunePanel,
          false
        );

        bar.appendChild(subBtn);
        bar.appendChild(dubBtn);
        bar.appendChild(tuneBtn);
        containerEl.appendChild(bar);
      }
    }

    return true;
  }

  function setTuning(tuning) {
    currentTuning = { ...currentTuning, ...tuning };
    syncTuneInputs();
  }

  function setEnabledState(enabled, state = "idle") {
    if (isYouTubeMode && containerEl) {
      containerEl.classList.toggle(HIDE_NATIVE_CLASS, Boolean(enabled));
    }
    if (subBtn) {
      subBtn.classList.toggle("sv-active", Boolean(enabled));
      subBtn.classList.toggle("sv-loading", Boolean(enabled && state === "loading"));
      subBtn.classList.toggle("sv-error", Boolean(enabled && state === "error"));
      subBtn.setAttribute("aria-pressed", enabled ? "true" : "false");
    }
    if (!enabled) {
      setSubtitle("");
      clearStatus();
    }
  }

  function setDubState(dubEnabled, state = "idle") {
    if (dubBtn) {
      dubBtn.classList.toggle("sv-active", Boolean(dubEnabled));
      dubBtn.classList.toggle("sv-loading", Boolean(dubEnabled && state === "loading"));
      dubBtn.classList.toggle("sv-error", Boolean(dubEnabled && state === "error"));
      dubBtn.setAttribute("aria-pressed", dubEnabled ? "true" : "false");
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
    setTuning,
    setEnabledState,
    setDubState,
    setSubtitle,
    setStatus,
    clearStatus,
  };
})();
