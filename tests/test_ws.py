import anyio
import pytest
import websockets

from backend import storage

pytestmark = pytest.mark.anyio


async def open_ws(url, **kwargs):
    ws_url = url.replace("http://", "ws://") + "/ws"
    return await websockets.connect(ws_url, **kwargs)


async def join(ws, nickname, room="general"):
    await ws.send(json_dumps({"type": "join", "nickname": nickname, "room": room}))
    return json_loads(await ws.recv())


def json_dumps(obj):
    import json

    return json.dumps(obj)


def json_loads(raw):
    import json

    return json.loads(raw)


async def recv_until(ws, mtype, timeout=10):
    with anyio.fail_after(timeout):
        while True:
            msg = json_loads(await ws.recv())
            if msg.get("type") == mtype:
                return msg


async def test_join_receives_joined_with_history(server_url):
    storage.reset_history()
    async with await open_ws(server_url) as ws:
        joined = await join(ws, "alice")
        assert joined["type"] == "joined"
        assert joined["self_id"]
        assert joined["room"] == "general"
        assert joined["users"] == []
        assert joined["history"] == []


async def test_join_requires_nickname(server_url):
    async with await open_ws(server_url) as ws:
        await ws.send(json_dumps({"type": "join", "room": "general"}))
        err = json_loads(await ws.recv())
        assert err["type"] == "error"
        assert err["payload"]["code"] == "nickname_required"


async def test_join_without_join_message_is_rejected(server_url):
    async with await open_ws(server_url) as ws:
        await ws.send(json_dumps({"type": "chat", "text": "oi"}))
        err = json_loads(await ws.recv())
        assert err["type"] == "error"
        assert err["payload"]["code"] == "must_join"


async def test_chat_broadcast_and_persistence(server_url):
    storage.reset_history()
    async with await open_ws(server_url) as alice:
        alice_joined = await join(alice, "alice")

        async with await open_ws(server_url) as bob:
            bob_joined = await join(bob, "bob")
            assert bob_joined["users"] == [
                {"id": alice_joined["self_id"], "nickname": "alice"}
            ]

            au = await recv_until(alice, "user-joined")
            assert au["user"]["nickname"] == "bob"

            await bob.send(json_dumps({"type": "chat", "text": "olá do bob"}))

            for ws in (alice, bob):
                chat = await recv_until(ws, "chat")
                assert chat["user"]["nickname"] == "bob"
                assert chat["text"] == "olá do bob"
                assert chat["id"] > 0


async def test_chat_history_after_rejoin(server_url):
    storage.reset_history()
    async with await open_ws(server_url) as alice:
        await join(alice, "alice")
        await alice.send(json_dumps({"type": "chat", "text": "primeira"}))
        await recv_until(alice, "chat")

    async with await open_ws(server_url) as alice2:
        joined = await join(alice2, "alice2")
        assert len(joined["history"]) == 1
        assert joined["history"][0]["text"] == "primeira"
        assert joined["history"][0]["nickname"] == "alice"


async def test_rooms_are_isolated(server_url):
    async with await open_ws(server_url) as a:
        await join(a, "a", "sala-x")
        async with await open_ws(server_url) as b:
            await join(b, "b", "sala-y")
            await a.send(json_dumps({"type": "chat", "text": "segredo"}))
            got = await recv_until(a, "chat")
            assert got["text"] == "segredo"
            await b.send(json_dumps({"type": "ping"}))
            pong = await recv_until(b, "pong")
            assert pong["type"] == "pong"


async def test_user_left_is_broadcast(server_url):
    async with await open_ws(server_url) as alice:
        await join(alice, "alice")
        async with await open_ws(server_url) as bob:
            await join(bob, "bob")
            await recv_until(alice, "user-joined")
        left = await recv_until(alice, "user-left")
        assert left["user"]["id"]


async def test_voice_join_leave_updates_presence(server_url):
    async with await open_ws(server_url) as alice:
        await join(alice, "alice")
        async with await open_ws(server_url) as bob:
            bob_joined = await join(bob, "bob")
            bob_id = bob_joined["self_id"]
            await recv_until(alice, "user-joined")

            await bob.send(json_dumps({"type": "voice-join"}))
            presence = await recv_until(alice, "presence")
            assert presence["voice"] == [bob_id]

            await bob.send(json_dumps({"type": "voice-leave"}))
            presence2 = await recv_until(alice, "presence")
            assert presence2["voice"] == []


async def test_ping_pong_heartbeat(server_url):
    async with await open_ws(server_url) as ws:
        await join(ws, "alice")
        await ws.send(json_dumps({"type": "ping"}))
        pong = await recv_until(ws, "pong")
        assert pong["type"] == "pong"
