const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const read = (rel) => fs.readFileSync(__dirname + "/../extension/" + rel, "utf8");
const event = { addListener() {} };

function loadWorker(extra = {}) {
  const ctx = vm.createContext({
    URL,
    AbortSignal,
    chrome: { tabs: { onRemoved: event, onUpdated: event }, runtime: { onMessage: event } },
    ...extra,
  });
  ctx.importScripts = (...paths) => {
    for (const p of paths) vm.runInContext(read("src/" + p), ctx);
  };
  vm.runInContext(read("src/background.js"), ctx);
  return ctx;
}

test("buildLiveStreamSystemPrompt uses selected targetLang instead of always Vietnamese", () => {
  const ctx = loadWorker();
  const promptJa = ctx.buildLiveStreamSystemPrompt("ja", { glossary: ["SubVideo"] });
  assert.match(promptJa, /Japanese/);
  assert.doesNotMatch(promptJa, /Vietnamese/);

  const promptEn = ctx.buildLiveStreamSystemPrompt("en", {});
  assert.match(promptEn, /English/);
  assert.doesNotMatch(promptEn, /Vietnamese/);

  const promptVi = ctx.buildLiveStreamSystemPrompt("vi", {});
  assert.match(promptVi, /Vietnamese/);
});

test("DeepSeek defaultModel is deepseek-chat and normalizeProfile auto-detects key prefixes", () => {
  const ctx = loadWorker();
  assert.equal(vm.runInContext("PROVIDERS.deepseek.defaultModel", ctx), "deepseek-chat");
  assert.equal(ctx.normalizeProfile({ provider: "gemini", apiKey: "gsk_123" }).provider, "groq");
  assert.equal(ctx.normalizeProfile({ provider: "gemini", apiKey: "sk-ant-123" }).provider, "claude");
  assert.equal(ctx.normalizeProfile({ provider: "gemini", apiKey: "sk-or-123" }).provider, "openrouter");
  assert.equal(ctx.normalizeProfile({ provider: "openai", apiKey: "AIzaSyTest" }).provider, "gemini");
});

test("sendLive drops out-of-order messages when seq < lastDisplayedLiveSeq", async () => {
  const sent = [];
  const ctx = loadWorker();
  ctx.chrome.tabs.sendMessage = async (_id, payload) => {
    sent.push(payload);
    return { shown: true };
  };
  vm.runInContext("whisperTabId = 5; liveDocument = 'doc'; lastDisplayedLiveSeq = 10;", ctx);
  await ctx.sendLive(5, { type: "SUBVIDEO_LIVE_CAPTION", seq: 8, vi: "stale", final: true });
  assert.equal(sent.length, 0);
  await ctx.sendLive(5, { type: "SUBVIDEO_LIVE_CAPTION", seq: 10, vi: "fresh", final: true });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].vi, "fresh");
});

test("subtitle_merger parses json3 and VTT/SRT, deduplicates, and merges fragments without overlap", () => {
  const window = {};
  const ctx = vm.createContext({
    window,
    document: {
      createElement: () => ({
        set innerHTML(v) {
          this.value = v.replace(/&amp;/g, "&").replace(/&quot;/g, '"');
        },
      }),
    },
  });
  vm.runInContext(read("src/subtitle_merger.js"), ctx);
  const M = window.SubVideoMerger;

  const vtt = [
    "WEBVTT",
    "",
    "00:00:01.000 --> 00:00:02.000",
    "Hello &amp; welcome",
    "",
    "00:00:02.100 --> 00:00:03.500",
    "welcome to SubVideo.",
    "",
    "00:00:05.000 --> 00:00:06.000",
    "[Music]",
    "",
    "00:00:06.500 --> 00:00:08.000",
    "Second sentence here.",
  ].join("\n");

  const cues = M.parseVttOrSrt(vtt);
  assert.equal(cues.length, 3);
  const merged = M.mergeIntoSentences(cues);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].text, "Hello & welcome to SubVideo.");
  assert.equal(merged[1].text, "Second sentence here.");
  assert.ok(merged[0].endMs <= merged[1].startMs);

  const json3 = JSON.stringify({
    events: [
      { tStartMs: 1000, dDurationMs: 1200, segs: [{ utf8: "First part" }] },
      { tStartMs: 2200, dDurationMs: 1200, segs: [{ utf8: "ends here." }] },
    ],
  });
  const jMerged = M.mergeIntoSentences(M.parseTimedtext(json3));
  assert.equal(jMerged.length, 1);
  assert.equal(jMerged[0].text, "First part ends here.");
});

test("SubVideoShared matches languages, binary searches sentences, and picks prefetch batches", () => {
  const window = { location: { hostname: "www.netflix.com" } };
  vm.runInNewContext(read("src/shared.js"), { window });
  const S = window.SubVideoShared;

  assert.equal(S.isBlockedHost("www.netflix.com"), true);
  assert.equal(S.isBlockedHost("www.coursera.org"), false);
  assert.equal(S.matchesLang("en-US", "en"), true);
  assert.equal(S.matchesLang("vi-VN", "en"), false);
  assert.equal(S.matchesLang("Vietnamese", "vi"), true);

  const sentences = [
    { id: 1, key: "k1", startMs: 0, endMs: 2000, text: "A" },
    { id: 2, key: "k2", startMs: 2000, endMs: 4000, text: "B" },
    { id: 3, key: "k3", startMs: 120000, endMs: 122000, text: "C" },
  ];
  assert.equal(S.findSentenceIndexAt(sentences, 2500), 1);
  assert.equal(S.findSentenceIndexAt(sentences, 9000), -1);

  const translations = new Map([["k1", "A_vi"], ["k2", "B_vi"]]);
  const fullPick = S.pickNextBatch(sentences, translations, new Set(), 1000, "full");
  assert.equal(fullPick.items.length, 1);
  assert.equal(fullPick.items[0].sentence.key, "k3");
  assert.equal(fullPick.isBackground, true);
});

test("audio_sync evicts old Blob URLs when video progresses past 30s window", async () => {
  const revoked = [];
  let urlId = 0;
  const window = {};
  const ctx = vm.createContext({
    window,
    atob,
    Blob,
    URL: {
      createObjectURL: () => `blob:test_${++urlId}`,
      revokeObjectURL: (u) => revoked.push(u),
    },
    setTimeout,
    clearTimeout,
  });
  vm.runInContext(read("src/audio_sync.js"), ctx);
  const ctrl = window.SubVideoAudioSync.createController({
    sendMessage: async () => ({ ok: true, wavBase64: "UklGRg==", durationMs: 1000 }),
    onError() {},
  });
  const video = { currentTime: 0, volume: 1, paused: true, playbackRate: 1, addEventListener() {}, removeEventListener() {} };
  ctrl.bindVideo(video);
  ctrl.resetForVideo("vid_test");
  ctrl.setEnabled(true);

  const sentences = Array.from({ length: 20 }, (_, i) => ({
    key: `k_${i}`,
    startMs: i * 1000,
    endMs: (i + 1) * 1000,
    text: `Line ${i}`,
  }));
  const translations = new Map(sentences.map((s) => [s.key, `Câu ${s.key}`]));
  ctrl.prefetchWindow(sentences, translations);
  await new Promise((r) => setTimeout(r, 30));

  video.currentTime = 45;
  ctrl.prefetchWindow(sentences, translations);
  assert.ok(revoked.length > 0, "Expected old TTS Blob URLs to be revoked");
});

test("i18n covers all 9 languages for new disclosure and stats keys", () => {
  const window = {};
  vm.runInNewContext(read("src/i18n.js"), { window });
  const i18n = window.SubVideoI18n;
  const required = [
    "audioDisclosure",
    "autoListenLabel",
    "privacyLink",
    "statsSummary",
    "stTranslating",
    "stDoneFullVideo",
  ];
  for (const { code } of i18n.UI_LANGUAGES) {
    for (const key of required) {
      const val = i18n.t(code, key, { chunks: 1, translated: 1, shown: 1 });
      assert.ok(val && val !== key, `Missing ${code}.${key}`);
    }
  }
});
