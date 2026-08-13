const DEFAULT_ICE_SERVERS = [{ urls: "stun:stun.l.google.com:19302" }];
const SPEAKING_THRESHOLD = 18;
const SPEAKING_INTERVAL_MS = 200;

export class VoiceManager {
  constructor(socket, { selfId, room, onRemoteStream, onScreenStream, onShareStateChange, onSpeaking, iceServers }) {
    this.socket = socket;
    this.selfId = selfId;
    this.room = room;
    this.onRemoteStream = onRemoteStream;
    this.onScreenStream = onScreenStream;
    this.onShareStateChange = onShareStateChange;
    this.onSpeaking = onSpeaking;
    this.iceServers = iceServers || DEFAULT_ICE_SERVERS;

    this.pcs = new Map(); // userId -> RTCPeerConnection (voz)
    this.screenPcs = new Map(); // userId -> RTCPeerConnection (screen)
    this.screenStreams = new Map(); // userId -> MediaStream (screen)
    this.remoteStreams = new Map(); // userId -> MediaStream (voz)
    this.localStream = null;
    this.screenStream = null;
    this.inVoice = false;
    this.muted = false;
    this.sharing = false;

    this._ctx = null;
    this._analyser = null;
    this._data = null;
    this._speaking = null;
    this._timer = null;
  }

  async join() {
    if (this.inVoice) return;
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: false,
      });
    } catch {
      throw new Error("microfone_indisponivel");
    }
    this.localStream = stream;
    this.inVoice = true;
    this.socket.send({ type: "voice-join" });
    this._startSpeakingDetection();
  }

  leave() {
    if (!this.inVoice) return;
    this.sharing && this.stopShare();
    this.sharing = false;
    this._stopSpeakingDetection();
    this._reportSpeaking(false);
    for (const userId of [...this.pcs.keys()]) this.closePeer(userId);
    if (this.localStream) {
      this.localStream.getTracks().forEach((t) => t.stop());
      this.localStream = null;
    }
    this.socket.send({ type: "voice-leave" });
  }

  toggleMute() {
    this.muted = !this.muted;
    if (this.localStream) {
      this.localStream.getAudioTracks().forEach((t) => (t.enabled = !this.muted));
    }
    return this.muted;
  }

  /* ---- eventos recebidos ---- */

  onVoiceJoined(members) {
    for (const m of members) this.ensurePeer(m.id);
    if (this.sharing) for (const m of members) this.createScreenPC(m.id, true);
  }

  onPeerJoined(user) {
    this.ensurePeer(user.id);
    if (this.sharing) this.createScreenPC(user.id, true);
  }

  onPeerLeft(userId) {
    this.closePeer(userId);
  }

  onOffer(from, sdp) {
    let pc = this.pcs.get(from.id);
    if (!pc) {
      pc = this.createPC(from.id);
      this.pcs.set(from.id, pc);
      this.addLocalTracks(pc);
    }
    pc.setRemoteDescription(sdp).then(() => {
      return pc.createAnswer().then((answer) => {
        return pc.setLocalDescription(answer).then(() => {
          this.socket.send({ type: "answer", to: from.id, sdp: pc.localDescription });
        });
      });
    }).catch((err) => {
      console.error("falha ao responder offer de", from.id, err);
    });
  }

  onAnswer(from, sdp) {
    const pc = this.pcs.get(from.id);
    if (!pc) return;
    pc.setRemoteDescription(sdp).catch((err) => {
      console.error("falha ao aplicar answer de", from.id, err);
    });
  }

  onIce(from, candidate) {
    const pc = this.pcs.get(from.id);
    if (!pc || !candidate) return;
    pc.addIceCandidate(candidate).catch((err) => {
      console.warn("falha ao adicionar ICE de", from.id, err);
    });
  }

  setIceServers(iceServers) {
    if (Array.isArray(iceServers) && iceServers.length) {
      this.iceServers = iceServers;
    }
  }

  /* ---- mesh ---- */

  ensurePeer(userId) {
    if (this.pcs.has(userId) || !this.inVoice || userId === this.selfId) return;
    const pc = this.createPC(userId);
    this.pcs.set(userId, pc);
    this.addLocalTracks(pc);
    // regra determinística: quem tem id menor inicia a negociação
    if (this.selfId < userId) {
      this.makeOffer(pc, userId);
    }
  }

  createPC(userId) {
    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    pc.onicecandidate = (event) => {
      if (event.candidate) {
        this.socket.send({
          type: "ice",
          to: userId,
          candidate: event.candidate.toJSON(),
        });
      }
    };
    pc.ontrack = (event) => {
      const stream = event.streams[0];
      this.remoteStreams.set(userId, stream);
      this.onRemoteStream(userId, stream);
    };
    pc.onconnectionstatechange = () => {
      if (["failed", "closed"].includes(pc.connectionState)) {
        this.closePeer(userId);
      }
    };
    return pc;
  }

  addLocalTracks(pc) {
    if (this.localStream) {
      for (const track of this.localStream.getTracks()) {
        pc.addTrack(track, this.localStream);
      }
    }
  }

  async makeOffer(pc, userId) {
    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      this.socket.send({ type: "offer", to: userId, sdp: pc.localDescription });
    } catch (err) {
      console.error("falha ao criar offer para", userId, err);
    }
  }

  closePeer(userId) {
    const pc = this.pcs.get(userId);
    if (pc) {
      pc.onicecandidate = null;
      pc.ontrack = null;
      pc.onconnectionstatechange = null;
      try {
        pc.close();
      } catch {}
      this.pcs.delete(userId);
    }
    if (this.remoteStreams.has(userId)) {
      this.remoteStreams.delete(userId);
      this.onRemoteStream(userId, null);
    }
  }

  closeAll() {
    for (const userId of [...this.pcs.keys()]) this.closePeer(userId);
    this._closeScreenPcs();
    this._stopSpeakingDetection();
    this.inVoice = false;
  }

  /* ---- detecção de fala ---- */

  _startSpeakingDetection() {
    if (!this.localStream || this._ctx) return;
    this._ctx = new AudioContext();
    this._analyser = this._ctx.createAnalyser();
    this._analyser.fftSize = 512;
    const source = this._ctx.createMediaStreamSource(this.localStream);
    source.connect(this._analyser);
    this._data = new Uint8Array(this._analyser.frequencyBinCount);
    this._speaking = null;
    this._tick();
  }

  _tick() {
    if (!this.inVoice) return;
    if (this._analyser && this._data) {
      this._analyser.getByteFrequencyData(this._data);
      let sum = 0;
      for (let i = 0; i < this._data.length; i++) sum += this._data[i];
      const avg = sum / this._data.length;
      const speaking = avg > SPEAKING_THRESHOLD;
      if (speaking !== this._speaking) {
        this._speaking = speaking;
        this.socket.send({ type: "speaking", speaking });
      }
    }
    this._timer = setTimeout(() => this._tick(), SPEAKING_INTERVAL_MS);
  }

  _stopSpeakingDetection() {
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    if (this._ctx) {
      this._ctx.close().catch(() => {});
      this._ctx = null;
    }
    this._analyser = null;
    this._data = null;
    this._speaking = null;
  }

  _reportSpeaking(speaking) {
    if (speaking !== this._speaking) {
      this._speaking = speaking;
      this.socket.send({ type: "speaking", speaking });
    }
  }

  async startShare() {
    if (this.sharing) return;
    try {
      this.screenStream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: true,
      });
      this.screenStream.getVideoTracks()[0].onended = () => this.stopShare();
      this.sharing = true;
      this.socket.send({ type: "screen-start" });
      for (const peerId of [...this.pcs.keys()]) this.createScreenPC(peerId, true);
      this.onShareStateChange?.(true);
    } catch (err) {
      console.error("Erro ao compartilhar tela:", err);
      this.sharing = false;
      this.onShareStateChange?.(false);
      throw err;
    }
  }

  stopShare() {
    if (!this.sharing) return;
    this.sharing = false;
    this._stopShareInternal();
  }

  _stopShareInternal() {
    for (const peerId of [...this.screenPcs.keys()]) this.closeScreenPeer(peerId);
    if (this.screenStream) {
      this.screenStream.getTracks().forEach((t) => t.stop());
      this.screenStream = null;
    }
    this.socket.send({ type: "screen-stop" });
    this.onShareStateChange?.(false);
  }

  createScreenPC(userId, asInitiator) {
    if (this.screenPcs.has(userId)) return;
    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    pc.onicecandidate = (event) => {
      if (event.candidate) {
        this.socket.send({
          type: "ice",
          to: userId,
          kind: "screen",
          candidate: event.candidate.toJSON(),
        });
      }
    };
    pc.ontrack = (event) => {
      const stream = event.streams[0];
      this.screenStreams.set(userId, stream);
      this.onScreenStream(userId, stream);
    };
    pc.onconnectionstatechange = () => {
      if (["failed", "closed"].includes(pc.connectionState)) {
        this.closeScreenPeer(userId);
      }
    };
    this.screenPcs.set(userId, pc);

    if (asInitiator && this.screenStream) {
      for (const track of this.screenStream.getTracks()) {
        pc.addTrack(track, this.screenStream);
      }
      this.makeScreenOffer(pc, userId);
    }
    return pc;
  }

  async makeScreenOffer(pc, userId) {
    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      this.socket.send({ type: "offer", to: userId, kind: "screen", sdp: pc.localDescription });
    } catch (err) {
      console.error("falha ao criar offer de tela para", userId, err);
    }
  }

  onScreenStart(from) {
    if (!this.inVoice) return;
    this.createScreenPC(from.id, false);
  }

  onScreenStop(userId) {
    this.closeScreenPeer(userId);
  }

  async onScreenOffer(from, sdp) {
    let pc = this.screenPcs.get(from.id);
    if (!pc) {
      pc = this.createScreenPC(from.id, false);
    }
    try {
      await pc.setRemoteDescription(sdp);
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      this.socket.send({ type: "answer", to: from.id, kind: "screen", sdp: pc.localDescription });
    } catch (err) {
      console.error("falha ao aplicar answer de tela de", from.id, err);
    }
  }

  async onScreenAnswer(from, sdp) {
    const pc = this.screenPcs.get(from.id);
    if (pc) {
      try {
        await pc.setRemoteDescription(sdp);
      } catch (err) {
        console.error("falha ao aplicar answer de tela de", from.id, err);
      }
    }
  }

  async onScreenIce(from, candidate) {
    const pc = this.screenPcs.get(from.id);
    if (pc && candidate) {
      try {
        await pc.addIceCandidate(candidate);
      } catch (err) {
        console.warn("falha ao adicionar ICE de tela de", from.id, err);
      }
    }
  }

  closeScreenPeer(userId) {
    const pc = this.screenPcs.get(userId);
    if (pc) {
      pc.onicecandidate = null;
      pc.ontrack = null;
      pc.onconnectionstatechange = null;
      try { pc.close(); } catch {}
      this.screenPcs.delete(userId);
    }
    if (this.screenStreams.has(userId)) {
      this.screenStreams.delete(userId);
      this.onScreenStream(userId, null);
    }
  }

  _closeScreenPcs() {
    for (const id of [...this.screenPcs.keys()]) this.closeScreenPeer(id);
  }

  reportShareState(sharing) {
    if (this.onShareStateChange) this.onShareStateChange(sharing);
  }

  /* ---- diagnóstico ---- */

  async getStatsReport() {
    const out = [];
    for (const userId of this.pcs.keys()) {
      const pc = this.pcs.get(userId);
      if (pc && typeof pc.getStats === "function") {
        try {
          const stats = await pc.getStats();
          out.push({ userId, kind: "voice", ...extractPeerStats(stats) });
        } catch {
          out.push({ userId, kind: "voice", error: true });
        }
      }
    }
    for (const [userId, pc] of this.screenPcs) {
      if (pc && typeof pc.getStats === "function") {
        try {
          const stats = await pc.getStats();
          out.push({ userId, kind: "screen", ...extractPeerStats(stats) });
        } catch {
          out.push({ userId, kind: "screen", error: true });
        }
      }
    }
    return out;
  }
}

function extractPeerStats(stats) {
  const result = { candidatePair: null, jitter: null, packetLoss: null, rtt: null };
  let inbound = null;
  for (const report of stats.values()) {
    if (report.type === "inbound-rtp" && report.kind === "audio") {
      inbound = report;
    } else if (report.type === "transport" && report.selectedCandidatePairId) {
      result.candidatePair = report.selectedCandidatePairId;
    }
  }
  const pairId = result.candidatePair;
  if (pairId) {
    const pair = stats.get(pairId);
    if (pair) {
      const local = pair.localCandidateId && stats.get(pair.localCandidateId);
      const remote = pair.remoteCandidateId && stats.get(pair.remoteCandidateId);
      const type =
        (local && local.candidateType) === (remote && remote.candidateType)
          ? local && local.candidateType
          : ((local && local.candidateType) || "?") + "/" + ((remote && remote.candidateType) || "?");
      result.candidatePair = `${pair.state} (${type})`;
    }
  }
  if (inbound) {
    result.jitter = inbound.jitter;
    result.packetLoss = inbound.packetsLost;
    result.rtt = inbound.roundTripTime;
  }
  return result;
}
