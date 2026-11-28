// One-off helper: turns each CMS text value inside a section into a token in the template.
// A value is tokenised only when its escaped form occurs exactly once inside that section.
// Anything else is reported, so no value is guessed.
// Usage: node tools/tokenize-sections.mjs            (dry run, prints report)
//        node tools/tokenize-sections.mjs --write    (writes src/index.template.html)
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const templateFile = path.join(root, 'src/index.template.html');
const sections = JSON.parse(fs.readFileSync(path.join(root, 'content/site-sections.json'), 'utf8'));
import { renderLeaf } from '../scripts/render-rules.mjs';
const SKIP = new Set(['cls', 'tag']);

// Each entry: key -> region opening string. The region runs to the matching </section> (or </footer>).
const REGION = {
  performance: '<section id="performance"',
  impact: '<section id="impact"',
  decisions: '<section id="decisions"',
  approach: '<section id="approach"',
  capabilities: '<section id="capabilities"',
  projects: '<section id="projects"',
  career: '<section id="career"',
  journey: '<section id="journey"',
  about: '<section id="about"',
  conversion: '<section id="conversion"',
  closing: '<section id="closing"',
  contact: '<section id="contact"',
};

function leaves(value, prefix = '') {
  const out = [];
  if (typeof value === 'string') return [[prefix, value]];
  if (Array.isArray(value)) value.forEach((v, i) => out.push(...leaves(v, prefix ? `${prefix}.${i}` : `${i}`)));
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (SKIP.has(k)) continue;
      out.push(...leaves(v, prefix ? `${prefix}.${k}` : k));
    }
  }
  return out;
}

function regionBounds(html, opening) {
  const start = html.indexOf(opening);
  if (start < 0) throw new Error(`region not found: ${opening}`);
  const end = html.indexOf('</section>', start) + '</section>'.length;
  return [start, end];
}

let html = fs.readFileSync(templateFile, 'utf8');
const report = { tokenised: 0, missing: [], ambiguous: [] };
for (const [key, opening] of Object.entries(REGION)) {
  const data = sections[key];
  if (!data) throw new Error(`no snapshot for ${key}`);
  for (const [p, text] of leaves(data.body)) {
    if (!text.trim()) continue;
    const token = `{{sec.${key}.${p}}}`;
    if (html.includes(token)) continue;
    const [s, e] = regionBounds(html, opening);
    const region = html.slice(s, e);
    const rendered = renderLeaf(key, p.split('.').pop(), text);
    // Element-text matches are bounded by > and <, so a value is never found inside a longer value.
    const bounded = `>${rendered}<`;
    const needle = region.includes(bounded) ? bounded : rendered;
    const count = region.split(needle).length - 1;
    if (count === 0) { report.missing.push(`${key}.${p}`); continue; }
    if (count > 1) { report.ambiguous.push(`${key}.${p} (x${count})`); continue; }
    const updated = region.replace(needle, () => needle.startsWith('>') ? `>${token}<` : token);
    html = html.slice(0, s) + updated + html.slice(e);
    report.tokenised++;
  }
}
console.log(`tokenised: ${report.tokenised}`);
console.log(`not found in template (${report.missing.length}):`, report.missing.join('\n  '));
console.log(`ambiguous (${report.ambiguous.length}):`, report.ambiguous.join('\n  '));
if (process.argv.includes('--write')) {
  fs.writeFileSync(templateFile, html);
  console.log('template written');
}
