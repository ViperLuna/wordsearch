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
//     sprinkle decoy fragments (near-miss words), then verify every word
//     appears exactly once and nudge filler letters until that's true.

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

// dirs: weight per direction (0/missing = not allowed). decoys: fragments per word.
export const DIFFICULTIES = {
  easy: {
    density: 0.42,
    dirs: { E: 1, S: 1, SE: 1, NE: 0.6 },
    decoys: 0,
  },
  medium: {
    density: 0.55,
    dirs: { E: 0.7, S: 0.8, SE: 1, NE: 1, W: 1, N: 1, NW: 1, SW: 1 },
    decoys: 0.2,
  },
  hard: {
    density: 0.68,
    dirs: { E: 0.5, S: 0.5, SE: 0.7, NE: 1, W: 1.3, N: 1.3, NW: 1.4, SW: 1.4 },
    decoys: 0.6,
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
export function prepareWords(entries, maxSize = 30) {
  const warnings = [];
  const seen = new Set();
  const items = [];
  for (const e of entries) {
    const obj = typeof e === 'string' ? { word: e } : e || {};
    const display = String(obj.word ?? '').trim();
    const letters = normalizeWord(display);
    if (letters.length < 3) {
      warnings.push(`"${display}" skipped (needs at least 3 letters).`);
      continue;
    }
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
  const words = [];
  for (const it of items) {
    const host = items.find(
      (o) => o !== it && (o.letters.includes(it.letters) || reverse(o.letters).includes(it.letters))
    );
    if (host) {
      warnings.push(`"${it.display}" skipped (hidden inside "${host.display}").`);
      continue;
    }
    words.push(it);
  }
  return { words, warnings };
}

function makeStyle(rng) {
  const dirBias = {};
  for (const d of DIRECTIONS) dirBias[d.name] = (rng() - 0.5) * 0.9;
  return {
    overlap: 0.7 + rng() * 0.9,
    balance: 0.5 + rng() * 0.6,
    crowd: 0.12 + rng() * 0.2,
    edge: 0.3 + rng() * 0.9,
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

function buildPool(words, rng) {
  const counts = {};
  let total = 0;
  for (const w of words) for (const c of w.letters) { counts[c] = (counts[c] || 0) + 1; total++; }
  const letters = Object.keys(ENGLISH);
  const weights = letters.map((c) => ENGLISH[c] * 0.5 + ((counts[c] || 0) / total) * 100 * 0.5);
  const sum = weights.reduce((a, b) => a + b, 0);
  return (exclude) => {
    for (let tries = 0; tries < 20; tries++) {
      let r = rng() * sum;
      for (let i = 0; i < letters.length; i++) {
        r -= weights[i];
        if (r <= 0) { if (letters[i] !== exclude) return letters[i]; break; }
      }
    }
    return exclude === 'A' ? 'B' : 'A';
  };
}

/** Find occurrences of word anywhere (all 8 dirs) that aren't the placed one. */
function findExtras(cells, n, words, placedKeys) {
  const extras = [];
  for (let wi = 0; wi < words.length; wi++) {
    const L = words[wi].letters;
    const len = L.length;
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        if (cells[y * n + x] !== L[0]) continue;
        for (const d of DIRECTIONS) {
          const ex = x + d.dx * (len - 1);
          const ey = y + d.dy * (len - 1);
          if (ex < 0 || ey < 0 || ex >= n || ey >= n) continue;
          let ok = true;
          for (let i = 1; i < len; i++) {
            if (cells[(y + d.dy * i) * n + x + d.dx * i] !== L[i]) { ok = false; break; }
          }
          if (!ok) continue;
          const a = y * n + x;
          const b = ey * n + ex;
          const key = a < b ? `${a}-${b}` : `${b}-${a}`;
          if (key === placedKeys[wi]) continue;
          const idxs = [];
          for (let i = 0; i < len; i++) idxs.push((y + d.dy * i) * n + x + d.dx * i);
          extras.push(idxs);
        }
      }
    }
  }
  return extras;
}

function fillGrid(cells, n, placed, words, preset, active, rng) {
  const fixed = new Uint8Array(n * n);
  for (let i = 0; i < cells.length; i++) if (cells[i]) fixed[i] = 1;
  const pick = buildPool(words, rng);

  // Decoys: fragments of real words (never the whole word) in empty space.
  const decoyCount = Math.round(words.length * preset.decoys);
  for (let k = 0; k < decoyCount; k++) {
    const w = words[Math.floor(rng() * words.length)].letters;
    if (w.length < 4) continue;
    const m = 3 + Math.floor(rng() * (w.length - 3)); // 3..len-1
    const start = Math.floor(rng() * (w.length - m + 1));
    const frag = w.slice(start, start + m);
    for (let t = 0; t < 30; t++) {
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
        cells[idx] = frag[i];
        fixed[idx] = 1;
      }
      break;
    }
  }

  for (let i = 0; i < cells.length; i++) if (!cells[i]) cells[i] = pick();

  const placedKeys = placed.map((p) => {
    const a = p.y * n + p.x;
    const b = (p.y + p.dy * (p.letters.length - 1)) * n + p.x + p.dx * (p.letters.length - 1);
    return a < b ? `${a}-${b}` : `${b}-${a}`;
  });
  // placed is in placement order; findExtras needs the same order as `words`
  const keyByLetters = new Map(placed.map((p, i) => [p.letters, placedKeys[i]]));
  const keys = words.map((w) => keyByLetters.get(w.letters));

  for (let iter = 0; iter < 300; iter++) {
    const extras = findExtras(cells, n, words, keys);
    if (!extras.length) return true;
    for (const idxs of extras) {
      const mutable = idxs.filter((i) => !fixed[i]);
      if (!mutable.length) return false;
      const i = mutable[Math.floor(rng() * mutable.length)];
      cells[i] = pick(cells[i]);
    }
  }
  return false;
}

function attempt(words, n, preset, rng) {
  const style = makeStyle(rng);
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
              overlaps++;
            }
          }
          if (!ok || overlaps === L) continue;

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
            style.overlap * overlapValue(overlaps) +
            dirTerm +
            style.center * (1 - cd) -
            style.edge * (border / L) -
            style.crowd * crowd +
            gumbel(rng) * style.temp;

          if (s > bestScore) { bestScore = s; best = { x, y, d, overlaps }; }
        }
      }
    }
    if (!best) return null;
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

  if (!fillGrid(cells, n, placed, words, preset, active, rng)) return null;
  return { cells, placed, quality };
}

/**
 * @param entries  array of strings or {word, hint?, ...}
 * @param options  { seed, difficulty, size (minimum), maxSize, theme }
 */
export function generatePuzzle(entries, options = {}) {
  const maxSize = options.maxSize ?? 30;
  const difficulty = DIFFICULTIES[options.difficulty] ? options.difficulty : 'medium';
  const preset = DIFFICULTIES[difficulty];
  const seed = options.seed ?? (Math.random() * 2 ** 32) >>> 0;
  const rng = mulberry32(seed);

  const { words, warnings } = prepareWords(entries, maxSize);
  if (!words.length) throw new Error('No usable words in this list.');

  const total = words.reduce((a, w) => a + w.letters.length, 0);
  const longest = Math.max(...words.map((w) => w.letters.length));
  let n = Math.max(options.size || 0, longest, 6, Math.ceil(Math.sqrt(total / preset.density)));

  n = Math.min(n, maxSize);
  for (; n <= maxSize; n++) {
    let best = null;
    let successes = 0;
    for (let t = 0; t < 40 && successes < 6; t++) {
      const res = attempt(words, n, preset, rng);
      if (!res) continue;
      successes++;
      if (!best || res.quality > best.quality) best = res;
    }
    if (best) {
      const rows = [];
      for (let y = 0; y < n; y++) rows.push(best.cells.slice(y * n, y * n + n).join(''));
      const outWords = words.map((w) => {
        const p = best.placed.find((q) => q.letters === w.letters);
        const { word, ...extra } = w.meta;
        return {
          display: w.display, letters: w.letters,
          x: p.x, y: p.y, dx: p.dx, dy: p.dy, dir: p.dir,
          ...(extra.hint ? { hint: extra.hint } : {}),
        };
      });
      return { theme: options.theme || '', seed, difficulty, size: n, grid: rows, words: outWords, warnings };
    }
  }
  throw new Error('Could not fit these words into a grid. Try fewer or shorter words.');
}
