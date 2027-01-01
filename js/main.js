// Chausar — app shell: screens, local games, bots and online rooms.

import { Game, COLORS } from './engine.js';
import { BoardView, PALETTE } from './render.js';
import { chooseMove } from './ai.js';
import { Net } from './net.js';
import { sfx, unlock, setMuted, isMuted, setMusic } from './sfx.js';

const $ = (id) => document.getElementById(id);
const PROFILE_KEY = 'chausar.profile.v1';
const PREF_KEY = 'chausar.prefs.v1';

let profile = null;
let prefs = { sound: true, quick: false, music: false, vibrate: true };

try { profile = JSON.parse(localStorage.getItem(PROFILE_KEY) || 'null'); } catch { profile = null; }
try { prefs = Object.assign(prefs, JSON.parse(localStorage.getItem(PREF_KEY) || '{}')); } catch {}

const S = {
  mode: null,          // 'computer' | 'pass' | 'online'
  game: null,
  view: null,
  net: null,
  youId: null,
  youIndex: 0,
  room: null,
  animating: false,
  deadline: null,
  deadlineRaf: null,
  chatUnread: 0,
  chatLog: [],
  chatMuted: false,
  isCreator: false,
  wantShare: false,
  starting: false
};

function saveProfile() { localStorage.setItem(PROFILE_KEY, JSON.stringify(profile)); }
function savePrefs() { localStorage.setItem(PREF_KEY, JSON.stringify(prefs)); }

function show(id) {
  document.querySelectorAll('.screen').forEach((el) => el.classList.toggle('active', el.id === id));
  if (id === 'screen-game' && S.view) setTimeout(() => S.view.resize(), 30);
}

let toastTimer = null;
function toast(text) {
  const el = $('toast');
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
}

/* ---------------- profile ---------------- */

async function hash(text) {
  if (!text) return '';
  const buf = new TextEncoder().encode('chausar::' + text);
  const d = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
}

function newPlayerName() {
  return 'Player ' + (100 + Math.floor(Math.random() * 900));
}

function openAuth() {
  show('screen-auth');
  const card = document.querySelector('.auth-card');
  const suggestion = newPlayerName();
  card.innerHTML = `
    <label class="field"><span>Your name <em>optional</em></span><input id="auth-name" maxlength="16" placeholder="${suggestion}" autocomplete="nickname"></label>
    <button class="btn primary wide" id="auth-play">Play</button>`;
  const start = () => {
    const typed = ($('auth-name').value || '').trim().slice(0, 16);
    if (!profile) {
      profile = { name: typed || suggestion, wins: 0, games: 0, created: Date.now() };
      saveProfile();
    } else if (typed) {
      profile.name = typed;
      profile.onlineName = typed;
      saveProfile();
    }
    unlock(); sfx.click();
    goHome();
  };
  $('auth-play').onclick = start;
  $('auth-name').onkeydown = (e) => { if (e.key === 'Enter') start(); };
}

function openRename() {
  if (!profile) { openAuth(); return; }
  show('screen-auth');
  const card = document.querySelector('.auth-card');
  card.innerHTML = `
    <h2>Your player</h2>
    <label class="field"><span>Name</span><input id="rn-name" maxlength="16" value="${escapeHtml(profile.name)}" autocomplete="nickname"></label>
    <button class="btn primary" id="rn-save">Save</button>
    <button class="btn ghost" id="rn-back">Back</button>`;
  $('rn-save').onclick = () => {
    const v = ($('rn-name').value || '').trim().slice(0, 16);
    if (v) {
      profile.name = v;
      profile.onlineName = v;
      saveProfile();
      updateHome();
      const input = $('online-name');
      if (input) input.value = v;
    }
    goHome();
  };
  $('rn-back').onclick = () => goHome();
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function goHome() {
  if (S.net) { S.net.send({ t: 'leave' }); S.net.close(); S.net = null; }
  S.chatLog = [];
  S.game = null;
  S.room = null;
  updateHome();
  show('screen-home');
  if (window.__pendingCode) {
    const code = window.__pendingCode;
    window.__pendingCode = null;
    show('screen-online');
    $('join-code').value = code;
    setTimeout(() => joinRoom(code), 200);
  }
}

function updateHome() {
  if (!profile) return;
  ensureProfile();
  const nameEl = $('home-name'); if (nameEl) nameEl.textContent = profile.name;
  const av = $('home-avatar'); if (av) av.textContent = (profile.name || 'P').slice(0, 1).toUpperCase();
  const lv = levelInfo();
  const meta = $('home-meta'); if (meta) meta.textContent = 'Level ' + lv.level;
  const coins = $('coin-count'); if (coins) coins.textContent = String(profile.coins || 0);
  const gems = $('gem-count'); if (gems) gems.textContent = String(profile.gems || 0);
  renderRewards();
  renderResume();
}

/* ---------------- local games ---------------- */

const COUNT_SHEET = document.createElement('div');
COUNT_SHEET.className = 'sheet';
COUNT_SHEET.id = 'count-sheet';
document.getElementById('app').appendChild(COUNT_SHEET);

function pickCount(mode) {
  COUNT_SHEET.innerHTML = '';
  const title = document.createElement('button');
  title.disabled = true;
  title.style.color = 'var(--muted)';
  title.textContent = mode === 'computer' ? 'How many players?' : 'How many on this phone?';
  COUNT_SHEET.appendChild(title);
  [2, 3, 4].forEach((n) => {
    const b = document.createElement('button');
    b.textContent = mode === 'computer' ? `You + ${n - 1} bot${n > 2 ? 's' : ''}` : `${n} players`;
    b.onclick = () => {
      COUNT_SHEET.classList.remove('show');
      sfx.click();
      startLocal(mode, n);
    };
    COUNT_SHEET.appendChild(b);
  });
  COUNT_SHEET.classList.add('show');
}

const DIAGONAL = { red: 'yellow', yellow: 'red', green: 'blue', blue: 'green' };
const VARIANT_TOKENS = { classic: 4, quick: 2, battle: 3, mini: 4 };
const VARIANT_NOTE = {
  classic: 'Four tokens each, full board.',
  quick: 'Two tokens each, quicker games.',
  battle: 'Three tokens each, capture and race.',
  mini: 'Two players only, four tokens each.'
};

const HEX_COLOR_ORDER = ['red', 'green', 'yellow', 'blue', 'purple', 'orange'];
const HEX_DIAGONAL = { red: 'blue', green: 'purple', yellow: 'orange', blue: 'red', purple: 'green', orange: 'yellow' };

function seatColors(count, mine, boardId) {
  const me = mine || 'red';
  if (boardId === 'hex6') {
    if (count === 2) return [me, HEX_DIAGONAL[me]];
    return [me].concat(HEX_COLOR_ORDER.filter((c) => c !== me)).slice(0, count);
  }
  const order = ['red', 'green', 'yellow', 'blue'];
  if (count === 2) return [me, DIAGONAL[me]];
  return [me].concat(order.filter((c) => c !== me)).slice(0, count);
}

function startLocal(mode, count, myColor, variant) {
  const v = variant || 'classic';
  const n = v === 'mini' ? 2 : count;
  S.mode = mode;
  S.youIndex = 0;
  S.board = n === 6 ? 'hex6' : 'classic';
  const colors = seatColors(n, myColor, S.board);
  const seats = [];
  for (let i = 0; i < n; i++) {
    seats.push({
      id: 'local-' + i,
      name: mode === 'computer' ? (i === 0 ? profile.name : ['Ravi', 'Meera', 'Arjun', 'Neha', 'Kabir'][i - 1]) : (i === 0 ? profile.name : 'Player ' + (i + 1)),
      color: colors[i],
      isBot: mode === 'computer' && i > 0
    });
  }
  S.game = new Game(seats, { mode: v === 'quick' ? 'quick' : 'classic', board: S.board, tokensPerPlayer: VARIANT_TOKENS[v] || 4 });
  S.room = null;
  openGame();
}

/* ---------------- game screen ---------------- */

function openGame() {
  show('screen-game');
  if (S.view && S.view.board && S.view.board.id !== (S.board || 'classic')) { S.view = null; }
  if (!S.view) {
    S.view = new BoardView($('board'), {
      onHop: () => sfx.hop(),
      board: S.board,
      theme: (profile && profile.theme) || 'classic'
    });
    $('board').addEventListener('pointerdown', onBoardTap);
  }
  S.view.setState(S.game.snapshot(), { snap: true });
  S.view.setLegal([], null);
  hideResult();
  updateUI();
  setTimeout(() => S.view.resize(), 40);
  if (S.mode !== 'online') { saveGame(); maybeBot(); }
}

function onBoardTap(e) {
  if (S.animating || !S.game || S.game.winner !== null) return;
  const hit = S.view.hitTest(e.clientX, e.clientY);
  if (!hit) return;
  const legal = S.game.legalMoves();
  const isMyTurn = canAct();
  if (!isMyTurn) return;
  if (hit.player !== S.game.turn) { if (legal.length) { sfx.nope(); toast('Move one of your own tokens'); } return; }
  if (!legal.includes(hit.token)) {
    sfx.nope();
    toast(S.game.dice === 6 && S.game.current().tokens[hit.token] < 0 ? 'A 6 opens a token' : 'That token cannot move ' + S.game.dice);
    return;
  }
  doMove(hit.token);
}

function canAct(asBot) {
  if (!S.game || S.game.winner !== null || S.animating) return false;
  if (S.mode !== 'online') return asBot ? S.game.current().isBot : !S.game.current().isBot;
  return S.room && S.room.players[S.game.turn] && S.room.players[S.game.turn].id === S.youId;
}

function isMySeat(pi) {
  if (S.mode !== 'online') return pi === S.youIndex;
  return S.room && S.room.players[pi] && S.room.players[pi].id === S.youId;
}

function updateUI() {
  const g = S.game;
  if (!g) return;
  const strip = $('players-strip');
  strip.innerHTML = '';
  strip.classList.toggle('six', g.players.length > 4);
  g.players.forEach((p, i) => {
    const chip = document.createElement('div');
    chip.className = 'pchip' + (i === g.turn && g.winner === null ? ' active' : '');
    const dots = p.tokens.map((t) => `<i class="${t === 56 ? 'on' : ''}"></i>`).join('');
    const compact = g.players.length > 4;
    if (compact) chip.className += ' mini';
    chip.title = p.name;
    chip.innerHTML = `<span class="dot" style="background:${PALETTE[p.color].base}"></span>`
      + (compact ? '' : `<span class="nm">${escapeHtml(p.name)}${isMySeat(i) && S.mode === 'online' ? ' (you)' : ''}</span>`)
      + `<span class="home-dots">${dots}</span>`;
    strip.appendChild(chip);
  });

  const cur = g.current();
  const myTurn = canAct();
  let title, sub;
  if (g.winner !== null) {
    title = g.players[g.winner].name + ' wins';
    sub = 'Tap Play again';
  } else if (myTurn) {
    title = 'Your turn';
    sub = g.phase === 'roll' ? 'Tap the dice' : 'Pick a token';
  } else {
    title = cur.name + "'s turn";
    sub = cur.isBot ? 'Bot is thinking…' : 'Waiting…';
  }
  if (S.animating) sub = '…';
  $('turn-name').textContent = title;
  $('turn-sub').textContent = sub;

  const dice = $('dice-btn');
  dice.classList.toggle('ready', myTurn && g.phase === 'roll');
  setDieFace(g.dice || 1);

  const legal = myTurn && g.phase === 'move' ? g.legalMoves() : [];
  S.view.setLegal(legal, g.turn);
  S.view.setSelected(null);
  if (legal.length) showNote('Tap a token');
  else hideNote();

  if (S.mode === 'online' && S.room) {
    const seat = S.room.players[g.turn];
    if (seat && seat.isBot && g.winner === null) { /* bot seat */ }
  }
  tickDeadline();
}

let noteTimer = null;
function showNote(text) {
  const el = $('board-note');
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => el.classList.remove('show'), 2600);
}
function hideNote() { $('board-note').classList.remove('show'); }

function tickDeadline() {
  cancelAnimationFrame(S.deadlineRaf);
  const loop = () => {
    if (!S.deadline || S.mode !== 'online') { return; }
    const left = Math.max(0, Math.ceil((S.deadline - Date.now()) / 1000));
    if (S.game && S.game.winner === null) {
      const myTurn = canAct();
      const base = myTurn ? (S.game.phase === 'roll' ? 'Tap the dice' : 'Pick a token') : $('turn-sub').textContent.replace(/ · \d+s$/, '');
      $('turn-sub').textContent = myTurn ? base + ' · ' + left + 's' : base;
    }
    S.deadlineRaf = requestAnimationFrame(loop);
  };
  loop();
}

const PIPS = { 1: [5], 2: [1, 9], 3: [1, 5, 9], 4: [1, 3, 7, 9], 5: [1, 3, 5, 7, 9], 6: [1, 3, 4, 6, 7, 9] };

function setDieFace(value) {
  const face = $('die-face');
  if (!face.dataset.ready) {
    face.innerHTML = '<i></i>'.repeat(9);
    face.dataset.ready = '1';
  }
  const on = PIPS[value] || PIPS[1];
  Array.from(face.children).forEach((dot, i) => {
    dot.classList.toggle('on', on.includes(i + 1));
  });
}

function animateDiceFace(finalValue, done) {
  const face = $('die-face');
  const btn = $('dice-btn');
  btn.classList.add('rolling');
  sfx.dice();
  let n = 0;
  const iv = setInterval(() => {
    setDieFace(1 + Math.floor(Math.random() * 6));
    if (++n > 7) {
      clearInterval(iv);
      setDieFace(finalValue);
      btn.classList.remove('rolling');
      if (done) done();
    }
  }, 62);
}

async function playEvents(events) {
  if (!events || !events.length) return;
  S.animating = true;
  for (const ev of events) {
    if (ev.kind === 'roll') {
      await new Promise((res) => animateDiceFace(ev.value, res));
    } else if (ev.kind === 'move') {
      await S.view.animateMove(ev, { hopMs: 120 });
    } else if (ev.kind === 'capture') {
      await S.view.animateCapture(ev);
      sfx.capture();
      buzz(35);
    } else if (ev.kind === 'home') {
      await S.view.animateHome(ev);
      sfx.home();
    } else if (ev.kind === 'tripleSix') {
      sfx.nope();
      toast('Three 6s — turn lost');
    } else if (ev.kind === 'noMoves') {
      toast('No move with that roll');
    } else if (ev.kind === 'win') {
      sfx.win();
    }
  }
  S.animating = false;
}

function afterState() {
  S.view.setState(S.game.snapshot());
  updateUI();
  if (S.mode !== 'online') saveGame();
  if (S.game.winner !== null) showResult();
  if (S.mode !== 'online') {
    // one token out and only one legal move: play it without asking for a tap
    const g = S.game;
    if (g.winner === null && g.phase === 'move') {
      const moves = g.legalMoves();
      const onBoard = g.current().tokens.filter((t) => t >= 0 && t < 56).length;
      if (moves.length === 1 && onBoard === 1) {
        const asBot = g.current().isBot;
        setTimeout(() => {
          if (S.game === g && g.phase === 'move' && g.legalMoves().length === 1) doMove(moves[0], asBot);
        }, 380);
        return;
      }
    }
    maybeBot();
  }
}

async function doRoll(asBot) {
  const g = S.game;
  if (!g || g.phase !== 'roll' || !canAct(asBot)) return;
  if (S.mode === 'online') { S.net.send({ t: 'roll' }); return; }
  const res = g.roll();
  if (!res) return;
  await playEvents(res.events);
  afterState();
}

async function doMove(token, asBot) {
  const g = S.game;
  if (!g || g.phase !== 'move' || !canAct(asBot)) return;
  if (S.mode === 'online') { S.net.send({ t: 'move', token }); return; }
  const events = g.applyMove(token);
  if (!events) return;
  await playEvents(events);
  afterState();
}

function maybeBot() {
  const g = S.game;
  if (!g || S.mode === 'online' || g.winner !== null) return;
  const p = g.current();
  if (!p.isBot) return;
  const seat = g.turn;
  const phase = g.phase;
  const delay = phase === 'roll' ? 700 : 620;
  S.botWatch = (S.botWatch || 0) + 1;
  const watch = S.botWatch;
  setTimeout(() => {
    if (S.game !== g || g.winner !== null) return;
    if (!g.players[g.turn] || !g.players[g.turn].isBot) return;
    if (g.turn !== seat || g.phase !== phase) return; // the loop already moved on
    if (g.phase === 'roll') { doRoll(true); return; }
    if (g.phase === 'move') {
      const ti = chooseMove(g, 'medium');
      if (ti != null && g.legalMoves().includes(ti)) { doMove(ti, true); return; }
      // nothing legal to play: pass visibly instead of sitting on "thinking"
      toast(g.players[g.turn].name + ' has no move');
      g.nextTurn();
      afterState();
    }
  }, delay);
  // hard watchdog: if the same bot seat is still to move well after its action, nudge it again
  setTimeout(() => {
    if (S.game !== g || g.winner !== null) return;
    if (S.botWatch !== watch) return;
    if (g.players[g.turn] && g.players[g.turn].isBot) maybeBot();
  }, 4200);
}

function showResult() {
  const g = S.game;
  const winner = g.players[g.winner];
  const mine = isMySeat(g.winner);
  $('result-title').textContent = mine ? 'You win!' : winner.name + ' wins';
  $('result-sub').textContent = g.mode === 'quick' ? 'All tokens home. Quick game.' : 'All four tokens home.';
  $('result-trophy').textContent = mine ? '🏆' : '🎲';
  $('result-overlay').classList.add('show');
  if (S.mode !== 'online') {
    clearSaved();
    profile.games = (profile.games || 0) + 1;
    if (mine) { profile.wins = (profile.wins || 0) + 1; profile.coins = (profile.coins || 0) + 50; profile.gems = (profile.gems || 0) + 2; addXp(40); }
    else { profile.coins = (profile.coins || 0) + 10; addXp(10); }
    saveProfile();
  }
  if (S.mode === 'online' && S.room) {
    $('btn-again').textContent = S.room.hostId === S.youId ? 'Play again' : 'Waiting for host';
    $('btn-again').disabled = S.room.hostId !== S.youId;
  } else {
    $('btn-again').textContent = 'Play again';
    $('btn-again').disabled = false;
  }
}
function hideResult() { $('result-overlay').classList.remove('show'); }

/* ---------------- online ---------------- */

const DEPLOY_HOST = 'https://chausar.onrender.com';

const APP_HOST = 'appassets.local';
// the game can live on static hosting at any sub-path (GitHub Pages) or inside the APK,
// so the invite link follows wherever the page is served from
function siteBase() {
  const local = location.protocol === 'file:' || !location.host || location.host === APP_HOST;
  if (local) return DEPLOY_HOST + '/';
  const dir = location.origin + location.pathname.replace(/[^/]*$/, '');
  return dir.endsWith('/') ? dir : dir + '/';
}

function inviteLink(code) { return siteBase() + '?code=' + code; }

function parseCode(text) {
  const t = String(text || '').trim();
  const m = t.match(/[?&]code=([A-Za-z0-9]{6})/i);
  if (m) return m[1].toUpperCase();
  const clean = t.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  return clean.length === 6 ? clean : '';
}

function ensureOnlineName() {
  if (!profile.onlineName) {
    profile.onlineName = profile.name || newPlayerName();
    saveProfile();
  }
  const input = $('online-name');
  if (input) input.value = profile.onlineName;
  return profile.onlineName;
}

function setConn(state) {
  const pill = $('conn-pill');
  const text = $('conn-text');
  if (!pill || !text) return;
  pill.classList.remove('connected', 'failed');
  if (state === 'connected') { pill.classList.add('connected'); text.textContent = 'Online Relay Connected'; }
  else if (state === 'failed') { pill.classList.add('failed'); text.textContent = 'Could not connect. Try again.'; }
  else { text.textContent = 'Connecting to the server… this can take up to a minute'; }
}

function setLobbyHeader(creator) {
  const t = document.querySelector('#screen-lobby .panel-title');
  if (t) t.textContent = creator ? 'Room Created' : 'Room Joined';
  const sub = $('lobby-sub');
  if (sub) sub.textContent = creator ? 'Send this code or invite link to Player 2' : 'Waiting for the host to start the match';
}

function ensureNet() {
  if (S.net) return Promise.resolve();
  const net = new Net();
  S.net = net;
  net.on('joined', onJoined);
  net.on('room', onRoom);
  net.on('state', onRemoteState);
  net.on('deadline', (m) => { S.deadline = m.at; tickDeadline(); });
  net.on('over', onRemoteOver);
  net.on('chat', onChat);
  net.on('error', (m) => {
    toast(m.message || 'Something went wrong');
    if (!S.game) { setConn('failed'); }
  });
  net.on('close', () => {
    if (S.mode === 'online') {
      toast('Connection lost');
      S.mode = null;
      S.game = null;
      S.room = null;
      goHome();
    }
  });
  return net.connect().catch((err) => {
    toast(err.message === 'timeout' ? 'Room server is waking up. Try again.' : 'Cannot reach the room server');
    S.net = null;
    throw err;
  });
}

async function createRoom(withShare) {
  if (S.starting) return;
  S.starting = true;
  S.wantShare = !!withShare;
  ensureOnlineName();
  setLobbyHeader(true);
  $('room-code').textContent = '------';
  $('invite-link').textContent = siteBase() + '?code=------';
  $('room-seats').innerHTML = '';
  setConn('connecting');
  show('screen-lobby');
  try {
    await ensureNet();
  } catch {
    setConn('failed');
    S.starting = false;
    return;
  }
  S.mode = 'online';
  S.net.send({ t: 'create', name: profile.onlineName, mode: prefs.quick ? 'quick' : 'classic', maxPlayers: S.onlineSeats || 4 });
  S.starting = false;
}

async function joinRoom(input) {
  const code = parseCode(input);
  if (!code) {
    sfx.nope();
    toast('That is not a valid room code or invite link');
    return;
  }
  if (S.starting) return;
  S.starting = true;
  S.wantShare = false;
  ensureOnlineName();
  setLobbyHeader(false);
  $('room-code').textContent = code;
  $('invite-link').textContent = inviteLink(code);
  $('room-seats').innerHTML = '';
  setConn('connecting');
  show('screen-lobby');
  try {
    await ensureNet();
  } catch {
    setConn('failed');
    S.starting = false;
    return;
  }
  S.mode = 'online';
  S.net.send({ t: 'join', code, name: profile.onlineName });
  S.starting = false;
}

function onJoined(msg) {
  S.youId = msg.youId;
  S.room = msg.room;
  S.isCreator = msg.room.hostId === msg.youId;
  S.chatMuted = false;
  S.chatLog = [];
  setLobbyHeader(S.isCreator);
  setConn('connected');
  renderLobby();
  show('screen-lobby');
  if (S.isCreator && S.wantShare) {
    S.wantShare = false;
    shareInvite();
  }
}

function onRoom(msg) {
  const wasStarted = S.room && S.room.started;
  S.room = msg.room;
  if (msg.room.started) {
    if (S.game) updateUI();
    return;
  }
  renderLobby();
}

function renderLobby() {
  const room = S.room;
  if (!room) return;
  $('room-code').textContent = room.code;
  $('invite-link').textContent = inviteLink(room.code);
  const seats = $('room-seats');
  seats.innerHTML = '';
  room.players.forEach((p) => {
    const li = document.createElement('li');
    const isHost = p.id === room.hostId;
    const tag = isHost ? 'Host' : p.isBot ? 'Bot' : 'Ready';
    const cls = tag === 'Host' || tag === 'Ready' ? 'ready' : 'waiting';
    li.innerHTML = `<span class="dot" style="background:${PALETTE[p.color].base}"></span>
      <span>${escapeHtml(p.name)}${p.id === S.youId ? ' (you)' : ''}</span>
      <span class="tag ${cls}">${tag}</span>`;
    seats.appendChild(li);
  });
  for (let i = room.players.length; i < room.maxPlayers; i++) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.innerHTML = `<span>Empty seat</span><span class="tag waiting">Waiting…</span>`;
    seats.appendChild(li);
  }
  const isHost = room.hostId === S.youId;
  const start = $('btn-start');
  start.disabled = !isHost;
  start.textContent = isHost ? 'Start game' : 'Waiting for host';
  $('lobby-note').textContent = isHost ? 'Only the host can start.' : 'The host starts the match.';
  $('fill-wrap').style.display = isHost ? 'flex' : 'none';
}

async function shareInvite() {
  const code = ($('room-code').textContent || '').trim();
  const link = inviteLink(code);
  const text = `Play Ludo Kingz with me. Room code ${code} — ${link}`;
  if (navigator.share) {
    try {
      await navigator.share({ title: 'Ludo Kingz', text, url: link });
      return;
    } catch (e) {
      if (e && e.name === 'AbortError') return;
    }
  }
  try {
    await navigator.clipboard.writeText(text);
    toast('Invite copied — paste it to your friend');
  } catch {
    toast('Room code: ' + code);
  }
}

/* ---------------- match chat ---------------- */

function opponentName() {
  if (!S.room) return 'Opponent';
  const other = S.room.players.find((p) => p.id !== S.youId && !p.isBot);
  return other ? other.name : 'Opponent';
}

function renderGameChat() {
  const list = $('game-chat');
  const log = S.chatLog || [];
  list.innerHTML = log.map((c) => `<li><b>${escapeHtml(c.name)}</b> ${escapeHtml(c.text)}</li>`).join('');
  list.style.display = (S.chatMuted || !log.length) ? 'none' : '';
  $('chat-empty').classList.toggle('hide', !!log.length || !!S.chatMuted);
  $('chat-muted').classList.toggle('show', !!S.chatMuted);
  list.scrollTop = list.scrollHeight;
}

function updateMuteUI() {
  const b = $('chat-mute');
  if (!b) return;
  b.textContent = S.chatMuted ? 'Unmute' : 'Mute';
  b.classList.toggle('on', !!S.chatMuted);
}

function pushChat(entry) {
  S.chatLog = S.chatLog || [];
  S.chatLog.push(entry);
  if (S.chatLog.length > 80) S.chatLog.shift();
  if ($('chat-drawer').classList.contains('open')) renderGameChat();
}

function openChat() {
  const t = $('chat-title');
  if (t) t.textContent = 'Match Chat · ' + opponentName();
  $('chat-drawer').classList.add('open');
  $('chat-dot').classList.remove('show');
  renderGameChat();
  updateMuteUI();
}

function sendChat(text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!clean) return;
  if (S.mode === 'online' && S.net) S.net.send({ t: 'chat', text: clean });
  else {
    pushChat({ name: profile.name, text: clean });
    toast('Chat works in online rooms');
  }
}

function onChat(msg) {
  const c = msg.chat;
  if (!c) return;
  if (S.chatMuted) return;
  pushChat(c);
  setLastMsg(c.name, c.text);
  if (!$('chat-drawer').classList.contains('open')) {
    $('chat-dot').classList.add('show');
    if (c.name !== profile.name) { sfx.chat(); toast(c.name + ': ' + c.text); }
  }
}

function setLastMsg(name, text) {
  const el = $('last-msg');
  if (!el) return;
  el.innerHTML = `<b>${escapeHtml(name)}</b> ${escapeHtml(text)}`;
}

async function onRemoteState(msg) {
  const first = !S.game;
  if (first) {
    S.board = (msg.state && msg.state.board) || 'classic';
    if (S.view && S.view.board && S.view.board.id !== (S.board || 'classic')) { S.view = null; }
    if (!S.view) {
      show('screen-game');
      S.view = new BoardView($('board'), { onHop: () => sfx.hop(), board: S.board, theme: (profile && profile.theme) || 'classic' });
      $('board').addEventListener('pointerdown', onBoardTap);
    }
    show('screen-game');
    S.game = Game.fromSnapshot(msg.state);
    S.view.setState(msg.state, { snap: true });
    hideResult();
    updateUI();
    setTimeout(() => S.view.resize(), 40);
    return;
  }
  if (msg.fresh) {
    hideResult();
    S.game = Game.fromSnapshot(msg.state);
    S.view.setState(msg.state, { snap: true });
    S.view.setLegal([], null);
    updateUI();
    return;
  }
  await playEvents(msg.events || []);
  S.game = Game.fromSnapshot(msg.state);
  S.view.setState(msg.state);
  updateUI();
}

function onRemoteOver(msg) {
  S.game = Game.fromSnapshot(msg.state);
  S.view.setState(msg.state);
  updateUI();
  showResult();
  profile.games = (profile.games || 0) + 1;
  if (S.room && S.room.players[msg.winner] && S.room.players[msg.winner].id === S.youId) {
    profile.wins = (profile.wins || 0) + 1;
    profile.coins = (profile.coins || 0) + 50;
    profile.gems = (profile.gems || 0) + 2;
    addXp(40);
  } else {
    addXp(10);
  }
  saveProfile();
}

/* ---------------- mode select + nav sheets ---------------- */

S.onlineSeats = 4;
S.variant = 'classic';
S.count = 2;
S.myColor = 'red';
S.board = 'classic';

function openModeSelect(mode) {
  S.mode = mode;
  if (mode === 'pass') S.count = Math.max(2, S.count);
  renderModeSelect();
  show('screen-mode');
}

function renderModeSelect() {
  const title = $('mode-title');
  if (title) title.textContent = S.mode === 'pass' ? 'Select Mode' : 'Select Mode';
  document.querySelectorAll('.mode-tile').forEach((b) => b.classList.toggle('active', b.dataset.variant === S.variant));
  if (S.variant === 'mini') S.count = 2;
  const boardNote = $('mode-board');
  if (boardNote) boardNote.textContent = S.count === 6 ? 'Six players play on the six-corner hexagon board.' : '';
  document.querySelectorAll('.pill-btn[data-count]').forEach((b) => {
    const n = Number(b.dataset.count);
    b.classList.toggle('active', n === S.count);
    b.disabled = S.variant === 'mini' && n !== 2;
    b.classList.toggle('is-disabled', S.variant === 'mini' && n !== 2);
  });
  const sixColors = ['purple', 'orange'];
  if (S.count !== 6 && sixColors.includes(S.myColor)) S.myColor = 'red';
  document.querySelectorAll('.color-badge').forEach((b) => {
    const extra = sixColors.includes(b.dataset.color);
    b.style.display = extra && S.count !== 6 ? 'none' : '';
    b.classList.toggle('active', b.dataset.color === S.myColor);
  });
  const note = $('mode-note');
  if (note) note.textContent = VARIANT_NOTE[S.variant] || '';
  const sub = document.querySelector('#screen-mode .mode-sub');
  if (sub) sub.textContent = S.mode === 'pass' ? 'One phone, pass it around' : 'You against the bots';
}

let NAV_SHEET = null;
function navSheet(title, html, actions) {
  if (!NAV_SHEET) {
    NAV_SHEET = document.createElement('div');
    NAV_SHEET.className = 'sheet';
    NAV_SHEET.id = 'nav-sheet';
    document.getElementById('app').appendChild(NAV_SHEET);
    NAV_SHEET.addEventListener('click', (e) => { if (e.target === NAV_SHEET) NAV_SHEET.classList.remove('show'); });
  }
  NAV_SHEET.innerHTML = '';
  const h = document.createElement('button');
  h.disabled = true; h.style.color = 'var(--muted)'; h.textContent = title;
  NAV_SHEET.appendChild(h);
  const body = document.createElement('div');
  body.className = 'sheet-body';
  body.innerHTML = html;
  NAV_SHEET.appendChild(body);
  (actions || []).forEach((a) => {
    const b = document.createElement('button');
    b.textContent = a.label;
    b.onclick = a.onClick;
    NAV_SHEET.appendChild(b);
  });
  const close = document.createElement('button');
  close.textContent = 'Close';
  close.onclick = () => NAV_SHEET.classList.remove('show');
  NAV_SHEET.appendChild(close);
  NAV_SHEET.classList.add('show');
}

function openStatsSheet() {
  const wins = profile.wins || 0;
  const games = profile.games || 0;
  const rate = games ? Math.round((wins / games) * 100) : 0;
  const lv = levelInfo();
  navSheet('Stats',
    `<p class="sheet-p">Level <b>${lv.level}</b> · <b>${lv.into}/${lv.need}</b> XP to the next level</p>`
    + `<p class="sheet-p">Games played <b>${games}</b> · Wins <b>${wins}</b> · Win rate <b>${rate}%</b></p>`
    + `<p class="sheet-p">Coins <b>${profile.coins || 0}</b> · Gems <b>${profile.gems || 0}</b></p>`
    + `<p class="sheet-p">Board skins unlocked <b>${(profile.ownedThemes || ['classic']).length}</b> of ${THEMES_LIST.length}</p>`);
}

function openSettingsSheet() {
  navSheet('Settings',
    `<p class="sheet-p">Player name: <b>${escapeHtml(profile.name)}</b></p>`
    + `<p class="sheet-p">Sound ${prefs.sound ? 'on' : 'off'} · Music ${prefs.music ? 'on' : 'off'} · Vibration ${prefs.vibrate ? 'on' : 'off'}</p>`, [
    { label: 'Sound: ' + (prefs.sound ? 'on' : 'off'), onClick: () => {
      prefs.sound = !prefs.sound;
      setMuted(!prefs.sound);
      setMusic(prefs.music && prefs.sound);
      savePrefs();
      NAV_SHEET.classList.remove('show');
      openSettingsSheet();
    } },
    { label: 'Music: ' + (prefs.music ? 'on' : 'off'), onClick: () => {
      prefs.music = !prefs.music;
      unlock();
      setMusic(prefs.music && prefs.sound);
      savePrefs();
      NAV_SHEET.classList.remove('show');
      openSettingsSheet();
    } },
    { label: 'Vibration: ' + (prefs.vibrate ? 'on' : 'off'), onClick: () => {
      prefs.vibrate = !prefs.vibrate;
      savePrefs();
      buzz(30);
      NAV_SHEET.classList.remove('show');
      openSettingsSheet();
    } },
    { label: 'Change name', onClick: () => { NAV_SHEET.classList.remove('show'); openRename(); } },
    { label: 'How to play', onClick: () => { NAV_SHEET.classList.remove('show'); $('rules-modal').classList.add('show'); } },
    { label: 'Reset stats', onClick: () => { NAV_SHEET.classList.remove('show'); resetStats(); } }
  ]);
}


/* ---------------- economy: daily reward, free coins, spin, themes, level ---------------- */

const DAY_MS = 86400000;
const FREE_COINS_EVERY = 3 * 3600 * 1000;
const FREE_COINS_AMOUNT = 100;

function dayKey(ts) {
  const d = new Date(ts || Date.now());
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function ensureProfile() {
  if (!profile) return null;
  profile.coins = profile.coins || 0;
  profile.gems = profile.gems || 0;
  profile.xp = profile.xp || 0;
  profile.games = profile.games || 0;
  profile.wins = profile.wins || 0;
  if (!profile.daily || typeof profile.daily !== 'object') profile.daily = { last: '', streak: 0 };
  profile.lastFree = profile.lastFree || 0;
  profile.lastSpin = profile.lastSpin || '';
  profile.theme = profile.theme || 'classic';
  if (!Array.isArray(profile.ownedThemes)) profile.ownedThemes = ['classic'];
  return profile;
}

function levelInfo() {
  const xp = profile.xp || 0;
  return { level: 1 + Math.floor(xp / 100), xp, into: xp % 100, need: 100 };
}

function addXp(n) { profile.xp = (profile.xp || 0) + n; }

function buzz(ms) {
  if (!prefs.vibrate) return;
  if (navigator.vibrate) { try { navigator.vibrate(ms || 20); } catch {} }
}

const DAILY_REWARDS = [
  { coins: 50 }, { coins: 75 }, { coins: 100 }, { coins: 125, gems: 1 },
  { coins: 150 }, { coins: 200 }, { coins: 300, gems: 3 }
];

function dailyState() {
  const d = profile.daily || { last: '', streak: 0 };
  const today = dayKey();
  if (d.last === today) return { claimed: true, day: Math.max(1, Math.min(7, d.streak || 1)) };
  const streak = d.last === dayKey(Date.now() - DAY_MS) ? Math.min(7, (d.streak || 0) + 1) : 1;
  return { claimed: false, day: streak };
}

function hms(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  if (h) return h + 'h ' + String(m).padStart(2, '0') + 'm';
  return m + 'm ' + String(sec).padStart(2, '0') + 's';
}

function freeReadyAt() { return (profile.lastFree || 0) + FREE_COINS_EVERY; }
function freeLeft() { return Math.max(0, freeReadyAt() - Date.now()); }
function spinReady() { return (profile.lastSpin || '') !== dayKey(); }

function claimDaily() {
  const st = dailyState();
  if (st.claimed) { toast('Daily reward already claimed today'); return; }
  const r = DAILY_REWARDS[st.day - 1];
  profile.coins = (profile.coins || 0) + r.coins;
  if (r.gems) profile.gems = (profile.gems || 0) + r.gems;
  profile.daily = { last: dayKey(), streak: st.day };
  saveProfile();
  sfx.home();
  buzz(30);
  toast('Day ' + st.day + ': +' + r.coins + ' coins' + (r.gems ? ' and +' + r.gems + (r.gems > 1 ? ' gems' : ' gem') : ''));
  updateHome();
  openDailySheet();
}

function claimFree() {
  const left = freeLeft();
  if (left > 0) { toast('Next free coins in ' + hms(left)); return; }
  profile.coins = (profile.coins || 0) + FREE_COINS_AMOUNT;
  profile.lastFree = Date.now();
  saveProfile();
  sfx.home();
  buzz(30);
  toast('+' + FREE_COINS_AMOUNT + ' coins');
  updateHome();
}

function openDailySheet() {
  const st = dailyState();
  const cells = DAILY_REWARDS.map((r, i) => {
    const day = i + 1;
    const done = st.claimed ? day <= st.day : day < st.day;
    const today = !st.claimed && day === st.day;
    return '<div class="day-cell' + (done ? ' is-done' : '') + (today ? ' is-today' : '') + '">'
      + '<span class="day-n">Day ' + day + '</span>'
      + '<span class="day-p">' + r.coins + 'c' + (r.gems ? ' + ' + r.gems + 'g' : '') + '</span>'
      + '<span class="day-s">' + (done ? '✓' : today ? 'TODAY' : '') + '</span></div>';
  }).join('');
  navSheet('Daily Rewards',
    '<div class="day-grid">' + cells + '</div><p class="sheet-p">Claim once a day. Miss a day and the streak goes back to Day 1.</p>',
    st.claimed ? [] : [{ label: 'Claim Day ' + st.day, onClick: () => { NAV_SHEET.classList.remove('show'); claimDaily(); } }]);
}

function openEventsSheet() {
  const st = dailyState();
  const fl = freeLeft();
  const owned = (profile.ownedThemes || []).length;
  const rows = [
    ['Daily Reward', st.claimed ? 'Claimed today · Day ' + st.day : 'Day ' + st.day + ' is ready'],
    ['Free Coins', fl > 0 ? 'Next ' + FREE_COINS_AMOUNT + ' coins in ' + hms(fl) : FREE_COINS_AMOUNT + ' coins ready now'],
    ['Lucky Spin', spinReady() ? 'One free spin is waiting' : 'Come back tomorrow for the next spin'],
    ['Themes', owned + ' of ' + THEMES_LIST.length + ' board skins unlocked']
  ];
  navSheet('Events', rows.map((r) => '<p class="sheet-p"><b>' + r[0] + '</b><br>' + r[1] + '</p>').join('')
    + '<p class="sheet-p">Everything here is free. No purchases, no ads, no watch-a-video-for-coins.</p>');
}

const SPIN_PRIZES = [
  { label: '+50', coins: 50 }, { label: '1 GEM', gems: 1 }, { label: '+100', coins: 100 }, { label: '2 GEMS', gems: 2 },
  { label: '+25', coins: 25 }, { label: '+150', coins: 150 }, { label: '1 GEM', gems: 1 }, { label: '+200', coins: 200 }
];
const WHEEL_COLORS = ['#E8C264', '#2E9E5B', '#D6453B', '#2E6FD9', '#E8C264', '#2E9E5B', '#D6453B', '#2E6FD9'];

function drawWheel() {
  const cv = $('wheel');
  if (!cv) return;
  const c = cv.getContext('2d');
  const n = SPIN_PRIZES.length, R = cv.width / 2, cx = R, cy = R;
  c.clearRect(0, 0, cv.width, cv.height);
  for (let i = 0; i < n; i++) {
    const a0 = (i / n) * Math.PI * 2 - Math.PI / 2 - Math.PI / n;
    const a1 = a0 + (Math.PI * 2) / n;
    c.beginPath();
    c.moveTo(cx, cy);
    c.arc(cx, cy, R - 8, a0, a1);
    c.closePath();
    c.fillStyle = WHEEL_COLORS[i];
    c.fill();
    c.strokeStyle = 'rgba(0,0,0,0.28)';
    c.lineWidth = 4;
    c.stroke();
    const mid = a0 + (a1 - a0) / 2;
    const lx = cx + Math.cos(mid) * R * 0.62;
    const ly = cy + Math.sin(mid) * R * 0.62;
    c.fillStyle = '#12142A';
    c.font = 'bold 34px -apple-system, Roboto, sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(SPIN_PRIZES[i].label, lx, ly);
  }
  c.beginPath();
  c.arc(cx, cy, 48, 0, Math.PI * 2);
  c.fillStyle = '#12142A';
  c.fill();
  c.strokeStyle = '#E8C264';
  c.lineWidth = 7;
  c.stroke();
}

let spinAngle = 0, spinning = false;

function openSpin() {
  show('screen-spin');
  drawWheel();
  const cv = $('wheel');
  if (cv) cv.style.transform = 'rotate(' + spinAngle + 'deg)';
  const ready = spinReady();
  const line = $('spin-line');
  if (line) line.textContent = ready ? 'One free spin every day.' : 'You already spun today. Next spin tomorrow.';
  const btn = $('spin-btn');
  if (btn) { btn.disabled = !ready; btn.textContent = ready ? 'SPIN' : 'COME BACK TOMORROW'; }
}

async function doSpin() {
  if (spinning) return;
  if (!spinReady()) { toast('One free spin a day. Come back tomorrow.'); return; }
  spinning = true;
  const n = SPIN_PRIZES.length;
  const idx = Math.floor(Math.random() * n);
  spinAngle -= 360 * 5 + idx * (360 / n);
  const cv = $('wheel');
  if (cv) { cv.style.transition = 'transform 4s cubic-bezier(.16,.84,.28,1)'; cv.style.transform = 'rotate(' + spinAngle + 'deg)'; }
  const btn = $('spin-btn');
  if (btn) btn.disabled = true;
  if (S.view) S.view.resize();
  await new Promise((r) => setTimeout(r, 4300));
  const prize = SPIN_PRIZES[idx];
  if (prize.coins) profile.coins = (profile.coins || 0) + prize.coins;
  if (prize.gems) profile.gems = (profile.gems || 0) + prize.gems;
  profile.lastSpin = dayKey();
  saveProfile();
  sfx.win();
  buzz(45);
  const line = $('spin-line');
  if (line) line.textContent = 'You won ' + (prize.coins ? prize.coins + ' coins' : prize.gems + (prize.gems > 1 ? ' gems' : ' gem')) + '!';
  if (btn) { btn.disabled = false; btn.textContent = 'COME BACK TOMORROW'; btn.disabled = true; }
  spinning = false;
  updateHome();
}

const THEMES_LIST = [
  { id: 'classic', name: 'Classic', price: 0, cur: '', sw: 'linear-gradient(135deg,#FFFFFF,#E7DFC9)' },
  { id: 'midnight', name: 'Midnight', price: 500, cur: 'coins', sw: 'linear-gradient(135deg,#16214A,#080E28)' },
  { id: 'emerald', name: 'Emerald', price: 5, cur: 'gems', sw: 'linear-gradient(135deg,#123A28,#061A11)' }
];

function applyTheme(id) {
  profile.theme = id;
  document.body.dataset.theme = id;
  if (S.view) S.view.setTheme(id);
  saveProfile();
}

function openThemesSheet() {
  const owned = profile.ownedThemes || ['classic'];
  const html = '<div class="theme-grid">' + THEMES_LIST.map((t) => {
    const has = owned.includes(t.id);
    const on = (profile.theme || 'classic') === t.id;
    const price = t.price === 0 ? 'Free' : t.price + ' ' + (t.cur === 'gems' ? 'gems' : 'coins');
    return '<button class="theme-card' + (on ? ' is-on' : '') + '" data-theme-id="' + t.id + '">'
      + '<span class="sw" style="background:' + t.sw + '"></span>'
      + '<b>' + t.name + '</b><em>' + (has ? (on ? 'In use' : 'Unlocked') : price) + '</em></button>';
  }).join('') + '</div><p class="sheet-p">Skins are unlocked with coins and gems you win by playing. Nothing costs real money.</p>';
  navSheet('Themes', html);
  NAV_SHEET.querySelectorAll('[data-theme-id]').forEach((b) => {
    b.onclick = () => {
      const t = THEMES_LIST.find((x) => x.id === b.dataset.themeId);
      if (!t) return;
      const have = profile.ownedThemes || ['classic'];
      if (have.includes(t.id)) { applyTheme(t.id); NAV_SHEET.classList.remove('show'); toast(t.name + ' board on'); return; }
      const bal = t.cur === 'gems' ? (profile.gems || 0) : (profile.coins || 0);
      if (bal < t.price) { toast('Need ' + (t.price - bal) + ' more ' + (t.cur === 'gems' ? 'gems' : 'coins')); return; }
      if (t.cur === 'gems') profile.gems = (profile.gems || 0) - t.price;
      else profile.coins = (profile.coins || 0) - t.price;
      profile.ownedThemes = have.concat(t.id);
      applyTheme(t.id);
      saveProfile();
      sfx.home();
      toast(t.name + ' unlocked');
      updateHome();
      openThemesSheet();
    };
  });
}

function resetStats() {
  navSheet('Reset stats',
    '<p class="sheet-p">This clears games, wins, level, coins and gems. Board skins you already unlocked stay.</p>',
    [{ label: 'Yes, reset everything', onClick: () => {
      profile.games = 0; profile.wins = 0; profile.xp = 0; profile.coins = 0; profile.gems = 0;
      profile.daily = { last: '', streak: 0 };
      profile.lastFree = 0;
      profile.lastSpin = '';
      saveProfile();
      updateHome();
      NAV_SHEET.classList.remove('show');
      toast('Stats reset');
    } }]);
}

function renderRewards() {
  if (!profile) return;
  const st = dailyState();
  const dSub = $('daily-sub'), dBadge = $('daily-badge'), dCard = $('daily-card');
  if (dSub) dSub.textContent = st.claimed ? 'Claimed · Day ' + st.day : 'Day ' + st.day + ' ready';
  if (dBadge) dBadge.textContent = st.claimed ? 'DONE' : 'CLAIM';
  if (dCard) { dCard.classList.toggle('is-ready', !st.claimed); dCard.classList.toggle('is-locked', st.claimed); }
  const left = freeLeft();
  const fSub = $('free-sub'), fBadge = $('free-badge'), fCard = $('free-card');
  if (fSub) fSub.textContent = left > 0 ? 'Next in ' + hms(left) : 'Ready to collect';
  if (fBadge) fBadge.textContent = left > 0 ? 'WAIT' : '+' + FREE_COINS_AMOUNT;
  if (fCard) { fCard.classList.toggle('is-ready', left === 0); fCard.classList.toggle('is-locked', left > 0); }
}

setInterval(() => {
  const home = document.getElementById('screen-home');
  if (home && home.classList.contains('active')) renderRewards();
}, 1000);


/* ---------------- saved game ---------------- */

const SAVED_KEY = 'chausar.saved.v1';

function savedGame() {
  try { return JSON.parse(localStorage.getItem(SAVED_KEY) || 'null'); } catch { return null; }
}

function clearSaved() {
  localStorage.removeItem(SAVED_KEY);
  renderResume();
}

function saveGame() {
  if (!S.game || S.mode === 'online' || S.game.winner !== null) return;
  try {
    localStorage.setItem(SAVED_KEY, JSON.stringify({
      snap: S.game.snapshot(),
      mode: S.mode,
      variant: S.variant,
      savedAt: Date.now()
    }));
  } catch {}
  renderResume();
}

function renderResume() {
  const card = $('resume-card');
  if (!card) return;
  const s = savedGame();
  card.style.display = s ? '' : 'none';
  if (!s) return;
  const sub = $('resume-sub');
  if (sub) {
    const who = s.mode === 'computer' ? 'Vs computer' : 'Pass N Play';
    const seats = s.snap && s.snap.players ? s.snap.players.length : 2;
    sub.textContent = who + ' · ' + seats + ' players · tap to continue';
  }
}

function resumeGame() {
  const s = savedGame();
  if (!s || !s.snap) { clearSaved(); return; }
  S.mode = s.mode || 'computer';
  S.variant = s.variant || 'classic';
  S.board = s.snap.board || 'classic';
  if (S.view && S.view.board && S.view.board.id !== S.board) S.view = null;
  S.game = Game.fromSnapshot(s.snap);
  openGame();
}

/* ---------------- wiring ---------------- */

function init() {
  $('rules-close').onclick = () => $('rules-modal').classList.remove('show');
  $('rules-modal').onclick = (e) => { if (e.target.id === 'rules-modal') $('rules-modal').classList.remove('show'); };

  $('home-avatar').onclick = () => openRename();

  document.querySelectorAll('.big-tile[data-mode]').forEach((btn) => {
    btn.onclick = () => {
      unlock();
      sfx.click();
      const mode = btn.dataset.mode;
      if (mode === 'online') { ensureOnlineName(); show('screen-online'); }
      else openModeSelect(mode);
    };
  });

  document.querySelectorAll('.nav-item').forEach((item) => {
    item.onclick = () => {
      sfx.click();
      document.querySelectorAll('.nav-item').forEach((n) => n.classList.remove('active'));
      item.classList.add('active');
      const which = item.dataset.nav;
      if (which === 'rules') $('rules-modal').classList.add('show');
      else if (which === 'settings') openSettingsSheet();
      else if (which === 'stats') openStatsSheet();
      else if (which === 'themes') openThemesSheet();
      else if (which === 'events') openEventsSheet();
      else if (which === 'spin') openSpin();
      else { show('screen-home'); updateHome(); }
    };
  });

  $('resume-card').onclick = () => { sfx.click(); resumeGame(); };
  $('daily-card').onclick = () => { sfx.click(); openDailySheet(); };
  $('free-card').onclick = () => { sfx.click(); claimFree(); };
  $('spin-back').onclick = () => goHome();
  $('spin-help').onclick = () => toast('Spin once a day for coins or gems. Always free.');
  $('spin-btn').onclick = () => doSpin();

  $('chip-coins').onclick = () => toast('Coins come from playing. Nothing to buy.');
  $('chip-gems').onclick = () => toast('Gems come from wins. Nothing to buy.');
  $('btn-settings').onclick = () => openSettingsSheet();

  $('mode-back').onclick = () => goHome();
  $('mode-help').onclick = () => $('rules-modal').classList.add('show');
  document.querySelectorAll('.mode-tile').forEach((b) => {
    b.onclick = () => { sfx.click(); S.variant = b.dataset.variant; renderModeSelect(); };
  });
  document.querySelectorAll('.pill-btn[data-count]').forEach((b) => {
    b.onclick = () => { sfx.click(); S.count = Number(b.dataset.count); renderModeSelect(); };
  });
  document.querySelectorAll('.color-badge').forEach((b) => {
    b.onclick = () => { sfx.click(); S.myColor = b.dataset.color; renderModeSelect(); };
  });
  $('mode-play').onclick = () => {
    unlock(); sfx.click();
    startLocal(S.mode, S.count, S.myColor, S.variant);
  };

  document.querySelectorAll('[data-back]').forEach((b) => { b.onclick = () => show(b.dataset.back); });

  document.querySelectorAll('.seat-btn').forEach((b) => {
    b.onclick = () => {
      sfx.click();
      S.onlineSeats = Number(b.dataset.seats);
      document.querySelectorAll('.seat-btn').forEach((x) => x.classList.toggle('active', x === b));
      const note = $('online-note');
      if (note) note.textContent = S.onlineSeats === 6
        ? 'A six-player room uses the six-corner hexagon board. Empty seats fill with bots when you start.'
        : 'A room holds up to ' + S.onlineSeats + ' players. Empty seats fill with bots when you start.';
    };
  });
  $('btn-create').onclick = () => { sfx.click(); createRoom(false); };
  $('btn-create-link').onclick = () => { sfx.click(); createRoom(true); };
  $('btn-join').onclick = () => { sfx.click(); joinRoom($('join-code').value); };
  $('join-code').addEventListener('keydown', (e) => { if (e.key === 'Enter') joinRoom($('join-code').value); });
  $('online-back').onclick = () => goHome();
  $('online-name').addEventListener('input', (e) => {
    const v = e.target.value.trim().slice(0, 16);
    profile.onlineName = v || profile.onlineName;
    saveProfile();
  });

  $('btn-copy').onclick = async () => {
    const code = $('room-code').textContent;
    try { await navigator.clipboard.writeText(code); toast('Code copied'); }
    catch { toast('Room code: ' + code); }
  };
  $('btn-start').onclick = () => {
    if (!S.net || !S.room) return;
    S.net.send({ t: 'start', fillBots: $('fill-bots').checked });
  };
  const cancelBtn = $('btn-cancel');
  if (cancelBtn) cancelBtn.onclick = () => leaveGame();

  $('btn-copy-link').onclick = async () => {
    const link = inviteLink(($('room-code').textContent || '').trim());
    try { await navigator.clipboard.writeText(link); toast('Invite link copied'); }
    catch { toast(link); }
  };
  $('btn-share').onclick = () => { sfx.click(); shareInvite(); };


  $('dice-btn').onclick = () => {
    unlock();
    if (!canAct()) {
      if (S.game && S.game.phase === 'move') toast('Pick a token first');
      return;
    }
    if (S.game.phase === 'roll') doRoll();
    else toast('Pick a token to move');
  };

  $('btn-chat').onclick = () => openChat();
  $('chat-mute').onclick = () => {
    S.chatMuted = !S.chatMuted;
    updateMuteUI();
    renderGameChat();
    toast(S.chatMuted ? 'Opponent chat muted for this match' : 'Chat unmuted');
  };
  $('chat-close').onclick = () => $('chat-drawer').classList.remove('open');
  $('game-chat-form').onsubmit = (e) => {
    e.preventDefault();
    const input = $('game-chat-input');
    sendChat(input.value);
    input.value = '';
  };
  document.querySelectorAll('#quick-emoji button').forEach((b) => {
    b.onclick = () => { sfx.tap(); sendChat(b.dataset.emoji); };
  });

  $('btn-menu').onclick = () => $('menu-sheet').classList.toggle('show');
  $('menu-resume').onclick = () => $('menu-sheet').classList.remove('show');
  $('menu-rules').onclick = () => { $('menu-sheet').classList.remove('show'); $('rules-modal').classList.add('show'); };
  $('menu-sound').onclick = () => {
    prefs.sound = !prefs.sound;
    setMuted(!prefs.sound);
    savePrefs();
    $('menu-sound').textContent = 'Sound: ' + (prefs.sound ? 'on' : 'off');
  };
  $('menu-leave').onclick = () => { $('menu-sheet').classList.remove('show'); leaveGame(); };

  $('btn-again').onclick = () => {
    hideResult();
    if (S.mode === 'online') {
      if (S.room && S.room.hostId === S.youId) S.net.send({ t: 'again' });
      return;
    }
    startLocal(S.mode, S.game.players.length);
  };
  $('btn-home').onclick = () => { hideResult(); goHome(); };

  document.addEventListener('pointerdown', () => unlock(), { once: true });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && S.view) S.view.resize(); });
}

function leaveGame() {
  if (S.mode === 'online' && S.net) { S.net.send({ t: 'leave' }); S.net.close(); S.net = null; }
  if (S.mode !== 'online') clearSaved();
  S.game = null;
  S.room = null;
  S.mode = null;
  goHome();
}

// small hook for automated tests and debugging
// hardware back button: leave a game or a sub-screen instead of closing the app
window.chausarBack = () => {
  const active = [...document.querySelectorAll('.screen')].find((s) => getComputedStyle(s).display !== 'none');
  if (S.game) { goHome(); return true; }
  if (active && active.id !== 'screen-home') {
    if (active.id === 'screen-auth') return false;
    goHome();
    return true;
  }
  return false;
};

window.__chausar = {
  S,
  get state() { return S.game ? S.game.snapshot() : null; },
  legal() { return S.game ? S.game.legalMoves() : []; },
  doRoll, doMove, startLocal,
  inject(tokens) {
    tokens.forEach((ts, i) => { S.game.players[i].tokens = ts.slice(); });
    S.view.setState(S.game.snapshot(), { snap: true });
    updateUI();
  },
  get mode() { return S.mode; }
};

init();
setMuted(!prefs.sound);
if (profile) { ensureProfile(); document.body.dataset.theme = profile.theme || 'classic'; }

const startCode = parseCode(new URLSearchParams(location.search).get('code') || '');
if (profile) {
  updateHome();
  show('screen-home');
  if (startCode) {
    show('screen-online');
    $('join-code').value = startCode;
    setTimeout(() => joinRoom(startCode), 150);
  }
} else {
  openAuth();
  if (startCode) window.__pendingCode = startCode;
}
