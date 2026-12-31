// Chausar — room connection.

export class Net {
  constructor() {
    this.ws = null;
    this.handlers = new Map();
    this.connected = false;
  }

  on(type, fn) {
    if (!this.handlers.has(type)) this.handlers.set(type, []);
    this.handlers.get(type).push(fn);
    return this;
  }

  emit(type, data) {
    (this.handlers.get(type) || []).forEach((fn) => {
      try { fn(data); } catch (e) { console.error(e); }
    });
  }

  url() {
    const relay = new URLSearchParams(location.search).get('relay');
    if (relay) return relay;
    // inside the Android app the page is loaded from file://, so rooms live on the deployed server
    // rooms always live on the relay server, wherever the game itself is served from
    const devHost = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
    if (devHost && location.protocol !== 'file:') {
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      return proto + '//' + location.host + '/ws';
    }
    return 'wss://chausar.onrender.com/ws';
  }

  connect() {
    if (this.ws && (this.ws.readyState === 0 || this.ws.readyState === 1)) return Promise.resolve();
    return new Promise((resolve, reject) => {
      let ws;
      try { ws = new WebSocket(this.url()); } catch (e) { reject(e); return; }
      this.ws = ws;
      const timer = setTimeout(() => { if (!this.connected) reject(new Error('timeout')); }, 75000);
      ws.onopen = () => { this.connected = true; clearTimeout(timer); resolve(); };
      ws.onerror = () => { clearTimeout(timer); reject(new Error('cannot reach the room server')); };
      ws.onclose = () => {
        const was = this.connected;
        this.connected = false;
        if (was) this.emit('close', {});
      };
      ws.onmessage = (ev) => {
        let msg;
        try { msg = JSON.parse(ev.data); } catch { return; }
        this.emit(msg.t, msg);
      };
    });
  }

  send(obj) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(obj));
  }

  close() {
    if (this.ws) { try { this.ws.close(); } catch {} }
    this.ws = null;
    this.connected = false;
  }
}
