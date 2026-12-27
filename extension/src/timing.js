// One playback clock per document. All cue boundaries use media seconds.
window.SubVideoTiming ??= (() => {
  function at(cues, time) {
    return cues.find(c => c.start <= time && time < c.end);
  }
  function canRead(video) {
    try {
      const u = new URL(video.currentSrc);
      return !video.mediaKeys && !video.srcObject && u.origin === location.origin &&
        /^https?:$/.test(u.protocol) && Number.isFinite(video.duration) &&
        video.duration - video.currentTime > 12 && video.playbackRate <= 1.4 &&
        video.playbackRate >= 0.6 && !navigator.connection?.saveData &&
        MediaRecorder.isTypeSupported("audio/webm;codecs=opus");
    } catch { return false; }
  }

  // Use only a same-origin media file. MSE, streams and inaccessible files
  // continue using tab capture. Audio is routed to a recorder, never speakers.
  function prepare(video, epoch, send) {
    if (!canRead(video)) return;
    const audio = new Audio();
    const ctx = new AudioContext();
    let recorder, timer, closed = false, busy = false, lastProgress = performance.now();
    const src = video.currentSrc;
    const close = () => {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      if (recorder?.state === "recording") recorder.stop();
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      void ctx.close().catch(()=>{});
    };
    async function begin() {
      const dst = ctx.createMediaStreamDestination();
      const analyser = ctx.createAnalyser();
      ctx.createMediaElementSource(audio).connect(analyser).connect(dst);
      const samples = new Float32Array(1024);
      audio.crossOrigin = "anonymous";
      audio.preload = "auto";
      audio.addEventListener("encrypted", close);
      audio.addEventListener("error", close);
      audio.src = src;
      audio.onloadedmetadata = () => {
        if (closed || !Number.isFinite(audio.duration) || Math.abs(audio.duration-video.duration)>1) return close();
        audio.currentTime = Math.min(video.duration,video.currentTime+1);
      };
      await ctx.resume();
      if (closed) return;
      const tick = async () => {
        if (closed || busy) return;
        if (video.mediaKeys || video.currentSrc !== src || audio.ended) return close();
        if (video.paused || video.seeking || video.readyState < 3) {
          audio.pause();
          lastProgress = performance.now();
          return;
        }
        if (audio.currentTime-video.currentTime > 18 && !recorder) {
          audio.pause();
          lastProgress = performance.now();
          return;
        }
        if (performance.now()-lastProgress > 14000) return close();
        if (audio.seeking || audio.readyState < 2 || ctx.state !== "running") return;
        if (audio.paused) {
          busy = true;
          audio.playbackRate = Math.min(2,video.playbackRate*1.7);
          await audio.play();
          busy = false;
        }
        if (closed || audio.paused) return;
        if (!recorder) {
          const start = audio.currentTime, started = performance.now();
          let signal = false;
          recorder = new MediaRecorder(dst.stream,{mimeType:"audio/webm;codecs=opus"});
          const rec = recorder;
          rec.ondataavailable = async ev => {
            if (closed || !signal || !ev.data.size || ev.data.size>500000) return;
            try {
              const bytes = new Uint8Array(await ev.data.arrayBuffer());
              let raw = "";
              for (let i=0;i<bytes.length;i+=8192) raw+=String.fromCharCode(...bytes.subarray(i,i+8192));
              if (!closed) await send({type:"SV_AHEAD", epoch, start, end:rec.stopTime,
                duration:(rec.stopped-started)/1000, wavBase64:btoa(raw)});
            } catch { close(); }
          };
          rec.onerror = close;
          rec.start();
          rec.check = () => {
            analyser.getFloatTimeDomainData(samples);
            if (samples.some(x=>Math.abs(x)>0.001)) signal = true;
            return performance.now()-started;
          };
        }
        const elapsed = recorder.check();
        if (elapsed >= 4300 || (audio.duration-audio.currentTime < 0.25 && elapsed > 300)) {
          const rec = recorder;
          recorder = null;
          rec.stopTime = audio.currentTime;
          rec.stopped = lastProgress = performance.now();
          rec.stop();
        }
      };
      timer = setInterval(()=>tick().catch(close),80);
    }
    void begin().catch(close);
    return close;
  }

  function create({render, send, settings, speak, live}) {
    let video, abort, clock, reader, epoch = 0, cues = [], current, expiry = 0;
    let active = false, cloud = false, directUntil = 0;
    function clear() {
      if (current || expiry) window.SubVideoOverlay.setSubtitle("","");
      current = null;
      expiry = 0;
    }
    function update() {
      if (!video || video.seeking) return;
      if (!live()) { if (!video.paused) render(); return; }
      if (!active) return;
      const cfg = settings();
      const t = video.currentTime - (Number(cfg.offsetMs)||0)/1000;
      const next = at(cues,t);
      if (!next) {
        if (current || (expiry && video.currentTime>=expiry)) clear();
        return;
      }
      if (current === next) return;
      current = next;
      expiry = 0;
      window.SubVideoOverlay.clearStatus();
      const shown = window.SubVideoOverlay.setSubtitle(next.vi,cfg.bilingual ? next.source : "");
      if (shown) void send({type:"SV_SHOWN",epoch,lag:Math.round((t-next.start)*1000)});
      if (cfg.dubbingEnabled && cfg.targetLang==="vi" && !video.paused) speak(next.vi);
    }
    function reset() {
      reader?.();
      reader = null;
      clear();
      cues = [];
      directUntil = 0;
      epoch++;
      if (active) void send({type:"SV_RESET_CLOCK",epoch});
    }
    function start() {
      if (!active || !cloud || !video || video.paused || video.seeking || reader) return;
      try { reader = prepare(video,epoch,send); } catch {}
    }
    function startClock() {
      if (clock || !video) return;
      clock = setInterval(() => { if (settings().enabled) update(); }, 50);
    }
    function stopClock() {
      if (!clock) return;
      clearInterval(clock);
      clock = null;
    }
    function bind(v) {
      if (v===video) return;
      abort?.abort();
      stopClock();
      if (video) reset();
      video = v;
      if (!video) return;
      abort = new AbortController();
      const on = (event,fn) => video.addEventListener(event,fn,{signal:abort.signal});
      on("seeking",reset);
      on("seeked",()=>{update();start();if(!video.paused) startClock();});
      on("ratechange",()=>{reset();start();});
      on("pause",()=>{reader?.();reader=null; stopClock(); if(active) void send({type:"SV_PAUSE_CLOCK",epoch});});
      on("play",()=>{if (active && cues.length) reset(); start(); startClock();});
      on("ended",()=>{reset(); stopClock();});
      startClock();
      start();
    }
    function state(enabled,mode) {
      active = enabled;
      cloud = mode==="groq";
      reset();
      start();
    }
    function receive(msg) {
      if (!active || msg.epoch !== epoch || !video || video.seeking) return false;
      cues = cues.filter(c=>c.end>video.currentTime-1);
      for (const cue of msg.cues) if (cue.end > video.currentTime-1) cues.push(cue);
      cues.sort((a,b)=>a.start-b.start);
      cues = cues.slice(-64);
      directUntil = Math.max(directUntil,...msg.cues.map(c=>c.end));
      update();
      return true;
    }
    function direct(msg) {
      if (!active || !video || video.seeking || (msg.epoch!=null && msg.epoch!==epoch) ||
          current || video.currentTime < directUntil) return false;
      expiry = video.currentTime + Math.min(5, Math.max(1.6,(msg.vi||msg.source||"").length/14))*video.playbackRate;
      return true;
    }
    return {bind,state,receive,direct};
  }
  return {create,at,canRead};
})();
