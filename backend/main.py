import logging

from fastapi import FastAPI, WebSocket
from fastapi.staticfiles import StaticFiles

from . import settings, turn, ws

log = logging.getLogger("concord")

app = FastAPI(title="Concord")


@app.get("/healthz")
async def healthz() -> dict:
    return {"status": "ok"}


@app.get("/api/turn-credentials")
async def turn_credentials() -> dict:
    return {
        "turn_enabled": turn.turn_enabled(),
        "iceServers": await turn.get_ice_servers(),
    }


@app.websocket("/ws")
async def websocket_endpoint(socket: WebSocket) -> None:
    await ws.handle(socket)


app.mount("/", StaticFiles(directory=str(settings.FRONTEND_DIR), html=True), name="frontend")
