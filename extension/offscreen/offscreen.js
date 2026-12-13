// Offscreen document: thu âm thanh tab đang phát qua tabCapture, phát lại nguyên vẹn ra loa,
// dùng Silero VAD (@ricky0123/vad-web chạy cục bộ bằng ONNX/WASM) để cắt câu thông minh theo nhịp thở,
// xuất WAV 16 kHz mono 16-bit PCM gửi về background.js (Groq whisper-large-v3-turbo hoặc local Whisper).

const TARGET_SAMPLE_RATE = 16000;
const REDEMPTION_FRAMES = 11; // ~352ms im lặng sau khi ngắt hơi (32ms/frame @ Silero v5)
const MIN_SPEECH_FRAMES = 8;  // ~256ms tối thiểu để bỏ qua tạp âm ngắn
const MAX_SPEECH_FRAMES = 150; // ~4.8 giây tối đa nếu người nói độc thoại không nghỉ
const FRAME_MS = 32; // Silero v5: 512 samples / 16000 Hz = 32ms

let activeStream = null;
let audioCtx = null;
let sourceNode = null;
let vadInstance = null;
let currentTabId = null;
let clockEpoch = 0, firstChunk = true;

// Fallback AudioWorklet (nếu Silero VAD không khởi tạo được)
let processorNode = null;
let silentGainNode = null;
let fallbackChunks = [];
let fallbackCollected = 0;

// Bộ đệm chống độc thoại dài (> 4.8s không nghỉ) cho Silero VAD
let speechFrameBuffer = [];
let isSpeakingNow = false;
let flushedMidSpeech = false;

function float32ToInt16(floatSamples) {
  const out = new Int16Array(floatSamples.length);
  for (let i = 0; i < floatSamples.length; i += 1) {
    const s = Math.max(-1, Math.min(1, floatSamples[i] || 0));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

function concatFloat32(arrays) {
  let total = 0;
  for (const a of arrays) total += a.length;
  const out = new Float32Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

function downsampleTo16kInt16(floatChunks, inputRate) {
  const merged = concatFloat32(floatChunks);
  if (merged.length === 0) return new Int16Array(0);
  if (inputRate === TARGET_SAMPLE_RATE) return float32ToInt16(merged);

  const ratio = inputRate / TARGET_SAMPLE_RATE;
  const outLen = Math.max(1, Math.floor(merged.length / ratio));
  const out = new Int16Array(outLen);

  for (let i = 0; i < outLen; i += 1) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const s0 = merged[idx] || 0;
    const s1 = merged[Math.min(idx + 1, merged.length - 1)] || 0;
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

let lastSpeech = 0;
function emitAudioChunk(int16Samples, direct = false) {
  if (!currentTabId || !int16Samples || int16Samples.length < TARGET_SAMPLE_RATE * 0.22) return;

  // Bỏ qua đoạn gần như im lặng tuyệt đối
  let sumSq = 0;
  for (let i = 0; i < int16Samples.length; i += 1) {
    const v = int16Samples[i] / 32768;
    sumSq += v * v;
  }
  const rms = Math.sqrt(sumSq / Math.max(1, int16Samples.length));
  if (direct) {
    void chrome.runtime.sendMessage({type:"SV_LEVEL",tabId:currentTabId,
      db:Math.round(20*Math.log10(Math.max(rms,0.000001)))});
  }
  if (rms < 0.0004) return;
  if (direct && (Date.now() - lastSpeech < 3000 || (isSpeakingNow && Date.now() - lastSpeech < 6000))) return;
  if (!direct) lastSpeech = Date.now();

  const wavBase64 = encodeWavBase64(int16Samples, TARGET_SAMPLE_RATE);
  chrome.runtime.sendMessage({
    type: "SUBVIDEO_ASR_CHUNK",
    epoch:clockEpoch,
    tabId: currentTabId,
    wavBase64,
    durationMs: Math.round((int16Samples.length / TARGET_SAMPLE_RATE) * 1000),
  });
  return true;
}

function stopCapture() {
  lastSpeech = 0;
  if (processorNode) processorNode.port.onmessage = null;
  if (vadInstance) {
    const inst = vadInstance;
    vadInstance = null;
    try {
      void inst.destroy();
    } catch (_e) {}
  }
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
      void audioCtx.close();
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
  speechFrameBuffer = [];
  isSpeakingNow = false;
  flushedMidSpeech = false;
  fallbackChunks = [];
  fallbackCollected = 0;
  currentTabId = null;
}

async function startFallbackWorklet(cloud = false) {
  await audioCtx.audioWorklet.addModule(chrome.runtime.getURL("offscreen/pcm_worklet.js"));
  processorNode = new AudioWorkletNode(audioCtx, "subvideo-pcm-processor");
  sourceNode.connect(processorNode);

  silentGainNode = audioCtx.createGain();
  silentGainNode.gain.value = 0;
  processorNode.connect(silentGainNode);
  silentGainNode.connect(audioCtx.destination);

  const rate = audioCtx.sampleRate;
  let quiet = 0, epoch = clockEpoch;
  processorNode.port.onmessage = (ev) => {
    if (!currentTabId || !ev.data) return;
    if (epoch!==clockEpoch) { quiet=0; epoch=clockEpoch; }
    const ch = ev.data;
    fallbackChunks.push(ch);
    fallbackCollected += ch.length;
    if (cloud) {
      let energy = 0;
      for (const value of ch) energy += value * value;
      quiet = energy < ch.length * 0.000001 ? quiet + ch.length : 0;
    }
    if (shouldFlush(cloud, fallbackCollected / rate, quiet / rate, firstChunk)) {
      quiet = 0;
      const toProcess = fallbackChunks;
      fallbackChunks = [];
      fallbackCollected = 0;
      const pcm16 = downsampleTo16kInt16(toProcess, audioCtx.sampleRate);
      if (emitAudioChunk(pcm16, true)) firstChunk = false;
    }
  };
}

async function startSileroVad() {
  if (!window.vad || !window.vad.MicVAD) {
    throw new Error("Silero VAD library not loaded");
  }
  const vendorBase = chrome.runtime.getURL("offscreen/vendor/");
  const streamRef = activeStream;
  const ctxRef = audioCtx;

  speechFrameBuffer = [];
  isSpeakingNow = false;
  flushedMidSpeech = false;

  const instance = await window.vad.MicVAD.new({
    audioContext: ctxRef,
    getStream: async () => streamRef,
    pauseStream: async () => {},
    resumeStream: async () => streamRef,
    baseAssetPath: vendorBase,
    onnxWASMBasePath: vendorBase,
    model: "v5",
    processorType: "AudioWorklet",
    positiveSpeechThreshold: 0.55,
    negativeSpeechThreshold: 0.4,
    redemptionMs: REDEMPTION_FRAMES * FRAME_MS, // ~352ms (11 frames)
    minSpeechMs: MIN_SPEECH_FRAMES * FRAME_MS,  // ~256ms (8 frames)
    preSpeechPadMs: 224,
    startOnLoad: true,
    ortConfig: (ort) => {
      if (ort && ort.env && ort.env.wasm) {
        ort.env.wasm.numThreads = 1;
        ort.env.wasm.wasmPaths = vendorBase;
      }
    },
    onSpeechStart: () => {
      isSpeakingNow = true;
      flushedMidSpeech = false;
      speechFrameBuffer = [];
    },
    onFrameProcessed: (_probs, frame) => {
      if (!isSpeakingNow || !frame) return;
      speechFrameBuffer.push(new Float32Array(frame));
      // Giới hạn tối đa ~4.8s (150 frames) nếu người nói độc thoại dài không nghỉ
      if (speechFrameBuffer.length >= MAX_SPEECH_FRAMES) {
        const merged = concatFloat32(speechFrameBuffer);
        speechFrameBuffer = [];
        flushedMidSpeech = true;
        emitAudioChunk(float32ToInt16(merged));
      }
    },
    onVADMisfire: () => {
      isSpeakingNow = false;
      flushedMidSpeech = false;
      speechFrameBuffer = [];
    },
    onSpeechEnd: (audioFloat32) => {
      const remainingFrames = speechFrameBuffer;
      const wasFlushed = flushedMidSpeech;
      isSpeakingNow = false;
      flushedMidSpeech = false;
      speechFrameBuffer = [];

      if (wasFlushed) {
        // Chỉ gửi phần đuôi còn lại nếu đủ dài (>= minSpeechFrames)
        if (remainingFrames.length >= MIN_SPEECH_FRAMES) {
          emitAudioChunk(float32ToInt16(concatFloat32(remainingFrames)));
        }
        return;
      }

      if (audioFloat32 && audioFloat32.length > 0) {
        emitAudioChunk(float32ToInt16(audioFloat32));
      }
    },
  });
  if (audioCtx === ctxRef) vadInstance = instance;
  else await instance.destroy();
}

function shouldFlush(cloud, seconds, silence, first=false) {
  if (!cloud) return seconds>=3;
  if (first) return seconds>=2.2 || (seconds>=1.2 && silence>=0.18);
  return seconds>=4.5 || (seconds>=4.1 && silence>=0.15);
}

async function startCapture(streamId, tabId, cloud) {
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

  for (const track of activeStream.getAudioTracks()) {
    track.addEventListener("ended", () => {
      if (currentTabId === tabId) {
        stopCapture();
        void chrome.runtime.sendMessage({type:"SV_CAPTURE_ENDED", tabId});
      }
    }, {once:true});
  }
  audioCtx = new AudioContext();
  if (audioCtx.state === "suspended") {
    try {
      await audioCtx.resume();
    } catch (_e) {}
  }

  sourceNode = audioCtx.createMediaStreamSource(activeStream);
  // Nối thẳng ra loa để người dùng không bị mất tiếng gốc của video
  sourceNode.connect(audioCtx.destination);

  if (audioCtx.state !== "running") throw Error("Chrome chưa cho chạy âm thanh. Hãy phát video và thử lại.");
  try {
    await startFallbackWorklet(cloud);
    if (cloud) return {vadEngine:"pcm-cloud"};
  } catch (err) {
    console.warn("PCM unavailable", err);
    await startSileroVad();
    return {vadEngine:"silero-v5"};
  }
  // PCM remains available if Silero stalls or never recognizes quiet voices.
  const ctx = audioCtx;
  lastSpeech = Date.now();
  void startSileroVad().catch(err => {
    if (ctx === audioCtx) lastSpeech = 0;
    console.warn("Using PCM", err);
  });
  return {vadEngine:"pcm+silero"};
}

// Keep MV3 session state alive during long silences. Stop orphaned streams.
setInterval(async () => {
  const tabId = currentTabId;
  if (!tabId) return;
  try {
    const reply = await chrome.runtime.sendMessage({type:"SV_CAPTURE_CHECK", tabId});
    if (currentTabId === tabId && !reply?.ok) stopCapture();
  } catch { if (currentTabId === tabId) stopCapture(); }
}, 20000);

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.target !== "offscreen") return false;

  if (msg.type === "SV_CLEAR_AUDIO") {
    clockEpoch = msg.epoch;
    firstChunk = true;
    fallbackChunks = [];
    fallbackCollected = 0;
    speechFrameBuffer = [];
    isSpeakingNow = false;
    sendResponse({ok:true});
    return false;
  }
  if (msg.type === "SUBVIDEO_OFFSCREEN_START") {
    startCapture(msg.streamId, msg.tabId, msg.cloud)
      .then((info) => sendResponse({ ok: true, ...(info || {}) }))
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
