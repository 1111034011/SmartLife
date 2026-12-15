'use strict';
// 最小 WebSocket 用戶端（Node 12 沒有內建，專案又刻意不使用 npm 套件）。
// 只實作本專案需要的部分：文字訊息、自動回應 ping、close 流程。不會記錄任何訊息內容。
const tls = require('tls');
const net = require('net');
const crypto = require('crypto');
const EventEmitter = require('events');
const frames = require('./frames');

const OP = frames.OP;

class WsClient extends EventEmitter {
  // opts: { allowInsecure, connectTimeoutMs }
  constructor(url, opts) {
    super();
    this.url = new URL(url);
    this.opts = opts || {};
    this.state = 'idle';       // idle | connecting | open | closing | closed
    this.socket = null;
    this.parser = null;
    this.closedEmitted = false;
    this.closeSent = false;
  }

  connect() {
    const u = this.url;
    const secure = u.protocol === 'wss:';
    if (!secure && !(u.protocol === 'ws:' && this.opts.allowInsecure)) {
      throw new Error('只允許 wss:// 連線');
    }
    this.state = 'connecting';
    const port = u.port ? parseInt(u.port, 10) : (secure ? 443 : 80);
    const key = crypto.randomBytes(16).toString('base64');
    const onConnected = () => {
      const lines = [
        'GET ' + (u.pathname || '/') + (u.search || '') + ' HTTP/1.1',
        'Host: ' + u.host,
        'Upgrade: websocket',
        'Connection: Upgrade',
        'Sec-WebSocket-Key: ' + key,
        'Sec-WebSocket-Version: 13',
        'User-Agent: smartlife-marketdata',
        '', ''
      ];
      this.socket.write(lines.join('\r\n'));
    };
    const sock = secure
      ? tls.connect({ host: u.hostname, port: port, servername: u.hostname }, onConnected)
      : net.connect({ host: u.hostname, port: port }, onConnected);
    this.socket = sock;
    sock.setNoDelay(true);
    sock.setTimeout(this.opts.connectTimeoutMs || 10000, () => {
      if (this.state === 'connecting') this._fail('連線逾時');
    });

    let head = Buffer.alloc(0);
    let upgraded = false;
    sock.on('data', (chunk) => {
      if (!upgraded) {
        head = Buffer.concat([head, chunk]);
        const end = head.indexOf('\r\n\r\n');
        if (end === -1) { if (head.length > 16384) this._fail('握手回應過大'); return; }
        const text = head.slice(0, end).toString('latin1');
        const rest = head.slice(end + 4);
        const status = parseInt((/^HTTP\/1\.1 (\d{3})/.exec(text) || [])[1], 10);
        if (status !== 101) {
          this.emit('unexpected-response', status || 0);
          return this._fail('握手失敗 HTTP ' + (status || '?'), status || 0);
        }
        const m = /^sec-websocket-accept:\s*(.+)$/im.exec(text);
        if (!m || m[1].trim() !== frames.acceptKey(key)) return this._fail('握手驗證失敗');
        upgraded = true;
        this.state = 'open';
        sock.setTimeout(0);
        this.parser = new frames.FrameParser({ expectMasked: false });
        this.emit('open');
        if (rest.length) this._feed(rest);
        return;
      }
      this._feed(chunk);
    });
    sock.on('error', (err) => { this._fail('連線錯誤：' + (err && err.code ? err.code : 'unknown')); });
    sock.on('close', () => {
      this._emitClose(this.closeInfo ? this.closeInfo.code : 1006, this.closeInfo ? this.closeInfo.reason : '');
    });
  }

  _feed(chunk) {
    try {
      this.parser.push(chunk, (op, payload) => {
        if (op === OP.TEXT) this.emit('message', payload.toString('utf8'));
        // 二進位訊息：本專案用不到，忽略
      }, (op, payload) => {
        if (op === OP.PING) this._write(OP.PONG, payload);
        else if (op === OP.CLOSE) {
          let code = 1005, reason = '';
          if (payload.length >= 2) { code = payload.readUInt16BE(0); reason = payload.slice(2).toString('utf8'); }
          this.closeInfo = { code: code, reason: reason };
          if (!this.closeSent) this._write(OP.CLOSE, payload.length >= 2 ? payload.slice(0, 2) : Buffer.alloc(0));
          this.closeSent = true;
          this.state = 'closing';
          this.socket.end();
        }
      });
    } catch (e) {
      this._fail('通訊協定錯誤');
    }
  }

  _write(opcode, payload) {
    if (!this.socket || this.socket.destroyed || !this.socket.writable) return false;
    this.socket.write(frames.encodeFrame(opcode, payload, true));
    return true;
  }

  send(text) {
    if (this.state !== 'open') return false;
    return this._write(OP.TEXT, Buffer.from(String(text), 'utf8'));
  }

  ping() { return this.state === 'open' && this._write(OP.PING, Buffer.alloc(0)); }

  close(code, reason) {
    if (this.state === 'closed' || this.state === 'closing') return;
    if (this.state === 'open') {
      const r = Buffer.from(reason || '', 'utf8');
      const p = Buffer.alloc(2 + r.length);
      p.writeUInt16BE(code || 1000, 0); r.copy(p, 2);
      this._write(OP.CLOSE, p);
      this.closeSent = true;
      this.closeInfo = { code: code || 1000, reason: reason || '' };
      this.state = 'closing';
      const s = this.socket;
      // 對方沒有回應 close 時 2 秒後強制結束
      setTimeout(() => { if (s && !s.destroyed) s.destroy(); }, 2000).unref();
    } else {
      this.terminate();
    }
  }

  terminate() {
    if (this.socket && !this.socket.destroyed) this.socket.destroy();
    this._emitClose(1006, '');
  }

  _fail(message, status) {
    this.lastError = message;
    this.failStatus = status || 0;
    if (this.socket && !this.socket.destroyed) this.socket.destroy();
    this._emitClose(1006, message);
  }

  _emitClose(code, reason) {
    if (this.closedEmitted) return;
    this.closedEmitted = true;
    this.state = 'closed';
    this.emit('close', code, reason, this.failStatus || 0);
  }
}

module.exports = { WsClient: WsClient };
