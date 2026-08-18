# Decisões do projeto — Concord

Este arquivo é a fonte de verdade das decisões de arquitetura/escopo.
Manter atualizado a cada nova decisão ou mudança, para que sessões
futuras tenham o contexto completo sem precisar refazer perguntas.

Data de início: 2026-08-12

## Produto

- Aplicação de chat de texto + canal de voz + compartilhamento de tela
  com som da aplicação/aba.
- Nome do projeto: **Concord**.

## Decisões confirmadas (diretamente com o usuário)

1. **Plataforma**: Web (browser). ~~Desktop~~ descartado.
2. **Backend**: Python com **FastAPI + Uvicorn + SQLite**.
3. **Escala**: < 20 usuários simultâneos → topologia **WebRTC mesh (P2P)**,
   sem SFU. Servidor só faz signaling (relay de SDP/ICE) e chat.
4. **Autenticação**: nenhuma. Entrada com apelido (nickname).
5. **Persistência**: histórico do chat salvo em **SQLite** (voz/screen efêmeros).
6. **Frontend**: Vanilla JS. **Desvio do plano inicial**: sem Vite/build-step —
   ES modules puros servidos estaticamente pelo FastAPI. Motivo: deploy mais
   simples possível, sem dependência de npm no servidor real.
7. **Áudio no share de tela**: aceito o limite do browser — `getDisplayMedia`
   captura tela + áudio da aba (Chrome/Firefox); NÃO captura som de apps
   externos. Sem workaround de áudio virtual nesta fase.
8. **Usuários**: mistos — alguns na mesma LAN, outros remotos pela internet.
9. **Portas no roteador**: NÃO podemos abrir portas. Exclui self-host de coturn.

## Deploy

- Desenvolvido no PC local e rodado no "servidor real" (mesmo PC da casa,
  8 GB RAM, i5 5ª gen). Mesmo `scripts/start.sh` nos dois ambientes. Sem Docker.
- Acesso externo via **cloudflared quick tunnel** (`trycloudflare.com`), gratuito:
  - A **URL muda a cada restart**. O `start.sh` captura a URL nova via
    endpoint de métricas (`--metrics 127.0.0.1:<porta>` + `GET /quicktunnel`)
    e a imprime.
  - Rodar com **`--protocol http2`** (evita bug conhecido do QUIC que derruba
    o header `Upgrade` de WebSocket → erro 1006).
  - Client deve implementar **heartbeat ping/pong** (Cloudflare fecha WS ocioso).
  - O frontend deriva `ws://` vs `wss://` de `window.location` (evita mixed content).
- O túnel é HTTP entre edge e origem, mas o browser vê HTTPS → secure context
  satisfeito para `getUserMedia`/`getDisplayMedia`. Acessar via `http://localhost`
  direto NÃO dá mídia — usar o túnel.
- Apenas signaling + chat passam pelo túnel (JSON pequeno). Mídia é P2P.
- Limite do quick tunnel: 200 requests in-flight e sem SSE (não usamos SSE).

## NAT / TURN

- Sem TURN para LAN (P2P direto funciona).
- **Estado atual (2026-08-12): STUN-only.** O usuário não tem método de
  pagamento no momento e o Cloudflare Calls exige cartão. O código do TURN
  (modo Cloudflare) está implementado porém **inativo** — `CONCORD_TURN_*`
  vazios → `/api/turn-credentials` responde `turn_enabled: false` + STUN.
- **Ativação futura** (escolha do usuário quando resolver o pagamento):
  1. **Cloudflare Calls** (já implementado): exportar
     `CONCORD_TURN_KEY_ID`/`CONCORD_TURN_KEY_SECRET` (1 TB/mês grátis).
  2. **OpenRelay/Metered static auth** (grátis, sem cartão, 20 GB/mês):
     precisa do modo `secret` no `turn.py` (gerar HMAC-SHA1 localmente) —
     não implementado ainda, está documentado como alternativa.
- Impacto de STUN-only: LAN e maioria das conexões residuais funcionam;
  NAT simétrico/restritivo e alguns celulares podem não conectar voz/screen.

## Git

- Branches por milestone: `feat/esqueleto`, `feat/voz`, `feat/turn`,
  `feat/screen`, `feat/deploy`.
- Merges `--no-ff`. Conventional commits (`feat:`, `fix:`, `docs:`, `test:`, `chore:`).
- Commits pequenos e descritivos. Documentação é parte do trabalho.

## Protocolo WebSocket (JSON) — v1

Tipos de mensagem: `join`, `leave`, `chat`, `voice-join`, `voice-leave`,
`voice-joined`, `voice-peer-joined`, `voice-peer-left`, `offer`, `answer`,
`ice`, `speaking`, `screen-start`, `screen-stop`, `ping`/`pong`.
Estrutura base: `{type, room, user, payload}`.

## Canal de voz — mesh P2P (milestone 2)

- **Negociação determinística**: para cada par, quem tem o **menor user-id**
  cria a `PeerConnection` e envia o `offer`; o outro responde `answer`. Evita
  conexões duplicadas em joins simultâneos. Não usamos perfect-negotiation.
- Cada lado adiciona suas próprias tracks de mic antes de criar oferta/resposta;
  `ontrack` entrega as tracks remotas.
- `offer`/`answer`/`ice` são relay do servidor com `from` preenchido; o alvo
  (`to`) precisa estar na mesma sala (senão erro `peer_not_found`).
- `speaking`: broadcast com `{user_id, speaking}`; client envia apenas em
  transições (threshold ~18 em frequência média, a cada 200 ms).
- **ICE servers** nesta fase: apenas `stun:stun.l.google.com:19302` (LAN OK).
  TURN via Cloudflare Calls entra no milestone `feat/turn`.
- `voice-joined` (ack ao entrante, com membros atuais) + `voice-peer-joined`/
  `voice-peer-left` (eventos aos demais) + `presence` (sincronização de estado).
- **`joined.users` inclui o próprio usuário**, igual ao `presence` (evita lista
  de membros inconsistente até o primeiro `presence`/voice-join).
- **Mute** local: `track.enabled = false` (mantém a conexão).

## TURN / Cloudflare Calls (milestone 3, 2026-08-12 — implementado, INATIVO)

> **Importante**: implementado mas **inativo** por falta de método de
> pagamento no Cloudflare (decisão de 2026-08-12: manter STUN-only por ora).
> Para ativar, basta configurar as variáveis `CONCORD_TURN_KEY_ID`/`SECRET`.

- O **backend** gera credenciais curtas via API
  `POST rtc.live.cloudflare.com/v1/turn/keys/{key_id}/credentials/generate-ice-servers`
  com `Authorization: Bearer {secret}` e `{"ttl": 86400}` (máx. 48h).
- O browser recebe `iceServers` prontos por `GET /api/turn-credentials`.
  O secret da TURN key **nunca** vai para o frontend.
- **Cache**: credenciais são cacheadas no servidor por `ttl - 60s`.
- **Configuração por env**: `CONCORD_TURN_KEY_ID` + `CONCORD_TURN_KEY_SECRET`.
  Sem elas, degrada para **STUN-only** (Google) — LAN funciona, remoto pode
  falhar com NAT restritivo.
- TTL configurável: `CONCORD_TURN_TTL`.
- Alternativa sem cartão (futura, não implementada): **OpenRelay static auth**
  — `turn:staticauth.openrelay.metered.ca:80/443`, secret `openrelayprojectsecret`,
  credenciais HMAC-SHA1 geradas localmente (padrão TURN REST). 20 GB/mês.
- Grátis: 1 TB/mês de relé (Cloudflare).

## Screen share — mesh P2P (milestone 4, 2026-08-12 — implementado)

- **Captura**: `getDisplayMedia({video: true, audio: true})` — tela + áudio da
  aba (Chrome/Firefox). Áudio de apps externos é limite do browser (decisão #7).
- **PCs separados por peer**: mapa `screenPcs` (userId → RTCPeerConnection),
  independente dos PCs de voz (`pcs`). O compartilhador é o **initiator** e
  cria o `offer` de tela para cada peer do canal de voz; os receptores usam
  `onScreenStart`/`onScreenOffer` para criar o PC e responder `answer`.
- **Sinalização com `kind`**: `offer`/`answer`/`ice` ganham `kind: "screen"`
  (default `"voice"`). O backend apenas relaya o campo; o client despacha para
  `onScreen*` conforme o `kind`.
- **Protocolo**: `screen-start` (broadcast excluindo remetente, exige estar no
  canal de voz — senão `not_in_voice`), `screen-stop` (broadcast ao sair do
  canal, parar o share, ou desconectar). O remetente só recebe o `stop` local
  do own `onShareStateChange`.
- **Tile local**: `video.muted = true` (evita eco do próprio share).
- **Falhas**: se o `connectionState` cair para `failed`/`closed`, fecha o peer.

## Diagnóstico WebRTC na LAN (milestone 4.5, 2026-08-12)

- **Sintoma reportado**: voz picotada em 2 abas no mesmo PC, via Wi-Fi.
- **Hipótese descartada primeiro**: o TURN não entra na LAN (host candidate
  sempre ganha; TURN é relé apenas quando P2P direto falha). O commit de TURN
  não alterou codec/banda vazia — só tornou `iceServers` configurável.
- **Medida adotada**: painel discreto **"Diagnóstico WebRTC"** no sidebar
  (`<details>`), atualizado a cada 2 s via `getStats()` enquanto estiver no
  canal de voz. Por peer mostra: tipo do candidatePair selecionado
  (`host`/`srflx`/`relay` — verde/ambar), `jitter`, `packetLoss` e `RTT`.
- **Uso**: abrir as 2 abas na LAN, comparar com/sem fones e com/sem share para
  isolar o culpado real (loop de áudio entre abas, CPU de encode, ou rede).
- **Conclusão (2026-08-12)**: testes reais via cloudflared (notebook + celular)
  validaram voz e share normalmente. A voz "picotada" em **2 abas no mesmo PC**
  é **alça de eco acústico** (limitação física, não bug): cada aba toca a voz
  da outra nas caixas e o mic capta o retorno; o cancelamento de eco de cada
  browser não cobre o áudio do outro browser (contextos separados). Mesmo
  comportamento de Discord/Meet/Teams — múltiplos clientes no mesmo cômodo
  exigem **fones de ouvido**.

## Limitações conhecidas (ver docs/deploy.md)

- Áudio de apps externos não capturável no browser.
- **2+ clientes no mesmo PC/cômodo sem fones**: alça de eco — voz
  incompreensível. Limitação física; usar fones (ver seção de diagnóstico).
- URL do túnel muda a cada restart (script imprime; upgrade p/ named tunnel
  exige domínio próprio).
- Sem SLA no quick tunnel — ok para uso pessoal/time pequeno.
- **STUN-only (TURN adiado)**: conexão entre NATs simétricos/restritivos pode
  falhar. Ativar TURN quando houver método de pagamento (Cloudflare) ou usar
  OpenRelay static auth (grátis, sem cartão).
