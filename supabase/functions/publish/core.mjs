// Publishing core (pure). Used by the publish Edge Function and by local tests.
// - Builds the content snapshot files from CMS rows (approved content only).
// - Hashes the snapshot and renders the expected public page.
// - Summarises what would change. No network, no storage.
// The render modules are copied next to this file by tools/sync-publish-render.mjs.
import { renderPage } from './_shared/render-page.mjs';

// Canonical JSON: sorted keys, so the same content always produces the same hash.
export function canonicalJson(v) {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}

// Keeps values that are not stored in the CMS yet, from the previously committed snapshot.
// Anything missing from both the rows and the previous snapshot is an error, never a silent blank.
function need(value, label) {
  if (value === undefined || value === null) throw new Error(`missing value: ${label}`);
  return value;
}

// rows: { hero, site_settings, sections[], career_roles[] } as read from the CMS (approved state only).
// previous: { hero, sections, site, roles } from the committed snapshot, used only for static fields.
export function buildSnapshot(rows, previous) {
  const h = need(rows.hero, 'hero row');
  const prevHero = previous.hero;
  const hero = {
    name: need(h.name, 'hero.name'),
    role_line: need(h.role_line, 'hero.role_line'),
    eyebrow: need(h.eyebrow, 'hero.eyebrow'),
    positioning: need(h.positioning, 'hero.positioning'),
    proof_line: need(h.proof_line, 'hero.proof_line'),
    credibility_line: need(h.credibility_line, 'hero.credibility_line'),
    quote: need(h.quote, 'hero.quote'),
    metrics_strip: need(h.metrics_strip, 'hero.metrics_strip'),
    // The fallback prefix ("$") is a presentation detail the CMS does not store; it comes from the committed snapshot.
    stats: need(h.stats, 'hero.stats').map((s, i) => {
      const out = { label: s.label, value: s.value, suffix: s.suffix };
      const prefix = prevHero?.stats?.[i]?.prefix;
      if (prefix !== undefined) out.prefix = prefix;
      return out;
    }),
    cta_buttons: need(h.cta_buttons, 'hero.cta_buttons'),
  };

  const sections = {};
  for (const row of rows.sections) {
    sections[row.section_key] = { title: row.title, body: row.body };
  }

  const s = need(rows.site_settings, 'site_settings row');
  const site = {};
  for (const k of [
    'phone_primary', 'phone_secondary', 'email', 'linkedin_url', 'whatsapp_url', 'kenya_whatsapp_url',
    'location', 'copyright_year', 'footer_position', 'footer_location', 'footer_copyright', 'seo_title',
    'seo_description', 'og_title', 'og_description', 'og_url', 'og_image_path', 'og_image_alt',
    'twitter_card', 'twitter_image_alt', 'canonical_url',
  ]) site[k] = need(s[k], `site_settings.${k}`);

  const roles = [...rows.career_roles]
    .sort((a, b) => a.sort_order - b.sort_order)
    .map((r) => {
      const prev = previous.roles.find((p) => p.company === r.company && p.title === r.title) || {};
      // context_line is not in the CMS yet, so it is kept from the committed snapshot.
      return {
        key: need(prev.key, `role key for ${r.company}`),
        company: r.company,
        title: r.title,
        period_label: r.period_label,
        period_detail: r.period_detail,
        context_line: need(prev.context_line, `context_line for ${r.company}`),
        bullets: r.bullets,
      };
    });

  return { hero, sections, site, roles };
}

// The four files committed to the repository. Keys are the repository paths.
export function snapshotFiles(snapshot) {
  return {
    'content/site-content.json': `${JSON.stringify({ hero: snapshot.hero }, null, 2)}\n`,
    'content/site-sections.json': `${JSON.stringify(snapshot.sections, null, 2)}\n`,
    'content/site-settings.json': `${JSON.stringify(snapshot.site, null, 2)}\n`,
    'content/career-roles.json': `${JSON.stringify({ roles: snapshot.roles }, null, 2)}\n`,
  };
}

export async function contentHash(snapshot, sha256Hex) {
  return sha256Hex(canonicalJson(snapshot));
}

export function renderExpected({ template, snapshot, waIcon }) {
  return renderPage({ template, snapshot, waIcon });
}

// Plain list of changed leaf paths between two snapshots, for the admin's pending-changes view.
export function changedPaths(prev, next, base = '') {
  const out = [];
  const keys = new Set([...Object.keys(prev ?? {}), ...Object.keys(next ?? {})]);
  for (const k of keys) {
    const p = base ? `${base}.${k}` : k;
    const a = prev?.[k];
    const b = next?.[k];
    if (a && b && typeof a === 'object' && typeof b === 'object') out.push(...changedPaths(a, b, p));
    else if (canonicalJson(a) !== canonicalJson(b)) out.push(p);
  }
  return out;
}
