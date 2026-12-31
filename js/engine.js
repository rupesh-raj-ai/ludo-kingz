// Chausar — rules engine. Shared by the browser game and the room server.
// Pure logic, no DOM, no timers.

export const COLORS = ['red', 'green', 'yellow', 'blue'];

// The 52-cell ring, clockwise, in 15x15 board coordinates [col,row].
export const RING = [
  [1,6],[2,6],[3,6],[4,6],[5,6],
  [6,5],[6,4],[6,3],[6,2],[6,1],[6,0],
  [7,0],
  [8,0],[8,1],[8,2],[8,3],[8,4],[8,5],
  [9,6],[10,6],[11,6],[12,6],[13,6],[14,6],
  [14,7],
  [14,8],[13,8],[12,8],[11,8],[10,8],[9,8],
  [8,9],[8,10],[8,11],[8,12],[8,13],[8,14],
  [7,14],
  [6,14],[6,13],[6,12],[6,11],[6,10],[6,9],
  [5,8],[4,8],[3,8],[2,8],[1,8],[0,8],
  [0,7],
  [0,6]
];

export const START = { red: 0, green: 13, yellow: 26, blue: 39 };

// Start squares plus the star square eight steps after each start.
export const SAFE = new Set([0, 8, 13, 21, 26, 34, 39, 47]);

export const HOME_COL = {
  red: [[1,7],[2,7],[3,7],[4,7],[5,7]],
  green: [[7,1],[7,2],[7,3],[7,4],[7,5]],
  yellow: [[13,7],[12,7],[11,7],[10,7],[9,7]],
  blue: [[7,13],[7,12],[7,11],[7,10],[7,9]]
};

// Yard slot centres (grid units) for the four tokens of each colour.
export const YARD = {
  red: [[1.75,1.75],[4.25,1.75],[1.75,4.25],[4.25,4.25]],
  green: [[10.75,1.75],[13.25,1.75],[10.75,4.25],[13.25,4.25]],
  yellow: [[10.75,10.75],[13.25,10.75],[10.75,13.25],[13.25,13.25]],
  blue: [[1.75,10.75],[4.25,10.75],[1.75,13.25],[4.25,13.25]]
};

export const PATH_LEN = 57;          // 0..50 ring, 51..55 home column, 56 home
export const TOKENS_PER_PLAYER = { classic: 4, quick: 2 };

export function ringIndexFor(color, pos) {
  return (START[color] + pos) % 52;
}

export function cellOf(color, pos) {
  if (pos < 0) return null;
  if (pos <= 50) return RING[ringIndexFor(color, pos)];
  if (pos <= 55) return HOME_COL[color][pos - 51];
  return [7, 7];
}

// Cells a token passes through for a move, for step-by-step animation.
export function pathCells(color, from, to) {
  const cells = [];
  const first = from < 0 ? 0 : from + 1;
  for (let p = first; p <= to; p++) cells.push(cellOf(color, p));
  return cells;
}

function randomInt(n) {
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return buf[0] % n;
  }
  return Math.floor(Math.random() * n);
}

export class Game {
  constructor(players, opts = {}) {
    this.mode = opts.mode === 'quick' ? 'quick' : 'classic';
    this.perPlayer = TOKENS_PER_PLAYER[this.mode];
    this.players = players.map((p) => ({
      id: p.id,
      name: p.name || 'Player',
      color: p.color,
      isBot: !!p.isBot,
      tokens: new Array(this.perPlayer).fill(-1),
      home: 0
    }));
    this.turn = 0;
    this.dice = null;
    this.phase = 'roll';
    this.sixes = 0;
    this.winner = null;
    this.rank = [];
    this.moves = [];
  }

  static fromSnapshot(s) {
    const g = new Game(s.players.map((p) => ({ id: p.id, name: p.name, color: p.color, isBot: p.isBot })), { mode: s.mode });
    g.turn = s.turn;
    g.dice = s.dice;
    g.phase = s.phase;
    g.sixes = s.sixes || 0;
    g.winner = s.winner;
    g.rank = (s.rank || []).slice();
    s.players.forEach((p, i) => { g.players[i].tokens = p.tokens.slice(); });
    return g;
  }

  current() { return this.players[this.turn]; }

  snapshot() {
    return {
      mode: this.mode,
      perPlayer: this.perPlayer,
      turn: this.turn,
      dice: this.dice,
      phase: this.phase,
      sixes: this.sixes,
      winner: this.winner,
      rank: this.rank.slice(),
      players: this.players.map((p) => ({
        id: p.id, name: p.name, color: p.color, isBot: p.isBot,
        tokens: p.tokens.slice(), home: p.tokens.filter((t) => t === 56).length
      }))
    };
  }

  legalMoves() {
    const p = this.current();
    const d = this.dice;
    const out = [];
    if (!d) return out;
    for (let i = 0; i < p.tokens.length; i++) {
      const t = p.tokens[i];
      if (t === -1) { if (d === 6) out.push(i); }
      else if (t < 56 && t + d <= 56) out.push(i);
    }
    return out;
  }

  roll() {
    if (this.phase !== 'roll' || this.winner !== null) return null;
    const value = 1 + randomInt(6);
    this.dice = value;
    if (value === 6) this.sixes += 1; else this.sixes = 0;

    if (this.sixes === 3) {
      // Three sixes in a row: the turn is forfeited, nothing moves.
      this.sixes = 0;
      this.moves = [];
      this.dice = value;
      const events = [{ kind: 'roll', value, player: this.turn }, { kind: 'tripleSix', player: this.turn }];
      this.nextTurn();
      events.push({ kind: 'turn', player: this.turn });
      return { value, moves: [], events };
    }

    const moves = this.legalMoves();
    this.moves = moves;
    const events = [{ kind: 'roll', value, player: this.turn }];
    if (moves.length === 0) {
      this.phase = 'roll';
      this.nextTurn();
      events.push({ kind: 'noMoves', player: (this.turn + this.players.length - 1) % this.players.length });
      events.push({ kind: 'turn', player: this.turn });
      return { value, moves: [], events };
    }
    this.phase = 'move';
    return { value, moves, events };
  }

  applyMove(tokenIndex) {
    if (this.phase !== 'move' || this.winner !== null) return null;
    const p = this.current();
    const d = this.dice;
    if (!this.legalMoves().includes(tokenIndex)) return null;

    const from = p.tokens[tokenIndex];
    const to = from < 0 ? 0 : from + d;
    p.tokens[tokenIndex] = to;

    const events = [{
      kind: 'move', player: this.turn, token: tokenIndex, from, to,
      color: p.color, path: pathCells(p.color, from, to)
    }];

    let extra = d === 6;
    let capturedCount = 0;

    if (to === 56) {
      p.home = p.tokens.filter((t) => t === 56).length;
      events.push({ kind: 'home', player: this.turn, token: tokenIndex });
      extra = true;
    } else if (to <= 50) {
      const cellIdx = ringIndexFor(p.color, to);
      if (!SAFE.has(cellIdx)) {
        const victims = [];
        this.players.forEach((o, pi) => {
          if (pi === this.turn) return;
          o.tokens.forEach((ot, k) => {
            if (ot >= 0 && ot <= 50 && ringIndexFor(o.color, ot) === cellIdx) {
              o.tokens[k] = -1;
              victims.push({ player: pi, token: k, color: o.color });
            }
          });
        });
        if (victims.length) {
          capturedCount = victims.length;
          extra = true;
          events.push({ kind: 'capture', player: this.turn, victims, cell: cellIdx });
        }
      }
    }

    if (p.tokens.every((t) => t === 56)) {
      this.winner = this.turn;
      this.rank.push(this.turn);
      this.phase = 'over';
      this.dice = d;
      events.push({ kind: 'win', player: this.turn });
      return events;
    }

    this.dice = d;
    if (extra) {
      this.phase = 'roll';
      this.sixes = d === 6 ? this.sixes : 0;
    } else {
      this.nextTurn();
      events.push({ kind: 'turn', player: this.turn });
    }
    return events;
  }

  nextTurn() {
    this.dice = null;
    this.moves = [];
    this.phase = 'roll';
    let n = this.players.length;
    for (let i = 1; i <= n; i++) {
      const cand = (this.turn + i) % n;
      if (!this.players[cand].tokens.every((t) => t === 56)) { this.turn = cand; break; }
    }
  }
}
