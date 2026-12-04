import { generatePuzzle, normalizeWord } from './generator.js';
import { parseTheme, slugify } from './theme.js';
import * as store from './storage.js';

const $ = (id) => document.getElementById(id);
const NS = 'http://www.w3.org/2000/svg';
const els = {
  themeSelect: $('themeSelect'), diffSelect: $('diffSelect'), newBtn: $('newBtn'),
  loadBtn: $('loadBtn'), fileInput: $('fileInput'), board: $('board'), cells: $('cells'),
  overlay: $('overlay'), foundLines: $('foundLines'), selLine: $('selLine'),
  themeTitle: $('themeTitle'), progress: $('progress'), timer: $('timer'),
  wordList: $('wordList'), hintBtn: $('hintBtn'), giveUpBtn: $('giveUpBtn'),
  stats: $('stats'), winDialog: $('winDialog'), winText: $('winText'), winNext: $('winNext'),
  toast: $('toast'), liveWord: $('liveWord'),
};

const POTPOURRI = 'potpourri';
const POTPOURRI_WORDS = 15; // words drawn per mixed puzzle

const app = {
  index: [],
  customs: store.get('customThemes', {}), // id -> parsed theme
  cache: new Map(),
  themeId: null,
  difficulty: 'medium',
  puzzle: null,
  found: new Map(), // word index -> {x,y,dx,dy} where the player actually found it
  missed: new Set(),
  elapsed: 0,
  hints: 0,
  done: false,
  last: performance.now(),
};
let sel = null;

// ---------- helpers ----------
function toast(msg, ms = 3000) {
  els.toast.textContent = msg;
  els.toast.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => els.toast.classList.remove('show'), ms);
}
const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const colorFor = (i) => `hsl(${(i * 137.5) % 360} 85% 62%)`;
const svg = (tag, attrs) => {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
};

// ---------- themes ----------
async function loadIndex() {
  const res = await fetch('puzzles/index.json', { cache: 'no-cache' });
  if (!res.ok) throw new Error('Could not load puzzles/index.json');
  app.index = (await res.json()).themes;
}

function fillThemeSelect() {
  els.themeSelect.innerHTML = '';
  els.themeSelect.add(new Option('Potpourri (random mix)', POTPOURRI));
  for (const t of app.index) els.themeSelect.add(new Option(`${t.theme} (${t.count})`, t.id));
  const ids = Object.keys(app.customs);
  if (ids.length) {
    const g = document.createElement('optgroup');
    g.label = 'My lists';
    for (const id of ids) g.append(new Option(app.customs[id].theme, id));
    els.themeSelect.append(g);
  }
  if ([...els.themeSelect.options].some((o) => o.value === app.themeId)) els.themeSelect.value = app.themeId;
  else app.themeId = els.themeSelect.value;
}

// Every word from every theme (built-in + mine), each word once.
async function potpourriTheme() {
  const all = [...app.index.map((t) => t.id), ...Object.keys(app.customs)];
  const seen = new Set();
  const words = [];
  for (const id of all) {
    for (const e of (await getTheme(id)).words) {
      const key = normalizeWord(typeof e === 'string' ? e : e?.word ?? '');
      if (key.length < 3 || seen.has(key)) continue;
      seen.add(key);
      words.push(e);
    }
  }
  return { theme: 'Potpourri', description: '', wordsPerPuzzle: POTPOURRI_WORDS, words };
}

async function getTheme(id) {
  if (id === POTPOURRI) return potpourriTheme();
  if (app.customs[id]) return app.customs[id];
  if (app.cache.has(id)) return app.cache.get(id);
  const entry = app.index.find((t) => t.id === id);
  if (!entry) throw new Error('Unknown theme');
  const res = await fetch(`puzzles/${entry.file}`);
  if (!res.ok) throw new Error(`Could not load ${entry.file}`);
  const theme = parseTheme(await res.json());
  app.cache.set(id, theme);
  return theme;
}

// ---------- game lifecycle ----------
async function newPuzzle() {
  try {
    const theme = await getTheme(app.themeId);
    let entries = theme.words;
    if (theme.wordsPerPuzzle && theme.wordsPerPuzzle < entries.length) {
      entries = [...entries];
      for (let i = entries.length - 1; i > 0; i--) { // Fisher-Yates shuffle
        const j = Math.floor(Math.random() * (i + 1));
        [entries[i], entries[j]] = [entries[j], entries[i]];
      }
      entries = entries.slice(0, theme.wordsPerPuzzle);
    }
    const puzzle = generatePuzzle(entries, { difficulty: app.difficulty, theme: theme.theme });
    if (puzzle.warnings.length) toast(puzzle.warnings[0] + (puzzle.warnings.length > 1 ? ` (+${puzzle.warnings.length - 1} more)` : ''), 5000);
    startGame(puzzle, {});
  } catch (err) {
    toast(err.message, 5000);
  }
}

function startGame(puzzle, s) {
  app.puzzle = puzzle;
  app.found = new Map(
    (s.found || []).map((f) => {
      if (Array.isArray(f)) return f; // [index, {x,y,dx,dy}]
      const w = puzzle.words[f]; // older saves: just an index
      return [f, { x: w.x, y: w.y, dx: w.dx, dy: w.dy }];
    })
  );
  app.missed = new Set(s.missed || []);
  app.elapsed = s.elapsed || 0;
  app.hints = s.hints || 0;
  app.done = !!s.done;
  app.last = performance.now();
  renderBoard();
  renderWords();
  renderLines();
  updateStatus();
  persist();
}

function persist() {
  store.set('game', {
    themeId: app.themeId, difficulty: app.difficulty, puzzle: app.puzzle,
    found: [...app.found], missed: [...app.missed],
    elapsed: app.elapsed, hints: app.hints, done: app.done,
  });
}

function setSettings() {
  store.set('settings', { themeId: app.themeId, difficulty: app.difficulty });
}

// ---------- rendering ----------
function renderBoard() {
  const { size: n, grid } = app.puzzle;
  els.cells.style.setProperty('--n', n);
  els.cells.innerHTML = '';
  const frag = document.createDocumentFragment();
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const d = document.createElement('div');
    d.className = 'cell';
    d.textContent = grid[y][x];
    frag.append(d);
  }
  els.cells.append(frag);
  els.overlay.setAttribute('viewBox', `0 0 ${n} ${n}`);
  els.themeTitle.textContent = app.puzzle.theme;
}

function renderWords() {
  els.wordList.innerHTML = '';
  // Shown A-Z; data.index still points at the puzzle's own word order.
  const order = app.puzzle.words.map((w, i) => i).sort((a, b) =>
    app.puzzle.words[a].display.localeCompare(app.puzzle.words[b].display));
  order.forEach((i) => {
    const w = app.puzzle.words[i];
    const li = document.createElement('li');
    li.textContent = w.display;
    if (w.hint) li.title = w.hint;
    li.dataset.i = i;
    els.wordList.append(li);
  });
  syncWordClasses();
}

function syncWordClasses() {
  for (const li of els.wordList.children) {
    const i = Number(li.dataset.i);
    li.classList.toggle('found', app.found.has(i));
    li.classList.toggle('missed', app.missed.has(i));
  }
}

// Hollow capsule (stadium outline) around a word. `level` shrinks it a bit
// for each earlier capsule it overlaps, so nested finds (ICE inside THRICE) stay visible.
function capsule(parent, pos, len, level, cls, color) {
  const r = Math.max(0.2, 0.46 - level * 0.07);
  const L = len - 1;
  const d = Math.hypot(pos.dx * L, pos.dy * L);
  const deg = (Math.atan2(pos.dy, pos.dx) * 180) / Math.PI;
  parent.append(svg('rect', {
    x: -r, y: -r, width: d + 2 * r, height: 2 * r, rx: r, ry: r,
    transform: `translate(${pos.x + 0.5} ${pos.y + 0.5}) rotate(${deg})`, class: cls, stroke: color,
  }));
}

function renderLines() {
  els.foundLines.innerHTML = '';
  const drawn = [];
  const draw = (w, pos, cls, color) => {
    const cells = new Set();
    for (let i = 0; i < w.letters.length; i++) cells.add((pos.y + pos.dy * i) * app.puzzle.size + pos.x + pos.dx * i);
    const level = drawn.filter((o) => [...cells].some((c) => o.has(c))).length;
    drawn.push(cells);
    capsule(els.foundLines, pos, w.letters.length, level, cls, color);
  };
  app.puzzle.words.forEach((w, i) => {
    if (app.found.has(i)) draw(w, app.found.get(i), 'found', colorFor(i));
    else if (app.missed.has(i)) draw(w, w, 'missed', '#fff');
  });
}

function updateStatus() {
  const total = app.puzzle.words.length;
  els.progress.textContent = `${app.found.size} / ${total}`;
  els.timer.textContent = fmt(app.elapsed);
  const st = store.get('stats', { completed: 0, best: {} });
  const best = st.best[`${app.themeId}:${app.difficulty}`];
  els.stats.textContent = `Solved: ${st.completed}` + (best ? ` · Best here: ${fmt(best)}` : '');
  els.hintBtn.disabled = els.giveUpBtn.disabled = app.done;
}

// ---------- selection ----------
function pointerCell(e) {
  const n = app.puzzle.size;
  const r = els.cells.getBoundingClientRect();
  const fx = ((e.clientX - r.left) / r.width) * n;
  const fy = ((e.clientY - r.top) / r.height) * n;
  return { fx, fy };
}

// Direction lock: pick one of 8 directions once the drag is ~2/3 of a cell long,
// then hold it until the finger clearly veers (past the sector edge + a margin).
function updateEnd(e) {
  const n = app.puzzle.size;
  const { fx, fy } = pointerCell(e);
  const dx = fx - (sel.sx + 0.5);
  const dy = fy - (sel.sy + 0.5);
  const dist = Math.hypot(dx, dy);
  if (dist < 0.4) { sel.ex = sel.sx; sel.ey = sel.sy; sel.a = undefined; return; }
  const ang = Math.atan2(dy, dx) / (Math.PI / 4); // in 45-degree units, -4..4
  if (sel.a === undefined) {
    if (dist < 0.65) { sel.ex = sel.sx; sel.ey = sel.sy; return; }
    sel.a = Math.round(ang);
  } else {
    let diff = Math.abs(ang - sel.a) % 8;
    if (diff > 4) diff = 8 - diff;
    if (diff > 0.72) sel.a = Math.round(ang); // 0.5 = sector edge, +0.22 (~10deg) hysteresis
  }
  const ux = Math.round(Math.cos((sel.a * Math.PI) / 4));
  const uy = Math.round(Math.sin((sel.a * Math.PI) / 4));
  let steps = Math.max(0, Math.round((dx * ux + dy * uy) / (ux * ux + uy * uy)));
  while (steps > 0) {
    const ex = sel.sx + ux * steps, ey = sel.sy + uy * steps;
    if (ex >= 0 && ey >= 0 && ex < n && ey < n) break;
    steps--;
  }
  sel.ex = sel.sx + ux * steps;
  sel.ey = sel.sy + uy * steps;
}

function selLetters() {
  const len = Math.max(Math.abs(sel.ex - sel.sx), Math.abs(sel.ey - sel.sy)) + 1;
  const dx = Math.sign(sel.ex - sel.sx), dy = Math.sign(sel.ey - sel.sy);
  let out = '';
  for (let i = 0; i < len; i++) out += app.puzzle.grid[sel.sy + dy * i][sel.sx + dx * i];
  return out;
}

// Banner above the board: shows the letters in the order you drag them.
let liveTimer;
function showLive(text, cls = '', hold = 0) {
  clearTimeout(liveTimer);
  els.liveWord.textContent = text;
  els.liveWord.className = 'live ' + cls;
  if (hold) liveTimer = setTimeout(() => { els.liveWord.textContent = ''; els.liveWord.className = 'live'; }, hold);
}

function drawSel(bad = false) {
  const r = els.selLine;
  if (!sel) { r.setAttribute('visibility', 'hidden'); return; }
  if (!bad) showLive(selLetters());
  const dx = Math.sign(sel.ex - sel.sx), dy = Math.sign(sel.ey - sel.sy);
  const d = Math.hypot(sel.ex - sel.sx, sel.ey - sel.sy);
  const deg = (Math.atan2(dy, dx) * 180) / Math.PI;
  const rad = 0.46;
  r.setAttribute('x', -rad); r.setAttribute('y', -rad);
  r.setAttribute('width', d + 2 * rad); r.setAttribute('height', 2 * rad);
  r.setAttribute('rx', rad); r.setAttribute('ry', rad);
  r.setAttribute('transform', `translate(${sel.sx + 0.5} ${sel.sy + 0.5}) rotate(${deg})`);
  r.setAttribute('class', 'sel' + (bad ? ' bad' : ''));
  r.setAttribute('visibility', 'visible');
}

els.board.addEventListener('pointerdown', (e) => {
  if (app.done || !app.puzzle) return;
  const n = app.puzzle.size;
  const { fx, fy } = pointerCell(e);
  if (fx < 0 || fy < 0 || fx >= n || fy >= n) return;
  e.preventDefault();
  els.board.setPointerCapture(e.pointerId);
  sel = { sx: Math.floor(fx), sy: Math.floor(fy), ex: Math.floor(fx), ey: Math.floor(fy) };
  drawSel();
});
els.board.addEventListener('pointermove', (e) => {
  if (!sel) return;
  updateEnd(e);
  drawSel();
});
els.board.addEventListener('contextmenu', (e) => e.preventDefault());
els.board.addEventListener('pointercancel', () => { sel = null; drawSel(); showLive(''); });
els.board.addEventListener('pointerup', (e) => {
  if (!sel) return;
  updateEnd(e);
  const done = sel;
  const len = Math.max(Math.abs(done.ex - done.sx), Math.abs(done.ey - done.sy)) + 1;
  const dx = Math.sign(done.ex - done.sx), dy = Math.sign(done.ey - done.sy);
  let letters = '';
  for (let i = 0; i < len; i++) letters += app.puzzle.grid[done.sy + dy * i][done.sx + dx * i];
  const rev = [...letters].reverse().join('');
  // Any occurrence counts, not just where the generator put the word.
  const hits = [];
  app.puzzle.words.forEach((w, i) => {
    if (w.letters === letters) hits.push([i, 0]);
    else if (w.letters === rev) hits.push([i, 1]);
  });
  hits.sort((a, b) => a[1] - b[1]);
  const fresh = hits.find(([i]) => !app.found.has(i));
  if (len > 1 && fresh) {
    sel = null;
    drawSel();
    showLive(app.puzzle.words[fresh[0]].display, 'ok', 900);
    markFound(fresh[0], { x: done.sx, y: done.sy, dx, dy });
  } else if (len > 1 && hits.length) {
    sel = null;
    drawSel();
    showLive('Already found', 'dim', 900);
  } else if (len > 1) {
    drawSel(true);
    showLive(letters, 'bad', 450);
    setTimeout(() => { sel = null; drawSel(); }, 300);
  } else {
    sel = null;
    drawSel();
    showLive('');
  }
});

function markFound(i, pos) {
  app.found.set(i, pos);
  app.missed.delete(i);
  renderLines();
  syncWordClasses();
  updateStatus();
  if (app.found.size === app.puzzle.words.length) win();
  persist();
}

// ---------- win / hint / give up ----------
function win() {
  app.done = true;
  const key = `${app.themeId}:${app.difficulty}`;
  const st = store.get('stats', { completed: 0, best: {} });
  st.completed++;
  const t = Math.round(app.elapsed);
  const isBest = !st.best[key] || t < st.best[key];
  if (isBest) st.best[key] = t;
  store.set('stats', st);
  els.winText.textContent = `Time ${fmt(t)}, ${app.hints} hint${app.hints === 1 ? '' : 's'}.` + (isBest ? ' New personal best!' : '');
  updateStatus();
  persist();
  setTimeout(() => els.winDialog.showModal(), 350);
}

els.winDialog.addEventListener('close', () => {
  if (els.winDialog.returnValue === 'next') newPuzzle();
});

els.hintBtn.addEventListener('click', () => {
  const left = app.puzzle.words.map((w, i) => i).filter((i) => !app.found.has(i));
  if (!left.length || app.done) return;
  const w = app.puzzle.words[left[Math.floor(Math.random() * left.length)]];
  const cell = els.cells.children[w.y * app.puzzle.size + w.x];
  cell.classList.add('hint');
  setTimeout(() => cell.classList.remove('hint'), 2600);
  app.hints++;
  persist();
});

els.giveUpBtn.addEventListener('click', () => {
  if (app.done || !confirm('Reveal all remaining words and end this puzzle?')) return;
  app.puzzle.words.forEach((w, i) => { if (!app.found.has(i)) app.missed.add(i); });
  app.done = true;
  renderLines();
  syncWordClasses();
  updateStatus();
  persist();
});

// ---------- controls ----------
els.themeSelect.addEventListener('change', () => { app.themeId = els.themeSelect.value; setSettings(); newPuzzle(); });
els.diffSelect.addEventListener('change', () => { app.difficulty = els.diffSelect.value; setSettings(); newPuzzle(); });
els.newBtn.addEventListener('click', () => newPuzzle());
els.loadBtn.addEventListener('click', () => els.fileInput.click());
els.fileInput.addEventListener('change', async () => {
  const file = els.fileInput.files[0];
  els.fileInput.value = '';
  if (!file) return;
  try {
    const theme = parseTheme(JSON.parse(await file.text()));
    const id = `custom:${slugify(theme.theme)}`;
    app.customs[id] = theme;
    store.set('customThemes', app.customs);
    app.themeId = id;
    setSettings();
    fillThemeSelect();
    await newPuzzle();
  } catch (err) {
    toast(`Couldn't load that file: ${err.message}`, 5000);
  }
});

// ---------- timer ----------
setInterval(() => {
  const now = performance.now();
  if (app.puzzle && !app.done && !document.hidden) {
    app.elapsed += (now - app.last) / 1000;
    els.timer.textContent = fmt(app.elapsed);
  }
  app.last = now;
}, 500);
document.addEventListener('visibilitychange', () => { app.last = performance.now(); if (document.hidden && app.puzzle) persist(); });
window.addEventListener('pagehide', () => { if (app.puzzle) persist(); });

// ---------- boot ----------
(async function init() {
  const settings = store.get('settings', {});
  app.difficulty = settings.difficulty || 'medium';
  app.themeId = settings.themeId || null;
  els.diffSelect.value = app.difficulty;
  try {
    await loadIndex();
  } catch (err) {
    toast(`${err.message}. Open this through a web server, not file://`, 8000);
    return;
  }
  const saved = store.get('game', null);
  if (saved?.puzzle && (saved.themeId === POTPOURRI || app.index.some((t) => t.id === saved.themeId) || app.customs[saved.themeId])) {
    app.themeId = saved.themeId;
    app.difficulty = saved.difficulty;
    els.diffSelect.value = app.difficulty;
    fillThemeSelect();
    startGame(saved.puzzle, saved);
  } else {
    fillThemeSelect();
    await newPuzzle();
  }
})();
