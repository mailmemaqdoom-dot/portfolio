// Static site generator (local and Cloudflare Pages build step).
// Reads the approved content snapshot and the template, renders index.html, and writes it.
// No runtime dependency: the public page contains no Supabase code and fetches nothing at visit time.
// Usage: node scripts/build-site.mjs [outFile]
//        node scripts/build-site.mjs --check <referenceFile>   (compare only; exit 1 if different)
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { renderPage } from './render-page.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const checkIdx = args.indexOf('--check');
const reference = checkIdx >= 0 ? args[checkIdx + 1] : null;
const outFile = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--check') || path.join(root, 'index.html');

const readJson = (p) => JSON.parse(fs.readFileSync(path.join(root, p), 'utf8'));

export function loadSnapshot() {
  return {
    hero: readJson('content/site-content.json').hero,
    sections: readJson('content/site-sections.json'),
    site: readJson('content/site-settings.json'),
    roles: readJson('content/career-roles.json').roles,
  };
}

export function generate() {
  return renderPage({
    template: fs.readFileSync(path.join(root, 'src/index.template.html'), 'utf8'),
    snapshot: loadSnapshot(),
    waIcon: fs.readFileSync(path.join(root, 'src/partials/whatsapp-icon.svg'), 'utf8'),
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = generate();
  if (reference) {
    const ref = fs.readFileSync(reference, 'utf8');
    if (out === ref) {
      console.log(`IDENTICAL to ${reference} (${Buffer.byteLength(out)} bytes)`);
    } else {
      let i = 0;
      while (i < out.length && out[i] === ref[i]) i++;
      console.log(`DIFFERENT at char ${i}: generated ${JSON.stringify(out.slice(i, i + 160))} | reference ${JSON.stringify(ref.slice(i, i + 160))}`);
      process.exitCode = 1;
    }
  } else {
    fs.writeFileSync(outFile, out);
    console.log(`wrote ${outFile} (${Buffer.byteLength(out)} bytes)`);
  }
}
