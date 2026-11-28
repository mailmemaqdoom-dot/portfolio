// One-off helper: replaces site-setting values in the template with {{site.KEY}} tokens.
// Head tags are matched with their surrounding markup, so each value lands in its own tag.
// Body values are matched everywhere they occur (a site setting has one value on every page).
// Usage: node tools/tokenize-site.mjs [--write]
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { renderSite } from '../scripts/site-rules.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const templateFile = path.join(root, 'src/index.template.html');
const site = JSON.parse(fs.readFileSync(path.join(root, 'content/site-settings.json'), 'utf8'));

// [token, before, after, mode]  mode: 'one' = exactly once in context, 'all' = every occurrence.
const ENTRIES = [
  ['seo_title', '<title>', '</title>', 'one'],
  ['seo_description', '<meta name="description" content="', '">', 'one'],
  ['canonical_url', '<link rel="canonical" href="', '">', 'one'],
  ['og_title', '<meta property="og:title" content="', '">', 'one'],
  ['og_description', '<meta property="og:description" content="', '">', 'one'],
  ['og_url', '<meta property="og:url" content="', '">', 'one'],
  ['og_image_url', '<meta property="og:image" content="', '">', 'one'],
  ['og_image_url', '<meta name="twitter:image" content="', '">', 'one'],
  ['og_image_alt', '<meta property="og:image:alt" content="', '">', 'one'],
  ['twitter_card', '<meta name="twitter:card" content="', '">', 'one'],
  ['twitter_image_alt', '<meta name="twitter:image:alt" content="', '">', 'one'],
  // Body values. Order matters: full URLs are replaced before the shorter LinkedIn display form.
  ['linkedin_url', '', '', 'all'],
  ['linkedin_display', '', '', 'all'],
  ['whatsapp_url', '', '', 'all'],
  ['kenya_whatsapp_url', '', '', 'all'],
  ['email', '', '', 'all'],
  ['phone_primary_e164', 'tel:', '"', 'all'],
  ['phone_secondary_e164', 'tel:', '"', 'all'],
  ['phone_primary', '', '', 'all'],
  ['phone_secondary', '', '', 'all'],
  ['location', '', '', 'all'],
  ['footer_position', '', '', 'all'],
  ['footer_copyright', '', '', 'all'],
];

let html = fs.readFileSync(templateFile, 'utf8');
const report = { done: [], problems: [] };
for (const [token, before, after, mode] of ENTRIES) {
  const value = renderSite(token, site);
  const needle = before + value + after;
  const replacement = before + `{{site.${token}}}` + after;
  const count = html.split(needle).length - 1;
  if (count === 0) { report.problems.push(`${token}: not found (${before.slice(0, 30)})`); continue; }
  if (mode === 'one' && count !== 1) { report.problems.push(`${token}: expected 1, found ${count}`); continue; }
  html = html.split(needle).join(replacement);
  report.done.push(`${token} x${count}`);
}
console.log('replaced:', report.done.join(', '));
console.log('problems:', report.problems.length ? report.problems.join('\n  ') : 'none');
if (process.argv.includes('--write')) {
  fs.writeFileSync(templateFile, html);
  console.log('template written');
}
