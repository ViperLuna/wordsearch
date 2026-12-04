// Theme (word list) file format.
//
// {
//   "version": 1,
//   "theme": "Space",                 // required
//   "description": "Out there.",      // optional
//   "wordsPerPuzzle": 15,             // optional: random subset each puzzle
//   "words": [                        // required
//     "MARS",
//     { "word": "Black Hole", "hint": "Nothing escapes" }
//   ]
// }
//
// Unknown fields are ignored, so the format can grow later.

export function parseTheme(obj) {
  if (!obj || typeof obj !== 'object') throw new Error('Theme file must be a JSON object.');
  const theme = String(obj.theme ?? '').trim();
  if (!theme) throw new Error('Missing "theme" name.');
  if (!Array.isArray(obj.words) || obj.words.length < 3) {
    throw new Error('"words" must be a list with at least 3 entries.');
  }
  const wpp = Number(obj.wordsPerPuzzle);
  return {
    theme,
    description: obj.description ? String(obj.description) : '',
    wordsPerPuzzle: Number.isInteger(wpp) && wpp >= 3 ? wpp : null,
    words: obj.words,
  };
}

export function slugify(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'list';
}
