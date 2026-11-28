// Copies the shared render modules into the publish function folder, so the function uses exactly
// the code the local build uses. Run after any change to scripts/render-*.mjs or scripts/site-rules.mjs.
// Usage: node tools/sync-publish-render.mjs [--check]   (--check fails if the copies are out of date)
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dest = path.join(root, 'supabase/functions/publish/_shared');
const files = ['render-rules.mjs', 'site-rules.mjs', 'render-career.mjs', 'render-page.mjs'];
const check = process.argv.includes('--check');

let stale = 0;
for (const f of files) {
  const src = fs.readFileSync(path.join(root, 'scripts', f), 'utf8');
  const target = path.join(dest, f);
  const current = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null;
  if (current === src) continue;
  stale++;
  if (!check) {
    fs.mkdirSync(dest, { recursive: true });
    fs.writeFileSync(target, src);
    console.log('copied', f);
  } else {
    console.log('out of date:', f);
  }
}
if (check && stale) process.exitCode = 1;
if (!check) console.log(stale ? `${stale} file(s) updated` : 'already up to date');
if (check && !stale) console.log('shared render copies are up to date');
