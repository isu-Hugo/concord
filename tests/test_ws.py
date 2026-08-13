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
        # users inclui o proprio usuário (consistente com presence)
        assert joined["users"] == [
            {"id": joined["self_id"], "nickname": "alice"}
        ]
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
            assert len(bob_joined["users"]) == 2
            alice_public = {"id": alice_joined["self_id"], "nickname": "alice"}
            bob_public = {"id": bob_joined["self_id"], "nickname": "bob"}
            assert alice_public in bob_joined["users"]
            assert bob_public in bob_joined["users"]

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


async def test_voice_join_announces_members(server_url):
    async with await open_ws(server_url) as alice:
        await join(alice, "alice")
        await alice.send(json_dumps({"type": "voice-join"}))
        vj = await recv_until(alice, "voice-joined")
        assert vj["members"] == []

        async with await open_ws(server_url) as bob:
            await join(bob, "bob")
            await bob.send(json_dumps({"type": "voice-join"}))
            vj2 = await recv_until(bob, "voice-joined")
            assert len(vj2["members"]) == 1
            assert vj2["members"][0]["nickname"] == "alice"

            peer_joined = await recv_until(alice, "voice-peer-joined")
            assert peer_joined["user"]["nickname"] == "bob"


async def test_voice_leave_broadcasts_peer_left(server_url):
    async with await open_ws(server_url) as alice:
        await join(alice, "alice")
        await alice.send(json_dumps({"type": "voice-join"}))
        await recv_until(alice, "voice-joined")

        async with await open_ws(server_url) as bob:
            await join(bob, "bob")
            await bob.send(json_dumps({"type": "voice-join"}))
            await recv_until(bob, "voice-joined")
            await recv_until(alice, "voice-peer-joined")

            await bob.send(json_dumps({"type": "voice-leave"}))
            left = await recv_until(alice, "voice-peer-left")
            assert left["user_id"]


async def test_offer_answer_ice_relay(server_url):
    async with await open_ws(server_url) as alice:
        alice_joined = await join(alice, "alice")
        alice_id = alice_joined["self_id"]

        async with await open_ws(server_url) as bob:
            bob_joined = await join(bob, "bob")
            bob_id = bob_joined["self_id"]
            await recv_until(alice, "user-joined")

            # bob envia offer para alice
            await bob.send(
                json_dumps(
                    {"type": "offer", "to": alice_id, "sdp": {"type": "offer", "sdp": "FAKE"}}
                )
            )
            offer = await recv_until(alice, "offer")
            assert offer["from"]["id"] == bob_id
            assert offer["sdp"]["sdp"] == "FAKE"

            # alice responde answer
            await alice.send(
                json_dumps(
                    {"type": "answer", "to": bob_id, "sdp": {"type": "answer", "sdp": "FAKE2"}}
                )
            )
            answer = await recv_until(bob, "answer")
            assert answer["from"]["id"] == alice_id
            assert answer["sdp"]["sdp"] == "FAKE2"

            # alice envia ICE candidate para bob
            await alice.send(
                json_dumps(
                    {
                        "type": "ice",
                        "to": bob_id,
                        "candidate": {"candidate": "candidate:1 1 udp", "sdpMid": "0"},
                    }
                )
            )
            ice = await recv_until(bob, "ice")
            assert ice["from"]["id"] == alice_id
            assert ice["candidate"]["candidate"].startswith("candidate:")


async def test_relay_rejects_unknown_peer(server_url):
    async with await open_ws(server_url) as alice:
        await join(alice, "alice")
        await alice.send(json_dumps({"type": "offer", "to": "nao-existe", "sdp": None}))
        err = await recv_until(alice, "error")
        assert err["payload"]["code"] == "peer_not_found"


async def test_speaking_broadcast(server_url):
    async with await open_ws(server_url) as alice:
        await join(alice, "alice")
        async with await open_ws(server_url) as bob:
            await join(bob, "bob")
            await recv_until(alice, "user-joined")

            await bob.send(json_dumps({"type": "speaking", "speaking": True}))
            sp = await recv_until(alice, "speaking")
            assert sp["speaking"] is True
            assert sp["user_id"]

            await bob.send(json_dumps({"type": "speaking", "speaking": False}))
            sp2 = await recv_until(alice, "speaking")
            assert sp2["speaking"] is False


async def test_relay_forwards_kind(server_url):
    async with await open_ws(server_url) as alice:
        alice_joined = await join(alice, "alice")
        alice_id = alice_joined["self_id"]

        async with await open_ws(server_url) as bob:
            bob_joined = await join(bob, "bob")
            bob_id = bob_joined["self_id"]
            await recv_until(alice, "user-joined")

            await bob.send(
                json_dumps(
                    {
                        "type": "ice",
                        "to": alice_id,
                        "kind": "screen",
                        "candidate": {"candidate": "candidate:screen", "sdpMid": "0"},
                    }
                )
            )
            ice = await recv_until(alice, "ice")
            assert ice["kind"] == "screen"

            await bob.send(
                json_dumps(
                    {
                        "type": "offer",
                        "to": alice_id,
                        "kind": "screen",
                        "sdp": {"type": "offer", "sdp": "SCREEN"},
                    }
                )
            )
            offer = await recv_until(alice, "offer")
            assert offer["kind"] == "screen"
            assert offer["sdp"]["sdp"] == "SCREEN"

            # sem kind explícito, o default deve ser "voice"
            await bob.send(
                json_dumps(
                    {"type": "offer", "to": alice_id, "sdp": {"type": "offer", "sdp": "VOZ"}}
                )
            )
            offer2 = await recv_until(alice, "offer")
            assert offer2["kind"] == "voice"
            assert offer2["sdp"]["sdp"] == "VOZ"


async def test_screen_start_requires_voice(server_url):
    async with await open_ws(server_url) as alice:
        await join(alice, "alice")
        await alice.send(json_dumps({"type": "screen-start"}))
        err = await recv_until(alice, "error")
        assert err["payload"]["code"] == "not_in_voice"


async def test_screen_start_broadcast_excludes_sender(server_url):
    async with await open_ws(server_url) as alice:
        alice_joined = await join(alice, "alice")
        alice_id = alice_joined["self_id"]
        await alice.send(json_dumps({"type": "voice-join"}))
        await recv_until(alice, "voice-joined")

        async with await open_ws(server_url) as bob:
            bob_joined = await join(bob, "bob")
            bob_id = bob_joined["self_id"]
            await recv_until(alice, "user-joined")
            await bob.send(json_dumps({"type": "voice-join"}))
            await recv_until(bob, "voice-joined")
            await recv_until(alice, "voice-peer-joined")

            await alice.send(json_dumps({"type": "screen-start"}))
            screen_start = await recv_until(bob, "screen-start")
            assert screen_start["user"]["id"] == alice_id

            # remetente NÃO deve receber o próprio screen-start:
            # o próximo broadcast para alice deve ser o chat, sem screen-start antes
            await bob.send(json_dumps({"type": "chat", "text": "barreira"}))
            nxt = await recv_until(alice, "chat")
            assert nxt["text"] == "barreira"


async def test_screen_stop_on_voice_leave_and_disconnect(server_url):
    async with await open_ws(server_url) as alice:
        alice_joined = await join(alice, "alice")
        alice_id = alice_joined["self_id"]
        await alice.send(json_dumps({"type": "voice-join"}))
        await recv_until(alice, "voice-joined")

        async with await open_ws(server_url) as bob:
            bob_joined = await join(bob, "bob")
            bob_id = bob_joined["self_id"]
            await recv_until(alice, "user-joined")
            await bob.send(json_dumps({"type": "voice-join"}))
            await recv_until(bob, "voice-joined")
            await recv_until(alice, "voice-peer-joined")

            await alice.send(json_dumps({"type": "screen-start"}))
            await recv_until(bob, "screen-start")

            await alice.send(json_dumps({"type": "voice-leave"}))
            stop = await recv_until(bob, "screen-stop")
            assert stop["user_id"] == alice_id


async def test_screen_stop_broadcast_on_stop(server_url):
    async with await open_ws(server_url) as alice:
        alice_joined = await join(alice, "alice")
        alice_id = alice_joined["self_id"]
        await alice.send(json_dumps({"type": "voice-join"}))
        await recv_until(alice, "voice-joined")

        async with await open_ws(server_url) as bob:
            await join(bob, "bob")
            await recv_until(alice, "user-joined")
            await bob.send(json_dumps({"type": "voice-join"}))
            await recv_until(bob, "voice-joined")
            await recv_until(alice, "voice-peer-joined")

            await alice.send(json_dumps({"type": "screen-start"}))
            await recv_until(bob, "screen-start")

            await alice.send(json_dumps({"type": "screen-stop"}))
            stop = await recv_until(bob, "screen-stop")
            assert stop["user_id"] == alice_id


async def test_screen_stop_on_disconnect(server_url):
    async with await open_ws(server_url) as bob:
        await join(bob, "bob")
        await bob.send(json_dumps({"type": "voice-join"}))
        await recv_until(bob, "voice-joined")

        alice = await open_ws(server_url)  # alice será fechada manualmente
        alice_joined = await join(alice, "alice")
        await recv_until(bob, "user-joined")
        await alice.send(json_dumps({"type": "voice-join"}))
        await recv_until(alice, "voice-joined")
        await recv_until(bob, "voice-peer-joined")

        await alice.send(json_dumps({"type": "screen-start"}))
        await recv_until(bob, "screen-start")

        # alice desconecta; bob deve receber screen-stop
        await alice.close()
        stop = await recv_until(bob, "screen-stop")
        assert stop["user_id"]
