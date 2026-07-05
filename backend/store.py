"""
作品库 SQLite 持久化（API_CONTRACT.md ⭐v0.1 作品库）。

- DB 文件 backend/miniatoms.db（标准库 sqlite3）。
- 表 apps(id TEXT PK, owner TEXT, title TEXT, prompt TEXT, html TEXT,
        created_at TEXT, updated_at TEXT)。
- id 用 uuid hex；owner 恒 "user"；时间戳 ISO 8601 UTC。
- sqlite 同步调用量很小，FastAPI 异步端点里用 run_in_threadpool 包一层避免阻塞事件循环。
"""
from __future__ import annotations

import sqlite3
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

BACKEND_DIR = Path(__file__).resolve().parent
DB_PATH = BACKEND_DIR / "miniatoms.db"


def _now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _connect() -> sqlite3.Connection:
    conn = sqlite3.connect(str(DB_PATH))
    conn.row_factory = sqlite3.Row
    return conn


def init_db() -> None:
    """建表（幂等）。"""
    with _connect() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS apps (
                id         TEXT PRIMARY KEY,
                owner      TEXT NOT NULL,
                title      TEXT,
                prompt     TEXT,
                html       TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )
            """
        )
        conn.commit()


def list_apps(owner: str) -> list[dict]:
    """列出某 owner 的作品，按 created_at 倒序。省略 html 字段减负。"""
    with _connect() as conn:
        rows = conn.execute(
            "SELECT id, owner, title, prompt, created_at, updated_at "
            "FROM apps WHERE owner = ? ORDER BY created_at DESC",
            (owner,),
        ).fetchall()
    return [dict(r) for r in rows]


def create_app(owner: str, title: str, prompt: str, html: str) -> dict:
    """新建作品，返回完整 App（含 html）。"""
    app_id = uuid.uuid4().hex
    now = _now_iso()
    with _connect() as conn:
        conn.execute(
            "INSERT INTO apps (id, owner, title, prompt, html, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            (app_id, owner, title, prompt, html, now, now),
        )
        conn.commit()
    return {
        "id": app_id,
        "owner": owner,
        "title": title,
        "prompt": prompt,
        "html": html,
        "created_at": now,
        "updated_at": now,
    }


def get_app(owner: str, app_id: str) -> Optional[dict]:
    """取单件作品（含 html），限当前 owner；不存在返回 None。"""
    with _connect() as conn:
        row = conn.execute(
            "SELECT id, owner, title, prompt, html, created_at, updated_at "
            "FROM apps WHERE id = ? AND owner = ?",
            (app_id, owner),
        ).fetchone()
    return dict(row) if row else None


def delete_app(owner: str, app_id: str) -> bool:
    """删除作品，限当前 owner。返回是否删掉了一行。"""
    with _connect() as conn:
        cur = conn.execute(
            "DELETE FROM apps WHERE id = ? AND owner = ?",
            (app_id, owner),
        )
        conn.commit()
        return cur.rowcount > 0
