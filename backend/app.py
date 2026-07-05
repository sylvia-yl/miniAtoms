"""
FastAPI 入口：miniAtoms backend。

严格遵循 docs/API_CONTRACT.md：
  - GET  /api/health    ⭐  stage_support=[product,architect,code]
  - POST /api/estimate  ⭐
  - POST /api/generate  ⭐（SSE 流式，MetaGPT 多智能体混合链 product→architect→code）
  - POST /api/auth/login       ⭐v0.1 登录（写死 user/123，签发 JWT）
  - GET/POST/DELETE /api/apps  ⭐v0.1 作品库（SQLite 持久化，require_auth）
"""
from __future__ import annotations

import _bootstrap  # noqa: F401  # 先加载 backend/.env 到 os.environ
import asyncio
import json
import logging
import os
import time
from collections import defaultdict
from typing import Optional

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from sse_starlette.sse import EventSourceResponse

from auth import (
    DEMO_PASSWORD,
    DEMO_USER,
    DEMO_USERNAME,
    make_token,
    require_auth,
)
from engine.production import run_multiagent
from store import create_app, delete_app, get_app, init_db, list_apps

logger = logging.getLogger("miniatoms")

app = FastAPI(title="miniAtoms backend")


@app.on_event("startup")
async def _startup() -> None:
    # 建表（幂等），保证作品库可用。
    init_db()


@app.exception_handler(HTTPException)
async def _http_exc_handler(request, exc: HTTPException):
    # 契约 §0：非 SSE 错误统一形状 {"error": {"code","message"}}。
    # detail 若已是 {"code","message"} dict 直接采用，否则包一层。
    detail = exc.detail
    if isinstance(detail, dict) and "code" in detail:
        body = {"error": {"code": detail.get("code"), "message": detail.get("message", "")}}
    else:
        body = {"error": {"code": "http_error", "message": str(detail)}}
    return JSONResponse(status_code=exc.status_code, content=body, headers=exc.headers)

# CORS：从环境变量 ALLOWED_ORIGINS 读白名单（逗号分隔），默认仅本地开发。
# 暴露给考官时在 backend/.env 追加前端隧道域名，避免 "*" 全开。
_ALLOWED = os.environ.get("ALLOWED_ORIGINS", "http://localhost:3000,http://127.0.0.1:3000")
ALLOWED_ORIGINS = [o.strip() for o in _ALLOWED.split(",") if o.strip()]
# 可选正则白名单：用于放行动态的隧道域名（如 *.trycloudflare.com），
# 免去每次隧道换 URL 都要改配置重启。Bearer 鉴权+无 cookie，放宽无实际风险。
_ALLOWED_REGEX = os.environ.get("ALLOWED_ORIGIN_REGEX") or None
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_origin_regex=_ALLOWED_REGEX,
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

# /api/generate 限流：按用户 id 滑动窗口，保护 LLM 额度（配合 key 50 元硬顶）。
_GEN_RATE_MAX = int(os.environ.get("GENERATE_RATE_MAX", "5"))
_GEN_RATE_WINDOW = int(os.environ.get("GENERATE_RATE_WINDOW", "600"))
_gen_hits: dict[str, list[float]] = defaultdict(list)


def _check_generate_rate(key: str) -> None:
    now = time.time()
    hits = [t for t in _gen_hits[key] if now - t < _GEN_RATE_WINDOW]
    if len(hits) >= _GEN_RATE_MAX:
        raise HTTPException(
            status_code=429,
            detail={
                "code": "rate_limited",
                "message": f"生成过于频繁：每 {_GEN_RATE_WINDOW // 60} 分钟最多 {_GEN_RATE_MAX} 次，请稍后再试。",
            },
        )
    hits.append(now)
    _gen_hits[key] = hits

# 契约 §2：v0 固定映射报价。
ESTIMATE_MAP = {
    "demo": 0,
    "build_mvp": 80,
    "deploy": 20,
    "fix_bug": 15,
}


class GenerateRequest(BaseModel):
    prompt: str
    # stage="目标阶段" product|architect|code，默认 code（跑完整混合链）。
    stage: str = "code"
    app_id: Optional[str] = None


class EstimateRequest(BaseModel):
    prompt: str
    workflow: str = "demo"


class LoginRequest(BaseModel):
    username: str
    password: str


class CreateAppRequest(BaseModel):
    title: str
    prompt: str
    html: str


@app.get("/api/health")
async def health():
    return {
        "status": "ok",
        "engine": "metagpt",
        "stage_support": ["product", "architect", "code"],
    }


@app.post("/api/estimate")
async def estimate(req: EstimateRequest):
    credits = ESTIMATE_MAP.get(req.workflow, 0)
    return {
        "workflow": req.workflow,
        "credits": credits,
        "breakdown": [{"item": "llm", "credits": credits}],
    }


def _frame(event: str, data: dict) -> dict:
    """组装 sse_starlette 需要的 {event, data} 结构，data 序列化为 JSON 字符串。"""
    return {"event": event, "data": json.dumps(data, ensure_ascii=False)}


@app.post("/api/generate")
async def generate(
    req: GenerateRequest,
    user: dict = Depends(require_auth),
):
    # v0.2 暴露加固：/api/generate 改为强制登录（require_auth）。
    # 未登录/无效 token → 401，防止扫到隧道地址的人匿名刷接口烧额度。
    # 再叠加按用户滑动窗口限流。
    _check_generate_rate(user["id"])
    # stage="目标阶段"：product|architect|code，默认 code（完整混合链）。
    # 旧 stage=demo 悄悄重定向到 code 链，不报错（demo 单智能体路径已下线）。
    # v0 无论目标阶段如何都跑完整混合链，产物为末端可交互 HTML。
    prompt = req.prompt
    app_id = req.app_id

    async def event_stream():
        # 生产者/消费者：run_multiagent 是生产者，把事件塞进队列；
        # 这里的 async generator 是消费者，从队列取出后按 SSE 帧 yield。
        # 这样 metagpt 的长时 await（env.run / 流式装配）不会阻塞逐帧 flush。
        q: asyncio.Queue = asyncio.Queue()

        def on_event(ev: str, data: dict) -> None:
            q.put_nowait((ev, data))

        task = asyncio.create_task(
            run_multiagent(prompt, on_event=on_event, app_id=app_id)
        )
        try:
            while True:
                ev, data = await q.get()
                yield _frame(ev, data)
                if ev in ("done", "error"):
                    break
        finally:
            if not task.done():
                task.cancel()

    return EventSourceResponse(event_stream())


# ---------------------------------------------------------------------------
# ⭐v0.1 认证：POST /api/auth/login
# ---------------------------------------------------------------------------
@app.post("/api/auth/login")
async def login(req: LoginRequest):
    if req.username == DEMO_USERNAME and req.password == DEMO_PASSWORD:
        token = make_token(DEMO_USER["id"])
        return {"token": token, "user": DEMO_USER}
    raise HTTPException(
        status_code=401,
        detail={"code": "invalid_credentials", "message": "用户名或密码错误"},
    )


# ---------------------------------------------------------------------------
# ⭐v0.1 作品库：/api/apps（全部 require_auth，SQLite 持久化）
# ---------------------------------------------------------------------------
@app.get("/api/apps")
async def apps_list(user: dict = Depends(require_auth)):
    # 列表省略 html 字段减负；按 created_at 倒序。
    return await run_in_threadpool(list_apps, user["id"])


@app.post("/api/apps")
async def apps_create(req: CreateAppRequest, user: dict = Depends(require_auth)):
    return await run_in_threadpool(
        create_app, user["id"], req.title, req.prompt, req.html
    )


@app.get("/api/apps/{app_id}")
async def apps_get(app_id: str, user: dict = Depends(require_auth)):
    item = await run_in_threadpool(get_app, user["id"], app_id)
    if item is None:
        raise HTTPException(
            status_code=404,
            detail={"code": "not_found", "message": "作品不存在"},
        )
    return item


@app.delete("/api/apps/{app_id}")
async def apps_delete(app_id: str, user: dict = Depends(require_auth)):
    ok = await run_in_threadpool(delete_app, user["id"], app_id)
    if not ok:
        raise HTTPException(
            status_code=404,
            detail={"code": "not_found", "message": "作品不存在"},
        )
    return {"ok": True}
