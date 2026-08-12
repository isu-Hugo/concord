import socket
import threading
import time
from pathlib import Path

import httpx
import pytest
import uvicorn

from backend import storage

# Banco temporário isolado para a sessão de teste
SESSION_DB = Path(__file__).resolve().parent / "_session_test.db"
if SESSION_DB.exists():
    SESSION_DB.unlink()
storage.settings.DB_PATH = SESSION_DB


@pytest.fixture(scope="session")
def server_url():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]

    config = uvicorn.Config(
        "backend.main:app", host="127.0.0.1", port=port, log_level="warning"
    )
    server = uvicorn.Server(config)
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()

    url = f"http://127.0.0.1:{port}"
    for _ in range(100):
        try:
            if httpx.get(f"{url}/healthz").status_code == 200:
                break
        except httpx.HTTPError:
            pass
        time.sleep(0.05)
    else:
        server.should_exit = True
        raise RuntimeError("servidor não subiu a tempo")

    yield url

    server.should_exit = True
    thread.join(timeout=5)


@pytest.fixture(autouse=True)
def reset_db():
    storage.init()
    yield
