// Executed in the isolated world of each permitted frame.
(() => {
  window.svProbe = () => {
    let video = null, score = -1, protectedMedia = false;
    const scan = root => {
      for (const el of root.querySelectorAll("*")) {
        if (el.shadowRoot) scan(el.shadowRoot);
        if (el.localName !== "video") continue;
        if (el.mediaKeys || el.dataset?.svEncrypted) protectedMedia = true;
        const { width, height } = el.getBoundingClientRect();
        if (!width || !height || getComputedStyle(el).visibility === "hidden") continue;
        const rank = (!el.paused && !el.ended ? 1e10 : 0) + width * height;
        if (rank > score) { video = el; score = rank; }
      }
    };
    scan(document);
    return { video, score, protectedMedia };
  };
  const { score, protectedMedia } = window.svProbe();
  return { score, protectedMedia, url: location.href };
})();
