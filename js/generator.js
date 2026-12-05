// Word search generator.
//
// Pure ES module (no DOM) so it runs in the browser and in Node tests.
//
// Strategy:
//  1. Pick a grid size from the word list (total letters / target density).
//  2. Place words longest-first. For every word we enumerate EVERY legal
//     (position, direction) and score it:
//       + crossing existing words (tight packing)
//       + directions that have been used less so far (variety)
//       + emptier regions of the board (even coverage)
//       - hugging the border, - crowding neighbours
//       + random Gumbel noise (so it's a weighted random pick, not "best always")
//     Each attempt rolls its own random "style" (weights above), so puzzles have
//     different personalities instead of one repeating pattern.
//  3. Several successful attempts are compared and the best-balanced one wins.
//     If the size is too tight, the grid grows by one and we try again.
//  4. Fill the rest with letters drawn from the word list + English frequency,
//     sprinkle decoy fragments (near-miss words). Accidental extra copies
//     of a word are fine: any occurrence the player finds counts.

export const MIN_SIZE = 8; // smallest grid we ever make
export const MAX_SIZE = 20; // largest grid we ever make (letters stay readable)

export const DIRECTIONS = [
  { name: 'E', dx: 1, dy: 0 },
  { name: 'S', dx: 0, dy: 1 },
  { name: 'SE', dx: 1, dy: 1 },
  { name: 'NE', dx: 1, dy: -1 },
  { name: 'W', dx: -1, dy: 0 },
  { name: 'N', dx: 0, dy: -1 },
  { name: 'NW', dx: -1, dy: -1 },
  { name: 'SW', dx: -1, dy: 1 },
];

// density: target share of cells covered by word letters. Smaller density = bigger
// grid = harder to search, so easy is the smallest grid and hard the largest.
// dirs: weight per direction (0/missing = not allowed).
// decoys: fake word pieces per real word; near/blend: share of decoys that are
// 'one letter off' words / two words stitched together (the rest are fragments).
export const DIFFICULTIES = {
  easy: {
    density: 0.65,
    dirs: { E: 1, S: 1, SE: 1, NE: 0.6 },
    decoys: 0.15, near: 0, blend: 0,
    overlap: 'none', // words never share a cell
    nest: false,
  },
  medium: {
    density: 0.52,
    dirs: { E: 0.7, S: 0.8, SE: 1, NE: 1, W: 1, N: 1, NW: 1, SW: 1 },
    decoys: 0.6, near: 0.25, blend: 0.25,
    overlap: 'ends', // words may share only an end letter (first/last) of the word being placed
    nest: false,
  },
  hard: {
    density: 0.4,
    dirs: { E: 0.5, S: 0.5, SE: 0.7, NE: 1, W: 1.3, N: 1.3, NW: 1.4, SW: 1.4 },
    decoys: 1.1, near: 0.4, blend: 0.3,
    overlap: 'any', // anything goes
    nest: true, // hard only: short words may be hidden inside longer placed words
  },
  // Hard rules in a much smaller grid. Words are placed longest-first; whatever can't be
  // squeezed in is dropped, and the layout that keeps the most words wins.
  compact: {
    density: 1.3, // aim for a very tight grid (crossings let words share cells); it grows only if too few words fit
    drop: true, // a word that won't fit is thrown out instead of growing the grid
    keep: 0.92, // ...a word or two may be dropped, but if fewer than this share fit, the grid grows
    dirs: { E: 0.5, S: 0.5, SE: 0.7, NE: 1, W: 1.3, N: 1.3, NW: 1.4, SW: 1.4 },
    decoys: 0.5, near: 0.4, blend: 0.3,
    overlap: 'any',
    nest: true,
    pack: 2.2, cap: 30, // how hard to chase crossings/nesting (and ignore crowding)
    tries: 800, // layouts attempted per grid size
    wanted: 800, // compare them and keep the one that fits the most words
    enough: 12, // ...but stop early once this many layouts kept every word
  },
};

const ENGLISH = {
  E: 12.7, T: 9.1, A: 8.2, O: 7.5, I: 7.0, N: 6.7, S: 6.3, H: 6.1, R: 6.0, D: 4.3,
  L: 4.0, C: 2.8, U: 2.8, M: 2.4, W: 2.4, F: 2.2, G: 2.0, Y: 2.0, P: 1.9, B: 1.5,
  V: 1.0, K: 0.8, J: 0.3, X: 0.3, Q: 0.2, Z: 0.2,
};

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function normalizeWord(raw) {
  return String(raw)
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z]/g, '');
}

const reverse = (s) => [...s].reverse().join('');

/** Clean a raw word list. Entries may be strings or {word, ...extra}. */
export function prepareWords(entries, maxSize = MAX_SIZE) {
  const warnings = [];
  const seen = new Set();
  const items = [];
  for (const e of entries) {
    const obj = typeof e === 'string' ? { word: e } : e || {};
    const display = String(obj.word ?? '').trim();
    const letters = normalizeWord(display);
    if (letters.length < 3) continue; // too short to be a fair word: silently ignored
    if (letters.length > maxSize) {
      warnings.push(`"${display}" skipped (longer than ${maxSize} letters).`);
      continue;
    }
    if (seen.has(letters)) {
      warnings.push(`"${display}" skipped (duplicate).`);
      continue;
    }
    seen.add(letters);
    items.push({ display: display.toUpperCase(), letters, meta: obj });
  }
  // Words hidden inside other words are fine: any occurrence in the grid counts.
  const words = items;
  return { words, warnings };
}

function makeStyle(rng, pack = 1) {
  const dirBias = {};
  for (const d of DIRECTIONS) dirBias[d.name] = (rng() - 0.5) * 0.9;
  return {
    overlap: (0.7 + rng() * 0.9) * pack,
    nest: (rng() - 0.5) * 1.6 + (pack > 1 ? 1 : 0), // appetite for hiding a short word inside an already-placed one
    balance: 0.5 + rng() * 0.6,
    crowd: (0.12 + rng() * 0.2) / pack,
    edge: (0.3 + rng() * 0.9) / pack,
    center: (rng() - 0.5) * 0.8,
    temp: 0.5 + rng() * 0.7,
    dirBias,
  };
}

function gumbel(rng) {
  const u = rng() * 0.999998 + 0.000001;
  return -Math.log(-Math.log(u));
}

function overlapValue(o) {
  if (o <= 0) return 0;
  if (o === 1) return 1;
  if (o === 2) return 1.6;
  return 1.6 - 0.5 * (o - 2);
}

// Filler letters come from the puzzle's own words (plus first letters get extra
// weight, since those are what the eye hunts for). Letters that aren't in any
// word only appear if they're very common, and then rarely: no stray Zs.
const COMMON = new Set('EATOINSR');
function buildPool(words, rng) {
  const counts = {}, firsts = {};
  for (const w of words) {
    firsts[w.letters[0]] = (firsts[w.letters[0]] || 0) + 1;
    for (const c of w.letters) counts[c] = (counts[c] || 0) + 1;
  }
  const letters = Object.keys(ENGLISH);
  const weights = letters.map((c) =>
    counts[c] ? counts[c] + 1.5 * (firsts[c] || 0) : COMMON.has(c) ? ENGLISH[c] * 0.04 : 0
  );
  const sum = weights.reduce((a, b) => a + b, 0);
  return (exclude) => {
    for (let tries = 0; tries < 30; tries++) {
      let r = rng() * sum;
      for (let i = 0; i < letters.length; i++) {
        r -= weights[i];
        if (r <= 0) { if (letters[i] !== exclude) return letters[i]; break; }
      }
    }
    return exclude === 'E' ? 'T' : 'E';
  };
}

function fillGrid(cells, n, placed, words, preset, active, rng) {
  const fixed = new Uint8Array(n * n);
  for (let i = 0; i < cells.length; i++) if (cells[i]) fixed[i] = 1;
  const pick = buildPool(words, rng);

  // Decoys: broken copies of real words to fool the eye. Only ever placed in
  // empty cells, and never an exact copy of a word (that would be a real find).
  const placeString = (str) => {
    const m = str.length;
    for (let t = 0; t < 60; t++) {
      const d = active[Math.floor(rng() * active.length)];
      const x = Math.floor(rng() * n);
      const y = Math.floor(rng() * n);
      const ex = x + d.dx * (m - 1);
      const ey = y + d.dy * (m - 1);
      if (ex < 0 || ey < 0 || ex >= n || ey >= n) continue;
      let ok = true;
      for (let i = 0; i < m; i++) if (cells[(y + d.dy * i) * n + x + d.dx * i]) { ok = false; break; }
      if (!ok) continue;
      for (let i = 0; i < m; i++) {
        const idx = (y + d.dy * i) * n + x + d.dx * i;
        cells[idx] = str[i];
        fixed[idx] = 1;
      }
      return true;
    }
    return false;
  };
  const isWord = (str) => words.some((w) => w.letters === str || [...w.letters].reverse().join('') === str);
  const decoyCount = Math.round(words.length * preset.decoys);
  const pickWord = () => words[Math.floor(rng() * words.length)].letters;
  for (let k = 0; k < decoyCount; k++) {
    const r = rng();
    let str = '';
    if (r < preset.near) {
      // the word with one inner letter swapped: CHEETAH -> CHEETAN
      const w = pickWord();
      if (w.length < 4) continue;
      const i = 1 + Math.floor(rng() * (w.length - 2));
      str = w.slice(0, i) + pick(w[i]) + w.slice(i + 1);
    } else if (r < preset.near + preset.blend && words.length > 1) {
      // front of one word + back of another: GUITAR + MELODY -> GUITODY
      const a = pickWord(), b = pickWord();
      if (a === b) continue;
      const ia = Math.max(2, Math.ceil(a.length / 2) + Math.floor(rng() * 2) - 1);
      const ib = Math.max(2, Math.ceil(b.length / 2) + Math.floor(rng() * 2) - 1);
      str = a.slice(0, ia) + b.slice(b.length - ib);
    } else {
      // a chunk of a word, never the whole thing
      const w = pickWord();
      if (w.length < 4) continue;
      const m = 3 + Math.floor(rng() * (w.length - 3)); // 3..len-1
      const start = Math.floor(rng() * (w.length - m + 1));
      str = w.slice(start, start + m);
    }
    if (str.length < 3 || str.length > n || isWord(str)) continue;
    placeString(str);
  }

  for (let i = 0; i < cells.length; i++) if (!cells[i]) cells[i] = pick();

  return true;
}

function attempt(words, n, preset, rng) {
  const style = makeStyle(rng, preset.pack || 1);
  const active = DIRECTIONS.filter((d) => (preset.dirs[d.name] ?? 0) > 0);
  const cells = new Array(n * n).fill('');
  const placed = [];
  const dirCount = {};
  let overlapTotal = 0;

  const order = words
    .map((w) => ({ w, k: w.letters.length + rng() * 3 }))
    .sort((a, b) => b.k - a.k)
    .map((o) => o.w);

  const occupiedNeighbors = (x, y) => {
    let c = 0;
    for (let oy = -1; oy <= 1; oy++) {
      for (let ox = -1; ox <= 1; ox++) {
        if (!ox && !oy) continue;
        const nx = x + ox, ny = y + oy;
        if (nx < 0 || ny < 0 || nx >= n || ny >= n) continue;
        if (cells[ny * n + nx]) c++;
      }
    }
    return c;
  };

  for (const w of order) {
    const L = w.letters.length;
    const expected = placed.length / active.length;
    let best = null;
    let bestScore = -Infinity;

    for (const d of active) {
      const xMin = d.dx < 0 ? L - 1 : 0;
      const xMax = d.dx > 0 ? n - L : n - 1;
      const yMin = d.dy < 0 ? L - 1 : 0;
      const yMax = d.dy > 0 ? n - L : n - 1;
      const dirTerm =
        Math.log(preset.dirs[d.name]) + style.dirBias[d.name] - style.balance * ((dirCount[d.name] || 0) - expected);

      for (let y = yMin; y <= yMax; y++) {
        for (let x = xMin; x <= xMax; x++) {
          let overlaps = 0;
          let ok = true;
          for (let i = 0; i < L; i++) {
            const c = cells[(y + d.dy * i) * n + x + d.dx * i];
            if (c) {
              if (c !== w.letters[i]) { ok = false; break; }
              if (preset.overlap === 'none') { ok = false; break; }
              if (preset.overlap === 'ends' && i !== 0 && i !== L - 1) { ok = false; break; }
              overlaps++;
            }
          }
          if (!ok) continue;
          // overlaps === L means the word already exists inside placed letters (ERA in DESPERATION).
          // On hard that's a legal, free placement scored as a bonus; otherwise it's skipped.
          if (overlaps === L && !preset.nest) continue;

          let crowd = 0, border = 0;
          for (let i = 0; i < L; i++) {
            const cx = x + d.dx * i, cy = y + d.dy * i;
            if (cx === 0 || cy === 0 || cx === n - 1 || cy === n - 1) border++;
            if (!cells[cy * n + cx]) crowd += occupiedNeighbors(cx, cy);
          }
          crowd /= Math.max(1, L - overlaps);

          const midx = x + (d.dx * (L - 1)) / 2;
          const midy = y + (d.dy * (L - 1)) / 2;
          const cd = Math.hypot(midx - (n - 1) / 2, midy - (n - 1) / 2) / (n / 2);

          const s =
            style.overlap * (overlaps === L ? 1.6 + style.nest : overlapValue(overlaps)) +
            dirTerm +
            style.center * (1 - cd) -
            style.edge * (border / L) -
            style.crowd * crowd +
            gumbel(rng) * style.temp;

          if (s > bestScore) { bestScore = s; best = { x, y, d, overlaps }; }
        }
      }
    }
    if (!best) {
      if (preset.drop) continue; // toss this word out, keep going
      return null;
    }
    const { x, y, d } = best;
    for (let i = 0; i < L; i++) cells[(y + d.dy * i) * n + x + d.dx * i] = w.letters[i];
    dirCount[d.name] = (dirCount[d.name] || 0) + 1;
    overlapTotal += best.overlaps;
    placed.push({ ...w, x, y, dx: d.dx, dy: d.dy, dir: d.name });
  }

  // quality: direction variety + even coverage + a few crossings
  const counts = Object.values(dirCount);
  let ent = 0;
  for (const c of counts) { const p = c / placed.length; ent -= p * Math.log(p); }
  ent = active.length > 1 ? ent / Math.log(Math.min(active.length, placed.length)) : 1;
  const blocks = new Array(9).fill(0);
  for (let i = 0; i < cells.length; i++) {
    if (!cells[i]) continue;
    blocks[Math.floor(((i / n) | 0) * 3 / n) * 3 + Math.floor(((i % n) * 3) / n)]++;
  }
  const mean = blocks.reduce((a, b) => a + b, 0) / 9;
  const sd = Math.sqrt(blocks.reduce((a, b) => a + (b - mean) ** 2, 0) / 9);
  const evenness = mean > 0 ? Math.max(0, 1 - sd / mean) : 0;
  const quality = ent * 3 + evenness * 2 + overlapTotal * 0.15 + rng() * 0.3;

  if (!placed.length) return null;
  if (!fillGrid(cells, n, placed, placed, preset, active, rng)) return null;
  // when dropping is allowed, more words kept always beats prettier
  return { cells, placed, quality: quality + (preset.drop ? placed.length * 100 : 0) };
}

function sizeFor(words, density, minSize = 0) {
  const total = words.reduce((a, w) => a + w.letters.length, 0);
  const longest = Math.max(...words.map((w) => w.letters.length));
  return Math.max(minSize, longest, MIN_SIZE, Math.ceil(Math.sqrt(total / density)));
}

// Densest packing we'll accept before dropping words from an oversized list.
// (Hard prefers big sparse grids, but at the size cap it packs tighter rather than lose words.)
const TRIM_DENSITY = 0.6;

function buildGrid(words, n0, maxSize, preset, rng) {
  for (let n = Math.min(n0, maxSize); n <= maxSize; n++) {
    let best = null;
    let successes = 0;
    let complete = 0; // layouts that kept every word
    const tries = preset.tries || 40, wanted = preset.wanted || 6;
    for (let t = 0; t < tries && successes < wanted; t++) {
      const res = attempt(words, n, preset, rng);
      if (!res) continue;
      successes++;
      if (res.placed.length === words.length) complete++;
      if (!best || res.quality > best.quality) best = res;
      if (preset.enough && complete >= preset.enough) break; // plenty of full layouts: this size works
    }
    if (best && (!preset.drop || best.placed.length >= Math.ceil(words.length * (preset.keep || 1)))) return { n, best };
  }
  return null;
}

/**
 * @param entries  array of strings or {word, hint?, ...}
 * @param options  { seed, difficulty, size (minimum), maxSize, theme }
 *
 * If the list is too big for the largest grid, a random selection (driven by
 * the seed, so every puzzle differs) is used: as many words as fit.
 */
export function generatePuzzle(entries, options = {}) {
  const maxSize = Math.min(options.maxSize ?? MAX_SIZE, MAX_SIZE);
  const difficulty = DIFFICULTIES[options.difficulty] ? options.difficulty : 'medium';
  const preset = DIFFICULTIES[difficulty];
  const seed = options.seed ?? (Math.random() * 2 ** 32) >>> 0;
  const rng = mulberry32(seed);

  const prepared = prepareWords(entries, maxSize);
  const warnings = prepared.warnings;
  if (!prepared.words.length) throw new Error('No usable words in this list.');
  const available = prepared.words.length;

  // Random order, so a long list yields a different subset every time.
  const pool = [...prepared.words];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  // Trim to what the largest grid can hold, then drop more only if a pick won't pack.
  const trimDensity = Math.max(preset.density, TRIM_DENSITY);
  while (pool.length > 1 && sizeFor(pool, trimDensity) > maxSize) pool.pop();
  // Compact searches hard, so never hand it a huge list (the app sends ~25)
  if (preset.cap && pool.length > preset.cap) pool.length = preset.cap;

  for (;;) {
    const built = buildGrid(pool, sizeFor(pool, preset.density, options.size || 0), maxSize, preset, rng);
    if (built) {
      const { n, best } = built;
      const rows = [];
      for (let y = 0; y < n; y++) rows.push(best.cells.slice(y * n, y * n + n).join(''));
      const kept = new Set(best.placed.map((q) => q.letters));
      const outWords = pool.filter((w) => kept.has(w.letters)).map((w) => {
        const p = best.placed.find((q) => q.letters === w.letters);
        const { word, ...extra } = w.meta;
        return {
          display: w.display, letters: w.letters,
          x: p.x, y: p.y, dx: p.dx, dy: p.dy, dir: p.dir,
          ...(extra.hint ? { hint: extra.hint } : {}),
        };
      });
      return { theme: options.theme || '', seed, difficulty, size: n, grid: rows, words: outWords, available, dropped: pool.length - outWords.length, warnings };
    }
    if (pool.length <= 1) throw new Error('Could not fit these words into a grid.');
    pool.pop();
  }
}
