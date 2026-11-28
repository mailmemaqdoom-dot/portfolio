// Compares each achievement row with the approved public page (git HEAD blob). Read-only.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { esc } from '../scripts/render-rules.mjs';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ref = fs.readFileSync(process.argv[2], 'utf8');
const rows = JSON.parse(fs.readFileSync(path.join(root, 'content/achievements.json'), 'utf8')).rows;
const plain = (segs) => segs.map((s) => s.text).join(' ').replace(/\s+/g, ' ');
const has = (t) => ref.includes(esc(t));
for (const r of rows) {
  const h = has(r.headline);
  const d = has(r.detail);
  const dSeg = has(plain(r.detail_segments));
  const m = r.metric_value ? has(r.metric_value) : null;
  const l = r.metric_label ? has(r.metric_label) : null;
  console.log(`${r.category.padEnd(12)} #${String(r.sort_order).padEnd(2)} headline:${h ? 'MATCH' : 'DIFF '} detail:${d ? 'MATCH' : dSeg ? 'SEG~ ' : 'DIFF '} metric:${m === null ? '-' : m ? 'MATCH' : 'DIFF '} label:${l === null ? '-' : l ? 'MATCH' : 'DIFF '} | ${r.headline.slice(0, 60)}`);
}
