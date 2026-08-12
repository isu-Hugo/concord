export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function systemMessage(text) {
  const li = el("li", "message-system", text);
  return li;
}

export function chatMessage(msg, selfId) {
  const li = el("li");
  const meta = el("div", "message-meta");
  meta.appendChild(el("span", "message-author", msg.user.nickname));
  meta.appendChild(document.createTextNode(`  ${timeStr(msg.created_at)}`));
  li.appendChild(meta);
  li.appendChild(el("div", "message-text", msg.text));
  return li;
}

function timeStr(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

export function renderMembers(users, voiceSet, selfId, speakingSet = new Set()) {
  const list = document.getElementById("member-list");
  list.textContent = "";
  for (const user of users) {
    const li = el("li");
    if (speakingSet.has(user.id)) li.classList.add("speaking");
    const inVoice = voiceSet.has(user.id);
    if (inVoice) {
      li.appendChild(el("span", "voice-badge", "\u25C8"));
    }
    li.appendChild(el("span", null, user.nickname));
    list.appendChild(li);
  }
}
