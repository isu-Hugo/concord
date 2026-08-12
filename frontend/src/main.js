import { ConcordSocket } from "./ws.js";
import { chatMessage, el, renderMembers, systemMessage } from "./ui.js";

const joinForm = document.getElementById("join-form");
const joinScreen = document.getElementById("join-screen");
const chatScreen = document.getElementById("chat-screen");
const joinError = document.getElementById("join-error");
const messageList = document.getElementById("message-list");
const chatForm = document.getElementById("chat-form");
const chatInput = document.getElementById("chat-input");
const memberList = document.getElementById("member-list");
const roomName = document.getElementById("room-name");
const connectionStatus = document.getElementById("connection-status");

const state = {
  socket: null,
  selfId: null,
  room: null,
  members: new Map(),
  voice: new Set(),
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

function wire(socket, room) {
  socket.on("joined", (msg) => {
    state.selfId = msg.self_id;
    roomName.textContent = msg.room;
    joinScreen.classList.add("hidden");
    chatScreen.classList.remove("hidden");
    chatInput.focus();

    messageList.textContent = "";
    for (const m of msg.history) messageList.appendChild(chatMessage(m, state.selfId));
    messageList.appendChild(
      systemMessage(`Você entrou na sala ${msg.room} (${msg.users.length} presente(s)).`)
    );

    for (const user of msg.users) state.members.set(user.id, user);
    state.voice = new Set(msg.voice);
    renderMembers(msg.users, msg.voice, state.selfId);
    chatInput.placeholder = `Mensagem no #${msg.room}`;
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
    state.voice.delete(msg.user.id);
    messageList.appendChild(
      systemMessage(`${user ? user.nickname : msg.user.id} saiu da sala.`)
    );
    refreshPresence();
    scrollToBottom();
  });

  socket.on("presence", (msg) => {
    state.members.clear();
    for (const u of msg.users) state.members.set(u.id, u);
    state.voice = new Set(msg.voice);
    refreshPresence();
  });

  socket.on("error", (msg) => {
    console.warn("erro do servidor:", msg.payload);
  });

  socket.on("close", () => {
    connectionStatus.textContent = "desconectado";
    connectionStatus.className = "status disconnected";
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
  renderMembers([...state.members.values()], state.voice, state.selfId);
}

function scrollToBottom() {
  messageList.scrollTop = messageList.scrollHeight;
}
