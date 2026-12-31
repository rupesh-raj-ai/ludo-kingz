// Chausar — bot players. Same rules engine, simple heuristics.

import { ringIndexFor, SAFE } from './engine.js';

function scoreMove(game, ti, difficulty) {
  const p = game.current();
  const d = game.dice;
  const from = p.tokens[ti];
  const to = from < 0 ? 0 : from + d;
  let s = 0;

  // progress is good, but not the whole story
  s += to * 0.35;

  if (from < 0) {
    const out = p.tokens.filter((t) => t >= 0).length;
    s += out === 0 ? 26 : out < 2 ? 16 : 6;
  }

  if (to === 56) s += 90;

  if (to > 50 && to < 56) s += 40; // in the home column: safe and close

  if (to <= 50) {
    const landIdx = ringIndexFor(p.color, to);
    const safe = SAFE.has(landIdx);

    // capture value
    game.players.forEach((o, pi) => {
      if (pi === game.turn) return;
      o.tokens.forEach((ot) => {
        if (ot >= 0 && ot <= 50 && ringIndexFor(o.color, ot) === landIdx) {
          s += 70 + ot * 0.9;
        }
      });
    });

    if (safe) s += 22;

    // danger: an opponent within 1..6 behind this cell can hit next turn
    if (!safe) {
      let danger = 0;
      game.players.forEach((o, pi) => {
        if (pi === game.turn) return;
        o.tokens.forEach((ot) => {
          if (ot < 0 || ot > 50) return;
          const oIdx = ringIndexFor(o.color, ot);
          const gap = (landIdx - oIdx + 52) % 52;
          if (gap >= 1 && gap <= 6) danger += (7 - gap) / 6;
        });
      });
      s -= danger * 26;
    }

    // leaving a safe square to stand in the open
    if (from >= 0 && from <= 50 && SAFE.has(ringIndexFor(p.color, from)) && !safe) s -= 6;
  }

  // spread tokens early, push the leader late
  const homeCount = p.tokens.filter((t) => t === 56).length;
  if (homeCount >= p.tokens.length - 1) s += to * 0.4;

  if (difficulty === 'easy') return Math.random() * 100;
  if (difficulty === 'medium') return s * (0.7 + Math.random() * 0.6);
  return s + Math.random() * 2;
}

export function chooseMove(game, difficulty = 'medium') {
  const moves = game.legalMoves();
  if (!moves.length) return null;
  let best = moves[0];
  let bestScore = -Infinity;
  for (const ti of moves) {
    const s = scoreMove(game, ti, difficulty);
    if (s > bestScore) { bestScore = s; best = ti; }
  }
  return best;
}
