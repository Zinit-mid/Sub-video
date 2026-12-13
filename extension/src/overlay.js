// Giao diện trực quan trên trình phát (YouTube & video HTML5 trang khác):
// nút bật/tắt phụ đề (theo mã ngôn ngữ đích), nút bật/tắt lồng tiếng (ĐỌC),
// bảng chỉnh nhanh (⚙: song ngữ, âm lượng, giảm tiếng gốc, tốc độ, độ lệch) và hộp phụ đề song ngữ.

window.SubVideoOverlay ??= (() => {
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
    onBilingualChange: null,
  };

  let containerEl = null;
  let rootEl = null;
  let subBoxEl = null;
  let origEl = null;
  let textEl = null;
  let statusEl = null;
  let tunePanelEl = null;
  let subBtn = null;
  let dubBtn = null;
  let tuneBtn = null;
  let statusTimer = null;
  let isYouTubeMode = true;
  let currentLangCode = "vi";
  let currentUiLang = "vi";

  function tr(key) {
    if (window.SubVideoI18n && typeof window.SubVideoI18n.t === "function") {
      return window.SubVideoI18n.t(currentUiLang, key);
    }
    return key;
  }

  let currentTuning = {
    dubVolume: 1.0,
    duckRatio: 0.2,
    baseSpeed: 1.0,
    offsetMs: 0,
    bilingual: false,
  };

  function buildTunePanel() {
    const panel = document.createElement("div");
    panel.className = "sv-tune-panel sv-hidden";
    panel.addEventListener("click", (e) => e.stopPropagation());
    panel.innerHTML = `
      <div class="sv-tune-title" data-sv-i18n="ovTuneTitle">${tr("ovTuneTitle")}</div>
      <label class="sv-tune-check">
        <input type="checkbox" data-key="bilingual" />
        <span data-sv-i18n="ovBilingual">${tr("ovBilingual")}</span>
      </label>
      <label class="sv-tune-row">
        <span data-sv-i18n="ovDubVolume">${tr("ovDubVolume")}</span>
        <strong data-val="dubVolume">100%</strong>
        <input type="range" data-key="dubVolume" min="0" max="100" step="5" value="100" />
      </label>
      <label class="sv-tune-row">
        <span data-sv-i18n="ovDuckRatio">${tr("ovDuckRatio")}</span>
        <strong data-val="duckRatio">20%</strong>
        <input type="range" data-key="duckRatio" min="0" max="100" step="5" value="20" />
      </label>
      <label class="sv-tune-row">
        <span data-sv-i18n="ovBaseSpeed">${tr("ovBaseSpeed")}</span>
        <strong data-val="baseSpeed">1.00x</strong>
        <input type="range" data-key="baseSpeed" min="80" max="130" step="5" value="100" />
      </label>
      <label class="sv-tune-row">
        <span data-sv-i18n="ovOffsetMs">${tr("ovOffsetMs")}</span>
        <strong data-val="offsetMs">0 ms</strong>
        <input type="range" data-key="offsetMs" min="-1000" max="1000" step="100" value="0" />
      </label>
    `;

    const biCheck = panel.querySelector('input[data-key="bilingual"]');
    if (biCheck) {
      biCheck.addEventListener("change", () => {
        currentTuning.bilingual = Boolean(biCheck.checked);
        if (callbacks.onBilingualChange) callbacks.onBilingualChange(currentTuning.bilingual);
      });
    }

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

  function applyOverlayLanguage() {
    if (tunePanelEl) {
      tunePanelEl.querySelectorAll("[data-sv-i18n]").forEach((el) => {
        el.textContent = tr(el.dataset.svI18n);
      });
    }
    if (subBtn) {
      const subTitle = tr("ovSubTitle");
      subBtn.title = subTitle;
      subBtn.setAttribute("aria-label", subTitle);
    }
    if (dubBtn) {
      const dubTitle = tr("ovDubTitle");
      dubBtn.title = dubTitle;
      dubBtn.setAttribute("aria-label", dubTitle);
      const pill = dubBtn.querySelector(".sv-btn-dub");
      if (pill) pill.textContent = tr("ovDubBtn");
    }
    if (tuneBtn) {
      const tuneTitle = tr("ovTuneBtnTitle");
      tuneBtn.title = tuneTitle;
      tuneBtn.setAttribute("aria-label", tuneTitle);
    }
  }

  function syncTuneInputs() {
    if (!tunePanelEl) return;
    const biCheck = tunePanelEl.querySelector('input[data-key="bilingual"]');
    if (biCheck) biCheck.checked = Boolean(currentTuning.bilingual);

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

  function updateSubButtonLabel() {
    if (!subBtn) return;
    const pill = subBtn.querySelector(".sv-btn-pill");
    if (pill) pill.textContent = String(currentLangCode || "vi").toUpperCase();
  }

  function ensureMounted(opts = {}) {
    if (opts.video && player !== opts.video) {
      hideLayer();
      player = opts.video;
    }
    if (typeof opts === "function") {
      callbacks.onToggleSub = opts;
    } else if (opts && typeof opts === "object") {
      if (typeof opts.onToggleSub === "function") callbacks.onToggleSub = opts.onToggleSub;
      if (typeof opts.onToggleDub === "function") callbacks.onToggleDub = opts.onToggleDub;
      if (typeof opts.onTuningChange === "function") callbacks.onTuningChange = opts.onTuningChange;
      if (typeof opts.onBilingualChange === "function") callbacks.onBilingualChange = opts.onBilingualChange;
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

      subBoxEl = document.createElement("div");
      subBoxEl.className = "sv-subtitle-box sv-hidden";

      origEl = document.createElement("div");
      origEl.className = "sv-subtitle-orig sv-hidden";

      textEl = document.createElement("div");
      textEl.className = "sv-subtitle-line";

      subBoxEl.appendChild(origEl);
      subBoxEl.appendChild(textEl);

      rootEl.appendChild(tunePanelEl);
      rootEl.appendChild(statusEl);
      rootEl.appendChild(subBoxEl);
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
          `<span class="sv-btn-pill">${String(currentLangCode || "vi").toUpperCase()}</span>`,
          tr("ovSubTitle"),
          () => callbacks.onToggleSub && callbacks.onToggleSub(),
          true
        );
        dubBtn = createButton(
          BTN_DUB_ID,
          `<span class="sv-btn-pill sv-btn-dub">${tr("ovDubBtn")}</span>`,
          tr("ovDubTitle"),
          () => callbacks.onToggleDub && callbacks.onToggleDub(),
          true
        );
        tuneBtn = createButton(
          BTN_TUNE_ID,
          '<span class="sv-btn-pill sv-btn-gear">⚙</span>',
          tr("ovTuneBtnTitle"),
          toggleTunePanel,
          true
        );

        const anchor = controls.firstChild;
        controls.insertBefore(subBtn, anchor);
        controls.insertBefore(dubBtn, anchor);
        controls.insertBefore(tuneBtn, anchor);
        dubBtn.classList.toggle("sv-hidden", currentLangCode !== "vi");
      }
    } else {
      let bar = containerEl.querySelector(`#${FLOAT_BAR_ID}`);
      if (!bar) {
        bar = document.createElement("div");
        bar.id = FLOAT_BAR_ID;
        bar.className = "sv-float-bar";

        subBtn = createButton(
          BTN_SUB_ID,
          `<span class="sv-btn-pill">${String(currentLangCode || "vi").toUpperCase()}</span>`,
          tr("ovSubTitle"),
          () => callbacks.onToggleSub && callbacks.onToggleSub(),
          false
        );
        dubBtn = createButton(
          BTN_DUB_ID,
          `<span class="sv-btn-pill sv-btn-dub">${tr("ovDubBtn")}</span>`,
          tr("ovDubTitle"),
          () => callbacks.onToggleDub && callbacks.onToggleDub(),
          false
        );
        tuneBtn = createButton(
          BTN_TUNE_ID,
          '<span class="sv-btn-pill sv-btn-gear">⚙</span>',
          tr("ovTuneBtnTitle"),
          toggleTunePanel,
          false
        );

        bar.appendChild(subBtn);
        bar.appendChild(dubBtn);
        bar.appendChild(tuneBtn);
        containerEl.appendChild(bar);
        dubBtn.classList.toggle("sv-hidden", currentLangCode !== "vi");
      }
    }

    return true;
  }

  function setUiLang(langCode) {
    currentUiLang = window.SubVideoI18n
      ? window.SubVideoI18n.normalizeLang(langCode)
      : String(langCode || "vi").toLowerCase();
    applyOverlayLanguage();
  }

  function setTargetLang(langCode) {
    currentLangCode = String(langCode || "vi").toLowerCase();
    updateSubButtonLabel();
    if (dubBtn) {
      dubBtn.classList.toggle("sv-hidden", currentLangCode !== "vi");
    }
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
      setSubtitle("", "");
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

  // HTML5 players often clip or replace their child nodes. Keep the caption
  // independent of the player's controls and position it against the video.
  let player, layer, line, second, cue, track, watching = false;
  const tracks = new WeakMap();
  function clearCue() {
    if (cue && track) {
      try { track.removeCue(cue); } catch {}
    }
    if (track) track.mode = "disabled";
    cue = track = null;
  }
  function hideLayer() {
    clearCue();
    layer?.remove();
    if (line) line.textContent = second.textContent = "";
  }
  function positionCaption() {
    if (!line?.textContent) return false;
    if (!player?.isConnected) { hideLayer(); return false; }
    const full = player.getRootNode().fullscreenElement || document.fullscreenElement;
    if (full === player) {
      layer.remove();
      const value = [second.textContent, line.textContent].filter(Boolean).join("\n");
      if (cue?.text === value && cue.startTime <= player.currentTime && cue.endTime > player.currentTime) return true;
      clearCue();
      if (!tracks.has(player)) tracks.set(player, player.addTextTrack("captions", "SubVideo"));
      track = tracks.get(player);
      track.mode = "showing";
      cue = new VTTCue(Math.max(0, player.currentTime - 0.1), player.currentTime + 60, value);
      track.addCue(cue);
      return true;
    }
    if (track) clearCue();
    const parent = full || document.documentElement;
    if (layer.parentNode !== parent) parent.appendChild(layer);
    const r = player.getBoundingClientRect();
    const left = Math.max(0, r.left), right = Math.min(innerWidth, r.right);
    const top = Math.max(0, r.top), bottom = Math.min(innerHeight, r.bottom);
    if (bottom <= top || right <= left) { layer.style.setProperty("display","none","important"); return false; }
    const width = right - left;
    const size = Math.max(14, Math.min(32, width / 34, (bottom-top)/10));
    for (const [k,v] of Object.entries({
      display:"block", left:((left+right)/2)+"px", width:(width*0.92)+"px",
      top:(bottom-Math.min(74,(bottom-top)*0.14))+"px", "font-size":size+"px"
    })) layer.style.setProperty(k,v,"important");
    return line.getBoundingClientRect().height > 0;
  }
  function showCaption(main, orig) {
    if (!main && !orig) { hideLayer(); return false; }
    if (!layer) {
      layer = document.createElement("div");
      layer.id = "sv-video-caption";
      layer.style.cssText = "all:initial!important;position:fixed!important;transform:translate(-50%,-100%)!important;z-index:2147483647!important;pointer-events:none!important;text-align:center!important;font:600 22px/1.35 Arial,sans-serif!important;color:white!important;overflow-wrap:anywhere!important;";
      const shadow = layer.attachShadow({mode:"open"});
      second = document.createElement("div");
      line = document.createElement("div");
      for (const el of [second,line]) {
        el.style.cssText = "background:rgba(0,0,0,.78);padding:2px 8px;margin:auto;width:fit-content;max-width:100%;box-sizing:border-box;border-radius:4px;";
        shadow.appendChild(el);
      }
      second.style.fontSize = "0.76em";
    }
    line.textContent = main || orig;
    second.textContent = orig && orig !== line.textContent ? orig : "";
    second.hidden = !second.textContent;
    if (!watching) {
      watching = true;
      const update = () => {
        if (!line.textContent) { watching = false; return; }
        positionCaption();
        setTimeout(update, 200);
      };
      setTimeout(update, 200);
    }
    return positionCaption();
  }

  function setSubtitle(translatedText, originalText = "") {
    if (player) return showCaption(String(translatedText || "").trim(), String(originalText || "").trim());
    if (!subBoxEl || !textEl || !origEl) return false;
    const main = String(translatedText || "").trim();
    const orig = String(originalText || "").trim();
    if (!main && !orig) {
      textEl.textContent = "";
      origEl.textContent = "";
      origEl.classList.add("sv-hidden");
      subBoxEl.classList.add("sv-hidden");
      return;
    }

    textEl.textContent = main || orig;
    if (orig && orig.toLowerCase() !== main.toLowerCase()) {
      origEl.textContent = orig;
      origEl.classList.remove("sv-hidden");
    } else {
      origEl.textContent = "";
      origEl.classList.add("sv-hidden");
    }
    subBoxEl.classList.remove("sv-hidden");
    return textEl.isConnected && textEl.getBoundingClientRect().height > 0;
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
    setUiLang,
    setTargetLang,
    setTuning,
    setEnabledState,
    setDubState,
    setSubtitle,
    setStatus,
    clearStatus,
  };
})();
