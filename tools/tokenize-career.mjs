// One-off helper: replaces each experience card body (the "cc" block inside its panel) with {{career.KEY}}.
// The card block is found by its panel id, so the surrounding tabs and panel wrappers stay static.
// Usage: node tools/tokenize-career.mjs [--write]
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const templateFile = path.join(root, 'src/index.template.html');
const roles = JSON.parse(fs.readFileSync(path.join(root, 'content/career-roles.json'), 'utf8')).roles;

let html = fs.readFileSync(templateFile, 'utf8');
const problems = [];
const done = [];
for (const role of roles) {
  const token = `{{career.${role.key}}}`;
  if (html.includes(token)) { done.push(`${role.key} (already)`); continue; }
  const panelStart = html.indexOf(`id="p-${role.key}"`);
  if (panelStart < 0) { problems.push(`panel p-${role.key} not found`); continue; }
  const cardStart = html.indexOf('      <div class="cc">', panelStart);
  const panelEnd = html.indexOf('\n    </div>\n', cardStart);
  if (cardStart < 0 || panelEnd < 0) { problems.push(`card bounds not found for ${role.key}`); continue; }
  const block = html.slice(cardStart, panelEnd);
  if (!block.endsWith('      </div>')) { problems.push(`card for ${role.key} does not end where expected`); continue; }
  html = html.slice(0, cardStart) + token + html.slice(panelEnd);
  done.push(role.key);
}
console.log('tokenised:', done.join(', '));
console.log('problems:', problems.length ? problems.join('; ') : 'none');
if (process.argv.includes('--write') && !problems.length) {
  fs.writeFileSync(templateFile, html);
  console.log('template written');
}
