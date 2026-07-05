"""
LLM 配置读取：api_key / base_url / model。

优先级：
  1. 环境变量 MOONSHOT_API_KEY（生产/CI 应该这样配置）。
  2. 本地开发回落：解析 MetaGPT 既有的 config/config2.yaml（其中已配好 Moonshot key）。

硬约束：这里只是"读取"，绝不把任何 key 写回/写入 miniAtoms 仓库的任何文件。
"""
from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

import yaml

BACKEND_DIR = Path(__file__).resolve().parent
# miniAtoms/backend -> miniAtoms -> projects -> MetaGPT/config/config2.yaml
DEFAULT_METAGPT_CONFIG_PATH = BACKEND_DIR.parent.parent / "MetaGPT" / "config" / "config2.yaml"

DEFAULT_MODEL = "moonshot-v1-32k"
DEFAULT_BASE_URL = "https://api.moonshot.cn/v1"


@dataclass
class LLMConfig:
    api_key: str
    base_url: str
    model: str


def _load_metagpt_llm_section() -> dict:
    """尝试读取 MetaGPT config2.yaml 的 llm 段，读不到就返回空 dict（不抛错）。"""
    config_path = Path(os.environ.get("METAGPT_CONFIG_PATH", str(DEFAULT_METAGPT_CONFIG_PATH)))
    if not config_path.exists():
        return {}
    try:
        with config_path.open("r", encoding="utf-8") as f:
            data = yaml.safe_load(f) or {}
    except Exception:
        return {}
    return data.get("llm") or {}


def get_llm_config() -> LLMConfig:
    """返回本次请求要用的 LLM 配置。env 优先，本地回落 MetaGPT config2.yaml。"""
    api_key = os.environ.get("MOONSHOT_API_KEY")
    fallback: dict = {}
    if not api_key:
        fallback = _load_metagpt_llm_section()
        api_key = fallback.get("api_key")

    if not api_key:
        raise RuntimeError(
            "未找到可用的 Moonshot API key：请设置环境变量 MOONSHOT_API_KEY，"
            f"或确保 {DEFAULT_METAGPT_CONFIG_PATH} 存在且包含 llm.api_key。"
        )

    model = os.environ.get("MOONSHOT_MODEL") or fallback.get("model") or DEFAULT_MODEL
    base_url = os.environ.get("MOONSHOT_BASE_URL") or fallback.get("base_url") or DEFAULT_BASE_URL
    return LLMConfig(api_key=api_key, base_url=base_url, model=model)
