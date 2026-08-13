from __future__ import annotations

import logging
import uuid
from typing import Any, Optional

from fastapi import WebSocket, WebSocketDisconnect

from . import rooms as rooms_mod
from . import settings, storage

log = logging.getLogger("concord.ws")

store = rooms_mod.RoomStore()
_connections: dict[str, Connection] = {}


def reset_state() -> None:
    store._rooms.clear()
    _connections.clear()


class Connection:
    def __init__(self, ws: WebSocket):
        self.ws = ws
        self.user: Optional[rooms_mod.User] = None

    @property
    def joined(self) -> bool:
        return self.user is not None


async def send(ws: WebSocket, msg: dict[str, Any]) -> None:
    await ws.send_json(msg)


def _join_payload(room: rooms_mod.Room, self_id: str) -> dict[str, Any]:
    return {
        "type": "joined",
        "room": room.name,
        "self_id": self_id,
        "users": [
            {"id": u.id, "nickname": u.nickname}
            for u in room.members.values()
            if u.id != self_id
        ],
        "voice": list(room.voice),
        "history": storage.history(room.name, settings.HISTORY_LIMIT),
    }


def _presence(room_name: str) -> dict[str, Any]:
    room = store.get_or_create(room_name)
    return {
        "type": "presence",
        "room": room_name,
        "users": [{"id": u.id, "nickname": u.nickname} for u in room.members.values()],
        "voice": list(room.voice),
    }


async def handle(ws: WebSocket) -> None:
    await ws.accept()
    conn = Connection(ws)
    try:
        while True:
            msg = await ws.receive_json()
            if conn.joined:
                await _handle_joined(conn, msg)
            else:
                await _handle_join(conn, msg)
    except WebSocketDisconnect:
        pass
    finally:
        await _cleanup(conn)


async def _handle_join(conn: Connection, msg: dict[str, Any]) -> None:
    if msg.get("type") != "join":
        await send(conn.ws, {"type": "error", "payload": {"code": "must_join"}})
        return

    nickname = str(msg.get("nickname", "")).strip()
    room_name = str(msg.get("room", "")).strip() or "general"
    if not nickname:
        await send(conn.ws, {"type": "error", "payload": {"code": "nickname_required"}})
        return

    conn.user = rooms_mod.User(
        id=uuid.uuid4().hex[:8], nickname=nickname, room=room_name
    )
    room = store.add_member(room_name, conn.user)
    _connections[conn.user.id] = conn
    await send(conn.ws, _join_payload(room, conn.user.id))
    await _broadcast(
        room_name,
        {"type": "user-joined", "user": conn.user.to_public()},
        exclude_user_id=conn.user.id,
    )
    log.info("user joined: room=%s user=%s", room_name, conn.user.id)


async def _handle_joined(conn: Connection, msg: dict[str, Any]) -> None:
    mtype = msg.get("type")
    if mtype == "chat":
        text = str(msg.get("text", "")).strip()
        if not text:
            return
        if len(text) > 2000:
            text = text[:2000]
        saved = storage.add_message(conn.user.room, conn.user.id, conn.user.nickname, text)
        await _broadcast(
            conn.user.room,
            {
                "type": "chat",
                "id": saved["id"],
                "user": {"id": conn.user.id, "nickname": conn.user.nickname},
                "text": saved["text"],
                "created_at": saved["created_at"],
            },
        )
    elif mtype == "voice-join":
        room = store.get_or_create(conn.user.room)
        room.voice.add(conn.user.id)
        members = [
            {"id": u.id, "nickname": u.nickname}
            for u in room.members.values()
            if u.id in room.voice and u.id != conn.user.id
        ]
        await send(conn.ws, {"type": "voice-joined", "members": members})
        await _broadcast(
            conn.user.room,
            {
                "type": "voice-peer-joined",
                "user": {"id": conn.user.id, "nickname": conn.user.nickname},
            },
            exclude_user_id=conn.user.id,
        )
        await _broadcast(conn.user.room, _presence(conn.user.room))
    elif mtype == "voice-leave":
        room = store.get_or_create(conn.user.room)
        room.voice.discard(conn.user.id)
        await _broadcast(
            conn.user.room, {"type": "voice-peer-left", "user_id": conn.user.id}
        )
        await _broadcast(
            conn.user.room, {"type": "screen-stop", "user_id": conn.user.id}
        )
        await _broadcast(conn.user.room, _presence(conn.user.room))
    elif mtype in ("offer", "answer", "ice"):
        await _relay(conn, mtype, msg)
    elif mtype == "screen-start":
        room = store.get_or_create(conn.user.room)
        if conn.user.id not in room.voice:
            await send(
                conn.ws,
                {"type": "error", "payload": {"code": "not_in_voice"}},
            )
            return
        await _broadcast(
            conn.user.room,
            {
                "type": "screen-start",
                "user": {"id": conn.user.id, "nickname": conn.user.nickname},
            },
            exclude_user_id=conn.user.id,
        )
    elif mtype == "screen-stop":
        await _broadcast(
            conn.user.room, {"type": "screen-stop", "user_id": conn.user.id}
        )
    elif mtype == "speaking":
        await _broadcast(
            conn.user.room,
            {
                "type": "speaking",
                "user_id": conn.user.id,
                "speaking": bool(msg.get("speaking")),
            },
        )
    elif mtype == "ping":
        await send(conn.ws, {"type": "pong"})
    else:
        await send(
            conn.ws, {"type": "error", "payload": {"code": "unknown_type", "type": mtype}}
        )


async def _relay(conn: Connection, mtype: str, msg: dict[str, Any]) -> None:
    """Relay de signaling WebRTC entre dois membros da mesma sala."""
    to_id = msg.get("to")
    target = _connections.get(to_id) if to_id else None
    if target is None or target.user is None or target.user.room != conn.user.room:
        await send(
            conn.ws,
            {"type": "error", "payload": {"code": "peer_not_found", "to": to_id}},
        )
        return
    await send(
        target.ws,
        {
            "type": mtype,
            "from": {"id": conn.user.id, "nickname": conn.user.nickname},
            "kind": msg.get("kind", "voice"),
            "sdp": msg.get("sdp"),
            "candidate": msg.get("candidate"),
        },
    )


async def _broadcast(
    room_name: str, msg: dict[str, Any], exclude_user_id: str | None = None
) -> None:
    for user in store.room_users(room_name):
        if exclude_user_id is not None and user.id == exclude_user_id:
            continue
        c = _connections.get(user.id)
        if c is not None:
            try:
                await send(c.ws, msg)
            except Exception:  # noqa: BLE001
                log.warning("falha ao enviar para %s", user.id, exc_info=True)


async def _cleanup(conn: Connection) -> None:
    if conn.user is None:
        return
    room = store.remove_member(conn.user.id)
    _connections.pop(conn.user.id, None)
    if room is not None:
        await _broadcast(
            room.name, {"type": "user-left", "user": {"id": conn.user.id}}
        )
        await _broadcast(
            room.name, {"type": "screen-stop", "user_id": conn.user.id}
        )
    log.info("user left: %s", conn.user.id)
