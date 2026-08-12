import httpx
import pytest

from backend import turn

pytestmark = pytest.mark.anyio

FAKE_ICE_SERVERS = [
    {"urls": ["stun:stun.cloudflare.com:3478"]},
    {
        "urls": ["turn:turn.cloudflare.com:3478?transport=udp"],
        "username": "fake-user",
        "credential": "fake-cred",
    },
]


async def _enable_turn(monkeypatch, enabled=True):
    turn.settings.TURN_ENABLED = enabled
    if enabled:
        turn.settings.TURN_KEY_ID = "key-abc"
        turn.settings.TURN_KEY_SECRET = "secret-xyz"
    turn.reset_cache()


async def test_turn_credentials_stun_only_when_unconfigured(server_url, monkeypatch):
    await _enable_turn(monkeypatch, enabled=False)
    async with httpx.AsyncClient() as client:
        resp = await client.get(f"{server_url}/api/turn-credentials")
    assert resp.status_code == 200
    body = resp.json()
    assert body["turn_enabled"] is False
    ice = body["iceServers"]
    assert any("stun.l.google.com" in u for s in ice for u in s.get("urls", []))


async def test_turn_credentials_calls_cloudflare_and_caches(server_url, monkeypatch):
    await _enable_turn(monkeypatch, enabled=True)
    calls = {"n": 0}

    async def fake_fetch():
        calls["n"] += 1
        return list(FAKE_ICE_SERVERS)

    monkeypatch.setattr(turn, "_fetch_from_cloudflare", fake_fetch)

    async with httpx.AsyncClient() as client:
        resp1 = await client.get(f"{server_url}/api/turn-credentials")
        resp2 = await client.get(f"{server_url}/api/turn-credentials")

    assert resp1.status_code == 200
    assert resp1.json()["turn_enabled"] is True
    assert resp1.json()["iceServers"] == FAKE_ICE_SERVERS
    assert resp2.json()["iceServers"] == FAKE_ICE_SERVERS
    assert calls["n"] == 1, "segunda chamada deve vir do cache"


async def test_turn_credentials_fallback_on_cloudflare_error(server_url, monkeypatch):
    await _enable_turn(monkeypatch, enabled=True)

    async def failing_fetch():
        raise RuntimeError("cloudflare fora do ar")

    monkeypatch.setattr(turn, "_fetch_from_cloudflare", failing_fetch)

    async with httpx.AsyncClient() as client:
        resp = await client.get(f"{server_url}/api/turn-credentials")
    assert resp.status_code == 200
    body = resp.json()
    assert body["turn_enabled"] is True
    ice = body["iceServers"]
    assert any("stun.l.google.com" in u for s in ice for u in s.get("urls", []))
