// Converts between the stored bullet format and the editor's **bold** markers.
// Stored form per point: { text, segments: [{ text, strong }] }. The stored text is authoritative: segments can
// omit the spaces between pieces, so segments are mapped back onto the text rather than joined.
// An unchanged point is always written back exactly as it was stored.

// Stable comparison, independent of object key order (Postgres jsonb reorders keys).
export function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}

// Markup for one stored point. Bold pieces are wrapped in ** **. Text is never added or removed.
export function pointToMarkup(point) {
  const text = point.text ?? '';
  const segs = Array.isArray(point.segments) ? point.segments : [];
  if (!segs.some((s) => s.strong)) return text;
  const ranges = [];
  let cursor = 0;
  for (const s of segs) {
    const core = (s.text ?? '').trim();
    if (!core) continue;
    const idx = text.indexOf(core, cursor);
    if (idx < 0) throw new Error('Formatting could not be mapped onto the text. The point is kept read-only.');
    ranges.push({ start: idx, end: idx + core.length, strong: s.strong === true });
    cursor = idx + core.length;
  }
  let out = '';
  let pos = 0;
  for (const r of ranges) {
    if (!r.strong) continue;
    out += `${text.slice(pos, r.start)}**${text.slice(r.start, r.end)}**`;
    pos = r.end;
  }
  return out + text.slice(pos);
}

// Parses editor markup into a stored point. Throws a readable message for unpaired markers or empty text.
export function markupToPoint(markup) {
  const parts = markup.split('**');
  if (parts.length % 2 === 0) throw new Error('Bold markers must come in pairs: **like this**.');
  const text = parts.join('');
  if (!text.trim()) throw new Error('Each bullet point needs text.');
  const segments = [];
  parts.forEach((part, i) => { if (part) segments.push({ text: part, strong: i % 2 === 1 }); });
  if (segments.length === 0) segments.push({ text, strong: false });
  return { text, segments };
}

// Editor state for a role's bullets: group titles and point markup, in stored order.
export function bulletsToForm(bullets) {
  return bullets.map((g) => ({ title: g.title ?? '', points: g.points.map(pointToMarkup) }));
}

// Rebuilds bullets from the editor state, keeping stored order, group structure and unchanged points exactly.
export function formToBullets(original, form) {
  if (form.length !== original.length) throw new Error('The number of groups changed. This editor only edits existing text.');
  return original.map((g, gi) => {
    const f = form[gi];
    if (f.points.length !== g.points.length) throw new Error('The number of points changed. This editor only edits existing text.');
    if (!f.title.trim()) throw new Error('Each group needs a title.');
    const points = g.points.map((p, pi) => (pointToMarkup(p) === f.points[pi] ? p : markupToPoint(f.points[pi])));
    return { ...g, title: f.title, points };
  });
}
