"""
认证模块（API_CONTRACT.md ⭐v0.1 登录）。

- 单一写死账号：用户名 user / 密码 123（不做注册）。
- JWT HS256，密钥读环境变量 JWT_SECRET，本地缺省有 dev 兜底常量。
- require_auth：FastAPI 依赖，解析 Authorization: Bearer，失效/缺失 → 401。
"""
from __future__ import annotations

import _bootstrap  # noqa: F401  # 先加载 backend/.env 到 os.environ
import os
import time
from typing import Optional

import jwt
from fastapi import Header, HTTPException

# 写死账号（契约 v0.1）。用户名固定 user，密码读环境变量（.env 提供复杂密码）。
DEMO_USERNAME = "user"
DEMO_PASSWORD = os.environ.get("DEMO_PASSWORD") or "123"
DEMO_USER = {"id": "user", "username": "user"}

# HS256 密钥：必须由环境变量提供，绝无兜底常量。
# 缺失即启动报错——防止暴露时有人用公开常量伪造 token 绕过登录。
JWT_SECRET = os.environ.get("JWT_SECRET")
if not JWT_SECRET:
    raise RuntimeError(
        "JWT_SECRET 未设置：请在 backend/.env 或环境变量中配置一个随机密钥后再启动后端。"
    )
JWT_ALG = "HS256"
# token 有效期（秒），7 天。
JWT_TTL = 7 * 24 * 3600


def make_token(user_id: str) -> str:
    """签发 JWT。"""
    now = int(time.time())
    payload = {"sub": user_id, "iat": now, "exp": now + JWT_TTL}
    return jwt.encode(payload, JWT_SECRET, algorithm=JWT_ALG)


def verify_token(token: str) -> Optional[dict]:
    """校验 JWT，成功返回 payload，失败返回 None。"""
    try:
        return jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALG])
    except jwt.PyJWTError:
        return None


def _unauthorized() -> HTTPException:
    return HTTPException(
        status_code=401,
        detail={"code": "unauthorized", "message": "未登录或登录已失效"},
    )


def _parse_bearer(authorization: Optional[str]) -> Optional[str]:
    if not authorization:
        return None
    parts = authorization.split(None, 1)
    if len(parts) != 2 or parts[0].lower() != "bearer":
        return None
    return parts[1].strip()


async def require_auth(authorization: Optional[str] = Header(default=None)) -> dict:
    """受保护路由依赖：校验 Bearer token，失败抛 401。返回用户信息 dict。"""
    token = _parse_bearer(authorization)
    if not token:
        raise _unauthorized()
    payload = verify_token(token)
    if not payload:
        raise _unauthorized()
    return {"id": payload.get("sub", "user"), "username": "user"}


async def optional_auth(authorization: Optional[str] = Header(default=None)) -> Optional[dict]:
    """可选鉴权：有有效 token 返回用户，否则返回 None（不抛错）。给 /api/generate 用。"""
    token = _parse_bearer(authorization)
    if not token:
        return None
    payload = verify_token(token)
    if not payload:
        return None
    return {"id": payload.get("sub", "user"), "username": "user"}
