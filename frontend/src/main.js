import { ConcordSocket } from "./ws.js";
import { VoiceManager } from "./voice.js";
import { chatMessage, el, renderMembers, systemMessage } from "./ui.js";

const joinForm = document.getElementById("join-form");
const joinScreen = document.getElementById("join-screen");
const chatScreen = document.getElementById("chat-screen");
const joinError = document.getElementById("join-error");
const messageList = document.getElementById("message-list");
const chatForm = document.getElementById("chat-form");
const chatInput = document.getElementById("chat-input");
const roomName = document.getElementById("room-name");
const connectionStatus = document.getElementById("connection-status");

const voiceToggle = document.getElementById("voice-toggle");
const muteToggle = document.getElementById("mute-toggle");
const shareToggle = document.getElementById("share-toggle");
const voiceStatus = document.getElementById("voice-status");

const state = {
  socket: null,
  selfId: null,
  room: null,
  members: new Map(),
  voiceSet: new Set(),
  speaking: new Set(),
  voice: null, // VoiceManager
};

joinForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const nickname = document.getElementById("nickname").value.trim();
  const room = document.getElementById("room").value.trim() || "general";
  if (!nickname) {
    joinError.textContent = "Informe um apelido.";
    joinError.classList.remove("hidden");
    return;
  }

  const socket = new ConcordSocket();
  wire(socket, room);
  state.socket = socket;
  state.room = room;

  try {
    await socket.connect();
    socket.send({ type: "join", nickname, room });
  } catch {
    joinError.textContent = "Não foi possível conectar. Verifique o túnel/servidor.";
    joinError.classList.remove("hidden");
  }
});

voiceToggle.addEventListener("click", async () => {
  if (!state.voice) return;
  if (!state.voice.inVoice) {
    try {
      await state.voice.join();
      voiceStatus.textContent = "";
      voiceStatus.classList.remove("error");
      voiceToggle.textContent = "Sair do canal";
      voiceToggle.classList.add("leave");
      muteToggle.classList.remove("hidden");
      shareToggle.classList.remove("hidden");
      startDiag();
    } catch (err) {
      voiceStatus.textContent =
        err.message === "microfone_indisponivel"
          ? "Microfone negado ou indisponível."
          : "Erro ao entrar no canal de voz.";
      voiceStatus.classList.add("error");
    }
  } else {
    state.voice.leave();
    voiceToggle.textContent = "Entrar no canal";
    voiceToggle.classList.remove("leave");
    muteToggle.classList.add("hidden");
    muteToggle.textContent = "Mudo";
    muteToggle.classList.remove("muted");
    shareToggle.classList.add("hidden");
    syncShareButton(false);
    stopDiag();
    document.getElementById("diag-stats").textContent = "";
  }
});

muteToggle.addEventListener("click", () => {
  const muted = state.voice.toggleMute();
  muteToggle.textContent = muted ? "Não mudo" : "Mudo";
  muteToggle.classList.toggle("muted", muted);
});

shareToggle.addEventListener("click", async () => {
  if (!state.voice) return;
  if (!state.voice.inVoice) {
    voiceStatus.textContent = "Entre no canal de voz antes de compartilhar.";
    voiceStatus.classList.add("error");
    return;
  }
  if (state.voice.sharing) {
    state.voice.stopShare();
    return;
  }
  try {
    await state.voice.startShare();
  } catch (err) {
    voiceStatus.textContent =
      err && err.name === "NotAllowedError"
        ? "Compartilhamento de tela negado."
        : "Erro ao compartilhar tela.";
    voiceStatus.classList.add("error");
  }
});

function wire(socket, room) {
  socket.on("joined", (msg) => {
    state.selfId = msg.self_id;
    roomName.textContent = msg.room;
    joinScreen.classList.add("hidden");
    chatScreen.classList.remove("hidden");
    chatInput.focus();

    state.voice = new VoiceManager(socket, {
      selfId: state.selfId,
      room: msg.room,
      onRemoteStream: (userId, stream) => renderRemoteStream(userId, stream),
      onScreenStream: (userId, stream) => renderScreenTile(userId, stream),
      onShareStateChange: (sharing) => syncShareButton(sharing),
      onSpeaking: (userId, speaking) => setSpeaking(userId, speaking),
    });
    fetchTurnCredentials().then((iceServers) => {
      if (iceServers && state.voice) state.voice.setIceServers(iceServers);
    });

    messageList.textContent = "";
    for (const m of msg.history) messageList.appendChild(chatMessage(m, state.selfId));
    messageList.appendChild(
      systemMessage(`Você entrou na sala ${msg.room} (${msg.users.length} presente(s)).`)
    );

    for (const user of msg.users) state.members.set(user.id, user);
    state.voiceSet = new Set(msg.voice);
    state.speaking = new Set();
    refreshPresence();
    chatInput.placeholder = `Mensagem no #${msg.room}`;
    scrollToBottom();
  });

  socket.on("chat", (msg) => {
    messageList.appendChild(chatMessage(msg, state.selfId));
    scrollToBottom();
  });

  socket.on("user-joined", (msg) => {
    const user = msg.user;
    state.members.set(user.id, user);
    messageList.appendChild(systemMessage(`${user.nickname} entrou na sala.`));
    refreshPresence();
    scrollToBottom();
  });

  socket.on("user-left", (msg) => {
    const user = state.members.get(msg.user.id);
    state.members.delete(msg.user.id);
    state.voiceSet.delete(msg.user.id);
    state.speaking.delete(msg.user.id);
    if (state.voice) state.voice.onPeerLeft(msg.user.id);
    messageList.appendChild(
      systemMessage(`${user ? user.nickname : msg.user.id} saiu da sala.`)
    );
    refreshPresence();
    scrollToBottom();
  });

  socket.on("presence", (msg) => {
    state.members.clear();
    for (const u of msg.users) state.members.set(u.id, u);
    state.voiceSet = new Set(msg.voice);
    refreshPresence();
  });

  socket.on("voice-joined", (msg) => {
    if (state.voice) state.voice.onVoiceJoined(msg.members);
  });

  socket.on("voice-peer-joined", (msg) => {
    if (state.voice) state.voice.onPeerJoined(msg.user);
  });

  socket.on("voice-peer-left", (msg) => {
    if (state.voice) state.voice.onPeerLeft(msg.user_id);
  });

  socket.on("screen-start", (msg) => {
    if (state.voice) state.voice.onScreenStart(msg.user);
  });

  socket.on("screen-stop", (msg) => {
    if (state.voice) state.voice.onScreenStop(msg.user_id);
  });

  socket.on("offer", (msg) => {
    if (state.voice) {
      if (msg.kind === "screen") state.voice.onScreenOffer(msg.from, msg.sdp);
      else state.voice.onOffer(msg.from, msg.sdp);
    }
  });

  socket.on("answer", (msg) => {
    if (state.voice) {
      if (msg.kind === "screen") state.voice.onScreenAnswer(msg.from, msg.sdp);
      else state.voice.onAnswer(msg.from, msg.sdp);
    }
  });

  socket.on("ice", (msg) => {
    if (state.voice) {
      if (msg.kind === "screen") state.voice.onScreenIce(msg.from, msg.candidate);
      else state.voice.onIce(msg.from, msg.candidate);
    }
  });

  socket.on("speaking", (msg) => {
    setSpeaking(msg.user_id, msg.speaking);
  });

  socket.on("error", (msg) => {
    console.warn("erro do servidor:", msg.payload);
  });

  socket.on("close", () => {
    connectionStatus.textContent = "desconectado";
    connectionStatus.className = "status disconnected";
    stopDiag();
    if (state.voice) state.voice.closeAll();
  });
}

chatForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const text = chatInput.value.trim();
  if (!text) return;
  state.socket.send({ type: "chat", text });
  chatInput.value = "";
  chatInput.focus();
});

function refreshPresence() {
  renderMembers(
    [...state.members.values()],
    state.voiceSet || new Set(),
    state.selfId,
    state.speaking || new Set()
  );
}

function setSpeaking(userId, speaking) {
  if (!state.speaking) state.speaking = new Set();
  if (speaking) state.speaking.add(userId);
  else state.speaking.delete(userId);
  refreshPresence();
}

function renderRemoteStream(userId, stream) {
  let wrap = document.getElementById(`remote-${userId}`);
  if (!stream) {
    if (wrap) wrap.remove();
    return;
  }
  if (!wrap) {
    wrap = el("div", "voice-tile");
    wrap.id = `remote-${userId}`;
    wrap.appendChild(el("div", "voice-tile-name", state.members.get(userId)?.nickname || userId));
    document.getElementById("voice-tiles").appendChild(wrap);
  }
  const audio = wrap.querySelector("audio") || document.createElement("audio");
  audio.autoplay = true;
  audio.srcObject = stream;
  if (!audio.parentElement) wrap.appendChild(audio);
}

function renderScreenTile(userId, stream) {
  const container = document.getElementById("screen-tiles");
  if (!stream) {
    const wrap = document.getElementById(`screen-${userId}`);
    if (wrap) wrap.remove();
    return;
  }
  let wrap = document.getElementById(`screen-${userId}`);
  if (!wrap) {
    wrap = el("div", "screen-tile");
    wrap.id = `screen-${userId}`;
    wrap.appendChild(el("div", "screen-tile-name", state.members.get(userId)?.nickname || userId));
    const video = document.createElement("video");
    video.autoplay = true;
    video.muted = userId === state.selfId;
    wrap.appendChild(video);

    const controls = el("div", "screen-tile-controls");
    const maximizeBtn = el("button", null, "⛶ Maximizar");
    maximizeBtn.addEventListener("click", () => {
      const isMax = wrap.classList.toggle("maximized");
      maximizeBtn.textContent = isMax ? "✕ Reduzir" : "⛶ Maximizar";
    });
    controls.appendChild(maximizeBtn);
    wrap.appendChild(controls);
    container.appendChild(wrap);
  }
  const video = wrap.querySelector("video");
  video.srcObject = stream;
}

function syncShareButton(sharing) {
  if (!shareToggle) return;
  shareToggle.textContent = sharing
    ? "Parar compartilhamento"
    : "Compartilhar tela";
  shareToggle.classList.toggle("live", sharing);
}

let diagTimer = null;

function startDiag() {
  stopDiag();
  diagTimer = setInterval(async () => {
    if (!state.voice || !state.voice.inVoice) return;
    const report = await state.voice.getStatsReport();
    renderDiag(report);
  }, 2000);
}

function stopDiag() {
  if (diagTimer) {
    clearInterval(diagTimer);
    diagTimer = null;
  }
}

function renderDiag(report) {
  const box = document.getElementById("diag-stats");
  if (!box) return;
  if (!report.length) {
    box.textContent = "sem conexões ativas";
    return;
  }
  box.textContent = "";
  for (const peer of report) {
    const line = el("div", "diag-line");
    const name = state.members.get(peer.userId)?.nickname || peer.userId;
    if (peer.error) {
      line.textContent = `${name} [${peer.kind}]: erro getStats`;
    } else {
      const pair = peer.candidatePair || "—";
      const pairCls = pair.includes("host") ? "host" : pair.includes("relay") || pair.includes("srflx") ? "srflx" : "";
      const pairSpan = el("span", pairCls, pair);
      const jitter = peer.jitter != null ? (peer.jitter * 1000).toFixed(1) + "ms" : "—";
      const loss = peer.packetLoss != null ? peer.packetLoss + "pkts" : "—";
      const rtt = peer.rtt != null ? (peer.rtt * 1000).toFixed(0) + "ms" : "—";
      line.appendChild(el("span", null, `[${peer.kind}] ${name}: `));
      line.appendChild(pairSpan);
      line.appendChild(el("span", null, ` | jitter ${jitter} | perda ${loss} | RTT ${rtt}`));
    }
    box.appendChild(line);
  }
}

async function fetchTurnCredentials() {
  try {
    const resp = await fetch("/api/turn-credentials");
    if (!resp.ok) return null;
    const data = await resp.json();
    return data.iceServers;
  } catch {
    return null;
  }
}

function scrollToBottom() {
  messageList.scrollTop = messageList.scrollHeight;
}
