// Plain-text comparison of achievement details against the approved page sections (tags removed). Read-only.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ref = fs.readFileSync(process.argv[2], 'utf8');
const rows = JSON.parse(fs.readFileSync(path.join(root, 'content/achievements.json'), 'utf8')).rows;
const sect = (id) => { const s = ref.indexOf(`<section id="${id}"`); return ref.slice(s, ref.indexOf('</section>', s)); };
const text = (html) => html.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
const perf = text(sect('performance'));
const imp = text(sect('impact'));
const norm = (t) => t.replace(/\s+/g, ' ').trim();
for (const r of rows) {
  const scope = r.category === 'impact' ? imp : perf;
  const detail = norm(r.detail);
  const exact = scope.includes(detail);
  const head = scope.includes(norm(r.headline));
  console.log(`${r.category.padEnd(12)} #${String(r.sort_order).padEnd(2)} headline:${head ? 'MATCH' : 'DIFF'} detail:${exact ? 'MATCH' : 'DIFF'} | ${r.headline.slice(0, 55)}`);
}

// Metrics: impact rows carry a badge (metric_label); performance rows carry a KPI figure (metric_value).
const kpis = [...sect('performance').matchAll(/<div class="kpi-m">([\s\S]*?)<\/div>\s*<div class="kpi-n">([\s\S]*?)<\/div>/g)]
  .map((m) => [text(m[1]), text(m[2])]);
const badges = [...sect('impact').matchAll(/<div class="badge">([\s\S]*?)<\/div>/g)].map((m) => text(m[1]));
for (const r of rows) {
  if (r.category === 'impact') {
    const ok = badges.includes(r.metric_label);
    console.log(`badge      #${r.sort_order}: ${ok ? 'MATCH' : 'DIFF'} ${r.metric_label}`);
  } else {
    const k = kpis.find(([label]) => label === norm(r.headline));
    const ok = k && k[1] === norm(r.metric_value ?? '');
    console.log(`kpi        #${r.sort_order}: ${ok ? 'MATCH' : 'DIFF'} page="${k ? k[1] : '(no card)'}" db="${r.metric_value}"`);
  }
}
