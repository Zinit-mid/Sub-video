"""Play generated audio in a fresh Chrome instance. No external API or credentials."""
import io, math, os, struct, subprocess, tempfile, threading, wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote

page = b"""<video src="/tone.wav" controls></video>
<script src="/timing.js"></script><script>
const v=document.querySelector("video");
let done=false, clock;
const finish=result=>{
  if(done)return;
  done=true;
  fetch('/result/'+encodeURIComponent(result));
};
window.onerror=msg=>finish('ERROR '+msg);
window.SubVideoOverlay={
  clearStatus(){},
  setSubtitle(text) {
    if (text==="test") {
      const lag=v.currentTime-target;
      finish(lag>=0 && lag<0.35?"PASS media lag ms="+Math.round(lag*1000):"late "+lag);
    }
    return true;
  }
};
let target;
async function send(msg) {
  if(msg.type!=="SV_AHEAD" || target!==undefined)return;
  const bytes=Uint8Array.from(atob(msg.wavBase64),x=>x.charCodeAt(0));
  const decoded=await new AudioContext().decodeAudioData(bytes.buffer);
  if (decoded.duration<3 || !decoded.getChannelData(0).some(x=>Math.abs(x)>0.01))
    return finish("empty audio");
  target=v.currentTime+0.6;
  if (msg.end<target || msg.start>target) return finish("no lead "+msg.end+" vs "+target);
  clock.receive({epoch:msg.epoch,cues:[{start:target,end:target+1,vi:"test"}]});
}
v.play().then(()=>{
  clock=SubVideoTiming.create({render(){},send,live:()=>true,settings:()=>({enabled:true}),speak(){}});
  clock.bind(v);
  clock.state(true,"groq");
}).catch(e=>finish(String(e)));
setTimeout(()=>finish("timeout ready="+v.readyState+" t="+v.currentTime),16000);
</script>"""
buf=io.BytesIO()
with wave.open(buf,"wb") as out:
    out.setparams((1,2,16000,0,"NONE",""))
    out.writeframes(b"".join(struct.pack("<h",int(9000*math.sin(i*math.pi/20))) for i in range(16000))*28)
files={"/":("text/html",page),"/tone.wav":("audio/wav",buf.getvalue()),
       "/timing.js":("text/javascript",Path("extension/src/timing.js").read_bytes())}
finished=threading.Event()
results=[]
class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path.startswith("/result/"):
            results.append(unquote(self.path[8:]))
            self.send_response(204)
            self.end_headers()
            finished.set()
            return
        if self.path not in files:
            self.send_error(404)
            return
        mime,data=files[self.path]
        partial=self.headers.get("Range")
        self.send_response(206 if partial else 200)
        if partial:
            start=int(partial.split("=")[1].split("-")[0] or 0)
            self.send_header("Content-Range",f"bytes {start}-{len(data)-1}/{len(data)}")
            data=data[start:]
        self.send_header("Content-Type",mime)
        self.send_header("Accept-Ranges","bytes")
        self.send_header("Content-Length",str(len(data)))
        self.end_headers()
        self.wfile.write(data)

def find_chrome() -> Path:
    import shutil
    candidates = []
    pf = os.environ.get("ProgramFiles")
    if pf:
        candidates.append(Path(pf) / "Google/Chrome/Application/chrome.exe")
    for bin_name in ("google-chrome", "chromium", "chromium-browser", "chrome"):
        found = shutil.which(bin_name)
        if found:
            candidates.append(Path(found))
    for path in candidates:
        if path.exists():
            return path
    raise FileNotFoundError("Chrome/Chromium binary not found on this system.")


def main() -> None:
    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as profile:
            chrome = find_chrome()
            proc = subprocess.Popen(
                [
                    str(chrome),
                    "--headless",
                    "--disable-gpu",
                    "--no-first-run",
                    "--mute-audio",
                    "--autoplay-policy=no-user-gesture-required",
                    "--user-data-dir=" + profile,
                    f"http://127.0.0.1:{server.server_port}/",
                ],
                stderr=subprocess.DEVNULL,
            )
            try:
                if not finished.wait(25):
                    raise RuntimeError("Chrome fixture did not finish")
                print(results[0])
                if not results[0].startswith("PASS"):
                    raise RuntimeError(results[0])
            finally:
                proc.terminate()
                proc.wait(timeout=10)
                server.shutdown()


if __name__ == "__main__":
    main()
