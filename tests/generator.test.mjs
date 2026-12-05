import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { generatePuzzle, prepareWords, DIFFICULTIES, DIRECTIONS, MAX_SIZE } from '../js/generator.js';
import { parseTheme } from '../js/theme.js';

const themes = readdirSync(new URL('../puzzles/', import.meta.url))
  .filter((f) => f.endsWith('.json') && f !== 'index.json')
  .map((f) => parseTheme(JSON.parse(readFileSync(new URL(`../puzzles/${f}`, import.meta.url), 'utf8'))));

function wordAt(p, w) {
  let s = '';
  for (let i = 0; i < w.letters.length; i++) s += p.grid[w.y + w.dy * i][w.x + w.dx * i];
  return s;
}

function countOccurrences(p, letters) {
  const keys = new Set();
  const n = p.size;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) for (const d of DIRECTIONS) {
    const ex = x + d.dx * (letters.length - 1), ey = y + d.dy * (letters.length - 1);
    if (ex < 0 || ey < 0 || ex >= n || ey >= n) continue;
    let s = '';
    for (let i = 0; i < letters.length; i++) s += p.grid[y + d.dy * i][x + d.dx * i];
    if (s === letters) {
      const a = y * n + x, b = ey * n + ex;
      keys.add(a < b ? `${a}-${b}` : `${b}-${a}`);
    }
  }
  return keys.size;
}

const SPACE = themes.find((t) => t.theme === 'Space');

test('shipped themes have no word warnings', () => {
  for (const t of themes) assert.deepEqual(prepareWords(t.words).warnings, [], t.theme);
});

test('every word is placed where claimed, in all themes/difficulties', () => {
  for (const t of themes) for (const diff of Object.keys(DIFFICULTIES)) for (let seed = 1; seed <= (diff === 'compact' ? 2 : 12); seed++) {
    const p = generatePuzzle(t.words, { seed, difficulty: diff });
    for (const w of p.words) {
      assert.equal(wordAt(p, w), w.letters, `${t.theme}/${diff}/${seed} ${w.letters} placement`);
      assert.ok(countOccurrences(p, w.letters) >= 1, `${t.theme}/${diff}/${seed} ${w.letters} present`);
    }
    assert.ok(p.grid.every((r) => r.length === p.size) && p.grid.length === p.size);
  }
});

test('same seed is deterministic, different seeds differ', () => {
  const t = SPACE;
  const a = generatePuzzle(t.words, { seed: 42 });
  const b = generatePuzzle(t.words, { seed: 42 });
  assert.deepEqual(a, b);
  const grids = new Set();
  for (let s = 0; s < 20; s++) grids.add(generatePuzzle(t.words, { seed: 100 + s }).grid.join('/'));
  assert.equal(grids.size, 20);
});

test('medium/hard use lots of directions, not just forward ones', () => {
  for (const diff of ['medium', 'hard']) {
    let minDirs = 99, backward = 0, total = 0;
    for (let seed = 1; seed <= 30; seed++) {
      const p = generatePuzzle(SPACE.words, { seed, difficulty: diff });
      const used = new Set(p.words.map((w) => w.dir));
      minDirs = Math.min(minDirs, used.size);
      for (const w of p.words) { total++; if (w.dx < 0 || w.dy < 0) backward++; }
    }
    assert.ok(minDirs >= 5, `${diff}: min distinct directions ${minDirs}`);
    assert.ok(backward / total > 0.4, `${diff}: backward ratio ${backward / total}`);
  }
});

test('minimum 8x8, grows with word count, never smaller than needed', () => {
  assert.equal(generatePuzzle(['CAT', 'DOG', 'BIRD'], { seed: 2 }).size, 8);
  let last = 0;
  for (const count of [5, 10, 20, 40, 70]) {
    const words = themes.flatMap((t) => t.words).slice(0, count);
    const p = generatePuzzle(words, { seed: 9, difficulty: 'medium' });
    assert.ok(p.size >= 8 && p.size >= last, `count ${count} -> ${p.size}`);
    last = p.size;
  }
  assert.ok(generatePuzzle(['EXTRAORDINARY', 'CAT', 'DOG'], { seed: 1 }).size >= 13);
});

test('grid stays compact', () => {
  const p = generatePuzzle(SPACE.words, { seed: 7, difficulty: 'medium' });
  assert.ok(p.size <= 16, `size ${p.size}`);
});

test('edge cases: palindromes, spaces, substrings, duplicates, tiny lists', () => {
  const p = generatePuzzle(['Level', 'ICE CREAM', 'ICE', 'cream', 'cream', 'RADAR', 'Café', 'noon'], { seed: 3, difficulty: 'hard' });
  const letters = p.words.map((w) => w.letters);
  // ICE hides inside ICECREAM: both are kept, and ICE is findable (at least) inside ICECREAM
  assert.ok(letters.includes('ICE') && letters.includes('ICECREAM') && letters.includes('CAFE'));
  assert.equal(letters.filter((l) => l === 'CREAM').length, 1);
  assert.equal(p.warnings.length, 1); // the duplicate 'cream'
  for (const w of p.words) assert.ok(countOccurrences(p, w.letters) >= 1, w.letters);
  assert.ok(countOccurrences(p, 'ICE') >= 1);
  assert.ok(generatePuzzle(['CAT', 'DOG', 'BIRD'], { seed: 1 }).size === 8);
});

test('big lists are trimmed to fit the largest grid, with a different random pick each time', () => {
  const words = themes.flatMap((t) => t.words).filter((w) => typeof w === 'string');
  assert.ok(words.length > 60);
  const picks = new Set();
  for (let seed = 1; seed <= 8; seed++) {
    const p = generatePuzzle(words, { seed, difficulty: 'medium' });
    assert.ok(p.size <= MAX_SIZE, `size ${p.size}`);
    assert.ok(p.words.length >= 20 && p.words.length < words.length, `used ${p.words.length}`);
    assert.equal(p.available, prepareWords(words).words.length); // duplicates counted once
    for (const w of p.words) assert.equal(wordAt(p, w), w.letters);
    picks.add(p.words.map((w) => w.letters).sort().join());
  }
  assert.equal(picks.size, 8);
  // a list that fits is used whole
  const small = SPACE.words;
  assert.equal(generatePuzzle(small, { seed: 1 }).words.length, small.length);
});


test('filler letters are logical: no rare letters unless a word uses them', () => {
  const common = new Set('EATOINSR');
  for (const t of themes) for (const diff of Object.keys(DIFFICULTIES)) for (let seed = 1; seed <= (diff === 'compact' ? 2 : 6); seed++) {
    const p = generatePuzzle(t.words, { seed, difficulty: diff });
    const allowed = new Set(p.words.flatMap((w) => [...w.letters]));
    for (const c of p.grid.join('')) assert.ok(allowed.has(c) || common.has(c), `${t.theme}/${diff}/${seed}: stray ${c}`);
  }
  // Ocean has no Z/J/X and so never gets one
  const p = generatePuzzle(themes.find((t) => t.theme === 'Ocean').words, { seed: 4, difficulty: 'hard' });
  assert.ok(!/[ZJX]/.test(p.grid.join('')));
});

test('hard puzzles contain decoys (words missing/changed letters), easy mostly none', () => {
  const near = (p, w) => {
    // count grid spots that match the word with exactly one letter off (not the word itself)
    const L = w.letters; let c = 0;
    for (let y = 0; y < p.size; y++) for (let x = 0; x < p.size; x++) for (const d of DIRECTIONS) {
      const ex = x + d.dx * (L.length - 1), ey = y + d.dy * (L.length - 1);
      if (ex < 0 || ey < 0 || ex >= p.size || ey >= p.size) continue;
      let diff = 0;
      for (let i = 0; i < L.length && diff < 2; i++) if (p.grid[y + d.dy * i][x + d.dx * i] !== L[i]) diff++;
      if (diff === 1) c++;
    }
    return c;
  };
  let hard = 0, easy = 0;
  for (let seed = 1; seed <= 10; seed++) {
    const ph = generatePuzzle(SPACE.words, { seed, difficulty: 'hard' });
    const pe = generatePuzzle(SPACE.words, { seed, difficulty: 'easy' });
    hard += ph.words.filter((w) => w.letters.length >= 6).reduce((a, w) => a + near(ph, w), 0);
    easy += pe.words.filter((w) => w.letters.length >= 6).reduce((a, w) => a + near(pe, w), 0);
  }
  assert.ok(hard > easy, `hard ${hard} vs easy ${easy}`);
});

test('words under 3 letters are silently ignored', () => {
  const p = generatePuzzle(['A', 'to', 'I-', '', 'CAT', 'DOG', 'BIRD'], { seed: 1 });
  assert.deepEqual(p.words.map((w) => w.letters).sort(), ['BIRD', 'CAT', 'DOG']);
  assert.deepEqual(p.warnings, []);
});

test('a long list is kept whole on every difficulty if it can fit at the size cap', () => {
  const ball = themes.find((t) => t.theme === 'Things With a Ball');
  for (const diff of ['easy', 'medium', 'hard']) for (let seed = 1; seed <= 5; seed++) {
    const p = generatePuzzle(ball.words, { seed, difficulty: diff });
    assert.equal(p.words.length, p.available, `${diff}/${seed}: ${p.words.length}/${p.available}`);
    assert.ok(p.size <= MAX_SIZE);
  }
});

test('easy is the smallest grid, hard the largest', () => {
  for (const theme of ['Space', 'Music', 'Ocean', 'Winter']) {
    const t = themes.find((x) => x.theme === theme);
    const avg = (diff) => {
      let sum = 0;
      for (let seed = 1; seed <= 8; seed++) sum += generatePuzzle(t.words, { seed, difficulty: diff }).size;
      return sum / 8;
    };
    const [e, m, h] = [avg('easy'), avg('medium'), avg('hard')];
    assert.ok(e < m && m < h, `${theme}: easy ${e} medium ${m} hard ${h}`);
  }
});

test('hard sometimes nests short words inside longer ones on purpose (ERA in DESPERATION); easy/medium never do', () => {
  const list = ['DESPERATION', 'ERA', 'TIO', 'SPE', 'CAT', 'DOG', 'BIRD', 'FISH', 'LAMP', 'ROCKET'];
  const run = (difficulty) => {
    let nested = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const p = generatePuzzle(list, { seed, difficulty });
      const cells = (w) => Array.from({ length: w.letters.length }, (_, i) => (w.y + w.dy * i) * p.size + w.x + w.dx * i);
      const host = new Set(cells(p.words.find((w) => w.letters === 'DESPERATION')));
      for (const w of p.words) assert.equal(wordAt(p, w), w.letters);
      if (['ERA', 'TIO', 'SPE'].some((l) => cells(p.words.find((w) => w.letters === l)).every((c) => host.has(c)))) nested++;
    }
    return nested;
  };
  const hard = run('hard');
  assert.ok(hard >= 8 && hard <= 36, `hard nested in ${hard}/40`);
  assert.equal(run('medium'), 0);
  assert.equal(run('easy'), 0);
});

test('overlap rules: easy never shares cells, medium only at end letters, hard shares freely', () => {
  const stats = { easy: 0, medium: 0, hard: 0 };
  for (const t of themes) for (const diff of ['easy', 'medium', 'hard']) for (let seed = 1; seed <= 6; seed++) {
    const words = t.wordsPerPuzzle ? t.words.slice(0, t.wordsPerPuzzle) : t.words;
    const p = generatePuzzle(words, { seed, difficulty: diff });
    const owners = new Map(); // cell -> [{word, index}]
    p.words.forEach((w) => {
      for (let i = 0; i < w.letters.length; i++) {
        const c = (w.y + w.dy * i) * p.size + w.x + w.dx * i;
        if (!owners.has(c)) owners.set(c, []);
        owners.get(c).push({ w, i });
      }
    });
    for (const [, list] of owners) {
      if (list.length < 2) continue;
      stats[diff]++;
      if (diff === 'easy') assert.fail(`${t.theme}/${seed}: easy words share a cell`);
      if (diff === 'medium') {
        // the word placed later had the shared cell as its first or last letter,
        // so at least one of the words must have it at an end
        const atEnd = list.some(({ w, i }) => i === 0 || i === w.letters.length - 1);
        assert.ok(atEnd, `${t.theme}/${seed}: medium words share an interior cell`);
      }
    }
  }
  assert.equal(stats.easy, 0);
  assert.ok(stats.medium > 0 && stats.hard > stats.medium, JSON.stringify(stats));
});

test('Hard (Compact) uses a clearly smaller grid than Hard, drops only what will not fit, and every kept word is placed', () => {
  let smaller = 0, checked = 0;
  for (const theme of ['Ocean', 'Music', 'Winter', 'Space', 'Calendar', 'Things With a Ball']) {
    const t = themes.find((x) => x.theme === theme);
    const words = t.wordsPerPuzzle ? t.words.slice(0, t.wordsPerPuzzle) : t.words;
    for (let seed = 1; seed <= 4; seed++) {
      const h = generatePuzzle(words, { seed, difficulty: 'hard' });
      const c = generatePuzzle(words, { seed, difficulty: 'compact' });
      for (const w of c.words) assert.equal(wordAt(c, w), w.letters);
      assert.ok(c.words.length >= Math.ceil(h.words.length * 0.88), `${theme}/${seed}: compact kept ${c.words.length}/${h.words.length}`);
      assert.equal(c.words.length + c.dropped, h.words.length);
      assert.ok(c.size <= h.size, `${theme}/${seed}: compact ${c.size} > hard ${h.size}`);
      checked++;
      if (c.size < h.size) smaller++;
    }
  }
  assert.ok(smaller / checked > 0.8, `compact smaller in only ${smaller}/${checked}`);
});
