import sqlite3
import threading
from datetime import datetime, timezone

from . import settings

_conn: sqlite3.Connection | None = None
_lock = threading.Lock()
_SCHEMA = """
CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room TEXT NOT NULL,
    user_id TEXT NOT NULL,
    nickname TEXT NOT NULL,
    text TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_room_id ON messages(room, id);
"""


def init() -> None:
    global _conn
    with _lock:
        if _conn is None:
            settings.DB_PATH.parent.mkdir(parents=True, exist_ok=True)
            _conn = sqlite3.connect(settings.DB_PATH, check_same_thread=False)
            _conn.row_factory = sqlite3.Row
            _conn.executescript(_SCHEMA)
            _conn.commit()


def add_message(room: str, user_id: str, nickname: str, text: str) -> dict:
    init()
    created_at = datetime.now(timezone.utc).isoformat()
    with _lock:
        cur = _conn.execute(
            "INSERT INTO messages (room, user_id, nickname, text, created_at) "
            "VALUES (?, ?, ?, ?, ?)",
            (room, user_id, nickname, text, created_at),
        )
        _conn.commit()
        msg_id = cur.lastrowid
    return {
        "id": msg_id,
        "room": room,
        "user_id": user_id,
        "nickname": nickname,
        "text": text,
        "created_at": created_at,
    }


def reset_history() -> None:
    init()
    with _lock:
        _conn.execute("DELETE FROM messages")
        _conn.commit()


def history(room: str, limit: int = 100) -> list[dict]:
    init()
    with _lock:
        rows = _conn.execute(
            "SELECT id, user_id, nickname, text, created_at FROM messages "
            "WHERE room = ? ORDER BY id DESC LIMIT ?",
            (room, limit),
        ).fetchall()
    return [
        {
            "id": r["id"],
            "room": room,
            "user_id": r["user_id"],
            "nickname": r["nickname"],
            "text": r["text"],
            "created_at": r["created_at"],
        }
        for r in reversed(rows)
    ]
