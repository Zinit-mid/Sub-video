// Offscreen document: thu âm thanh tab đang phát qua tabCapture, phát lại nguyên vẹn ra loa,
// đồng thời cắt từng đoạn ~2,5 giây thành WAV 16 kHz mono PCM16 gửi sang local Whisper (không cần FFmpeg).

const TARGET_SAMPLE_RATE = 16000;
const CHUNK_SECONDS = 2.5;

let activeStream = null;
let audioCtx = null;
let processorNode = null;
let sourceNode = null;
let silentGainNode = null;
let currentTabId = null;

let pcmChunks = [];
let collectedSamples = 0;

function downsampleTo16k(floatChunks, inputRate) {
  let totalLen = 0;
  for (const c of floatChunks) totalLen += c.length;
  if (totalLen === 0) return new Int16Array(0);

  const merged = new Float32Array(totalLen);
  let offset = 0;
  for (const c of floatChunks) {
    merged.set(c, offset);
    offset += c.length;
  }

  const ratio = inputRate / TARGET_SAMPLE_RATE;
  const outLen = Math.max(1, Math.floor(totalLen / ratio));
  const out = new Int16Array(outLen);

  for (let i = 0; i < outLen; i += 1) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const s0 = merged[idx] || 0;
    const s1 = merged[Math.min(idx + 1, totalLen - 1)] || 0;
    const sample = Math.max(-1, Math.min(1, s0 + (s1 - s0) * frac));
    out[i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
  }
  return out;
}

function encodeWavBase64(int16Samples, sampleRate) {
  const dataBytes = int16Samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  const writeStr = (off, str) => {
    for (let i = 0; i < str.length; i += 1) view.setUint8(off + i, str.charCodeAt(i));
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, dataBytes, true);

  let pos = 44;
  for (let i = 0; i < int16Samples.length; i += 1) {
    view.setInt16(pos, int16Samples[i], true);
    pos += 2;
  }

  const bytes = new Uint8Array(buffer);
  let bin = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  }
  return btoa(bin);
}

function stopCapture() {
  if (processorNode) {
    try {
      processorNode.disconnect();
    } catch (_e) {}
    processorNode = null;
  }
  if (silentGainNode) {
    try {
      silentGainNode.disconnect();
    } catch (_e) {}
    silentGainNode = null;
  }
  if (sourceNode) {
    try {
      sourceNode.disconnect();
    } catch (_e) {}
    sourceNode = null;
  }
  if (audioCtx) {
    try {
      audioCtx.close();
    } catch (_e) {}
    audioCtx = null;
  }
  if (activeStream) {
    activeStream.getTracks().forEach((t) => {
      try {
        t.stop();
      } catch (_e) {}
    });
    activeStream = null;
  }
  pcmChunks = [];
  collectedSamples = 0;
  currentTabId = null;
}

async function startCapture(streamId, tabId) {
  stopCapture();
  currentTabId = tabId;

  activeStream = await navigator.mediaDevices.getUserMedia({
    audio: {
      mandatory: {
        chromeMediaSource: "tab",
        chromeMediaSourceId: streamId,
      },
    },
    video: false,
  });

  audioCtx = new AudioContext();
  if (audioCtx.state === "suspended") {
    try {
      await audioCtx.resume();
    } catch (_e) {}
  }
  sourceNode = audioCtx.createMediaStreamSource(activeStream);
  // Nối thẳng ra loa để người dùng vẫn nghe tiếng video bình thường
  sourceNode.connect(audioCtx.destination);

  await audioCtx.audioWorklet.addModule(chrome.runtime.getURL("offscreen/pcm_worklet.js"));
  processorNode = new AudioWorkletNode(audioCtx, "subvideo-pcm-processor");
  sourceNode.connect(processorNode);
  // Giữ silentGainNode ở phạm vi module để luồng AudioWorklet luôn chạy không tạo tiếng vọng
  silentGainNode = audioCtx.createGain();
  silentGainNode.gain.value = 0;
  processorNode.connect(silentGainNode);
  silentGainNode.connect(audioCtx.destination);

  const samplesPerChunk = Math.round(audioCtx.sampleRate * CHUNK_SECONDS);

  processorNode.port.onmessage = (ev) => {
    if (!currentTabId || !ev.data) return;
    const ch = ev.data;
    pcmChunks.push(ch);
    collectedSamples += ch.length;

    if (collectedSamples >= samplesPerChunk) {
      const toProcess = pcmChunks;
      pcmChunks = [];
      collectedSamples = 0;

      const pcm16 = downsampleTo16k(toProcess, audioCtx.sampleRate);
      // Bỏ qua đoạn im lặng hoàn toàn
      let sumSq = 0;
      for (let i = 0; i < pcm16.length; i += 1) {
        const v = pcm16[i] / 32768;
        sumSq += v * v;
      }
      const rms = Math.sqrt(sumSq / Math.max(1, pcm16.length));
      if (rms < 0.0015) return;

      const wavBase64 = encodeWavBase64(pcm16, TARGET_SAMPLE_RATE);
      chrome.runtime.sendMessage({
        type: "SUBVIDEO_ASR_CHUNK",
        tabId: currentTabId,
        wavBase64,
      });
    }
  };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.target !== "offscreen") return false;

  if (msg.type === "SUBVIDEO_OFFSCREEN_START") {
    startCapture(msg.streamId, msg.tabId)
      .then(() => sendResponse({ ok: true }))
      .catch((err) => {
        stopCapture();
        sendResponse({ ok: false, error: `Không thu được âm thanh tab: ${err.message || err}` });
      });
    return true;
  }

  if (msg.type === "SUBVIDEO_OFFSCREEN_STOP") {
    stopCapture();
    sendResponse({ ok: true });
    return false;
  }

  return false;
});
