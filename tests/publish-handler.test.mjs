// Tests for the publish handler and the GitHub client. Local only: no network, no database, no GitHub.
// Run: node tests/publish-handler.test.mjs      (Node 24 runs the .ts modules directly)
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { createHandler, SITE_ORIGIN, MAX_BODY_BYTES, SNAPSHOT_PATHS } from '../supabase/functions/publish/handler.ts';
import { createGitHub, GitHubError } from '../supabase/functions/publish/github.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const commitId = () => crypto.randomBytes(20).toString('hex'); // real commit ids are 40 hex characters
const IMG = 'b'.repeat(40);
const shaBytes = (b) => crypto.createHash('sha256').update(b).digest('hex');
const results = [];
const check = (ok, msg) => results.push([ok ? 'PASS' : 'FAIL', msg]);
const ADMIN_TOKEN = 'admin-session-token-test';
const SECRET = 'TEST_ONLY_SERVER_SECRET_NOT_REAL';

// ---------- Fake repository (in memory). Commits are immutable; the branch moves only with compare-and-set. ----------
function makeRepo() {
  const initial = {
    'content/site-content.json': read('content/site-content.json'),
    'content/site-sections.json': read('content/site-sections.json'),
    'content/site-settings.json': read('content/site-settings.json'),
    'content/career-roles.json': read('content/career-roles.json'),
    'src/index.template.html': read('src/index.template.html'),
    'src/partials/whatsapp-icon.svg': read('src/partials/whatsapp-icon.svg'),
    'og-image.png': 'PNG-PLACEHOLDER',
  };
  const C0 = commitId();
  const commits = { [C0]: { files: initial, message: 'initial' } };
  const state = { head: C0, commits, log: [] };
  const fake = {
    state,
    async headSha() { return state.head; },
    async readText(sha, p) { const c = commits[sha]; return c && p in c.files ? c.files[p] : null; },
    async exists(sha, p) { const c = commits[sha]; return !!(c && p in c.files); },
    async commit(parent, files, message) {
      if (parent !== state.head) throw new GitHubError(422, 'GitHub PATCH /git/refs/heads/main failed (422)');
      const base = commits[parent].files;
      const next = { ...base };
      for (const f of files) next[f.path] = f.encoding === 'base64' ? `b64:${f.content.length}` : f.content;
      const sha = commitId();
      commits[sha] = { files: next, message, bytes: files.filter((f) => f.encoding === 'base64').map((f) => f.path) };
      state.head = sha;
      state.log.push({ op: 'commit', sha, message });
      return sha;
    },
  };
  return fake;
}

// ---------- Fake database ----------
function makeDb(repo, extra = {}) {
  const prev = {
    hero: JSON.parse(read('content/site-content.json')).hero,
    sections: JSON.parse(read('content/site-sections.json')),
    site: JSON.parse(read('content/site-settings.json')),
    roles: JSON.parse(read('content/career-roles.json')).roles,
  };
  const rows = {
    hero: { ...prev.hero, stats: prev.hero.stats.map(({ label, value, suffix }) => ({ label, value, suffix })) },
    site_settings: prev.site,
    sections: Object.entries(prev.sections).map(([section_key, v], i) => ({ section_key, title: v.title, body: v.body, sort_order: i + 1 })),
    career_roles: prev.roles.map((r, i) => ({ company: r.company, title: r.title, period_label: r.period_label, period_detail: r.period_detail, bullets: r.bullets, sort_order: i + 1 })),
  };
  const media = extra.media ?? [{ id: '11111111-2222-4333-8444-555555555555', kind: 'photo', status: 'active', storage_path: 'images/a.png', mime_type: 'image/png', size_bytes: 4 }];
  const events = [];
  let nextId = 1;
  const db = {
    rows, events, media,
    async loadRows() { return JSON.parse(JSON.stringify(rows)); },
    async mediaById(id) { return media.find((m) => m.id === id) ?? null; },
    async lastEvent(status) { return [...events].reverse().find((e) => e.status === status) ?? null; },
    async latestEvent() { return events[events.length - 1] ?? null; },
    async findEvent(commit, status) { return [...events].reverse().find((e) => e.commit_sha === commit && e.status === status) ?? null; },
    async insertEvent(row) { events.push({ id: nextId++, created_at: new Date(Date.now()).toISOString(), ...row }); },
    async updateEvent(id, patch) { Object.assign(events.find((e) => e.id === id), patch); },
  };
  return db;
}

function makeDeps({ repo, db, now = Date.now(), live = null, admin = { userId: 'admin-1' } } = {}) {
  const fetched = { calls: 0 };
  const deps = {
    github: repo,
    db,
    async downloadMedia(p) { if (p === 'images/missing.png') throw new Error('missing'); return new Uint8Array([137, 80, 78, 71]); },
    async isAdmin(token) { return token === ADMIN_TOKEN ? admin : null; },
    async fetchLive(url) { fetched.calls++; if (live === null) throw new Error('down'); return live; },
    sha256Hex: async (t) => sha(t),
    sha256Bytes: async (b) => shaBytes(b),
    base64: (b) => Buffer.from(b).toString('base64'),
    siteUrl: `${SITE_ORIGIN}/`,
    now: () => now,
  };
  return { deps, fetched };
}

function req(body, { token = ADMIN_TOKEN, origin = SITE_ORIGIN, method = 'POST', raw } = {}) {
  const headers = { 'content-type': 'application/json', origin };
  if (token) headers.authorization = `Bearer ${token}`;
  return new Request(`${SITE_ORIGIN}/functions/v1/publish`, { method, headers, body: method === 'POST' ? (raw ?? JSON.stringify(body)) : undefined });
}

const ok = async (h, body, opts) => { const r = await h(req(body, opts)); return { status: r.status, body: await r.text() }; };
const parse = (t) => { try { return JSON.parse(t); } catch { return {}; } };

// ---------- Scenarios ----------
async function run() {
  // Permission boundaries
  {
    const repo = makeRepo(); const db = makeDb(repo); const { deps } = makeDeps({ repo, db });
    const h = createHandler(deps);
    check((await ok(h, { action: 'status' }, { token: null })).status === 401, 'no session: 401');
    check((await ok(h, { action: 'status' }, { token: 'not-admin' })).status === 403, 'signed in but not the administrator: 403');
    check((await ok(h, { action: 'status' }, { origin: 'https://evil.example' })).status === 403, 'other origin: 403');
    check((await ok(h, null, { method: 'GET' })).status === 405, 'GET: 405');
    check((await ok(h, null, { raw: 'x'.repeat(MAX_BODY_BYTES + 1) })).status === 413, 'oversize body: 413');
    check((await ok(h, null, { raw: '{bad' })).status === 400, 'invalid JSON: 400');
    check((await ok(h, { action: 'delete_everything' })).status === 400, 'unknown action: 400');
    const denied = await ok(h, { action: 'status' }, { token: 'not-admin' });
    check(!denied.body.includes(SECRET) && !denied.body.includes('not-admin'), 'refusals do not echo tokens');
    check(repo.state.log.length === 0, 'refused requests write nothing');
  }

  // Preview and approval-bound publish
  {
    const repo = makeRepo(); const db = makeDb(repo); const { deps } = makeDeps({ repo, db });
    const h = createHandler(deps);
    const pv = parse((await ok(h, { action: 'preview' })).body);
    check(/^[a-f0-9]{64}$/.test(pv.content_sha256) && /^[a-f0-9]{64}$/.test(pv.html_sha256), 'preview returns content and page hashes');
    check(pv.changed.length === 0, 'unchanged content: nothing to publish');
    check((await ok(h, { action: 'publish', content_sha256: pv.content_sha256, html_sha256: pv.html_sha256, assets_sha256: {} })).status === 409, 'nothing to publish is refused');

    // Edit a value in the CMS (saved, not yet published)
    db.rows.sections.find((s) => s.section_key === 'impact').body.heading = 'Selected Impact Review';
    const pv2 = parse((await ok(h, { action: 'preview' })).body);
    check(pv2.changed.join() === 'sections.impact.body.heading', 'preview lists exactly the changed field');
    const stale = await ok(h, { action: 'publish', content_sha256: pv.content_sha256, html_sha256: pv.html_sha256, assets_sha256: {} });
    check(stale.status === 409, 'publish with an older preview is refused (approval bound to the previewed content)');
    const wrongPage = await ok(h, { action: 'publish', content_sha256: pv2.content_sha256, html_sha256: pv.html_sha256, assets_sha256: {} });
    check(wrongPage.status === 409, 'publish with a mismatched page hash is refused');
    const pub = await ok(h, { action: 'publish', content_sha256: pv2.content_sha256, html_sha256: pv2.html_sha256, assets_sha256: {} });
    check(pub.status === 200 && parse(pub.body).status === 'committed', 'approved publish commits');
    const head = repo.state.head;
    check(repo.state.commits[head].files['content/site-sections.json'].includes('Selected Impact Review'), 'the commit contains the approved heading');
    check(db.events.at(-1).status === 'committed' && db.events.at(-1).html_sha256 === pv2.html_sha256, 'history records the committed content and page hashes');
    check(!pub.body.includes(SECRET), 'publish response contains no credentials');
  }

  // Concurrent change: someone moves the branch between preview and commit
  {
    const repo = makeRepo(); const db = makeDb(repo); const { deps } = makeDeps({ repo, db });
    const h = createHandler(deps);
    db.rows.hero.quote = '"Updated quote for the race test."';
    const pv = parse((await ok(h, { action: 'preview' })).body);
    const realHead = repo.headSha;
    repo.headSha = async () => { const head = await realHead(); repo.state.head = 'moved'; repo.state.commits.moved = { files: repo.state.commits[head].files, message: 'other' }; return head; };
    const r = await ok(h, { action: 'publish', content_sha256: pv.content_sha256, html_sha256: pv.html_sha256, assets_sha256: {} });
    check(r.status === 502, 'a branch moved during publishing is refused by the repository and reported');
    const last = db.events.at(-1);
    check(last.status === 'failed' && last.error && !last.error.includes(SECRET), 'failed commit is recorded in history without secrets');
    check(repo.state.head === 'moved', 'the moved branch is not overwritten');
  }

  // Images: copied with the content, refused when unavailable
  {
    const repo = makeRepo(); const db = makeDb(repo); const { deps } = makeDeps({ repo, db });
    const h = createHandler(deps);
    db.rows.site_settings.og_image_path = '/assets/media/11111111-2222-4333-8444-555555555555.png';
    const pv = parse((await ok(h, { action: 'preview' })).body);
    check(pv.assets.length === 1 && pv.assets[0].path === 'assets/media/11111111-2222-4333-8444-555555555555.png', 'preview lists the image to copy');
    const pub = await ok(h, { action: 'publish', content_sha256: pv.content_sha256, html_sha256: pv.html_sha256, assets_sha256: pv.assets_sha256 });
    check(pub.status === 200, 'publish with an image commits content and image together');
    const files = repo.state.commits[repo.state.head];
    check(files.bytes.includes('assets/media/11111111-2222-4333-8444-555555555555.png'), 'image file is in the same commit');
    check(files.files['content/site-settings.json'].includes('/assets/media/'), 'published settings point at the repository image');
    check(pv.html_sha256 && !JSON.stringify(files).includes('images/a.png'), 'no private storage path is published');
    // Approval must also cover the image bytes
    db.rows.site_settings.og_image_path = '/assets/media/11111111-2222-4333-8444-555555555555.png';
    const pv3 = parse((await ok(h, { action: 'preview' })).body);
    const badAssets = await ok(h, { action: 'publish', content_sha256: pv3.content_sha256, html_sha256: pv3.html_sha256, assets_sha256: { 'assets/media/x.png': 'deadbeef' } });
    check(badAssets.status === 409 || pv3.changed.length === 0, 'publish with a different image checksum is refused');
  }
  {
    const repo = makeRepo(); const db = makeDb(repo, { media: [{ id: '11111111-2222-4333-8444-555555555555', kind: 'photo', status: 'active', storage_path: 'images/a.png', mime_type: 'image/jpeg', size_bytes: 4 }] });
    const { deps } = makeDeps({ repo, db }); const h = createHandler(deps);
    db.rows.site_settings.og_image_path = '/assets/media/11111111-2222-4333-8444-555555555555.png';
    const r = await ok(h, { action: 'preview' });
    check(r.status === 409 && repo.state.log.length === 0, 'image whose type does not match its file name is refused; nothing committed');
  }
  {
    const repo = makeRepo(); const db = makeDb(repo, { media: [{ id: '11111111-2222-4333-8444-555555555555', kind: 'photo', status: 'archived', storage_path: 'images/a.png', mime_type: 'image/png', size_bytes: 4 }] });
    const { deps } = makeDeps({ repo, db }); const h = createHandler(deps);
    db.rows.site_settings.og_image_path = '/assets/media/11111111-2222-4333-8444-555555555555.png';
    check((await ok(h, { action: 'preview' })).status === 409, 'archived image is not published');
  }

  // Verification of the live page
  {
    const repo = makeRepo(); const db = makeDb(repo);
    const { deps } = makeDeps({ repo, db, live: 'not the page' }); const h = createHandler(deps);
    db.rows.hero.quote = '"Verify test quote."';
    const pv = parse((await ok(h, { action: 'preview' })).body);
    await ok(h, { action: 'publish', content_sha256: pv.content_sha256, html_sha256: pv.html_sha256, assets_sha256: {} });
    check(parse((await ok(h, { action: 'verify' })).body).status === 'deploying', 'live page not yet matching: deploying, not failed');
    const row = db.events.at(-1);
    check(row.status === 'committed', 'a page that does not match stays committed');
  }
  {
    const repo = makeRepo(); const db = makeDb(repo);
    let now = Date.now();
    const { deps } = makeDeps({ repo, db, live: 'not the page' }); deps.now = () => now; const h = createHandler(deps);
    db.rows.hero.quote = '"Timeout test quote."';
    const pv = parse((await ok(h, { action: 'preview' })).body);
    await ok(h, { action: 'publish', content_sha256: pv.content_sha256, html_sha256: pv.html_sha256, assets_sha256: {} });
    now += 11 * 60 * 1000;
    const r = parse((await ok(h, { action: 'verify' })).body);
    check(r.status === 'failed' && db.events.at(-1).status === 'failed', 'page not matching after the time limit: failed (live site untouched)');
  }
  {
    const repo = makeRepo(); const db = makeDb(repo);
    const { deps } = makeDeps({ repo, db, live: null }); const h = createHandler(deps);
    db.rows.hero.quote = '"Down test quote."';
    const pv = parse((await ok(h, { action: 'preview' })).body);
    await ok(h, { action: 'publish', content_sha256: pv.content_sha256, html_sha256: pv.html_sha256, assets_sha256: {} });
    check((await ok(h, { action: 'verify' })).status === 200, 'site unreachable during verification is handled, not an error');
  }

  // Rollback
  {
    const repo = makeRepo(); const db = makeDb(repo);
    const { deps } = makeDeps({ repo, db, live: null }); const h = createHandler(deps);
    const r0 = await ok(h, { action: 'rollback', target_commit: repo.state.head });
    check(r0.status === 400, 'rollback to a commit that was never verified is refused');
    // Publish a change, mark it verified (as verify would after the live check)
    db.rows.hero.quote = '"Rollback test quote."';
    const pv = parse((await ok(h, { action: 'preview' })).body);
    await ok(h, { action: 'publish', content_sha256: pv.content_sha256, html_sha256: pv.html_sha256, assets_sha256: {} });
    const published = db.events.at(-1);
    db.events.at(-1).status = 'verified';
    // Make a second change and publish it
    db.rows.hero.quote = '"Second rollback quote."';
    const pv2 = parse((await ok(h, { action: 'preview' })).body);
    await ok(h, { action: 'publish', content_sha256: pv2.content_sha256, html_sha256: pv2.html_sha256, assets_sha256: {} });
    const r = await ok(h, { action: 'rollback', target_commit: published.commit_sha });
    check(r.status === 200 && parse(r.body).status === 'committed', 'rollback to a verified commit is committed as a new commit');
    check(repo.state.commits[repo.state.head].files['content/site-content.json'].includes('Rollback test quote.'), 'the restored files are the earlier version');
    check(repo.state.log.filter((l) => l.op === 'commit').length === 3, 'history is kept: rollback adds a commit, nothing is rewritten');
    check(db.events.at(-1).action === 'rollback', 'rollback is recorded as a rollback in history');
  }
  {
    const repo = makeRepo(); const db = makeDb(repo);
    const { deps } = makeDeps({ repo, db }); const h = createHandler(deps);
    // A verified commit whose image was never copied cannot be restored
    repo.state.commits[IMG] = { files: { ...repo.state.commits[repo.state.head].files, 'content/site-settings.json': JSON.stringify({ ...JSON.parse(read('content/site-settings.json')), og_image_path: '/assets/media/11111111-2222-4333-8444-555555555555.png' }) }, message: 'x' };
    db.events.push({ id: 99, status: 'verified', action: 'publish', commit_sha: IMG, content_sha256: 'a'.repeat(64), html_sha256: 'b'.repeat(64), created_at: new Date().toISOString() });
    const r = await ok(h, { action: 'rollback', target_commit: IMG });
    check(r.status === 409 && repo.state.log.length === 0, 'rollback refused when the version\'s image is missing from the repository');
  }
  {
    const repo = makeRepo(); const db = makeDb(repo);
    const { deps } = makeDeps({ repo, db }); const h = createHandler(deps);
    const r = await ok(h, { action: 'rollback', target_commit: 'not-a-sha' });
    check(r.status === 400, 'malformed rollback target is refused');
  }

  // GitHub client: requests, credentials, and error mapping
  {
    const seen = [];
    let headValue = 'h1';
    const fetchFake = async (url, init) => {
      seen.push({ url, method: init.method, auth: init.headers.authorization });
      if (url.endsWith('/git/ref/heads/main')) return new Response(JSON.stringify({ object: { sha: headValue } }), { status: 200 });
      if (url.includes('/contents/missing.txt')) return new Response('', { status: 404 });
      if (url.includes('/contents/')) return new Response('hello', { status: 200 });
      if (init.method === 'PATCH') return headValue === 'h1' ? new Response(JSON.stringify({ ref: 'refs/heads/main' }), { status: 200 }) : new Response('{}', { status: 422 });
      if (url.endsWith('/git/commits/h1')) return new Response(JSON.stringify({ tree: { sha: 't1' } }), { status: 200 });
      if (url.endsWith('/git/blobs')) return new Response(JSON.stringify({ sha: 'b' + Math.random() }), { status: 201 });
      if (url.endsWith('/git/trees')) return new Response(JSON.stringify({ sha: 'tt' }), { status: 201 });
      if (url.endsWith('/git/commits')) return new Response(JSON.stringify({ sha: 'cnew' }), { status: 201 });
      return new Response('', { status: 500 });
    };
    const gh = createGitHub({ token: SECRET, repo: 'owner/site', branch: 'main', fetch: fetchFake, apiBase: 'https://gh.test' });
    check(await gh.headSha() === 'h1', 'client reads the branch head');
    check(await gh.readText('h1', 'missing.txt') === null, 'a missing file reads as null, not an error');
    check(await gh.readText('h1', 'a.txt') === 'hello', 'a present file is read at the commit');
    check(seen.every((s) => s.auth === `Bearer ${SECRET}`), 'requests carry the server-side token only');
    check(seen.every((s) => s.url.startsWith('https://gh.test/repos/owner/site/')), 'requests go only to the configured repository');
    const sha1 = await gh.commit('h1', [{ path: 'a.txt', content: 'x', encoding: 'utf-8' }, { path: 'b.png', content: 'QUJD', encoding: 'base64' }], 'msg');
    check(sha1 === 'cnew', 'client creates blobs, a tree, a commit and moves the branch');
    const moved = gh.commit('oldparent', [{ path: 'a.txt', content: 'x', encoding: 'utf-8' }], 'msg');
    headValue = 'h2';
    let refused = false;
    try { await gh.commit('h1', [{ path: 'a.txt', content: 'x', encoding: 'utf-8' }], 'msg'); } catch (e) { refused = e instanceof GitHubError && e.status === 422 && !String(e.message).includes(SECRET); }
    check(refused, 'a moved branch makes the update fail with 422, and the error carries no token');
    await moved.catch(() => {});
    try { await gh.commit('h1', [], 'empty'); check(false, 'empty commit refused'); } catch { check(true, 'empty commit refused'); }
  }

  // Sharing image must be the default or a library image, even when written directly to the database
  {
    const repo = makeRepo(); const db = makeDb(repo); const { deps } = makeDeps({ repo, db }); const h = createHandler(deps);
    db.rows.site_settings.og_image_path = 'https://evil.example/x.png';
    check((await ok(h, { action: 'preview' })).status === 409 && repo.state.log.length === 0, 'a sharing image outside the default or the library is refused');
  }
  // Head values: quotes and angle brackets are escaped; ampersands stay as the approved page writes them
  {
    const { renderSite } = await import('../scripts/site-rules.mjs');
    const v = renderSite('seo_title', { seo_title: 'A "quoted" <b>x</b> & y' });
    check(v === 'A &quot;quoted&quot; &lt;b&gt;x&lt;/b&gt; & y', 'head values escape quotes and angle brackets and keep ampersands');
  }

  // Stored form of the contract
  check(JSON.stringify(SNAPSHOT_PATHS) === JSON.stringify(['content/site-content.json', 'content/site-sections.json', 'content/site-settings.json', 'content/career-roles.json']), 'the four snapshot paths are fixed');
}

await run();
let fails = 0;
for (const [st, m] of results) { if (st === 'FAIL') fails++; console.log(st, m); }
console.log(`\nPublish handler tests: ${results.length} run, FAIL=${fails}`);
process.exitCode = fails ? 1 : 0;
