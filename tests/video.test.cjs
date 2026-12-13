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
