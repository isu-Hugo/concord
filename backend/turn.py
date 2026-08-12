"""Credenciais TURN via Cloudflare Calls.

O frontend recebe `iceServers` prontos pelo endpoint /api/turn-credentials.
A TURN key (id + secret) fica apenas no servidor; o servidor gera credenciais
de curta duração chamando a API da Cloudflare e as relaya ao browser.

Se não configurado, degrada para STUN-only (funciona em LAN, pode falhar
entre redes com NAT restritivo).
"""

from __future__ import annotations

import time

import httpx

from . import settings

API_URL = (
    "https://rtc.live.cloudflare.com/v1/turn/keys/"
    "{key_id}/credentials/generate-ice-servers"
)

STUN_FALLBACK = [{"urls": ["stun:stun.l.google.com:19302"]}]

_cached: list[dict] | None = None
_cached_until: float = 0.0


def turn_enabled() -> bool:
    return settings.TURN_ENABLED


def reset_cache() -> None:
    global _cached, _cached_until
    _cached = None
    _cached_until = 0.0


async def get_ice_servers() -> list[dict]:
    """Retorna iceServers para o RTCPeerConnection (com cache)."""
    global _cached, _cached_until
    if not turn_enabled():
        return list(STUN_FALLBACK)

    now = time.time()
    if _cached is not None and now < _cached_until:
        return list(_cached)

    ice = []
    try:
        ice = await _fetch_from_cloudflare()
    except Exception:  # noqa: BLE001
        ice = []
    if not ice:
        return list(STUN_FALLBACK)
    _cached = ice
    _cached_until = now + max(60, settings.TURN_TTL - 60)
    return list(ice)


async def _fetch_from_cloudflare() -> list[dict]:
    """Chama a API da Cloudflare e retorna o array `iceServers`."""
    try:
        async with httpx.AsyncClient(timeout=8) as client:
            resp = await client.post(
                API_URL.format(key_id=settings.TURN_KEY_ID),
                headers={
                    "Authorization": f"Bearer {settings.TURN_KEY_SECRET}",
                    "Content-Type": "application/json",
                },
                json={"ttl": settings.TURN_TTL},
            )
            resp.raise_for_status()
            return list(resp.json().get("iceServers", []))
    except Exception:  # noqa: BLE001
        return []
