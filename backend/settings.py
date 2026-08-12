import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
FRONTEND_DIR = BASE_DIR / "frontend"

DB_PATH = Path(os.getenv("CONCORD_DB_PATH", str(BASE_DIR / "data" / "concord.db")))

HISTORY_LIMIT = int(os.getenv("CONCORD_HISTORY_LIMIT", "100"))
