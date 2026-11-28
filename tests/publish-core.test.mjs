// Tests for the publishing core. Local only: no network, no database.
// Run: node tests/publish-core.test.mjs <referenceIndexHtml>
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { canonicalJson, buildSnapshot, snapshotFiles, renderExpected, contentHash, changedPaths } from '../supabase/functions/publish/core.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const reference = process.argv[2];
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const readJson = (p) => JSON.parse(read(p));
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const results = [];
const check = (ok, msg) => results.push([ok ? 'PASS' : 'FAIL', msg]);

// The repository snapshot (what the approved page was generated from).
const previous = {
  hero: readJson('content/site-content.json').hero,
  sections: readJson('content/site-sections.json'),
  site: readJson('content/site-settings.json'),
  roles: readJson('content/career-roles.json').roles,
};
const template = read('src/index.template.html');
const waIcon = read('src/partials/whatsapp-icon.svg');

// Rows shaped like the CMS tables (what a read of the approved state returns).
const rows = {
  hero: { ...previous.hero, stats: previous.hero.stats.map(({ label, value, suffix }) => ({ label, value, suffix })) },
  site_settings: previous.site,
  sections: Object.entries(previous.sections).map(([section_key, v], i) => ({ section_key, title: v.title, body: v.body, sort_order: i + 1 })),
  career_roles: previous.roles.map((r, i) => ({ company: r.company, title: r.title, period_label: r.period_label, period_detail: r.period_detail, bullets: r.bullets, sort_order: i + 1 })),
};

const snapshot = buildSnapshot(rows, previous);

// 1. Canonical JSON ignores key order.
check(canonicalJson({ b: 1, a: [2, { d: 1, c: 2 }] }) === canonicalJson({ a: [2, { c: 2, d: 1 }], b: 1 }), 'canonical JSON ignores key order');

// 2. Rows -> snapshot -> page reproduces the approved reference byte-for-byte.
if (reference) {
  const page = renderExpected({ template, snapshot, waIcon });
  check(page === fs.readFileSync(reference, 'utf8'), 'rows -> snapshot -> page is byte-identical to the approved reference');
} else {
  check(false, 'reference file argument missing');
}

// 3. Files written for the repository parse back to the same snapshot.
const files = snapshotFiles(snapshot);
const back = {
  hero: JSON.parse(files['content/site-content.json']).hero,
  sections: JSON.parse(files['content/site-sections.json']),
  site: JSON.parse(files['content/site-settings.json']),
  roles: JSON.parse(files['content/career-roles.json']).roles,
};
check(canonicalJson(back) === canonicalJson(snapshot), 'snapshot files round-trip to the same content');

// 4. Content hash is stable, and changes when a rendered value changes.
const h1 = await contentHash(snapshot, sha);
const h2 = await contentHash(JSON.parse(JSON.stringify(snapshot)), sha);
check(h1 === h2 && /^[a-f0-9]{64}$/.test(h1), 'content hash is stable across copies');
const edited = JSON.parse(JSON.stringify(rows));
edited.sections.find((s) => s.section_key === 'impact').body.heading = 'Selected Impact Review';
const snap2 = buildSnapshot(edited, previous);
check((await contentHash(snap2, sha)) !== h1, 'content hash changes when a section heading changes');
const page2 = renderExpected({ template, snapshot: snap2, waIcon });
check(page2.includes('Selected Impact <em>Review</em>') &&page2 !== renderExpected({ template, snapshot, waIcon }), 'the edited heading is rendered into the page');

// 5. Changed-path summary names exactly the edited field.
check(JSON.stringify(changedPaths(previous.sections, snap2.sections)) === JSON.stringify(['impact.body.heading']), 'changed-path summary names only the edited field');

// 6. Missing required CMS values fail loudly instead of rendering blanks.
let threw = false;
try { buildSnapshot({ ...rows, hero: { ...rows.hero, name: undefined } }, previous); } catch { threw = true; }
check(threw, 'a missing required hero value is refused');

// 7. A role that is not in the repository snapshot cannot be published without a context line.
threw = false;
try {
  buildSnapshot({ ...rows, career_roles: [...rows.career_roles, { company: 'New Co', title: 'X', period_label: 'a', period_detail: 'a', bullets: [], sort_order: 9 }] }, previous);
} catch { threw = true; }
check(threw, 'a new role without a stored context line is refused');

let fails = 0;
for (const [st, m] of results) { if (st === 'FAIL') fails++; console.log(st, m); }
console.log(`\nPublish core tests: ${results.length} run, FAIL=${fails}`);
process.exitCode = fails ? 1 : 0;
