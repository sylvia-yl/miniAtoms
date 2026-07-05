"""
demo 轻量生成路径（API_CONTRACT.md §1）。

约束：
- 不 hire 完整团队、不跑全 SOP，只做一次 LLM 流式调用直出自包含 index.html。
- system prompt 强约束模型只输出单文件 HTML，不用 Markdown 代码围栏。
- 服务端负责清洗：剥离 ``` 围栏，截取 <!doctype html> ... </html>。
"""
from __future__ import annotations

import re
from typing import AsyncIterator

from openai import AsyncOpenAI

from config import get_llm_config

SYSTEM_PROMPT = (
    "你是一个前端代码生成器。"
    "只输出一个自包含的单文件 index.html：把所有 CSS 和 JS 都内联在这一个 HTML 文件里，"
    "不要引用任何外部资源（不要用 CDN 链接、外部字体、外部图片 URL 等）。"
    "直接输出 HTML 源码本身，不要使用 Markdown 代码围栏（不要出现 ``` 或 ```html），"
    "不要输出任何解释性文字或前后缀说明，第一行必须是 <!doctype html>，"
    "最后一行必须是 </html>。"
)


async def stream_demo(prompt: str) -> AsyncIterator[str]:
    """调用 Moonshot(Kimi) 做一次流式 chat completion，逐 chunk yield 文本增量。"""
    cfg = get_llm_config()
    client = AsyncOpenAI(api_key=cfg.api_key, base_url=cfg.base_url)
    stream = await client.chat.completions.create(
        model=cfg.model,
        messages=[
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": prompt},
        ],
        stream=True,
        temperature=0.3,
        # Moonshot 不指定时默认 max_tokens=1024，会截断俄罗斯方块这类较大应用。
        # moonshot-v1-32k 允许更大的补全长度，这里放宽到 8192。
        max_tokens=8192,
    )
    async for chunk in stream:
        if not chunk.choices:
            continue
        delta = chunk.choices[0].delta
        text = getattr(delta, "content", None)
        if text:
            yield text


_CODE_FENCE_RE = re.compile(r"```[a-zA-Z]*")


def clean_html(raw: str) -> str:
    """剥离 Markdown 代码围栏，截取 <!doctype html> 到 </html> 之间的内容。"""
    text = _CODE_FENCE_RE.sub("", raw)
    text = text.replace("```", "")

    lower = text.lower()
    start = lower.find("<!doctype html")
    if start == -1:
        start = lower.find("<html")
    end = lower.rfind("</html>")

    if start != -1 and end != -1:
        end += len("</html>")
        return text[start:end].strip()

    # 兜底：找不到明确边界时，返回去除围栏后的全文，避免前端拿到空字符串。
    return text.strip()
