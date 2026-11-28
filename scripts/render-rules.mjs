// Shared rendering rules. The tokenizer (one-off) and the generator use the same functions,
// so a value that was matched to the reference page is rendered back the same way.

export const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Headings on the page put their last word in <em>. Two headings break after the first sentence.
export function headingHtml(key, text) {
  if (key === 'about') {
    const [a, b, c] = text.split(/(?<=\.) /);
    return `${esc(a)}<br><em>${esc(b)}</em><br>${esc(c)}`;
  }
  if (key === 'contact') {
    const w = text.trim().split(/\s+/);
    return `${esc(w.slice(0, 3).join(' '))}<br>${esc(w.slice(3, -1).join(' '))} <em>${esc(w[w.length - 1])}</em>`;
  }
  if (key === 'closing') {
    const [a, b] = text.split(/(?<=\.) /);
    return `${esc(a)}<br>\n        <em>${esc(b)}</em>`;
  }
  const words = String(text).trim().split(/\s+/);
  if (words.length === 1) return esc(words[0]);
  return `${esc(words.slice(0, -1).join(' '))} <em>${esc(words[words.length - 1])}</em>`;
}

// Which leaf paths are rendered through headingHtml instead of escaping.
export function isHeadingPath(p) {
  return p === 'heading' || p === 'headline';
}

// Value to put in place of a leaf token.
export function renderLeaf(key, path, text) {
  return isHeadingPath(path) ? headingHtml(key, text) : esc(text);
}
