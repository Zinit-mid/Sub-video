"""Gọi LLM API tương thích chuẩn OpenAI để dịch gọn phụ đề theo ngữ cảnh và glossary."""

from __future__ import annotations

import asyncio
import json
import re
from typing import Any

import httpx

from .config import Settings


class TranslationError(RuntimeError):
    """Lỗi rõ ràng trả về cho tiện ích hiển thị."""

    def __init__(self, message: str, status_code: int = 502) -> None:
        super().__init__(message)
        self.status_code = status_code


def _extract_json_array(raw: str) -> list[dict[str, Any]]:
    text = raw.strip()
    fence = re.search(r"```(?:json)?\s*([\s\S]*?)```", text)
    if fence:
        text = fence.group(1).strip()

    try:
        parsed = json.loads(text)
    except json.JSONDecodeError:
        # Thử tách đoạn mảng [...] nếu model thêm câu dẫn ngắn bên ngoài
        bracket = re.search(r"\[[\s\S]*\]", text)
        if not bracket:
            raise
        parsed = json.loads(bracket.group(0))

    if isinstance(parsed, dict) and isinstance(parsed.get("items"), list):
        parsed = parsed["items"]
    if not isinstance(parsed, list):
        raise ValueError("Phản hồi API không phải mảng JSON.")
    return parsed


class TranslatorClient:
    def __init__(self, settings: Settings) -> None:
        self._settings = settings
        self._client = httpx.AsyncClient(timeout=httpx.Timeout(45.0, connect=10.0))

    async def close(self) -> None:
        await self._client.aclose()

    def is_configured(self) -> bool:
        return bool(self._settings.translate_api_key and self._settings.translate_base_url)

    async def translate_batch(
        self,
        *,
        video_title: str,
        source_lang: str,
        glossary: list[str],
        previous_context: list[str],
        items: list[dict[str, Any]],
    ) -> tuple[dict[int, str], dict[str, Any]]:
        if not self.is_configured():
            raise TranslationError(
                "Chưa cấu hình TRANSLATE_API_KEY trong server/.env.",
                status_code=503,
            )

        url = self._settings.translate_base_url.rstrip("/")
        if not url.endswith("/chat/completions"):
            url = f"{url}/chat/completions"

        prompt_items = []
        for item in items:
            dur_sec = max(1.0, (int(item["end_ms"]) - int(item["start_ms"])) / 1000.0)
            # Ngân sách ~4.8 âm tiết/giây để đọc kịp và không vượt quá tốc độ tăng tốc 1.3x
            max_syllables = max(5, round(dur_sec * 4.8))
            prompt_items.append(
                {
                    "id": int(item["id"]),
                    "duration_sec": round(dur_sec, 1),
                    "max_syllables": max_syllables,
                    "text": str(item["text"]),
                }
            )

        system_prompt = (
            "Bạn là biên dịch viên lồng tiếng Việt chuyên nghiệp cho video YouTube. "
            "Nhiệm vụ: dịch các câu phụ đề sang tiếng Việt tự nhiên, dễ nghe, ngắn gọn để người đọc kịp trong khung thời gian duration_sec "
            "(cố gắng không vượt quá max_syllables âm tiết). "
            "Quy tắc bắt buộc:\n"
            "1. Dùng video_title và previous_vietnamese_context để giữ nhất quán đại từ xưng hô, ngữ cảnh và thuật ngữ.\n"
            "2. Giữ nguyên chính tả các tên riêng và thuật ngữ trong glossary_keep_original.\n"
            "3. Giữ đúng số lượng và id từng mục, không gộp hay bỏ sót.\n"
            '4. Chỉ trả về mảng JSON hợp lệ dạng [{"id": 1, "vi": "..."}], không kèm giải thích hay markdown thừa.'
        )

        user_payload = {
            "video_title": video_title[:200],
            "source_lang": source_lang,
            "glossary_keep_original": [g.strip() for g in glossary if g.strip()][:80],
            "previous_vietnamese_context": [c.strip() for c in previous_context[-5:] if c.strip()],
            "items": prompt_items,
        }

        body = {
            "model": self._settings.translate_model,
            "temperature": 0.2,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": json.dumps(user_payload, ensure_ascii=False)},
            ],
        }

        headers = {
            "Content-Type": "application/json",
            "Authorization": f"Bearer {self._settings.translate_api_key}",
        }

        last_error: TranslationError | None = None
        for attempt in range(2):
            try:
                resp = await self._client.post(url, headers=headers, json=body)
            except httpx.TimeoutException as exc:
                last_error = TranslationError("API dịch phản hồi quá lâu (timeout).", status_code=504)
                if attempt == 0:
                    await asyncio.sleep(1.0)
                    continue
                raise last_error from exc
            except httpx.HTTPError as exc:
                raise TranslationError(
                    "Không kết nối được tới API dịch. Kiểm tra mạng hoặc TRANSLATE_BASE_URL.",
                    status_code=502,
                ) from exc

            if resp.status_code in (401, 403):
                raise TranslationError(
                    "API key dịch không hợp lệ hoặc không có quyền dùng model đã chọn.",
                    status_code=502,
                )
            if resp.status_code == 429:
                last_error = TranslationError(
                    "API dịch chạm giới hạn tốc độ (HTTP 429). Đang tạm dừng ngắn.",
                    status_code=429,
                )
                if attempt == 0:
                    await asyncio.sleep(2.0)
                    continue
                raise last_error
            if resp.status_code >= 500:
                last_error = TranslationError(
                    f"Máy chủ API dịch gặp lỗi (HTTP {resp.status_code}).",
                    status_code=502,
                )
                if attempt == 0:
                    await asyncio.sleep(1.0)
                    continue
                raise last_error
            if resp.status_code >= 400:
                detail = resp.text[:200].replace("\n", " ")
                raise TranslationError(
                    f"API dịch từ chối yêu cầu (HTTP {resp.status_code}): {detail}",
                    status_code=502,
                )

            try:
                data = resp.json()
                content = data["choices"][0]["message"]["content"]
                parsed = _extract_json_array(content)
            except Exception as exc:
                last_error = TranslationError(
                    "Phản hồi từ API dịch không đúng định dạng JSON.",
                    status_code=502,
                )
                if attempt == 0:
                    continue
                raise last_error from exc

            by_id: dict[int, str] = {}
            for entry in parsed:
                if isinstance(entry, dict) and "id" in entry and "vi" in entry:
                    try:
                        by_id[int(entry["id"])] = str(entry["vi"]).strip()
                    except (TypeError, ValueError):
                        continue

            if not by_id and attempt == 0:
                continue

            usage = data.get("usage") if isinstance(data, dict) else {}
            return by_id, (usage if isinstance(usage, dict) else {})

        raise last_error or TranslationError("Không dịch được lô phụ đề.", status_code=502)
