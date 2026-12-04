// Builds puzzles/index.json from every theme file in puzzles/.
// Static hosting can't list a folder, so this manifest is how the app finds themes.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { parseTheme } from '../js/theme.js';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'puzzles');
const themes = [];
for (const file of readdirSync(dir).sort()) {
  if (!file.endsWith('.json') || file === 'index.json') continue;
  const t = parseTheme(JSON.parse(readFileSync(join(dir, file), 'utf8')));
  themes.push({ id: file.replace(/\.json$/, ''), file, theme: t.theme, count: t.words.length });
}
themes.sort((a, b) => a.theme.localeCompare(b.theme));
writeFileSync(join(dir, 'index.json'), JSON.stringify({ themes }, null, 2) + '\n');
console.log(`puzzles/index.json: ${themes.length} themes`);
