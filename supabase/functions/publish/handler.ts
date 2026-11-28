// Publish handler. Pure logic with injected dependencies (database, storage, GitHub, live site), so it can be
// tested without network access. index.ts wires in the real clients. PREPARED - NOT DEPLOYED.
import { buildSnapshot, snapshotFiles, contentHash, renderExpected, changedPaths } from './core.mjs';
import { GitHubError, type GitHub } from './github.ts';

export const SITE_ORIGIN = 'https://mohamedmagdoom.pages.dev';
export const VERIFY_TIMEOUT_MS = 10 * 60 * 1000;
export const MAX_ASSET_BYTES = 10 * 1024 * 1024;
export const MAX_BODY_BYTES = 16 * 1024;
export const SNAPSHOT_PATHS = [
  'content/site-content.json', 'content/site-sections.json', 'content/site-settings.json', 'content/career-roles.json',
] as const;
const TEMPLATE_PATH = 'src/index.template.html';
const ICON_PATH = 'src/partials/whatsapp-icon.svg';
const ASSET_MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', avif: 'image/avif' };
const ASSET_REF = /^\/assets\/media\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(png|jpg|webp|avif)$/;

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

// ---------- Dependencies (implemented in index.ts, faked in tests) ----------
export interface MediaRow {
  id: string;
  kind: string;
  status: string;
  storage_path: string;
  mime_type: string;
  size_bytes: number;
}
export interface EventRow {
  id: number;
  action: string;
  status: string;
  content_sha256: string;
  html_sha256: string;
  commit_sha: string | null;
  created_at: string;
  error?: string | null;
  message?: string | null;
  assets_sha256?: Record<string, string> | null;
}
export interface Db {
  loadRows(): Promise<{ hero: any; site_settings: any; sections: any[]; career_roles: any[] }>;
  mediaById(id: string): Promise<MediaRow | null>;
  lastEvent(status: string): Promise<EventRow | null>;
  latestEvent(): Promise<EventRow | null>;
  findEvent(commit: string, status: string): Promise<EventRow | null>;
  insertEvent(row: Partial<EventRow> & Record<string, unknown>): Promise<void>;
  updateEvent(id: number, patch: Record<string, unknown>): Promise<void>;
}
export interface Deps {
  github: GitHub;
  db: Db;
  downloadMedia(storagePath: string): Promise<Uint8Array>;
  isAdmin(token: string): Promise<{ userId: string | null } | null>;
  fetchLive(url: string): Promise<string>;
  sha256Hex(text: string): Promise<string>;
  sha256Bytes(bytes: Uint8Array): Promise<string>;
  base64(bytes: Uint8Array): string;
  siteUrl: string;
  now(): number;
}

// ---------- Helpers ----------
export interface AssetRef {
  id: string;
  ext: string;
  repoPath: string;
  publicPath: string;
}

// Assets are referenced through an explicit path in the content. Only these are copied into the repository.
export function assetRefs(snapshot: { site: { og_image_path?: string } }): AssetRef[] {
  const p = snapshot.site.og_image_path ?? '';
  const m = ASSET_REF.exec(p);
  if (!m) return [];
  return [{ id: m[1], ext: m[2], repoPath: `assets/media/${m[1]}.${m[2]}`, publicPath: p }];
}

async function readCommitted(gh: GitHub, sha: string) {
  const texts = await Promise.all([...SNAPSHOT_PATHS, TEMPLATE_PATH, ICON_PATH].map((p) => gh.readText(sha, p)));
  if (texts.some((t) => t === null)) throw new HttpError(500, 'the repository is missing a required file');
  const [hero, sections, site, roles, template, icon] = texts as string[];
  return {
    snapshot: {
      hero: JSON.parse(hero).hero,
      sections: JSON.parse(sections),
      site: JSON.parse(site),
      roles: JSON.parse(roles).roles,
    },
    template,
    icon,
  };
}

// Prepares everything a publish needs for the current CMS state, based on the repository head `parent`.
async function prepare(d: Deps, parent: string) {
  const rows = await d.db.loadRows();
  const committed = await readCommitted(d.github, parent);
  const snapshot = buildSnapshot(rows, committed.snapshot);
  const contentSha256 = await contentHash(snapshot, d.sha256Hex);
  const html = renderExpected({ template: committed.template, snapshot, waIcon: committed.icon });
  // Server-side check: the sharing image must be the repository default or a library image. The admin editor
  // checks this too, but the database accepts any text, so the publish path must refuse anything else.
  const og = (snapshot.site as { og_image_path?: string }).og_image_path ?? '';
  if (og !== '/og-image.png' && !ASSET_REF.test(og)) {
    throw new HttpError(409, 'the sharing image must be the default image or an image from the library');
  }
  const assets: { repoPath: string; ref: AssetRef; bytes: Uint8Array; sha256: string }[] = [];
  for (const ref of assetRefs(snapshot)) {
    const row = await d.db.mediaById(ref.id);
    if (!row || row.kind !== 'photo' || row.status !== 'active') {
      throw new HttpError(409, `the selected image is not available for publishing: ${ref.id}`);
    }
    if (row.mime_type !== ASSET_MIME[ref.ext]) throw new HttpError(409, 'the selected image does not match its file type');
    if (!(row.size_bytes > 0) || row.size_bytes > MAX_ASSET_BYTES) throw new HttpError(409, 'the selected image is too large or empty');
    const bytes = await d.downloadMedia(row.storage_path);
    if (bytes.byteLength > MAX_ASSET_BYTES) throw new HttpError(409, 'the selected image is too large');
    assets.push({ repoPath: ref.repoPath, ref, bytes, sha256: await d.sha256Bytes(bytes) });
  }
  return {
    snapshot,
    template: committed.template,
    contentSha256,
    html,
    htmlSha256: await d.sha256Hex(html),
    changed: changedPaths(committed.snapshot, snapshot),
    assets,
    assetsSha256: Object.fromEntries(assets.map((a) => [a.repoPath, a.sha256])),
  };
}

function sameAssets(a: Record<string, string>, b: Record<string, string> | undefined | null) {
  const ka = Object.keys(a).sort().join('|');
  const kb = Object.keys(b ?? {}).sort().join('|');
  return ka === kb && Object.keys(a).every((k) => a[k] === (b ?? {})[k]);
}

// ---------- Actions ----------
async function actionStatus(d: Deps) {
  const parent = await d.github.headSha();
  const current = await prepare(d, parent);
  const verified = await d.db.lastEvent('verified');
  const last = await d.db.latestEvent();
  return {
    github_head: parent,
    saved_sha256: current.contentSha256,
    published_sha256: verified?.content_sha256 ?? null,
    published_commit: verified?.commit_sha ?? null,
    published_at: verified?.created_at ?? null,
    pending: !verified || verified.content_sha256 !== current.contentSha256,
    last_result: last ? { action: last.action, status: last.status, created_at: last.created_at, error: last.error ?? null, message: last.message ?? null } : null,
  };
}

async function actionPreview(d: Deps) {
  const parent = await d.github.headSha();
  const p = await prepare(d, parent);
  return {
    github_head: parent,
    content_sha256: p.contentSha256,
    html_sha256: p.htmlSha256,
    html_bytes: new TextEncoder().encode(p.html).length,
    changed: p.changed,
    assets: p.assets.map((a) => ({ path: a.repoPath, sha256: a.sha256, bytes: a.bytes.byteLength })),
    assets_sha256: p.assetsSha256,
  };
}

async function actionPublish(d: Deps, body: any, approvedBy: string | null) {
  const parent = await d.github.headSha();
  const p = await prepare(d, parent);
  // Approval is bound to the exact content, page and assets the administrator previewed.
  if (body.content_sha256 !== p.contentSha256 || body.html_sha256 !== p.htmlSha256 || !sameAssets(p.assetsSha256, body.assets_sha256)) {
    throw new HttpError(409, 'content changed since preview; preview again before publishing');
  }
  if (!p.changed.length) throw new HttpError(409, 'nothing to publish');
  const files = [
    ...Object.entries(snapshotFiles(p.snapshot)).map(([path, content]) => ({ path, content: content as string, encoding: 'utf-8' as const })),
    ...p.assets.map((a) => ({ path: a.repoPath, content: d.base64(a.bytes), encoding: 'base64' as const })),
  ];
  const message = `content: publish ${p.contentSha256.slice(0, 12)}`;
  let commit: string;
  try {
    commit = await d.github.commit(parent, files, message);
  } catch (err) {
    await d.db.insertEvent({
      action: 'publish', status: 'failed', content_sha256: p.contentSha256, html_sha256: p.htmlSha256,
      previous_commit_sha: parent, approved_by: approvedBy, assets_sha256: p.assetsSha256,
      error: err instanceof GitHubError ? err.message : 'the commit could not be created',
    } as any);
    throw new HttpError(502, 'the commit could not be created; the live site is unchanged');
  }
  await d.db.insertEvent({
    action: 'publish', status: 'committed', content_sha256: p.contentSha256, html_sha256: p.htmlSha256,
    commit_sha: commit, previous_commit_sha: parent, approved_by: approvedBy, assets_sha256: p.assetsSha256,
    message: typeof body.message === 'string' ? body.message.slice(0, 300) : null,
  } as any);
  return { commit_sha: commit, status: 'committed' };
}

async function actionVerify(d: Deps) {
  const row = await d.db.lastEvent('committed');
  if (!row || !row.commit_sha) return { status: 'idle', message: 'nothing waiting for verification' };
  let live: string | null = null;
  try {
    live = await d.sha256Hex(await d.fetchLive(`${d.siteUrl}?verify=${row.commit_sha.slice(0, 12)}`));
  } catch {
    live = null; // unreachable is treated as not yet live
  }
  if (live === row.html_sha256) {
    await d.db.updateEvent(row.id, { status: 'verified' });
    return { status: 'verified', commit_sha: row.commit_sha };
  }
  if (d.now() - new Date(row.created_at).getTime() > VERIFY_TIMEOUT_MS) {
    await d.db.updateEvent(row.id, { status: 'failed', error: 'the live page did not match the approved version before the time limit' });
    return { status: 'failed', commit_sha: row.commit_sha };
  }
  return { status: 'deploying', commit_sha: row.commit_sha };
}

// Restores the files of an earlier verified commit as a new commit. Refused if that version's images are missing.
async function actionRollback(d: Deps, body: any, approvedBy: string | null) {
  const target = body.target_commit;
  if (typeof target !== 'string' || !/^[a-f0-9]{40}$/.test(target)) throw new HttpError(400, 'target_commit is required');
  const verified = await d.db.findEvent(target, 'verified');
  if (!verified) throw new HttpError(400, 'the target must be a commit that was verified before');
  const parent = await d.github.headSha();
  const old = await readCommitted(d.github, target);
  for (const ref of assetRefs(old.snapshot)) {
    if (!(await d.github.exists(target, ref.repoPath))) {
      throw new HttpError(409, 'that version cannot be restored: its image is missing from the repository');
    }
  }
  const files = Object.entries(snapshotFiles(old.snapshot)).map(([path, content]) => ({ path, content: content as string, encoding: 'utf-8' as const }));
  const commit = await d.github.commit(parent, files, `content: roll back to ${target.slice(0, 12)}`);
  const html = renderExpected({ template: old.template, snapshot: old.snapshot, waIcon: old.icon });
  await d.db.insertEvent({
    action: 'rollback', status: 'committed', content_sha256: await contentHash(old.snapshot, d.sha256Hex),
    html_sha256: await d.sha256Hex(html), commit_sha: commit, previous_commit_sha: parent,
    approved_by: approvedBy, message: `rollback to ${target.slice(0, 12)}`,
  } as any);
  return { commit_sha: commit, status: 'committed' };
}

// ---------- Entry ----------
export function createHandler(d: Deps) {
  return async function handle(req: Request): Promise<Response> {
    const cors = {
      'access-control-allow-origin': SITE_ORIGIN,
      'access-control-allow-headers': 'authorization, content-type, apikey',
      'access-control-allow-methods': 'POST, OPTIONS',
      'cache-control': 'no-store',
    };
    const json = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), { status, headers: { ...cors, 'content-type': 'application/json' } });
    try {
      if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
      if (req.method !== 'POST') throw new HttpError(405, 'method not allowed');
      if (req.headers.get('origin') !== SITE_ORIGIN) throw new HttpError(403, 'origin not allowed');
      const token = req.headers.get('authorization')?.replace(/^Bearer /, '');
      if (!token) throw new HttpError(401, 'sign in required');
      const admin = await d.isAdmin(token);
      if (!admin) throw new HttpError(403, 'administrator access required');
      const raw = await req.text();
      if (raw.length > MAX_BODY_BYTES) throw new HttpError(413, 'request too large');
      let body: any;
      try { body = JSON.parse(raw); } catch { throw new HttpError(400, 'JSON body required'); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'JSON object required');
      switch (body.action) {
        case 'status': return json(200, await actionStatus(d));
        case 'preview': return json(200, await actionPreview(d));
        case 'publish': return json(200, await actionPublish(d, body, admin.userId));
        case 'verify': return json(200, await actionVerify(d));
        case 'rollback': return json(200, await actionRollback(d, body, admin.userId));
        default: throw new HttpError(400, 'unknown action');
      }
    } catch (err) {
      if (err instanceof HttpError) return json(err.status, { error: err.message });
      if (err instanceof GitHubError) return json(502, { error: 'the repository could not be reached; nothing was published' });
      // Details stay in the server log; the browser gets a generic message.
      console.error('publish request failed');
      return json(500, { error: 'publishing failed; see the history' });
    }
  };
}
