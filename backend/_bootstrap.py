"""
极简 .env 加载器（无第三方依赖）。

在 auth / app 等模块**最先**导入，把 backend/.env 里的键值读进 os.environ。
用 setdefault：真实环境变量优先，.env 只作缺省回落。
硬约束：只读不写；.env 已被 .gitignore 覆盖，绝不进仓库。
"""
from __future__ import annotations

import os
from pathlib import Path

_ENV_PATH = Path(__file__).resolve().parent / ".env"


def load() -> None:
    if not _ENV_PATH.exists():
        return
    for raw in _ENV_PATH.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, val = line.split("=", 1)
        key = key.strip()
        val = val.strip().strip('"').strip("'")
        if key:
            os.environ.setdefault(key, val)


load()
