import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
FRONTEND_DIR = BASE_DIR / "frontend"

DB_PATH = Path(os.getenv("CONCORD_DB_PATH", str(BASE_DIR / "data" / "concord.db")))

HISTORY_LIMIT = int(os.getenv("CONCORD_HISTORY_LIMIT", "100"))

# TURN (Cloudflare Calls). Sem essas variáveis, o app degrada para STUN-only.
TURN_KEY_ID = os.getenv("CONCORD_TURN_KEY_ID", "").strip()
TURN_KEY_SECRET = os.getenv("CONCORD_TURN_KEY_SECRET", "").strip()
TURN_TTL = int(os.getenv("CONCORD_TURN_TTL", "86400"))

TURN_ENABLED = bool(TURN_KEY_ID and TURN_KEY_SECRET)
