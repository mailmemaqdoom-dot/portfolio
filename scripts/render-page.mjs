// Pure page renderer: template + approved content snapshot -> public index.html text.
// No file or network access, so the same code runs in Node (local build and checks) and in the
// publish function. It must stay free of Node-only imports.
import { esc, renderLeaf } from './render-rules.mjs';
import { renderSite } from './site-rules.mjs';
import { renderCc } from './render-career.mjs';

// Resolves a dotted path such as "items.0.title" inside a section body.
function getPath(obj, dotted) {
  return dotted.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

export function renderHero(h, waIcon) {
  const words = h.name.trim().split(/\s+/);
  const last = words.pop();
  const nameHtml = `${words.join(' ')}<br><span>${esc(last)}</span>`;

  const metrics = '\n        ' + h.metrics_strip
    .map((m) => `<span class="hms-item"><span class="hms-val">${esc(m.value)}</span> ${esc(m.label)}</span>`)
    .join('\n        <span class="hms-dot">·</span>\n        ');

  const stats = '\n' + h.stats.map((s, i) => {
    const pre = s.prefix ? ` data-pre="${esc(s.prefix)}"` : '';
    // Fallback text shown before the counter script runs. Approved page: "$0M", "0+", "0+", "14+ Yrs".
    const fallback = `${s.prefix ?? ''}${/Yrs/.test(s.suffix) ? s.value : '0'}${s.suffix}`;
    return [
      '    <div class="hk">',
      `      <div class="hk-val${i === 0 ? ' gold' : ''}"><span class="cnt" data-t="${esc(s.value)}"${pre} data-suf="${esc(s.suffix)}">${esc(fallback)}</span></div>`,
      `      <div class="hk-lbl">${esc(s.label)}</div>`,
      '    </div>',
    ].join('\n');
  }).join('\n');

  const cta = '\n        ' + h.cta_buttons.map((b, i) => {
    if (i === 0) return `<a href="${esc(b.href)}" class="btn-g" data-track="cta">${esc(b.label)}</a>`;
    if (b.kind === 'resume') return `<a href="#" data-resume-modal="true" class="btn-o" aria-haspopup="dialog" data-track="resume_view">${esc(b.label)}</a>`;
    return `<a href="${esc(b.href)}" class="btn-o" target="_blank" rel="noopener" data-track="whatsapp">${waIcon} ${esc(b.label)}</a>`;
  }).join('\n        ');

  return {
    'hero.role_line': esc(h.role_line),
    'hero.eyebrow': esc(h.eyebrow),
    'hero.name': nameHtml,
    'hero.metrics': metrics,
    'hero.positioning': esc(h.positioning),
    'hero.proof_line': esc(h.proof_line),
    'hero.credibility_line': esc(h.credibility_line),
    'hero.quote': esc(h.quote),
    'hero.cta': cta,
    'hero.stats': stats,
  };
}

// Renders the page. `snapshot` = { hero, sections, site, roles }. `waIcon` is the WhatsApp icon markup.
export function renderPage({ template, snapshot, waIcon }) {
  const { hero, sections, site, roles } = snapshot;
  let html = template;
  // Experience cards: {{career.KEY}} is replaced by the role card for that panel.
  html = html.replace(/\{\{career\.([a-z]+)\}\}/g, (_, key) => {
    const role = roles.find((r) => r.key === key);
    if (!role) throw new Error(`no role ${key}`);
    return renderCc(role);
  });
  // Site settings: {{site.KEY}} (head tags, contact details, footer).
  html = html.replace(/\{\{site\.([a-z0-9_]+)\}\}/g, (_, key) => renderSite(key, site));
  for (const [key, val] of Object.entries(renderHero(hero, waIcon))) {
    const token = `{{${key}}}`;
    if (html.split(token).length !== 2) throw new Error(`token ${token} must appear exactly once`);
    html = html.replace(token, () => val);
  }
  // Section text: {{sec.<key>.<path>}} is replaced by the snapshot value at <path> inside that section's body.
  html = html.replace(/\{\{sec\.([a-z]+)\.([a-z0-9_.]+)\}\}/g, (_, key, p) => {
    if (!sections[key]) throw new Error(`no section ${key}`);
    const v = getPath(sections[key].body, p);
    if (typeof v !== 'string') throw new Error(`no text at ${key}.${p}`);
    return renderLeaf(key, p.split('.').pop(), v);
  });
  const left = html.match(/\{\{[^}]*\}\}/);
  if (left) throw new Error(`unfilled token left in output: ${left[0]}`);
  return html.replace(/<!--cms:[a-z]+:(start|end)-->/g, '');
}
