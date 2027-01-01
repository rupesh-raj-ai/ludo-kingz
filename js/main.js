// Chausar — app shell: screens, local games, bots and online rooms.

import { Game, COLORS } from './engine.js';
import { BoardView, PALETTE } from './render.js';
import { chooseMove } from './ai.js';
import { Net } from './net.js';
import { sfx, unlock, setMuted, isMuted } from './sfx.js';

const $ = (id) => document.getElementById(id);
const PROFILE_KEY = 'chausar.profile.v1';
const PREF_KEY = 'chausar.prefs.v1';

let profile = null;
let prefs = { sound: true, quick: false };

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
  $('home-name').textContent = profile.name;
  $('home-avatar').textContent = (profile.name || 'P').slice(0, 1).toUpperCase();
  const level = 1 + Math.floor((profile.wins || 0) / 3);
  $('home-meta').textContent = `Level ${level} · ${profile.wins || 0} wins · ${profile.games || 0} games`;
  $('btn-sound').textContent = prefs.sound ? '♪' : '✕';
  $('quick-toggle').checked = !!prefs.quick;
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

function seatColors(count) {
  // two players face each other across the board: red (top-left) and yellow (bottom-right)
  if (count === 2) return ['red', 'yellow'];
  return COLORS.slice(0, Math.max(count, 1));
}

function startLocal(mode, count) {
  S.mode = mode;
  S.youIndex = 0;
  const seats = [];
  for (let i = 0; i < count; i++) {
    seats.push({
      id: 'local-' + i,
      name: mode === 'computer' ? (i === 0 ? profile.name : ['Ravi', 'Meera', 'Arjun'][i - 1]) : (i === 0 ? profile.name : 'Player ' + (i + 1)),
      color: seatColors(count)[i],
      isBot: mode === 'computer' && i > 0
    });
  }
  S.game = new Game(seats, { mode: prefs.quick ? 'quick' : 'classic' });
  S.room = null;
  openGame();
}

/* ---------------- game screen ---------------- */

function openGame() {
  show('screen-game');
  if (!S.view) {
    S.view = new BoardView($('board'), {
      onHop: () => sfx.hop()
    });
    $('board').addEventListener('pointerdown', onBoardTap);
  }
  S.view.setState(S.game.snapshot(), { snap: true });
  S.view.setLegal([], null);
  hideResult();
  updateUI();
  setTimeout(() => S.view.resize(), 40);
  if (S.mode !== 'online') maybeBot();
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
  g.players.forEach((p, i) => {
    const chip = document.createElement('div');
    chip.className = 'pchip' + (i === g.turn && g.winner === null ? ' active' : '');
    const dots = p.tokens.map((t) => `<i class="${t === 56 ? 'on' : ''}"></i>`).join('');
    chip.innerHTML = `<span class="dot" style="background:${PALETTE[p.color].base}"></span>
      <span class="nm">${escapeHtml(p.name)}${isMySeat(i) && S.mode === 'online' ? ' (you)' : ''}</span>
      <span class="home-dots">${dots}</span>`;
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
    profile.games = (profile.games || 0) + 1;
    if (mine) profile.wins = (profile.wins || 0) + 1;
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
  S.net.send({ t: 'create', name: profile.onlineName, mode: prefs.quick ? 'quick' : 'classic', maxPlayers: 4 });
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
    if (!S.view) {
      show('screen-game');
      S.view = new BoardView($('board'), { onHop: () => sfx.hop() });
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
  }
  saveProfile();
}

/* ---------------- wiring ---------------- */

function init() {
  $('btn-sound').onclick = () => {
    prefs.sound = !prefs.sound;
    setMuted(!prefs.sound);
    savePrefs();
    updateHome();
    if (prefs.sound) sfx.click();
  };
  $('btn-rules').onclick = () => $('rules-modal').classList.add('show');
  $('rules-close').onclick = () => $('rules-modal').classList.remove('show');
  $('rules-modal').onclick = (e) => { if (e.target.id === 'rules-modal') $('rules-modal').classList.remove('show'); };

  $('home-avatar').onclick = () => openRename();

  document.querySelectorAll('.mode-btn').forEach((btn) => {
    btn.onclick = () => {
      unlock();
      sfx.click();
      const mode = btn.dataset.mode;
      if (mode === 'online') { ensureOnlineName(); show('screen-online'); }
      else pickCount(mode);
    };
  });

  $('quick-toggle').onchange = (e) => {
    prefs.quick = e.target.checked;
    savePrefs();
    toast(prefs.quick ? 'Quick Ludo on: 2 tokens each' : 'Classic Ludo: 4 tokens each');
  };

  document.querySelectorAll('[data-back]').forEach((b) => { b.onclick = () => show(b.dataset.back); });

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
