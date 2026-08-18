# Deploy — concord

## Visão geral

- O servidor roda no PC da casa (8 GB RAM, i5 5ª gen) via `scripts/start.sh`.
- Acesso externo: **cloudflared quick tunnel** (`trycloudflare.com`) — gratuito,
  sem conta e sem abrir portas no roteador.
- O túnel expõe HTTPS ao browser, mas conecta na origem via HTTP. Isso é
  suficiente: o browser vê `https://...trycloudflare.com`, então as APIs de
  mídia funcionam (secure context), e o WebSocket usa `wss://` (o frontend
  deriva isso de `window.location`).

## Passo a passo

1. Instale o `cloudflared` (veja https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/trycloudflare/).
2. Na primeira execução: `./scripts/start.sh` cria o venv e instala deps.
3. O script imprime a URL pública. Compartilhe-a com os usuários.

## Detalhes do túnel

- **URL muda a cada restart.** O `start.sh` obtém a URL nova via endpoint de
  métricas do cloudflared (`--metrics 127.0.0.1:8090` → `GET /quicktunnel`) e a
  imprime. Para URL estável, seria necessário um **named tunnel** (exige um
  domínio próprio no Cloudflare) — fora do escopo atual.
- **`--protocol http2` é obrigatório.** Há um bug conhecido em que o protocolo
  QUIC derruba o header `Upgrade` de WebSocket no caminho edge→origem (erro
  1006/no open event). HTTP/2 preserva o upgrade.
- **Heartbeat**: o client envia `{"type":"ping"}` a cada 30 s e o servidor
  responde `pong` — o Cloudflare fecha conexões WS ociosas.
- **Acesso local**: `http://localhost:8000` funciona para testes, mas as APIs
  de mídia (microfone/tela) exigem secure context — use a URL do túnel.
- **Limites do free tunnel**: 200 requests in-flight e sem SSE (não usamos
  SSE). Apenas signaling + chat passam pelo túnel (JSON pequeno); a mídia é
  P2P e não consome a banda do túnel.

## NAT / TURN (remotos)

A mídia WebRTC é P2P e não passa pelo túnel. Para usuários fora da LAN, a
conexão direta pode falhar dependendo do NAT (rota simétrica/firewalls).

- LAN: funciona direto, sem TURN.
- Remotos: conexões diretas resolvem na maioria das redes residenciais, mas
  **NAT simétrico/restritivo e alguns celulares podem não conectar** sem TURN.

### Estado atual: STUN-only (TURN adiado)

O usuário não tem método de pagamento no momento e o **Cloudflare Calls exige
cartão** para ativar. Decisão: manter STUN-only por enquanto. O código do TURN
está pronto e inativo — o endpoint responde `{"turn_enabled": false}`.

Verifique com:
```bash
curl http://localhost:8000/api/turn-credentials
# => {"turn_enabled":false,"iceServers":[{"urls":["stun:stun.l.google.com:19302"]}]}
```

### Ativar TURN depois (quando houver pagamento)

Cloudflare Calls (já implementado):

1. Crie uma conta Cloudflare e vá em **Realtime (Calls) → TURN**: crie uma
   **TURN key** (anota `ID` e o secret — o secret só é exibido na criação).
2. Exporte antes do `start.sh`:
   ```bash
   export CONCORD_TURN_KEY_ID="<key-id>"
   export CONCORD_TURN_KEY_SECRET="<key-secret>"
   ./scripts/start.sh
   ```
3. Confira: `curl http://localhost:8000/api/turn-credentials` deve retornar
   `turn_enabled: true` e os `iceServers` com `turn.cloudflare.com`.

Alternativa sem cartão (futura, precisa de um modo `secret` no turn.py):
**OpenRelay static auth** — `turn:staticauth.openrelay.metered.ca:80/443`,
secret `openrelayprojectsecret`, credenciais HMAC-SHA1 (padrão TURN REST)
geradas localmente, 20 GB/mês. Cuidado: servidor compartilhado e com
indisponibilidade relatada — bom como fallback, não como produção.

## Limitações conhecidas

- **Áudio no share de tela**: o browser só captura áudio da **aba**
  compartilhada (Chrome/Firefox). Som de aplicações externas (ex.: Spotify no
  desktop) não é capturável via web — um app desktop seria necessário.
- **2+ clientes no mesmo PC/cômodo**: alça de eco acústico quando todos usam
  caixas + mic aberto — cada aba/device toca a voz dos demais e o mic capta o
  retorno; o cancelamento de eco de um browser não cobre o áudio do outro.
  **Solução**: fones de ouvido (ou um device por pessoa). Não é bug do Concord.
- **Sem SLA** no quick tunnel — adequado para uso pessoal/time pequeno.
- TURN grátis 1 TB/mês — folgado para < 20 usuários em voz + share ocasional.

## Troubleshooting

| Sintoma | Causa provável | Ação |
|---|---|---|
| WS não conecta (erro 1006, sem `open`) | protocolo QUIC no túnel | garantir `--protocol http2` no cloudflared |
| Página abre mas mic/tela falham | acesso por HTTP (não secure) | usar a URL HTTPS do túnel ou `http://localhost` |
| Voz/share não conectam entre remotos | NAT simétrico sem TURN (STUN-only) | tentar rede diferente; ativar TURN quando houver cartão (ver seção TURN) |
| URL antiga não responde | túnel reiniciado | rodar `start.sh` de novo e compartilhar a URL nova |
| Voz "picotada"/incompreensível em 2 abas no mesmo PC | **alça de eco acústico** (limitação física) | usar fones de ouvido; separar alto-falante/mic (ex.: celular + notebook) |
