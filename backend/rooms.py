from __future__ import annotations

import threading
from dataclasses import dataclass, field
from typing import Optional


@dataclass
class User:
    id: str
    nickname: str
    room: str

    def to_public(self) -> dict:
        return {"id": self.id, "nickname": self.nickname, "room": self.room}


@dataclass
class Room:
    name: str
    members: dict[str, User] = field(default_factory=dict)
    voice: set[str] = field(default_factory=set)

    def to_public(self) -> dict:
        return {
            "name": self.name,
            "members": [user.to_public() for user in self.members.values()],
            "voice": list(self.voice),
        }


@dataclass
class RoomStore:
    _rooms: dict[str, Room] = field(default_factory=dict)
    _lock: threading.Lock = field(default_factory=threading.Lock, init=False)

    def get_or_create(self, name: str) -> Room:
        with self._lock:
            if name not in self._rooms:
                self._rooms[name] = Room(name=name)
            return self._rooms[name]

    def add_member(self, room_name: str, user: User) -> Room:
        room = self.get_or_create(room_name)
        with self._lock:
            room.members[user.id] = user
        return room

    def remove_member(self, user_id: str) -> Optional[Room]:
        with self._lock:
            for room in self._rooms.values():
                if user_id in room.members:
                    del room.members[user_id]
                    room.voice.discard(user_id)
                    return room
        return None

    def get_member(self, user_id: str) -> Optional[User]:
        with self._lock:
            for room in self._rooms.values():
                if user_id in room.members:
                    return room.members[user_id]
        return None

    def room_users(self, room_name: str) -> list[User]:
        with self._lock:
            room = self._rooms.get(room_name)
            if room is None:
                return []
            return list(room.members.values())
