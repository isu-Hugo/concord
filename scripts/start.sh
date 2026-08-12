#!/usr/bin/env bash
set -euo pipefail

# Concord — script de início.
# Sobe o servidor local (uvicorn) e o túnel cloudflared quick tunnel.
# A URL do túnel muda a cada reinício; este script a imprime no final.
#
# Variáveis de ambiente opcionais:
#   CONCORD_HOST            host do servidor (padrão 127.0.0.1)
#   CONCORD_PORT            porta do servidor (padrão 8000)
#   CONCORD_CF_METRICS_PORT porta do endpoint de métricas do cloudflared (padrão 8090)
#   CONCORD_DB_PATH         caminho do SQLite (padrão data/concord.db)

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VENV="$ROOT/.venv"
BIND_HOST="${CONCORD_HOST:-127.0.0.1}"
BIND_PORT="${CONCORD_PORT:-8000}"
CF_METRICS_PORT="${CONCORD_CF_METRICS_PORT:-8090}"

# 1) Python venv + dependências (idempotente)
if [ ! -x "$VENV/bin/python" ]; then
  echo ">> criando venv e instalando dependências..."
  python3 -m venv "$VENV"
  "$VENV/bin/pip" install -q -r "$ROOT/backend/requirements.txt"
fi

# 2) Servidor local
echo ">> iniciando servidor em http://$BIND_HOST:$BIND_PORT"
"$VENV/bin/uvicorn" backend.main:app --host "$BIND_HOST" --port "$BIND_PORT" \
  --app-dir "$ROOT" --log-level info &
UV_PID=$!
trap 'kill $UV_PID 2>/dev/null || true' EXIT

# 3) Túnel cloudflared
if command -v cloudflared >/dev/null 2>&1; then
  echo ">> iniciando túnel cloudflared (protocol http2)..."
  cloudflared tunnel --url "http://$BIND_HOST:$BIND_PORT" \
    --protocol http2 --metrics "127.0.0.1:$CF_METRICS_PORT" &
  CF_PID=$!
  trap 'kill $UV_PID $CF_PID 2>/dev/null || true' EXIT

  URL=""
  for _ in $(seq 1 60); do
    URL=$(curl -s "http://127.0.0.1:$CF_METRICS_PORT/quicktunnel" \
      | python3 -c "import sys, json; print(json.load(sys.stdin).get('hostname', ''))" 2>/dev/null || true)
    [ -n "$URL" ] && break
    sleep 1
  done

  if [ -n "$URL" ]; then
    echo ""
    echo "=========================================================="
    echo "  CONCORD ONLINE: $URL"
    echo "  A URL muda a cada reinicio - compartilhe esta."
    echo "=========================================================="
  else
    echo "!! nao consegui obter a URL do tunel — confira o log do cloudflared"
  fi
else
  echo "!! cloudflared nao instalado — acesso local em http://$BIND_HOST:$BIND_PORT"
fi

wait
