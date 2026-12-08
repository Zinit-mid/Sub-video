#!/usr/bin/env python3
"""
Bước 2 — Đo tốc độ dịch (LLM API), tốc độ tạo giọng (VieNeu-TTS) và VRAM/RAM
cho 1 phút phụ đề mẫu trên máy Windows/Linux/macOS.

Không dùng thư viện bên ngoài cho phần HTTP (chỉ dùng stdlib);
phần TTS dùng gói `vieneu` (Apache-2.0).
"""

from __future__ import annotations

import argparse
import ctypes
import json
import os
import platform
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parent
SAMPLE_FILE = ROOT_DIR / "sample_1min.json"
OUT_DIR = ROOT_DIR / "out"

# Mặc định dùng endpoint tương thích OpenAI của Google Gemini (có thể đổi sang Groq, OpenAI, DeepSeek, OpenRouter...)
DEFAULT_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/openai"
DEFAULT_MODEL = "gemini-2.5-flash-lite"


def get_ram_info_mb() -> tuple[int | None, int | None]:
    """Trả về (total_ram_mb, avail_ram_mb) không cần psutil."""
    system = platform.system()
    if system == "Windows":
        try:
            class MEMORYSTATUSEX(ctypes.Structure):
                _fields_ = [
                    ("dwLength", ctypes.c_ulong),
                    ("dwMemoryLoad", ctypes.c_ulong),
                    ("ullTotalPhys", ctypes.c_ulonglong),
                    ("ullAvailPhys", ctypes.c_ulonglong),
                    ("ullTotalPageFile", ctypes.c_ulonglong),
                    ("ullAvailPageFile", ctypes.c_ulonglong),
                    ("ullTotalVirtual", ctypes.c_ulonglong),
                    ("ullAvailVirtual", ctypes.c_ulonglong),
                    ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
                ]

            stat = MEMORYSTATUSEX()
            stat.dwLength = ctypes.sizeof(MEMORYSTATUSEX)
            if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(stat)):
                return (
                    int(stat.ullTotalPhys // (1024 * 1024)),
                    int(stat.ullAvailPhys // (1024 * 1024)),
                )
        except Exception:
            return None, None
    elif system == "Linux":
        try:
            meminfo: dict[str, int] = {}
            with open("/proc/meminfo", "r", encoding="utf-8") as f:
                for line in f:
                    parts = line.split()
                    if len(parts) >= 2:
                        meminfo[parts[0].rstrip(":")] = int(parts[1])
            total = meminfo.get("MemTotal")
            avail = meminfo.get("MemAvailable")
            return (total // 1024 if total else None, avail // 1024 if avail else None)
        except Exception:
            return None, None
    return None, None


def get_process_rss_mb() -> float | None:
    """Đo RAM tiến trình Python hiện tại (MB)."""
    system = platform.system()
    if system == "Windows":
        try:
            class PROCESS_MEMORY_COUNTERS(ctypes.Structure):
                _fields_ = [
                    ("cb", ctypes.c_ulong),
                    ("PageFaultCount", ctypes.c_ulong),
                    ("PeakWorkingSetSize", ctypes.c_size_t),
                    ("WorkingSetSize", ctypes.c_size_t),
                    ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                    ("PagefileUsage", ctypes.c_size_t),
                    ("PeakPagefileUsage", ctypes.c_size_t),
                ]

            counters = PROCESS_MEMORY_COUNTERS()
            counters.cb = ctypes.sizeof(PROCESS_MEMORY_COUNTERS)
            handle = ctypes.windll.kernel32.GetCurrentProcess()
            if ctypes.windll.psapi.GetProcessMemoryInfo(handle, ctypes.byref(counters), counters.cb):
                return counters.WorkingSetSize / (1024 * 1024)
        except Exception:
            return None
    else:
        try:
            import resource

            rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
            # Linux: KB; macOS: bytes
            if system == "Darwin":
                return rss / (1024 * 1024)
            return rss / 1024.0
        except Exception:
            return None
    return None


def query_nvidia_smi() -> list[dict[str, Any]]:
    """Lấy danh sách GPU NVIDIA và VRAM (MB) qua nvidia-smi."""
    try:
        proc = subprocess.run(
            [
                "nvidia-smi",
                "--query-gpu=name,memory.total,memory.used,memory.free",
                "--format=csv,noheader,nounits",
            ],
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
        if proc.returncode != 0:
            return []
        gpus: list[dict[str, Any]] = []
        for line in proc.stdout.strip().splitlines():
            parts = [p.strip() for p in line.split(",")]
            if len(parts) >= 4:
                gpus.append(
                    {
                        "name": parts[0],
                        "total_mb": int(float(parts[1])),
                        "used_mb": int(float(parts[2])),
                        "free_mb": int(float(parts[3])),
                    }
                )
        return gpus
    except FileNotFoundError:
        return []
    except Exception:
        return []


def print_system_info() -> list[dict[str, Any]]:
    print("=== 1. THÔNG TIN HỆ THỐNG & VRAM ===")
    print(f"- Hệ điều hành : {platform.system()} {platform.release()} ({platform.machine()})")
    print(f"- Python       : {sys.version.split()[0]}")
    print(f"- CPU          : {platform.processor() or 'Không rõ'} ({os.cpu_count()} luồng)")
    total_ram, avail_ram = get_ram_info_mb()
    if total_ram is not None:
        print(f"- RAM          : {total_ram / 1024:.1f} GB (còn trống ~{avail_ram / 1024:.1f} GB)")

    gpus = query_nvidia_smi()
    if gpus:
        for i, gpu in enumerate(gpus):
            print(
                f"- GPU [{i}]      : {gpu['name']} | VRAM: {gpu['used_mb']} / {gpu['total_mb']} MB "
                f"(trống {gpu['free_mb']} MB)"
            )
    else:
        print("- GPU NVIDIA   : Không phát hiện nvidia-smi (sẽ chạy VieNeu-TTS trên CPU ONNX, 0 MB VRAM)")
    print()
    return gpus


def call_openai_compatible(
    base_url: str,
    api_key: str,
    model: str,
    messages: list[dict[str, str]],
    timeout_sec: int = 60,
) -> tuple[str, dict[str, Any]]:
    url = base_url.rstrip("/")
    if not url.endswith("/chat/completions"):
        url = f"{url}/chat/completions"

    payload = {
        "model": model,
        "temperature": 0.2,
        "messages": messages,
    }
    body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
            "User-Agent": "SubVideo-Benchmark/0.1",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
            raw = resp.read().decode("utf-8")
    except urllib.error.HTTPError as e:
        err_body = e.read().decode("utf-8", errors="replace")[:400]
        raise RuntimeError(f"HTTP {e.code} từ API dịch: {err_body}") from e
    except urllib.error.URLError as e:
        raise RuntimeError(f"Không kết nối được API dịch: {e.reason}") from e

    data = json.loads(raw)
    content = data["choices"][0]["message"]["content"]
    usage = data.get("usage", {})
    return content, usage


def parse_json_array(text: str) -> list[dict[str, Any]]:
    cleaned = text.strip()
    fence = re.search(r"```(?:json)?\s*([\s\S]*?)```", cleaned)
    if fence:
        cleaned = fence.group(1).strip()
    parsed = json.loads(cleaned)
    if isinstance(parsed, dict) and "items" in parsed:
        parsed = parsed["items"]
    if not isinstance(parsed, list):
        raise ValueError("Phản hồi không phải mảng JSON.")
    return parsed


def benchmark_translation(
    sample: dict[str, Any],
    base_url: str,
    api_key: str,
    model: str,
    batch_size: int = 6,
) -> tuple[list[str], dict[str, Any]]:
    print("=== 2. ĐO TỐC ĐỘ DỊCH 1 PHÚT PHỤ ĐỀ (LLM API) ===")
    sentences = sample["sentences"]
    title = sample["video_title"]
    glossary = sample["glossary"]

    if not api_key:
        print(
            "- Bỏ qua gọi API dịch (chưa cung cấp --api-key hoặc biến môi trường TRANSLATE_API_KEY).\n"
            "- Sẽ dùng sẵn 12 câu tiếng Việt mẫu (~1 phút) để đo VieNeu-TTS ở bước 3.\n"
        )
        return [s["vi_fallback"] for s in sentences], {"skipped": True}

    print(f"- Endpoint     : {base_url}")
    print(f"- Model        : {model}")
    print(f"- Số câu / lô  : {len(sentences)} câu (lô {batch_size} câu)")

    translated_all: list[str] = []
    context_history: list[str] = []
    total_prompt_tokens = 0
    total_completion_tokens = 0
    batch_times: list[float] = []

    t_total_start = time.perf_counter()

    for offset in range(0, len(sentences), batch_size):
        batch = sentences[offset : offset + batch_size]
        items_payload = []
        for s in batch:
            dur_s = max(1.0, (s["end_ms"] - s["start_ms"]) / 1000.0)
            max_syllables = int(dur_s * 5.2)  # ~5 âm tiết/giây để đọc kịp trong khung thời gian
            items_payload.append(
                {
                    "id": s["id"],
                    "duration_sec": round(dur_s, 1),
                    "max_syllables": max_syllables,
                    "text": s["en"],
                }
            )

        system_prompt = (
            "Bạn là biên dịch viên lồng tiếng Việt cho video YouTube. "
            "Dịch tự nhiên, ngắn gọn để người đọc kịp trong khoảng duration_sec (không vượt quá max_syllables âm tiết). "
            "Giữ nguyên các tên riêng/thuật ngữ trong danh sách glossary. "
            "Chỉ trả về mảng JSON hợp lệ dạng [{\"id\": 1, \"vi\": \"...\"}], không thêm giải thích."
        )
        user_payload = {
            "video_title": title,
            "glossary_keep_original": glossary,
            "previous_vietnamese_context": context_history[-4:],
            "items": items_payload,
        }

        t0 = time.perf_counter()
        raw_text, usage = call_openai_compatible(
            base_url=base_url,
            api_key=api_key,
            model=model,
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": json.dumps(user_payload, ensure_ascii=False)},
            ],
        )
        elapsed = time.perf_counter() - t0
        batch_times.append(elapsed)

        total_prompt_tokens += int(usage.get("prompt_tokens", 0) or 0)
        total_completion_tokens += int(usage.get("completion_tokens", 0) or 0)

        parsed = parse_json_array(raw_text)
        by_id = {int(item["id"]): str(item["vi"]).strip() for item in parsed}

        for s in batch:
            vi_line = by_id.get(s["id"], s["vi_fallback"])
            translated_all.append(vi_line)
            context_history.append(vi_line)

        print(f"  + Lô {offset // batch_size + 1}: {elapsed:.2f}s ({len(batch)} câu)")

    total_time = time.perf_counter() - t_total_start
    joined = " ".join(translated_all)
    kept_terms = [term for term in glossary if term.lower() in joined.lower()]

    print(f"- Tổng thời gian dịch 1 phút : {total_time:.2f}s")
    if total_prompt_tokens or total_completion_tokens:
        print(
            f"- Token sử dụng              : prompt={total_prompt_tokens}, "
            f"completion={total_completion_tokens}"
        )
    print(f"- Glossary giữ nguyên        : {len(kept_terms)}/{len(glossary)} ({', '.join(kept_terms)})")
    print("- Ví dụ 2 câu đầu đã dịch:")
    for line in translated_all[:2]:
        print(f"    \"{line}\"")
    print()

    return translated_all, {
        "skipped": False,
        "total_time_sec": total_time,
        "batch_times": batch_times,
        "prompt_tokens": total_prompt_tokens,
        "completion_tokens": total_completion_tokens,
    }


def benchmark_tts(
    lines: list[str],
    mode: str,
    backend: str,
    precision: str,
    voice: str | None,
    save_wav: bool,
) -> dict[str, Any]:
    print("=== 3. ĐO TỐC ĐỘ ĐỌC 1 PHÚT PHỤ ĐỀ (VIENEU-TTS) & VRAM ===")
    try:
        from vieneu import Vieneu
    except ImportError:
        print(
            "LỖI: Chưa cài gói `vieneu`.\n"
            "  - Chạy CPU (không cần GPU/PyTorch): pip install vieneu\n"
            "  - Chạy GPU NVIDIA (CUDA): cài PyTorch CUDA trước rồi pip install vieneu\n"
        )
        return {"error": "vieneu_not_installed"}

    gpus_before = query_nvidia_smi()
    rss_before = get_process_rss_mb()

    init_kwargs: dict[str, Any] = {"mode": mode}
    if backend != "auto":
        init_kwargs["backend"] = backend
    if precision != "fp32" and backend != "torch":
        init_kwargs["precision"] = precision

    print(f"- Cấu hình     : mode={mode}, backend={backend}, precision={precision}")
    t_load0 = time.perf_counter()
    try:
        tts = Vieneu(**init_kwargs)
    except TypeError:
        # Phòng trường hợp phiên bản SDK không nhận một tham số tùy chọn (ví dụ precision)
        fallback_kwargs = {"mode": mode}
        if backend != "auto":
            fallback_kwargs["backend"] = backend
        tts = Vieneu(**fallback_kwargs)
    load_time = time.perf_counter() - t_load0
    print(f"- Thời gian nạp model : {load_time:.2f}s")

    # Kiểm tra giọng đọc
    preset_voices: list[tuple[str, str]] = []
    try:
        preset_voices = list(tts.list_preset_voices())
    except Exception:
        preset_voices = []

    chosen_voice = voice
    if not chosen_voice and preset_voices:
        # Ưu tiên giọng đầu tiên trong danh sách preset của bản SDK đang cài
        first = preset_voices[0]
        chosen_voice = first[1] if isinstance(first, (tuple, list)) and len(first) > 1 else str(first)
    print(f"- Giọng đọc    : {chosen_voice or '(mặc định SDK)'} (tổng {len(preset_voices)} giọng dựng sẵn)")

    sample_rate = 24000 if mode == "v3nano" else 48000
    if hasattr(tts, "sample_rate") and isinstance(getattr(tts, "sample_rate"), int):
        sample_rate = int(getattr(tts, "sample_rate"))

    def synth_one(text: str):
        if chosen_voice:
            return tts.infer(text, voice=chosen_voice)
        return tts.infer(text)

    # Làm nóng (warm-up) 1 câu ngắn để loại trừ chi phí biên dịch graph/session lần đầu
    t_warm0 = time.perf_counter()
    _ = synth_one("Xin chào, kiểm tra tốc độ giọng đọc.")
    warm_time = time.perf_counter() - t_warm0
    print(f"- Làm nóng (warm-up)  : {warm_time:.2f}s")

    # Reset đỉnh VRAM PyTorch nếu đang dùng CUDA
    torch_cuda_active = False
    try:
        import torch

        if torch.cuda.is_available():
            torch.cuda.reset_peak_memory_stats()
            torch_cuda_active = True
    except Exception:
        pass

    if save_wav:
        OUT_DIR.mkdir(parents=True, exist_ok=True)

    total_audio_sec = 0.0
    sentence_times: list[float] = []
    peak_vram_used_mb = 0

    t_synth_start = time.perf_counter()
    for idx, text in enumerate(lines, start=1):
        t0 = time.perf_counter()
        audio = synth_one(text)
        dt = time.perf_counter() - t0
        sentence_times.append(dt)

        dur = len(audio) / float(sample_rate)
        total_audio_sec += dur

        if save_wav and idx <= 2:
            out_path = OUT_DIR / f"sample_{idx:02d}.wav"
            tts.save(audio, str(out_path))

        # Theo dõi VRAM sau vài câu
        if idx in (1, len(lines) // 2, len(lines)):
            gpus_now = query_nvidia_smi()
            if gpus_now:
                peak_vram_used_mb = max(peak_vram_used_mb, gpus_now[0]["used_mb"])

        print(f"  + Câu {idx:02d}/{len(lines)}: tạo {dt:.2f}s -> audio {dur:.2f}s (RTF {dt / max(dur, 0.01):.2f})")

    total_synth_sec = time.perf_counter() - t_synth_start
    rtf = total_synth_sec / max(total_audio_sec, 0.01)

    gpus_after = query_nvidia_smi()
    rss_after = get_process_rss_mb()

    torch_peak_mb: float | None = None
    if torch_cuda_active:
        try:
            import torch

            peak_bytes = torch.cuda.max_memory_allocated()
            if peak_bytes > 0:
                torch_peak_mb = peak_bytes / (1024 * 1024)
        except Exception:
            pass

    print()
    print(f"- Tổng thời lượng audio sinh ra : {total_audio_sec:.1f}s (sample rate {sample_rate} Hz)")
    print(f"- Tổng thời gian tổng hợp (TTS) : {total_synth_sec:.2f}s")
    print(f"- RTF trung bình                : {rtf:.3f} ({1.0 / max(rtf, 1e-6):.2f}x thời gian thực)")

    if torch_peak_mb is not None:
        print(f"- VRAM đỉnh (PyTorch CUDA)      : {torch_peak_mb:.0f} MB")
    if gpus_before and gpus_after:
        delta = max(peak_vram_used_mb, gpus_after[0]["used_mb"]) - gpus_before[0]["used_mb"]
        print(
            f"- VRAM toàn máy (nvidia-smi)    : trước {gpus_before[0]['used_mb']} MB -> "
            f"đỉnh {max(peak_vram_used_mb, gpus_after[0]['used_mb'])} MB "
            f"(tăng ~{max(0, delta)} MB / tổng {gpus_after[0]['total_mb']} MB)"
        )
    if rss_before is not None and rss_after is not None:
        print(f"- RAM tiến trình Python         : {rss_before:.0f} MB -> {rss_after:.0f} MB")
    if save_wav:
        print(f"- Đã lưu 2 file nghe thử tại    : {OUT_DIR}")
    print()

    return {
        "load_time_sec": load_time,
        "warmup_time_sec": warm_time,
        "total_audio_sec": total_audio_sec,
        "total_synth_sec": total_synth_sec,
        "rtf": rtf,
        "torch_peak_vram_mb": torch_peak_mb,
        "sample_rate": sample_rate,
    }


def print_summary(trans_res: dict[str, Any], tts_res: dict[str, Any], precision: str, mode: str) -> None:
    print("=== 4. ĐÁNH GIÁ & ĐỀ XUẤT ===")
    if not trans_res.get("skipped"):
        t_tr = trans_res.get("total_time_sec", 0.0)
        if t_tr <= 12:
            print(f"- Dịch API ({t_tr:.1f}s / 1 phút phụ đề): Rất tốt, thừa sức prefetch 30–60 giây.")
        elif t_tr <= 25:
            print(f"- Dịch API ({t_tr:.1f}s / 1 phút phụ đề): Đủ dùng cho prefetch 30–60 giây.")
        else:
            print(f"- Dịch API ({t_tr:.1f}s / 1 phút phụ đề): Hơi chậm — nên đổi sang model nhẹ/nhanh hơn (vd: gemini-2.5-flash-lite hoặc Groq).")

    if "error" in tts_res:
        print("- VieNeu-TTS: Chưa chạy được, xem hướng dẫn cài đặt ở trên.")
        return

    rtf = tts_res.get("rtf", 99.0)
    if rtf <= 0.45:
        print(f"- VieNeu-TTS (RTF {rtf:.2f}): Rất nhanh, đủ mượt để prefetch 30–60 giây và xử lý tua video nhanh.")
    elif rtf <= 0.75:
        print(f"- VieNeu-TTS (RTF {rtf:.2f}): Đạt yêu cầu chạy thời gian thực kèm bộ đệm 30–60 giây.")
    else:
        print(f"- VieNeu-TTS (RTF {rtf:.2f}): Hơi chậm so với thời gian thực!")
        if mode == "v3turbo" and precision == "fp32":
            print("  -> Gợi ý 1: Thử chạy lại với `--precision int8` (CPU ONNX, nhanh hơn ~1,5–2x nếu CPU hỗ trợ VNNI).")
            print("  -> Gợi ý 2: Nếu có GPU NVIDIA, cài PyTorch CUDA để chạy GPU (RTF thường < 0.1).")
            print("  -> Gợi ý 3: Nếu CPU vẫn chậm, thử `--mode v3nano` (nhanh hơn ~3x, đổi lại chất lượng 24 kHz thấp hơn).")
        elif mode == "v3turbo":
            print("  -> Gợi ý: Thử `--mode v3nano` hoặc cài PyTorch CUDA nếu máy có GPU NVIDIA.")


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")

    parser = argparse.ArgumentParser(
        description="Đo tốc độ dịch API, tốc độ đọc VieNeu-TTS và VRAM/RAM cho 1 phút phụ đề mẫu."
    )
    parser.add_argument("--api-key", default=os.environ.get("TRANSLATE_API_KEY", ""), help="API key dịch (hoặc đặt biến TRANSLATE_API_KEY)")
    parser.add_argument("--base-url", default=os.environ.get("TRANSLATE_BASE_URL", DEFAULT_BASE_URL), help="Base URL tương thích OpenAI")
    parser.add_argument("--model", default=os.environ.get("TRANSLATE_MODEL", DEFAULT_MODEL), help="Tên model dịch")
    parser.add_argument("--mode", default="v3turbo", choices=["v3turbo", "v3nano"], help="Chế độ VieNeu-TTS")
    parser.add_argument("--backend", default="auto", choices=["auto", "onnx", "torch"], help="Backend VieNeu-TTS")
    parser.add_argument("--precision", default="fp32", choices=["fp32", "int8"], help="Độ chính xác CPU/ONNX")
    parser.add_argument("--voice", default=None, help="Tên giọng đọc preset (mặc định dùng giọng đầu tiên của SDK)")
    parser.add_argument("--skip-tts", action="store_true", help="Chỉ đo hệ thống & dịch API, bỏ qua TTS")
    parser.add_argument("--no-save-wav", action="store_true", help="Không lưu file WAV nghe thử")
    args = parser.parse_args()

    if not SAMPLE_FILE.exists():
        print(f"Không tìm thấy tệp mẫu: {SAMPLE_FILE}", file=sys.stderr)
        return 1

    sample = json.loads(SAMPLE_FILE.read_text(encoding="utf-8"))

    print_system_info()
    lines, trans_res = benchmark_translation(
        sample=sample,
        base_url=args.base_url,
        api_key=args.api_key,
        model=args.model,
    )

    if args.skip_tts:
        print("=== 3. BỎ QUA VIENEU-TTS (--skip-tts) ===\n")
        return 0

    tts_res = benchmark_tts(
        lines=lines,
        mode=args.mode,
        backend=args.backend,
        precision=args.precision,
        voice=args.voice,
        save_wav=not args.no_save_wav,
    )
    print_summary(trans_res, tts_res, args.precision, args.mode)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
