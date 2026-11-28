// Renders one experience card (the "cc" block) from a career role snapshot entry.
// Points carry segments with a strong flag. Strong segments are mapped onto the stored text, so
// spacing comes from the text itself and is never rebuilt from the segments.
import { esc } from './render-rules.mjs';

// Point markup: strong segments wrapped in <strong>. Text is never added or removed.
export function renderPoint(p) {
  const text = p.text;
  const strong = (p.segments || []).filter((s) => s.strong && s.text.trim());
  if (!strong.length) return esc(text);
  const ranges = [];
  let cursor = 0;
  for (const s of p.segments || []) {
    const core = s.text.trim();
    if (!core) continue;
    const idx = text.indexOf(core, cursor);
    if (idx < 0) throw new Error(`segment not found in point text: ${core.slice(0, 40)}`);
    if (s.strong) ranges.push([idx, idx + core.length]);
    cursor = idx + core.length;
  }
  let out = '';
  let pos = 0;
  for (const [a, b] of ranges) {
    out += `${esc(text.slice(pos, a))}<strong>${esc(text.slice(a, b))}</strong>`;
    pos = b;
  }
  return out + esc(text.slice(pos));
}

// The period line: bold label, then the rest of the period detail with the page's separators.
function periodHtml(role) {
  const rest = role.period_detail.slice(role.period_label.length);
  return `<strong>${esc(role.period_label)}</strong>${esc(rest).replace(/ · /g, ' &nbsp;·&nbsp; ')}`;
}

export function renderCc(role) {
  const groups = role.bullets.map((g) => [
    '        <div class="cc-sec">',
    `          <div class="cc-sec-lbl">${esc(g.title)}</div>`,
    '          <div class="pts">',
    ...g.points.map((p) => `            <div class="pt">${renderPoint(p)}</div>`),
    '          </div>',
    '        </div>',
  ].join('\n'));
  return [
    '      <div class="cc">',
    '        <div class="cc-head">',
    '          <div>',
    `            <div class="cc-role">${esc(role.title)}</div>`,
    `            <div class="cc-co">${esc(role.company)}</div>`,
    '          </div>',
    `          <div class="cc-per">${periodHtml(role)}</div>`,
    '        </div>',
    `        <div class="cc-ctx">${esc(role.context_line)}</div>`,
    ...groups,
    '      </div>',
  ].join('\n');
}
