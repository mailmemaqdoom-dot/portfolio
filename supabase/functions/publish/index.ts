// Publish Edge Function entry point (Deno). PREPARED - NOT DEPLOYED.
// Wires the real Supabase, storage, GitHub and live-site clients into the tested handler.
// Secrets are read from function secrets only. Nothing here is sent to the browser.
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';
import { createHandler, SITE_ORIGIN, type Db, type Deps, type EventRow, type MediaRow } from './handler.ts';
import { createGitHub } from './github.ts';

const need = (k: string): string => {
  const v = Deno.env.get(k);
  if (!v) throw new Error(`missing secret ${k}`);
  return v;
};

const BUCKET = 'content-media';
const SITE_URL = `${SITE_ORIGIN}/`;

const enc = new TextEncoder();
const sha256Hex = async (text: string) => hex(await crypto.subtle.digest('SHA-256', enc.encode(text)));
const sha256Bytes = async (bytes: Uint8Array) => {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return hex(await crypto.subtle.digest('SHA-256', copy));
};
const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const base64 = (bytes: Uint8Array) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

const service = () => createClient(need('SUPABASE_URL'), need('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } });

function makeDb(sb: ReturnType<typeof service>): Db {
  const latest = async (filter: (q: any) => any) => {
    const { data } = await filter(sb.from('publish_events').select('*')).order('created_at', { ascending: false }).limit(1);
    return (data?.[0] ?? null) as EventRow | null;
  };
  return {
    async loadRows() {
      const [hero, site, sections, roles] = await Promise.all([
        sb.from('hero').select('*').eq('id', 1).single(),
        sb.from('site_settings').select('*').eq('id', 1).single(),
        sb.from('sections').select('*').order('sort_order'),
        sb.from('career_roles').select('*').order('sort_order'),
      ]);
      for (const r of [hero, site, sections, roles]) if (r.error) throw new Error('could not read CMS content');
      return { hero: hero.data, site_settings: site.data, sections: sections.data ?? [], career_roles: roles.data ?? [] };
    },
    async mediaById(id: string) {
      const { data, error } = await sb.from('media_assets').select('id,kind,status,storage_path,mime_type,size_bytes').eq('id', id).maybeSingle();
      if (error) throw new Error('could not read media');
      return (data ?? null) as MediaRow | null;
    },
    lastEvent: (status: string) => latest((q) => q.eq('status', status)),
    latestEvent: () => latest((q) => q),
    findEvent: (commit: string, status: string) => latest((q) => q.eq('commit_sha', commit).eq('status', status)),
    async insertEvent(row) {
      const { error } = await sb.from('publish_events').insert(row);
      if (error) throw new Error('could not record publishing history');
    },
    async updateEvent(id, patch) {
      const { error } = await sb.from('publish_events').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', id);
      if (error) throw new Error('could not update publishing history');
    },
  };
}

function build(): ReturnType<typeof createHandler> {
  const sb = service();
  const github = createGitHub({
    token: need('GITHUB_TOKEN'),
    repo: need('GITHUB_REPO'),
    branch: Deno.env.get('GITHUB_BRANCH') ?? 'main',
    fetch: (u, i) => fetch(u, i),
  });
  const deps: Deps = {
    github,
    db: makeDb(sb),
    async downloadMedia(storagePath) {
      const { data, error } = await sb.storage.from(BUCKET).download(storagePath);
      if (error || !data) throw new Error('could not read the selected image');
      return new Uint8Array(await data.arrayBuffer());
    },
    async isAdmin(token) {
      const user = createClient(need('SUPABASE_URL'), need('SUPABASE_ANON_KEY'), {
        global: { headers: { authorization: `Bearer ${token}` } },
        auth: { persistSession: false },
      });
      const { data, error } = await user.rpc('is_admin');
      if (error || data !== true) return null;
      const { data: u } = await user.auth.getUser();
      return { userId: u.user?.id ?? null };
    },
    async fetchLive(url) {
      const res = await fetch(url, { cache: 'no-store', redirect: 'follow' });
      if (!res.ok) throw new Error('live page not ready');
      return res.text();
    },
    sha256Hex,
    sha256Bytes,
    base64,
    siteUrl: SITE_URL,
    now: () => Date.now(),
  };
  return createHandler(deps);
}

// Built lazily so a missing secret is reported per request, not at startup.
let handler: ReturnType<typeof createHandler> | null = null;
Deno.serve(async (req) => {
  try {
    handler ??= build();
  } catch {
    return new Response(JSON.stringify({ error: 'publishing is not configured' }), {
      status: 500,
      headers: { 'content-type': 'application/json', 'access-control-allow-origin': SITE_ORIGIN },
    });
  }
  return handler(req);
});
