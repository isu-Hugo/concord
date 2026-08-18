# Concord

Chat de texto, canal de voz e compartilhamento de tela (com som da aba)
em WebRTC mesh (P2P), para grupos pequenos (< 20 usuários).

## Stack

- **Backend**: Python + FastAPI + Uvicorn + SQLite (histórico do chat).
- **Frontend**: Vanilla JS (ES modules), servido estático pelo FastAPI. Sem build.
- **Mídia**: WebRTC P2P. O servidor só faz signaling (relay de SDP/ICE) e chat.
- **Acesso externo**: túnel `cloudflared` (URL muda a cada restart).
- **NAT/relé**: Cloudflare Calls TURN (grátis, sem abrir portas) — milestone `feat/turn`.

Decisões e contexto: [`docs/DECISIONS.md`](docs/DECISIONS.md).

## Rodar local (desenvolvimento)

```bash
python3 -m venv .venv
.venv/bin/pip install -r backend/requirements.txt
.venv/bin/uvicorn backend.main:app --port 8000
# abra http://localhost:8000
```

> Mídia (`getUserMedia`/`getDisplayMedia`) exige **secure context** (HTTPS ou
> localhost). Localmente use `http://localhost`, não o IP da máquina.

## Testes

```bash
.venv/bin/pip install -r backend/requirements-dev.txt
.venv/bin/pytest
```

## Rodar com túnel (uso real)

```bash
./scripts/start.sh
```

O script sobe o servidor e o túnel, e imprime a URL pública no final.
Veja [`docs/deploy.md`](docs/deploy.md) para detalhes e limites.

## Estado

- [x] Milestone 1 — esqueleto: salas, presença, chat + histórico SQLite.
- [x] Milestone 2 — voz: mesh P2P, mute, indicador de fala.
- [x] Milestone 3 — TURN: Cloudflare Calls implementado porém **inativo**
      (STUN-only por ora; ativação exige método de pagamento — ver `docs/deploy.md`).
- [x] Milestone 4 — share de tela: mesh P2P com áudio da aba, PCs separados,
      sinalização com `kind: screen`.
- [x] Deploy e validação via túnel (cloudflared: voz e share OK entre
      notebook + celular).
