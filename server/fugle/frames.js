'use strict';
// RFC 6455 影格編解碼（零相依）。用戶端送出的影格必須遮罩，伺服器送出的不遮罩。
const crypto = require('crypto');

const OP = { CONT: 0x0, TEXT: 0x1, BINARY: 0x2, CLOSE: 0x8, PING: 0x9, PONG: 0xA };
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function acceptKey(key) {
  return crypto.createHash('sha1').update(key + GUID).digest('base64');
}

function encodeFrame(opcode, payload, mask) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload || '', 'utf8');
  const len = data.length;
  let head;
  if (len < 126) { head = Buffer.alloc(2); head[1] = len; }
  else if (len < 65536) { head = Buffer.alloc(4); head[1] = 126; head.writeUInt16BE(len, 2); }
  else { head = Buffer.alloc(10); head[1] = 127; head.writeUInt32BE(0, 2); head.writeUInt32BE(len, 6); }
  head[0] = 0x80 | opcode;
  if (!mask) return Buffer.concat([head, data]);
  head[1] |= 0x80;
  const key = crypto.randomBytes(4);
  const masked = Buffer.alloc(len);
  for (let i = 0; i < len; i++) masked[i] = data[i] ^ key[i & 3];
  return Buffer.concat([head, key, masked]);
}

// 串流解析：push(chunk) 後以 onFrame({opcode, payload, fin}) 回呼；格式錯誤時丟出 Error
class FrameParser {
  constructor(opts) {
    opts = opts || {};
    this.buf = Buffer.alloc(0);
    this.maxPayload = opts.maxPayload || 4 * 1024 * 1024;
    this.expectMasked = !!opts.expectMasked;   // 伺服器端解析用戶端影格時為 true
    this.fragments = [];
    this.fragOpcode = 0;
    this.fragSize = 0;
  }

  push(chunk, onMessage, onControl) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    for (;;) {
      const b = this.buf;
      if (b.length < 2) return;
      const fin = (b[0] & 0x80) !== 0;
      if (b[0] & 0x70) throw new Error('不支援的保留位元');
      const opcode = b[0] & 0x0f;
      const masked = (b[1] & 0x80) !== 0;
      let len = b[1] & 0x7f;
      let off = 2;
      if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); off = 4; }
      else if (len === 127) {
        if (b.length < 10) return;
        if (b.readUInt32BE(2) !== 0) throw new Error('影格過大');
        len = b.readUInt32BE(6); off = 10;
      }
      if (len > this.maxPayload) throw new Error('影格過大');
      if (this.expectMasked !== masked) throw new Error('遮罩設定不符合規範');
      const need = off + (masked ? 4 : 0) + len;
      if (b.length < need) return;
      let payload = b.slice(off + (masked ? 4 : 0), need);
      if (masked) {
        const key = b.slice(off, off + 4);
        const out = Buffer.alloc(len);
        for (let i = 0; i < len; i++) out[i] = payload[i] ^ key[i & 3];
        payload = out;
      }
      this.buf = b.slice(need);
      if (opcode >= 0x8) {
        if (!fin || len > 125) throw new Error('控制影格格式錯誤');
        onControl(opcode, payload);
        continue;
      }
      if (opcode === OP.CONT) {
        if (!this.fragments.length) throw new Error('未預期的接續影格');
      } else if (this.fragments.length) {
        throw new Error('分段訊息尚未結束');
      } else {
        this.fragOpcode = opcode;
      }
      this.fragments.push(payload);
      this.fragSize += payload.length;
      if (this.fragSize > this.maxPayload) throw new Error('訊息過大');
      if (fin) {
        const full = this.fragments.length === 1 ? this.fragments[0] : Buffer.concat(this.fragments);
        const op = this.fragOpcode;
        this.fragments = []; this.fragSize = 0;
        onMessage(op, full);
      }
    }
  }
}

module.exports = { OP: OP, acceptKey: acceptKey, encodeFrame: encodeFrame, FrameParser: FrameParser };
