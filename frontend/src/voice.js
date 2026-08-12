const DEFAULT_ICE_SERVERS = [{ urls: "stun:stun.l.google.com:19302" }];
const SPEAKING_THRESHOLD = 18;
const SPEAKING_INTERVAL_MS = 200;

export class VoiceManager {
  constructor(socket, { selfId, room, onRemoteStream, onSpeaking, iceServers }) {
    this.socket = socket;
    this.selfId = selfId;
    this.room = room;
    this.onRemoteStream = onRemoteStream;
    this.onSpeaking = onSpeaking;
    this.iceServers = iceServers || DEFAULT_ICE_SERVERS;

    this.pcs = new Map(); // userId -> RTCPeerConnection
    this.remoteStreams = new Map(); // userId -> MediaStream
    this.localStream = null;
    this.inVoice = false;
    this.muted = false;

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
    this.inVoice = false;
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
  }

  onPeerJoined(user) {
    this.ensurePeer(user.id);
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
}
