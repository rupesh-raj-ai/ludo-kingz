// Chausar — board renderer (canvas 2D). Own artwork: ivory board, gold lines,
// carved-look yards and a small lotus emblem at the centre.

import { RING, START, SAFE, HOME_COL, YARD, cellOf, ringIndexFor, BOARDS, boardOf, cellOfOn, ringIndexOn } from './engine.js';

export const PALETTE = {
  red:    { base: '#E23B33', dark: '#B32A24', light: '#F58C82' },
  green:  { base: '#23A24D', dark: '#17803A', light: '#6ACB8E' },
  yellow: { base: '#F0C020', dark: '#C09710', light: '#F8DD7A' },
  blue:   { base: '#2FA8DC', dark: '#1D7FA9', light: '#8AD2EE' },
  purple: { base: '#8B5CF6', dark: '#6D3FD6', light: '#BCA2FB' },
  orange: { base: '#F97316', dark: '#C2550C', light: '#FCB27C' }
};

export const THEMES = {
  classic:  { board: '#FFFFFF', line: '#C3C9D1', frame: '#23262B', soft: '#E3E6EA' },
  midnight: { board: '#121C40', line: '#2E3E72', frame: '#080E28', soft: '#24325F' },
  emerald:  { board: '#0F2E20', line: '#2E5B41', frame: '#061A11', soft: '#1E4C35' }
};

const IVORY = '#F8F1DE';
const IVORY_2 = '#EFE4C8';
const LINE = '#CBB894';
const GOLD = '#C79A2E';
const GOLD_SOFT = 'rgba(199,154,46,0.55)';

const YARD_BOX = {
  red:    [0, 0, 6, 6],
  green:  [9, 0, 6, 6],
  yellow: [9, 9, 6, 6],
  blue:   [0, 9, 6, 6]
};

// token centre for a finished token, inside the centre block
const HOME_SLOTS = {
  red:    [[6.35, 7.2], [6.35, 7.8], [6.7, 7.15], [6.7, 7.85]],
  green:  [[7.2, 6.35], [7.8, 6.35], [7.15, 6.7], [7.85, 6.7]],
  yellow: [[8.65, 7.2], [8.65, 7.8], [8.3, 7.15], [8.3, 7.85]],
  blue:   [[7.2, 8.65], [7.8, 8.65], [7.15, 8.3], [7.85, 8.3]]
};

function lerp(a, b, t) { return a + (b - a) * t; }
function easeOut(t) { return 1 - Math.pow(1 - t, 3); }
function easeInOut(t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }

export class BoardView {
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onTokenClick = opts.onTokenClick || (() => {});
    this.onHop = opts.onHop || (() => {});
    this.board = boardOf(opts.board);
    this.theme = opts.theme || 'classic';
    this.th = THEMES[this.theme] || THEMES.classic;
    this.snapshot = null;
    this.visual = new Map();     // "pi:ti" -> {x,y,scale,rot,alpha}
    this.legal = [];
    this.selected = null;
    this.effects = [];           // particle / ring effects
    this.busy = false;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    this.static = document.createElement('canvas');
    this.staticDpr = this.dpr;
    this._raf = null;
    this._t = 0;
    this.resize();
    window.addEventListener('resize', () => this.resize());
    this._loop = this._loop.bind(this);
    this._raf = requestAnimationFrame(this._loop);
  }

  setTheme(name) {
    this.theme = THEMES[name] ? name : 'classic';
    this.th = THEMES[this.theme];
    this._drawStatic();
  }

  resize() {
    const wrap = this.canvas.parentElement;
    const rect = wrap ? wrap.getBoundingClientRect() : this.canvas.getBoundingClientRect();
    let w = (rect.width || window.innerWidth || 360) - 10;
    let h = (rect.height || 0) - 10;
    if (h < 120) h = (window.innerHeight || 700) * 0.46;
    const side = Math.max(180, Math.floor(Math.min(w, h, 620)));
    this.side = side;
    this.cell = side / this.board.units;
    this.canvas.width = Math.floor(side * this.dpr);
    this.canvas.height = Math.floor(side * this.dpr);
    this.canvas.style.width = side + 'px';
    this.canvas.style.height = side + 'px';
    this.static.width = this.canvas.width;
    this.static.height = this.canvas.height;
    this._drawStatic();
    this._snapAll();
  }

  // grid coords -> pixels (CSS px within canvas)
  px(g) { return g * this.cell; }
  toPixel(x, y) { return [this.px(x), this.px(y)]; }

  _drawStatic() {
    const c = this.static.getContext('2d');
    const S = this.side, cell = this.cell, d = this.dpr;
    c.setTransform(d, 0, 0, d, 0, 0);
    c.clearRect(0, 0, S, S);
    if (this.board.hex) { this._drawStaticHex(c); return; }

    // white board with a thin frame
    c.fillStyle = this.th.board;
    c.fillRect(0, 0, S, S);
    const frame = Math.max(1.5, S * 0.005);
    c.strokeStyle = this.th.frame;
    c.lineWidth = frame;
    c.strokeRect(frame / 2, frame / 2, S - frame, S - frame);

    // yards: flat colour block, white plate, four nests
    for (const color of Object.keys(YARD_BOX)) {
      const [x, y, w, h] = YARD_BOX[color];
      const pal = PALETTE[color];
      c.fillStyle = pal.base;
      c.fillRect(x * cell, y * cell, w * cell, h * cell);
      const ix = x * cell + cell, iy = y * cell + cell;
      const iw = w * cell - cell * 2, ih = h * cell - cell * 2;
      c.fillStyle = this.th.board;
      c.fillRect(ix, iy, iw, ih);
      c.strokeStyle = this.th.soft;
      c.lineWidth = 1;
      c.strokeRect(ix, iy, iw, ih);
      for (const [sx, sy] of YARD[color]) {
        c.beginPath();
        c.arc(sx * cell, sy * cell, cell * 0.4, 0, Math.PI * 2);
        c.fillStyle = pal.base;
        c.fill();
      }
    }

    // track
    c.fillStyle = this.th.board;
    c.fillRect(0, 6 * cell, S, 3 * cell);
    c.fillRect(6 * cell, 0, 3 * cell, S);

    // thin grid over the track only
    c.save();
    c.beginPath();
    c.rect(0, 6 * cell, S, 3 * cell);
    c.rect(6 * cell, 0, 3 * cell, S);
    c.clip();
    c.strokeStyle = this.th.line;
    c.lineWidth = 1;
    c.beginPath();
    for (let i = 0; i <= 15; i++) {
      c.moveTo(i * cell, 0); c.lineTo(i * cell, S);
      c.moveTo(0, i * cell); c.lineTo(S, i * cell);
    }
    c.stroke();
    c.restore();

    // coloured home strips
    for (const color of Object.keys(HOME_COL)) {
      c.fillStyle = PALETTE[color].base;
      for (const [x, y] of HOME_COL[color]) c.fillRect(x * cell, y * cell, cell, cell);
    }

    // coloured start squares
    for (const color of Object.keys(START)) {
      const [x, y] = RING[START[color]];
      c.fillStyle = PALETTE[color].base;
      c.fillRect(x * cell, y * cell, cell, cell);
    }

    // centre: four triangles meeting
    const tri = [
      ['red', [6, 6], [6, 9]],
      ['green', [6, 6], [9, 6]],
      ['yellow', [9, 6], [9, 9]],
      ['blue', [6, 9], [9, 9]]
    ];
    for (const [color, a, b] of tri) {
      c.beginPath();
      c.moveTo(a[0] * cell, a[1] * cell);
      c.lineTo(b[0] * cell, b[1] * cell);
      c.lineTo(7.5 * cell, 7.5 * cell);
      c.closePath();
      c.fillStyle = PALETTE[color].base;
      c.fill();
    }
    c.strokeStyle = this.th.line;
    c.lineWidth = 1;
    c.strokeRect(6 * cell, 6 * cell, 3 * cell, 3 * cell);
    c.beginPath();
    c.moveTo(6 * cell, 6 * cell); c.lineTo(9 * cell, 9 * cell);
    c.moveTo(9 * cell, 6 * cell); c.lineTo(6 * cell, 9 * cell);
    c.stroke();

    // safe squares: soft grey star, start squares get an arrow instead
    for (const idx of SAFE) {
      if (Object.values(START).includes(idx)) continue;
      const [x, y] = RING[idx];
      drawStar(c, (x + 0.5) * cell, (y + 0.5) * cell, cell * 0.28, '#AEB6C0');
    }
    for (const color of Object.keys(START)) {
      const idx = START[color];
      const [x, y] = RING[idx];
      const next = RING[(idx + 1) % 52];
      const ang = Math.atan2(next[1] - y, next[0] - x);
      drawArrow(c, (x + 0.5) * cell, (y + 0.5) * cell, cell * 0.24, ang, 'rgba(255,255,255,0.95)');
    }
  }


  _drawStaticHex(c) {
    const S = this.side, cell = this.cell;
    const px = (u) => u * cell;
    const C = this.board.center;
    const cx0 = px(C[0]);
    const cy0 = px(C[1]);

    // board plate: a hexagon that holds the ring, the lanes and the centre
    const plateR = this.board.radius + 2.9;
    c.beginPath();
    for (let i = 0; i < 6; i++) {
      const a = -Math.PI / 2 + i * Math.PI / 3;
      const x = cx0 + Math.cos(a) * px(plateR);
      const y = cy0 + Math.sin(a) * px(plateR);
      if (i) c.lineTo(x, y); else c.moveTo(x, y);
    }
    c.closePath();
    c.fillStyle = this.th.board;
    c.fill();
    c.strokeStyle = this.th.frame;
    c.lineWidth = Math.max(1.5, S * 0.006);
    c.stroke();

    // yards
    for (const color of this.board.colors) {
      const slots = this.board.yard[color];
      const xs = slots.map((s) => s[0]);
      const ys = slots.map((s) => s[1]);
      const pad = 0.78;
      const x0 = Math.min(...xs) - pad;
      const y0 = Math.min(...ys) - pad;
      const w = Math.max(...xs) - Math.min(...xs) + pad * 2;
      const h = Math.max(...ys) - Math.min(...ys) + pad * 2;
      roundRect(c, px(x0), px(y0), px(w), px(h), px(0.55));
      c.fillStyle = PALETTE[color].base;
      c.fill();
      roundRect(c, px(x0 + 0.3), px(y0 + 0.3), px(w - 0.6), px(h - 0.6), px(0.4));
      c.fillStyle = this.th.board;
      c.fill();
      for (const [sx, sy] of slots) {
        c.beginPath();
        c.arc(px(sx), px(sy), cell * 0.3, 0, Math.PI * 2);
        c.fillStyle = PALETTE[color].base;
        c.fill();
      }
    }

    // track cells
    for (let i = 0; i < this.board.ring.length; i++) {
      const [gx, gy] = this.board.ring[i];
      const x = px(gx + 0.5);
      const y = px(gy + 0.5);
      let color = null;
      for (const col of this.board.colors) if (this.board.start[col] === i) color = col;
      c.beginPath();
      for (let k = 0; k < 6; k++) {
        const a = Math.PI / 6 + k * Math.PI / 3;
        const hx = x + Math.cos(a) * cell * 0.56;
        const hy = y + Math.sin(a) * cell * 0.56;
        if (k) c.lineTo(hx, hy); else c.moveTo(hx, hy);
      }
      c.closePath();
      c.fillStyle = color ? PALETTE[color].base : this.th.board;
      c.fill();
      c.strokeStyle = this.th.line;
      c.lineWidth = Math.max(1, S * 0.0032);
      c.stroke();
      if (!color && this.board.safe.has(i)) drawStar(c, x, y, cell * 0.26, '#AEB6C0');
      if (color) {
        const next = this.board.ring[(i + 1) % this.board.ring.length];
        const ang = Math.atan2((next[1] + 0.5) - (gy + 0.5), (next[0] + 0.5) - (gx + 0.5));
        drawArrow(c, x, y, cell * 0.26, ang, 'rgba(255,255,255,0.95)');
      }
    }

    // home lanes
    for (const color of this.board.colors) {
      for (const [gx, gy] of this.board.homeCol[color]) {
        const x = px(gx + 0.5);
        const y = px(gy + 0.5);
        c.beginPath();
        for (let k = 0; k < 6; k++) {
          const a = Math.PI / 6 + k * Math.PI / 3;
          const hx = x + Math.cos(a) * cell * 0.53;
          const hy = y + Math.sin(a) * cell * 0.53;
          if (k) c.lineTo(hx, hy); else c.moveTo(hx, hy);
        }
        c.closePath();
        c.fillStyle = PALETTE[color].base;
        c.fill();
        c.strokeStyle = 'rgba(0,0,0,0.16)';
        c.lineWidth = 1;
        c.stroke();
      }
    }

    // centre: six triangles, one per colour
    const cR = 2.5;
    for (let i = 0; i < 6; i++) {
      const col = this.board.colors[i];
      const a0 = -Math.PI / 2 + i * Math.PI / 3;
      const a1 = a0 + Math.PI / 3;
      c.beginPath();
      c.moveTo(cx0, cy0);
      c.lineTo(cx0 + Math.cos(a0) * px(cR), cy0 + Math.sin(a0) * px(cR));
      c.lineTo(cx0 + Math.cos(a1) * px(cR), cy0 + Math.sin(a1) * px(cR));
      c.closePath();
      c.fillStyle = PALETTE[col].base;
      c.fill();
      c.strokeStyle = this.th.line;
      c.lineWidth = 1;
      c.stroke();
    }
  }

  _snapAll() {
    if (!this.snapshot) return;
    this.snapshot.players.forEach((p, pi) => {
      p.tokens.forEach((t, ti) => {
        const key = pi + ':' + ti;
        const pos = this._homePos(pi, ti, t);
        const v = this.visual.get(key) || {};
        v.x = pos[0]; v.y = pos[1]; v.scale = 1; v.rot = 0; v.alpha = 1;
        this.visual.set(key, v);
      });
    });
  }

  _homePos(pi, ti, t) {
    const p = this.snapshot.players[pi];
    if (t < 0) return this.board.yard[p.color][ti % 4];
    if (t === this.board.homePos) {
      const slots = this.board.homeSlots[p.color];
      return slots[Math.min(ti, 3)];
    }
    const cell = cellOfOn(this.board, p.color, t);
    return [cell[0] + 0.5, cell[1] + 0.5];
  }

  // Which token did a tap land on? Returns {player, token} or null.
  hitTest(clientX, clientY) {
    if (!this.snapshot) return null;
    const rect = this.canvas.getBoundingClientRect();
    const x = (clientX - rect.left) / rect.width * this.side;
    const y = (clientY - rect.top) / rect.height * this.side;
    let best = null;
    let bestD = this.cell * 0.62;
    this.snapshot.players.forEach((p, pi) => {
      p.tokens.forEach((t, ti) => {
        const v = this.visual.get(pi + ':' + ti);
        if (!v) return;
        const off = this._stackOffset(pi, ti);
        const d = Math.hypot(this.px(v.x) + off[0] - x, this.px(v.y) + off[1] - y);
        if (d < bestD) { bestD = d; best = { player: pi, token: ti }; }
      });
    });
    return best;
  }

  setState(snapshot, { snap = false } = {}) {
    this.snapshot = snapshot;
    if (snap) this._snapAll();
  }

  setLegal(legal, playerIndex) {
    this.legal = legal.slice();
    this.legalPlayer = playerIndex;
  }

  setSelected(ti) { this.selected = ti; }

  _stackOffset(pi, ti) {
    // nudge tokens that share a cell so both stay visible
    const p = this.snapshot.players[pi];
    const t = p.tokens[ti];
    if (t < 0 || t === this.board.homePos) return [0, 0];
    const key = t <= this.board.lastRing ? 'r' + ringIndexOn(this.board, p.color, t) : 'h' + p.color + t;
    let same = [];
    this.snapshot.players.forEach((op, opi) => op.tokens.forEach((ot, oti) => {
      if (ot < 0 || ot === this.board.homePos) return;
      const okey = ot <= this.board.lastRing ? 'r' + ringIndexOn(this.board, op.color, ot) : 'h' + op.color + ot;
      if (okey === key) same.push([opi, oti]);
    }));
    const i = same.findIndex(([a, b]) => a === pi && b === ti);
    if (same.length <= 1 || i < 0) return [0, 0];
    const ang = (i / same.length) * Math.PI * 2 - Math.PI / 2;
    const rad = this.cell * 0.16;
    return [Math.cos(ang) * rad, Math.sin(ang) * rad];
  }

  _loop(ts) {
    this._raf = requestAnimationFrame(this._loop);
    this._t = ts || 0;
    this._draw();
  }

  _draw() {
    const c = this.ctx;
    const S = this.side, d = this.dpr;
    c.setTransform(d, 0, 0, d, 0, 0);
    c.clearRect(0, 0, S, S);
    c.drawImage(this.static, 0, 0, S, S);

    if (!this.snapshot) return;
    const pulse = 0.5 + 0.5 * Math.sin(this._t / 320);

    // legal move halos
    if (this.legal && this.legal.length && this.legalPlayer != null) {
      const p = this.snapshot.players[this.legalPlayer];
      for (const ti of this.legal) {
        const key = this.legalPlayer + ':' + ti;
        const v = this.visual.get(key);
        if (!v) continue;
        const off = this._stackOffset(this.legalPlayer, ti);
        c.beginPath();
        c.arc(this.px(v.x) + off[0], this.px(v.y) + off[1], this.cell * (0.5 + 0.06 * pulse), 0, Math.PI * 2);
        c.strokeStyle = 'rgba(199,154,46,' + (0.45 + 0.4 * pulse) + ')';
        c.lineWidth = this.cell * 0.09;
        c.stroke();
      }
    }

    // tokens
    const order = [];
    this.snapshot.players.forEach((p, pi) => p.tokens.forEach((t, ti) => order.push([pi, ti])));
    for (const [pi, ti] of order) {
      const key = pi + ':' + ti;
      const v = this.visual.get(key);
      if (!v) continue;
      const p = this.snapshot.players[pi];
      const off = this._stackOffset(pi, ti);
      const selected = this.selected === ti && this.legalPlayer === pi;
      const isHome = this.snapshot.players[pi].tokens[ti] === this.board.homePos;
      drawToken(c, this.px(v.x) + off[0], this.px(v.y) + off[1], this.cell * (isHome ? 0.3 : 0.42) * (v.scale || 1),
        PALETTE[p.color], v.rot || 0, v.alpha == null ? 1 : v.alpha, selected ? pulse : 0);
    }

    // effects
    for (const e of this.effects) {
      const k = (this._t - e.start) / e.dur;
      if (k >= 1) continue;
      if (e.type === 'ring') {
        c.beginPath();
        c.arc(this.px(e.x), this.px(e.y), this.cell * (0.3 + k * 0.9), 0, Math.PI * 2);
        c.strokeStyle = 'rgba(255,214,120,' + (1 - k) + ')';
        c.lineWidth = this.cell * 0.12 * (1 - k);
        c.stroke();
      } else if (e.type === 'spark') {
        for (const s of e.sparks) {
          const x = this.px(e.x) + s.vx * k * this.cell * 2.2;
          const y = this.px(e.y) + s.vy * k * this.cell * 2.2 + k * k * this.cell * 0.9;
          c.globalAlpha = 1 - k;
          c.fillStyle = s.c;
          c.beginPath();
          c.arc(x, y, this.cell * 0.07, 0, Math.PI * 2);
          c.fill();
          c.globalAlpha = 1;
        }
      }
    }
    this.effects = this.effects.filter((e) => this._t - e.start < e.dur);
  }

  burst(x, y, color) {
    this.effects.push({ type: 'ring', x, y, start: this._t, dur: 520 });
    const sparks = [];
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2 + Math.random();
      sparks.push({ vx: Math.cos(a) * (0.5 + Math.random()), vy: Math.sin(a) * (0.5 + Math.random()) - 0.3, c: i % 3 ? '#FFD479' : color });
    }
    this.effects.push({ type: 'spark', x, y, sparks, start: this._t, dur: 700 });
  }

  _tween(key, from, to, dur, opts = {}) {
    return new Promise((resolve) => {
      const start = performance.now();
      const v = this.visual.get(key) || { scale: 1, rot: 0, alpha: 1 };
      this.visual.set(key, v);
      const step = () => {
        const k = Math.min(1, (performance.now() - start) / dur);
        const e = opts.ease ? opts.ease(k) : easeInOut(k);
        v.x = lerp(from[0], to[0], e);
        v.y = lerp(from[1], to[1], e);
        if (opts.scale != null) v.scale = lerp(opts.scale[0], opts.scale[1], e);
        if (opts.rot != null) v.rot = lerp(opts.rot[0], opts.rot[1], e);
        if (opts.alpha != null) v.alpha = lerp(opts.alpha[0], opts.alpha[1], e);
        if (k < 1) requestAnimationFrame(step); else resolve();
      };
      requestAnimationFrame(step);
    });
  }

  // Animate a move event: hop along each cell of the path.
  async animateMove(ev, opts = {}) {
    const key = ev.player + ':' + ev.token;
    const hopMs = opts.hopMs || 150;
    const path = ev.path || [];
    let cur = this.visual.get(key);
    if (!cur) { this._snapAll(); cur = this.visual.get(key); }
    const fromYard = ev.from < 0;
    if (fromYard && path.length) {
      // small lift out of the nest
      await this._tween(key, [cur.x, cur.y], [path[0][0] + 0.5, path[0][1] + 0.5], hopMs * 1.4,
        { scale: [1, 1.16], ease: easeOut });
      this.visual.get(key).scale = 1;
      if (path.length === 1) return;
    }
    for (let i = fromYard ? 1 : 0; i < path.length; i++) {
      const cell = path[i];
      const to = [cell[0] + 0.5, cell[1] + 0.5];
      this.onHop(i);
      await this._tween(key, [cur.x, cur.y], to, hopMs, { scale: [1.16, 1], ease: easeInOut });
    }
  }

  async animateCapture(ev) {
    const cell = RING[ev.cell];
    this.burst(cell[0] + 0.5, cell[1] + 0.5, PALETTE[ev.victims[0].color].base);
    const jobs = [];
    for (const v of ev.victims) {
      const key = v.player + ':' + v.token;
      const cur = this.visual.get(key) || { x: cell[0] + 0.5, y: cell[1] + 0.5 };
      const dest = this.board.yard[v.color][v.token % 4];
      jobs.push((async () => {
        await this._tween(key, [cur.x, cur.y], [cur.x, cur.y - 0.6], 160, { rot: [0, 1.2], scale: [1, 0.7] });
        await this._tween(key, [cur.x, cur.y - 0.6], dest, 380, { rot: [1.2, 2.4], scale: [0.7, 1], ease: easeInOut });
        const vv = this.visual.get(key); vv.rot = 0; vv.scale = 1;
      })());
    }
    await Promise.all(jobs);
  }

  async animateHome(ev) {
    const key = ev.player + ':' + ev.token;
    const p = this.snapshot.players[ev.player];
    const dest = this.board.homeSlots[p.color][Math.min(ev.token, 3)];
    const cur = this.visual.get(key) || { x: dest[0], y: dest[1] };
    this.burst(cur.x, cur.y, PALETTE[p.color].base);
    await this._tween(key, [cur.x, cur.y], dest, 420, { scale: [1, 1.35] });
    await this._tween(key, [dest[0], dest[1]], dest, 160, { scale: [1.35, 1] });
  }
}

function roundRect(c, x, y, w, h, r) {
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}

function cellBox(c, gx, gy, cell, fill, stroke, tint, shade = 0) {
  const x = gx * cell, y = gy * cell;
  const pad = cell * 0.035;
  roundRect(c, x + pad, y + pad, cell - pad * 2, cell - pad * 2, cell * 0.16);
  if (tint) {
    const g = c.createLinearGradient(x, y, x + cell, y + cell);
    g.addColorStop(0, shade ? shadeHex(tint, 0.12) : tint);
    g.addColorStop(1, tint);
    c.fillStyle = g;
  } else {
    c.fillStyle = fill;
  }
  c.fill();
  c.lineWidth = Math.max(1.2, cell * 0.045);
  c.strokeStyle = stroke;
  c.stroke();
}

function shadeHex(hex, amt) {
  const n = parseInt(hex.slice(1), 16);
  const r = Math.min(255, ((n >> 16) & 255) + Math.round(255 * amt));
  const g = Math.min(255, ((n >> 8) & 255) + Math.round(255 * amt));
  const b = Math.min(255, (n & 255) + Math.round(255 * amt));
  return '#' + ((r << 16) | (g << 8) | b).toString(16).padStart(6, '0');
}

function drawStar(c, cx, cy, r, color) {
  c.save();
  c.translate(cx, cy);
  c.beginPath();
  for (let i = 0; i < 10; i++) {
    const ang = (Math.PI / 5) * i - Math.PI / 2;
    const rad = i % 2 ? r * 0.45 : r;
    const x = Math.cos(ang) * rad, y = Math.sin(ang) * rad;
    if (i === 0) c.moveTo(x, y); else c.lineTo(x, y);
  }
  c.closePath();
  c.fillStyle = color;
  c.fill();
  c.restore();
}

function drawArrow(c, cx, cy, r, ang, color) {
  c.save();
  c.translate(cx, cy);
  c.rotate(ang);
  c.beginPath();
  c.moveTo(r, 0);
  c.lineTo(-r * 0.6, r * 0.75);
  c.lineTo(-r * 0.25, 0);
  c.lineTo(-r * 0.6, -r * 0.75);
  c.closePath();
  c.fillStyle = color;
  c.fill();
  c.restore();
}

function drawToken(c, x, y, r, pal, rot, alpha, selectedPulse) {
  c.save();
  c.globalAlpha = alpha;
  c.beginPath();
  c.arc(x, y, r * 1.06, 0, Math.PI * 2);
  c.fillStyle = 'rgba(255,255,255,0.85)';
  c.fill();
  c.translate(x, y);
  if (rot) c.rotate(rot);

  c.beginPath();
  c.ellipse(0, r * 0.74, r * 0.82, r * 0.3, 0, 0, Math.PI * 2);
  c.fillStyle = 'rgba(30,22,14,0.3)';
  c.fill();

  if (selectedPulse > 0) {
    c.beginPath();
    c.arc(0, -r * 0.1, r * (1.28 + 0.08 * selectedPulse), 0, Math.PI * 2);
    c.strokeStyle = 'rgba(255,213,110,' + (0.55 + 0.35 * selectedPulse) + ')';
    c.lineWidth = r * 0.16;
    c.stroke();
  }

  const body = new Path2D();
  body.moveTo(-r * 0.8, r * 0.6);
  body.bezierCurveTo(-r * 0.92, r * 0.36, -r * 0.6, r * 0.26, -r * 0.44, r * 0.18);
  body.lineTo(-r * 0.36, -r * 0.06);
  body.lineTo(r * 0.36, -r * 0.06);
  body.lineTo(r * 0.44, r * 0.18);
  body.bezierCurveTo(r * 0.6, r * 0.26, r * 0.92, r * 0.36, r * 0.8, r * 0.6);
  body.bezierCurveTo(r * 0.5, r * 0.9, -r * 0.5, r * 0.9, -r * 0.8, r * 0.6);
  body.closePath();

  const baseGrad = c.createLinearGradient(-r * 0.6, r * 0.9, r * 0.6, -r * 0.1);
  baseGrad.addColorStop(0, pal.dark);
  baseGrad.addColorStop(0.55, pal.base);
  baseGrad.addColorStop(1, pal.light);
  c.fillStyle = baseGrad;
  c.fill(body);
  c.lineWidth = Math.max(1, r * 0.07);
  c.strokeStyle = 'rgba(50,28,12,0.28)';
  c.stroke(body);

  c.beginPath();
  c.ellipse(0, r * 0.58, r * 0.62, r * 0.16, 0, 0, Math.PI * 2);
  c.strokeStyle = 'rgba(255,255,255,0.18)';
  c.lineWidth = Math.max(1, r * 0.05);
  c.stroke();

  const hx = 0, hy = -r * 0.42, hr = r * 0.6;
  const headGrad = c.createRadialGradient(hx - hr * 0.4, hy - hr * 0.5, hr * 0.12, hx, hy, hr * 1.1);
  headGrad.addColorStop(0, pal.light);
  headGrad.addColorStop(0.45, pal.base);
  headGrad.addColorStop(1, pal.dark);
  c.beginPath();
  c.arc(hx, hy, hr, 0, Math.PI * 2);
  c.fillStyle = headGrad;
  c.fill();
  c.lineWidth = Math.max(1, r * 0.07);
  c.strokeStyle = 'rgba(50,28,12,0.28)';
  c.stroke();

  c.beginPath();
  c.ellipse(hx - hr * 0.34, hy - hr * 0.42, hr * 0.34, hr * 0.22, -0.6, 0, Math.PI * 2);
  c.fillStyle = 'rgba(255,255,255,0.75)';
  c.fill();

  c.beginPath();
  c.ellipse(0, hy + hr * 0.9, hr * 0.7, hr * 0.14, 0, 0, Math.PI * 2);
  c.fillStyle = 'rgba(255,255,255,0.16)';
  c.fill();

  c.restore();
}
