// Display rules for site settings. Each token maps to one stored value, or to a fixed derivation of one.
// The head tags use raw text (the page has a raw "&" there); body text is HTML-escaped by the shared rules.
import { esc } from './render-rules.mjs';

const digits = (s) => s.replace(/[^\d+]/g, '');
// Escapes what could end an attribute or start a tag. "&" is left alone (see renderSite).
const attr = (s) => String(s).replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export const SITE_TOKENS = {
  seo_title: { raw: true, from: 'seo_title' },
  seo_description: { raw: true, from: 'seo_description' },
  canonical_url: { raw: true, from: 'canonical_url' },
  og_title: { raw: true, from: 'og_title' },
  og_description: { raw: true, from: 'og_description' },
  og_url: { raw: true, from: 'og_url' },
  og_image_url: { raw: true, derive: (s) => `${s.og_url.replace(/\/$/, '')}${s.og_image_path}` },
  og_image_alt: { raw: true, from: 'og_image_alt' },
  twitter_card: { raw: true, from: 'twitter_card' },
  twitter_image_alt: { raw: true, from: 'twitter_image_alt' },
  phone_primary: { from: 'phone_primary' },
  phone_primary_e164: { derive: (s) => digits(s.phone_primary) },
  phone_secondary: { from: 'phone_secondary' },
  phone_secondary_e164: { derive: (s) => digits(s.phone_secondary) },
  email: { from: 'email' },
  linkedin_url: { from: 'linkedin_url' },
  linkedin_display: { derive: (s) => s.linkedin_url.replace(/^https?:\/\//, '') },
  whatsapp_url: { from: 'whatsapp_url' },
  kenya_whatsapp_url: { from: 'kenya_whatsapp_url' },
  location: { from: 'location' },
  footer_position: { derive: (s) => esc(s.footer_position).replace(/ · /g, ' &nbsp;·&nbsp; ') },
  footer_copyright: { derive: (s) => esc(s.footer_copyright).replace('©', '&copy;') },
};

// Returns the text to place in the template for one site token.
export function renderSite(key, site) {
  const rule = SITE_TOKENS[key];
  if (!rule) throw new Error(`unknown site token ${key}`);
  if (rule.derive) return rule.derive(site);
  // Raw values keep "&" as the approved page writes it, but quotes and angle brackets are always escaped,
  // so a stored value cannot close the attribute or add markup. Existing values contain none of these.
  return rule.raw ? attr(site[rule.from]) : esc(site[rule.from]);
}
