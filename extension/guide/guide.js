const versionEl = document.getElementById("guideVersion");
if (versionEl && chrome.runtime && typeof chrome.runtime.getManifest === "function") {
  versionEl.textContent = `v${chrome.runtime.getManifest().version}`;
}

const langViBtn = document.getElementById("langViBtn");
const langEnBtn = document.getElementById("langEnBtn");
const searchInput = document.getElementById("guideSearch");
const noSearchResult = document.getElementById("noSearchResult");
const sections = Array.from(document.querySelectorAll(".guide-section"));
const tocLinks = Array.from(document.querySelectorAll(".toc-link"));

let activeLang = "vi";

function applyGuideLanguage(lang) {
  activeLang = lang === "en" ? "en" : "vi";
  document.documentElement.lang = activeLang;

  langViBtn.classList.toggle("active", activeLang === "vi");
  langEnBtn.classList.toggle("active", activeLang === "en");

  document.querySelectorAll("[data-lang]").forEach((el) => {
    el.classList.toggle("hidden", el.dataset.lang !== activeLang);
  });

  const subtitle = document.querySelector("[data-guide-i18n='topSubtitle']");
  if (subtitle) {
    subtitle.textContent =
      activeLang === "vi"
        ? "Hướng dẫn sử dụng đầy đủ mọi tính năng"
        : "Complete Feature & Setup Guide";
  }

  if (searchInput) {
    searchInput.placeholder =
      activeLang === "vi"
        ? "Tìm tính năng, nút bấm, lỗi..."
        : "Search features, buttons, fixes...";
  }

  document.title =
    activeLang === "vi"
      ? "SubVideo — Hướng dẫn sử dụng chi tiết"
      : "SubVideo — Complete User Guide";

  filterSections();
}

function filterSections() {
  const query = (searchInput && searchInput.value ? searchInput.value : "").trim().toLowerCase();
  let visibleCount = 0;

  sections.forEach((sec) => {
    const langBlock = sec.querySelector(`[data-lang="${activeLang}"]`) || sec;
    const text = (langBlock.textContent || "").toLowerCase();
    const matched = !query || text.includes(query);
    sec.classList.toggle("hidden", !matched);
    if (matched) visibleCount += 1;

    const tocItem = tocLinks.find((link) => link.dataset.toc === sec.id);
    if (tocItem) tocItem.classList.toggle("hidden", !matched);
  });

  if (noSearchResult) {
    noSearchResult.classList.toggle("hidden", visibleCount > 0);
  }
}

langViBtn.addEventListener("click", () => applyGuideLanguage("vi"));
langEnBtn.addEventListener("click", () => applyGuideLanguage("en"));
searchInput.addEventListener("input", filterSections);

tocLinks.forEach((link) => {
  link.addEventListener("click", () => {
    tocLinks.forEach((l) => l.classList.remove("active"));
    link.classList.add("active");
  });
});

function detectInitialLang() {
  const params = new URLSearchParams(window.location.search);
  const paramLang = params.get("lang");
  if (paramLang) {
    applyGuideLanguage(paramLang === "vi" ? "vi" : "en");
    return;
  }

  if (chrome.storage && chrome.storage.local) {
    chrome.storage.local.get({ uiLang: "vi" }, (res) => {
      const uiLang = (res && res.uiLang) || "vi";
      applyGuideLanguage(uiLang === "vi" ? "vi" : "en");
    });
  } else {
    applyGuideLanguage("vi");
  }
}

detectInitialLang();
