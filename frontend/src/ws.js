const PING_INTERVAL_MS = 30000;

export class ConcordSocket {
  constructor() {
    this.ws = null;
    this.handlers = new Map();
    this._heartbeat = null;
  }

  on(type, fn) {
    if (!this.handlers.has(type)) this.handlers.set(type, []);
    this.handlers.get(type).push(fn);
  }

  connect() {
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const url = `${proto}//${window.location.host}/ws`;
    this.ws = new WebSocket(url);
    this.ws.onmessage = (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      const listeners = this.handlers.get(msg.type);
      if (listeners) for (const fn of listeners) fn(msg);
    };
    this.ws.onclose = () => {
      clearInterval(this._heartbeat);
      const listeners = this.handlers.get("close");
      if (listeners) for (const fn of listeners) fn();
    };
    return new Promise((resolve, reject) => {
      this.ws.onopen = () => {
        this._startHeartbeat();
        resolve();
      };
      this.ws.onerror = () => reject(new Error("falha ao conectar"));
    });
  }

  send(obj) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(obj));
    }
  }

  close() {
    clearInterval(this._heartbeat);
    if (this.ws) this.ws.close();
  }

  _startHeartbeat() {
    clearInterval(this._heartbeat);
    this._heartbeat = setInterval(() => {
      this.send({ type: "ping" });
    }, PING_INTERVAL_MS);
  }
}
