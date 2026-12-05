# Word Search

Static web app (no build step, no dependencies). Progress, settings, stats and
any word lists you load are kept in `localStorage`.

## Run locally

```bash
npm run serve   # http://localhost:8000  (needs a web server; file:// won't work)
npm test        # generator tests
```

## Adding a theme

Drop a JSON file in `puzzles/`. The deploy workflow (and `npm run index`)
rebuilds `puzzles/index.json` automatically.

```json
{
  "version": 1,
  "theme": "Space",
  "description": "Optional blurb.",
  "wordsPerPuzzle": 15,
  "words": ["MARS", { "word": "Black Hole", "hint": "Nothing escapes" }]
}
```

- `words` entries are strings or objects (`hint` shows as a tooltip). Spaces/accents are fine; only A-Z go in the grid.
- `wordsPerPuzzle` is optional: picks a random subset each puzzle.
- Unknown fields are ignored, so the format can grow.
- Players can also load a file from their device with **Load JSON**.

**Potpourri:** the first entry in the theme picker pools every word from every theme (built-in and loaded), removes duplicates, and draws 15 random words for a themeless grid. New theme files feed it automatically.

## Difficulty

| | Grid | Directions | Word overlap | Decoys |
|---|---|---|---|---|
| Easy | smallest | forward-ish only | none: words never share a cell | few chunks |
| Medium | middle | all 8 | only at a word's first/last letter | chunks, one-letter-off, stitched |
| Hard | largest (max 20x20) | all 8, favors backward | anything goes, incl. hiding a short word inside a longer one (ERA in DESPERATION) | the most |
| Hard (Compact) | very small (about 13x13 for 25 words) | all 8, favors backward | anything goes, chases crossings and nesting | some (less room) |

Hard (Compact) places the longest words first on a deliberately tight grid, tries hundreds of layouts, keeps the one that fits the most words, and drops a word or two if they won't fit (it takes about a second).

## Layout

- **Phone / small screen:** the word list is a compact box above the grid showing only the words still to find (a "+N more" chip when they don't all fit). Tap it to open the full list over the grid; found words are struck through. The grid is sized so list + grid fit with no scrolling.
- **PC (wide + tall screen):** the grid is on the left and the full word list sits beside it.
- The largest grid is 20x20 (`MAX_SIZE` in `js/generator.js`). Bigger word lists get a random subset that fits.

**Random theme:** the second entry picks one whole theme at random each time you start a puzzle (never the one you just played).

## Generator (`js/generator.js`)

Every legal position/direction is scored (crossings, direction balance, even
coverage, edge/crowding penalties, random noise) and each attempt rolls its own
random "style", so puzzles don't settle into one pattern. Filler letters come from the words
themselves (no stray Zs), plus decoys: word chunks, words with one letter changed,
and two words stitched together. Hard mode favors backward/diagonal words and
adds the most decoys. Every word is guaranteed to
appear at least once; any occurrence counts when found (e.g. ICE hidden inside ICE CREAM).

## Deploy

`.github/workflows/pages.yml` tests, builds and deploys to GitHub Pages on push to `main`.
