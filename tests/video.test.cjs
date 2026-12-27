const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const read = name => require("node:fs").readFileSync(__dirname + "/../extension/src/" + name + ".js", "utf8");
const root = (...els) => ({querySelectorAll: () => els});
const video = (width, paused = false) => ({
  localName:"video", paused, getBoundingClientRect: () => ({width, height:100})
});
test("playing video in open shadow root beats larger paused player", () => {
  const playing = video(240);
  const window = {};
  vm.runInNewContext(read("video_probe"), { window, location:{href:"https://example.org"},
    getComputedStyle:()=>({}), document:root(video(900,true), {shadowRoot:root(playing)}) });
  assert.equal(window.svProbe().video, playing);
  playing.mediaKeys = {};
  assert.equal(window.svProbe().protectedMedia, true);
});
const event = {addListener(){}};
function worker(extra={}) {
  const ctx = vm.createContext({ URL, AbortSignal, chrome:{
    tabs:{onRemoved:event,onUpdated:event}, runtime:{onMessage:event}
  }, ...extra });
  ctx.importScripts = (...paths) => {
    for (const p of paths) {
      const code = require("node:fs").readFileSync(__dirname + "/../extension/src/" + p, "utf8");
      vm.runInContext(code, ctx);
    }
  };
  vm.runInContext(read("background"),ctx);
  return ctx;
}
test("delayed iframe detected, protected frame rejected", async () => {
  const ctx = worker({setTimeout:fn=>fn()});
  let count=0;
  const frames = [1,5].map(score=>({documentId:String(score),result:{score,url:"https://example.org"}}));
  ctx.chrome.scripting={executeScript:async () => ++count === 1 ? [] : frames};
  assert.equal((await ctx.locatePlayer({id:2})).documentId,"5");
  assert.equal(count,2);
  frames[0].result.protectedMedia=true;
  assert.equal((await ctx.locatePlayer({id:2})).ok,false);
  assert.equal(ctx.isBlockedDrmUrl("https://www.netflix.com/watch/1"),true);
});
test("Groq auth failure prevents capture, no Pro bypass", async () => {
  const ctx=worker({fetch:async()=>({ok:false,status:401})});
  const tab={id:1,url:"https://www.youtube.com/watch?v=test"};
  ctx.getSettings=async()=>({isPro:false});
  assert.equal((await ctx.beginListening(tab)).requiresPro,true);
  ctx.getSettings=async()=>({isPro:true,apiProfiles:[{provider:"groq",apiKey:"mock"}]});
  assert.match((await ctx.beginListening(tab)).error,/401/);
});
test("YouTube player without tracks auto-starts once only when armed",async () => {
  const code=read("content");
  const handlers={}, calls=[];
  const ctx=vm.createContext({window:{addEventListener:(k,f)=>handlers[k]=f,
    SubVideoAudioSync:{createController:()=>({})},
    SubVideoOverlay:{setStatus(){},setEnabledState(){}}},
    document:{addEventListener(){},querySelector:()=>({})},
    chrome:{storage:{onChanged:event},runtime:{onMessage:event}},
    setTimeout:f=>f(), clearTimeout(){}});
  vm.runInContext(code.replace("void init();", `
    settings.enabled=true;
    sendRuntimeMessage=async msg=>{ calls.push(msg.type); return {ok:true}; };
    globalThis.check=()=>requestSelectedTrack(runToken);
    globalThis.arm=()=>autoRequested=true;
    globalThis.pick=pickBestTrack;
  `),Object.assign(ctx,{calls}));
  await ctx.check();
  assert.equal(calls.length,0);
  ctx.arm();
  await ctx.check(); await ctx.check();
  assert.deepEqual(calls,["SV_AUTO"]);
  const track={languageCode:"vi",baseUrl:"test"};
  assert.equal(ctx.pick([track]).track,track);
});

test("mock tab capture -> Groq transcription -> Vietnamese translation in selected frame", async () => {
  const tab={id:7,url:"https://www.youtube.com/watch?v=test",active:true};
  const messages=[];
  const ctx=worker({Blob,FormData,atob,fetch:async url=>({
    ok:true,json:async()=>({language:"English",text:"Hello there",segments:[]})
  })});
  ctx.getSettings=async()=>({isPro:true,targetLang:"vi",apiProfiles:[{provider:"groq",apiKey:"mock"}]});
  ctx.chrome.tabs.get=async()=>tab;
  ctx.chrome.tabs.sendMessage=async(id,msg,opts)=>messages.push({id,msg,opts});
  ctx.chrome.scripting={executeScript:async()=>[{documentId:"chosen",result:{url:tab.url,score:42}}]};
  ctx.chrome.offscreen={closeDocument:async()=>{},createDocument:async()=>{}};
  ctx.chrome.runtime.sendMessage=async()=>({ok:true});
  ctx.chrome.tabCapture={getMediaStreamId:async()=>"mock-stream"};
  ctx.streamTranslateWithGroq=async()=>({ok:true,text:"Xin chào"});
  assert.equal((await ctx.beginListening(tab,"chosen")).ok,true);
  await ctx.handleAsrChunk(7,"UklGRg==");
  await new Promise(setImmediate);
  assert.equal(messages.at(-1).msg.vi,"Xin chào");
  assert.equal(messages.at(-1).opts.documentId,"chosen");
  await ctx.stopWhisper();
  const before=messages.length;
  await ctx.handleAsrChunk(7,"UklGRg==");
  assert.equal(messages.length,before);
});
test("generic player rebinds after replacement and stops old audio", async()=>{
  const calls=[], mounted=[], noop=()=>{};
  let listen, tick;
  const makePlayer=src=>({src,parentElement:{src},addEventListener:noop,querySelectorAll:()=>[]});
  let player=makePlayer("one");
  const ctx=vm.createContext({AbortController,document:{},setInterval:fn=>tick=fn,
    setTimeout:(fn,ms)=>{if(ms===1500)queueMicrotask(fn)},clearTimeout:noop,
    chrome:{storage:{onChanged:event},runtime:{id:"mock",onMessage:{addListener:fn=>listen=fn},
      sendMessage:(msg,done)=>{calls.push(msg.type);done({ok:true,settings:{isPro:true}})}}},
    window:{location:{hostname:"example.org"},addEventListener:noop,svProbe:()=>({video:player}),
      SubVideoOverlay:new Proxy({ensureMounted:({container})=>mounted.push(container.src)},{get:(t,k)=>t[k]||noop}),
      SubVideoAudioSync:{createController:()=>new Proxy({},{get:()=>noop})}}});
  vm.runInContext(read("generic_video"),ctx);
  await new Promise(setImmediate);
  assert.ok(!calls.includes("SV_AUTO"));
  listen({type:"SV_ACTIVATE",auto:true},{},noop);
  await new Promise(setImmediate);
  assert.ok(calls.includes("SV_AUTO"));
  listen({type:"SUBVIDEO_WHISPER_STATE",active:true},{},noop);
  player=makePlayer("two");
  tick();
  await new Promise(setImmediate);
  assert.equal(mounted.at(-1),"two");
  assert.ok(calls.includes("SV_END"));
});

test("right-only stereo reaches WAV fallback when VAD sends nothing; silent frames stay local",()=>{
  let Processor;
  const messages=[];
  const ctx=vm.createContext({AudioWorkletProcessor:class{}, registerProcessor:(id,p)=>Processor=p,
    btoa, setInterval(){}, chrome:{runtime:{onMessage:event,sendMessage:m=>messages.push(m)}}});
  const off=name=>require("node:fs").readFileSync(__dirname+"/../extension/offscreen/"+name+".js","utf8");
  vm.runInContext(off("pcm_worklet"),ctx);
  vm.runInContext(off("offscreen"),ctx);
  vm.runInContext("currentTabId=9",ctx);
  const proc=new Processor();
  proc.port={postMessage:samples=>{ctx.samples=samples;vm.runInContext("emitAudioChunk(float32ToInt16(samples),true)",ctx)}};
  const left=new Float32Array(48000);
  proc.process([[left,left]]);
  assert.equal(messages.length,1);
  assert.equal(messages[0].type,"SV_LEVEL");
  const right=Float32Array.from(left,(_,i)=>Math.sin(i/10)*0.2);
  proc.process([[left,right]]);
  assert.equal(messages.at(-1).type,"SUBVIDEO_ASR_CHUNK");
  const wav=Buffer.from(messages.at(-1).wavBase64,"base64");
  assert.equal(wav.toString("ascii",0,4),"RIFF");
  assert.equal(wav.readUInt32LE(24),16000);
  assert.equal(wav.length,96044);
  vm.runInContext("lastSpeech=Date.now()",ctx);
  proc.process([[left,right]]);
  assert.equal(messages.filter(m=>m.type==="SUBVIDEO_ASR_CHUNK").length,1);
});

function limited(seconds) {
  return {ok:false,status:429,headers:new Headers({"Retry-After":String(seconds)})};
}
test("429 respects both HTTP dates and seconds; Whisper and chat are isolated",()=>{
  const ctx=worker({Date:{now:()=>100000,parse:Date.parse}});
  assert.equal(ctx.retryDelay(limited(7.5)),7500);
  assert.equal(ctx.retryDelay(limited(new Date(145000).toUTCString())),45000);
  assert.equal(ctx.retryDelay({}),60000);
  ctx.noteGroq("asr",limited(12));
  assert.equal(vm.runInContext("limits.asr",ctx),112000);
  assert.equal(vm.runInContext("limits.chat",ctx),0);
  const response=limited(5);
  response.headers.set("x-ratelimit-remaining-requests","0");
  response.headers.set("x-ratelimit-reset-requests","2m3.5s");
  ctx.noteGroq("chat",response);
  assert.equal(vm.runInContext("limits.chat",ctx),223500);
});
test("single Groq profile waits instead of hammering; Pro uses configured alternative",async()=>{
  let now=100000, requests=[];
  const ctx=worker({Date:{now:()=>now},AbortController,setTimeout,clearTimeout,fetch:async url=>{
    requests.push(url);
    return url.includes("groq.com") ? limited(15) : new Response(JSON.stringify({choices:[{message:{content:"done"}}]}));
  }});
  const cfg={isPro:true,apiProfiles:[{id:"g",provider:"groq",apiKey:"mock"}]};
  const run=()=>ctx.callLlmRaw(cfg,{systemPrompt:"test",userContent:"test"});
  assert.equal((await run()).status,429);
  assert.equal((await run()).retryAfterMs,15000);
  assert.equal(requests.length,1);
  cfg.apiProfiles.push({id:"a",provider:"openai",apiKey:"mock2"});
  assert.equal((await run()).provider,"openai");
  assert.equal(requests.length,2);
  now+=16000;
  assert.equal((await run()).provider,"openai");
  assert.equal(requests.length,4);
});
test("Whisper retries after cooldown, keeps newest pending chunk and cancels on stop",async()=>{
  let now=100000,timer,requests=[];
  const ctx=worker({atob,Date:{now:()=>now},setTimeout:(fn,ms)=>timer={fn,ms},clearTimeout:()=>timer=null});
  ctx.chrome.tabs.sendMessage=async()=>({ok:true});
  ctx.getSettings=async()=>({apiProfiles:[{provider:"groq",apiKey:"mock"}]});
  ctx.transcribeWithGroq=async(key,bytes)=>{
    requests.push(bytes[0]);
    ctx.noteGroq("asr",limited(10));
    return {status:429};
  };
  vm.runInContext("whisperTabId=9; liveDocument='doc'",ctx);
  await ctx.handleAsrChunk(9,"AQ==");
  await new Promise(setImmediate);
  assert.equal(timer.ms,10000);
  await ctx.handleAsrChunk(9,"Ag==");
  await ctx.handleAsrChunk(9,"Aw==");
  assert.deepEqual(requests,[1]);
  now+=10000; timer.fn();
  await new Promise(setImmediate);
  assert.deepEqual(requests,[1,3]);
  await ctx.stopWhisper();
  assert.equal(timer,null);
});
test("live cache is session-only and repeated speech uses one chat call", async()=>{
  let calls=0;
  const ctx=worker();
  vm.runInContext("whisperTabId=8; liveDocument='doc'",ctx);
  ctx.chrome.tabs.sendMessage=async()=>({shown:true});
  ctx.getSettings=async()=>({apiProfiles:[{provider:"groq",apiKey:"mock"}]});
  ctx.streamTranslateWithGroq=async()=>{calls++;return {ok:true,text:"Xin chào"}};
  for (const n of [1,2]) await ctx.translateAndDisplayLive(8,n,"Hello there","en");
  assert.equal(calls,1);
  await ctx.stopWhisper();
  assert.equal(vm.runInContext("liveCache.size",ctx),0);
});
test("direct capture lowers first and continuous latency while respecting pacing",()=>{
  const ctx=vm.createContext({setInterval(){},chrome:{runtime:{onMessage:event}}});
  vm.runInContext(require("node:fs").readFileSync(__dirname+"/../extension/offscreen/offscreen.js","utf8"),ctx);
  assert.equal(ctx.shouldFlush(true,1.1,1,true),false);
  assert.equal(ctx.shouldFlush(true,1.2,0.19,true),true);
  assert.equal(ctx.shouldFlush(true,2.2,0,true),true);
  assert.equal(ctx.shouldFlush(true,4.09,1),false);
  assert.equal(ctx.shouldFlush(true,4.1,0.2),true);
  assert.equal(ctx.shouldFlush(true,4.5,0),true);
  assert.equal(ctx.shouldFlush(false,3,0),true);
});

test("streaming 429 blocks duplicate Groq calls but allows an independent Whisper request", async()=>{
  let calls=[];
  const ctx=worker({fetch:async url=>{calls.push(url);return limited(30)},Blob,FormData});
  const cfg={isPro:true,apiProfiles:[{id:"a",provider:"gemini",apiKey:"gsk_test"}]};
  assert.equal(ctx.resolveProfileConfig(cfg.apiProfiles[0]).provider,"groq");
  const res=await ctx.streamTranslateWithGroq("gsk_test",1,1,"Hello world","vi",cfg);
  assert.equal(res.status,429);
  assert.equal((await ctx.callLlmRaw(cfg,{systemPrompt:"",userContent:""})).status,429);
  assert.equal(calls.length,1);
  assert.equal((await ctx.transcribeWithGroq("gsk_test",new Uint8Array(8))).status,429);
  assert.equal(calls.length,2);
});
test("continuous input obeys Whisper pacing even when network calls resolve immediately",async()=>{
  let timer,now=100000,count=0;
  const ctx=worker({Date:{now:()=>now},atob,setTimeout:(fn,ms)=>timer={fn,ms}});
  vm.runInContext("whisperTabId=1; liveDocument='doc'",ctx);
  ctx.chrome.tabs.sendMessage=async()=>({});
  ctx.getSettings=async()=>({apiProfiles:[{provider:"groq",apiKey:"mock"}]});
  ctx.transcribeWithGroq=async()=>{count++;return {ok:true,text:"",language:"en"}};
  await ctx.handleAsrChunk(1,"AQ==");
  await ctx.handleAsrChunk(1,"Ag==");
  assert.equal(count,1);
  assert.equal(timer.ms,4100);
  now+=timer.ms;timer.fn();
  await new Promise(setImmediate);
  assert.equal(count,2);
});

test("Whisper segments scale to the actual playback interval and clamp to the end",()=>{
  const ctx=worker();
  const items=ctx.timedItems({start:30,end:38,duration:4},"test",[
    {start:0.5,end:1.5,text:"one"},{start:1.5,end:4.2,text:"two"}]);
  assert.equal(items[0].start_ms,31000);
  assert.equal(items[0].end_ms,33000);
  assert.equal(items[1].end_ms,38000);
});
test("media clock respects pauses, offsets, seek invalidation and changed speed",()=>{
  let tick, shown=[], events={}, requests=[];
  const ctx=vm.createContext({window:{SubVideoOverlay:{setSubtitle:x=>shown.push(x),clearStatus(){}}},
    setInterval:f=>{tick=f;return 1},clearInterval(){},AbortController,URL});
  vm.runInContext(read("timing"),ctx);
  const video={paused:false,playbackRate:1,currentTime:1,addEventListener:(k,f)=>events[k]=f};
  const clock=ctx.window.SubVideoTiming.create({settings:()=>({enabled:true,offsetMs:100}),live:()=>true,
    send:m=>requests.push(m),render(){},speak(){}});
  clock.bind(video);
  clock.state(true,"local");
  const data={epoch:1,cues:[{start:2,end:3,vi:"A"},{start:3,end:4,vi:"B"}]};
  clock.receive(data);
  assert.equal(shown.length,0);
  video.currentTime=2.12;tick();
  assert.equal(shown.at(-1),"A");
  video.paused=true;events.pause();tick();tick();
  assert.equal(shown.at(-1),"A");
  video.paused=false;
  video.currentTime=3.1;tick();
  assert.equal(shown.at(-1),"B");
  events.seeking();video.currentTime=9;events.seeked();
  assert.equal(shown.at(-1),"");
  assert.equal(clock.receive(data),false);
  assert.equal(clock.direct({epoch:1}),false);
  video.playbackRate=2;events.ratechange();
  assert.equal(clock.receive({...data,epoch:2}),false);
  assert.equal(clock.direct({epoch:3,vi:"demo"}),true);
  assert.equal(requests.filter(m=>m.type==="SV_SHOWN").length,2);
});
test("no pre-read on cross-origin, blob, live, encrypted or data saver media",()=>{
  const ctx=vm.createContext({window:{},URL,location:{origin:"https://example.org"},
    navigator:{connection:{}},MediaRecorder:{isTypeSupported:()=>true}});
  vm.runInContext(read("timing"),ctx);
  const check=ctx.window.SubVideoTiming.canRead;
  const v={currentSrc:"https://example.org/a.mp4",duration:100,currentTime:5,playbackRate:1};
  assert.equal(check(v),true);
  for (const patch of [{currentSrc:"blob:https://example.org/123"},{duration:Infinity},
    {currentSrc:"https://other.example/a.mp4"},{mediaKeys:{}}]) assert.equal(check({...v,...patch}),false);
  ctx.navigator.connection.saveData=true;
  assert.equal(check(v),false);
});
test("clock sampling across playback speeds and uneven frame cadence",()=>{
  const ctx=vm.createContext({window:{},URL});
  vm.runInContext(read("timing"),ctx);
  const cues=Array.from({length:50},(_,i)=>({start:i+0.073,end:i+0.91}));
  const lags=[];
  for (const rate of [0.5,1,1.25,1.5,2]) {
    let prev;
    for(let n=0,ms=0;ms*rate<50000;n++,ms+=[48,50,55,49,52][n%5]){
      const t=ms*rate/1000, current=ctx.window.SubVideoTiming.at(cues,t);
      if(current && current!==prev) lags.push(Math.round(1000*(t-current.start)));
      prev=current;
    }
  }
  assert.equal(lags.length,250);
  assert.ok(Math.max(...lags)<=110);
  console.log("Simulated clock: 250 cues, max ms",Math.max(...lags),"mean ms",lags.reduce((a,b)=>a+b)/lags.length);
});
