// Publishing centre. Saved CMS content does not reach the public site until an administrator approves a
// previewed version. All GitHub work happens in the publish Edge Function; this module only sends the
// administrator's own session token and shows the results. No GitHub credentials are used here.
import { $, el, setMsg, fmtDate } from './util.js';
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from './config.js';

const FUNCTION_URL = `${SUPABASE_URL}/functions/v1/publish`;
const SECTION_LABEL = {
  hero: 'Hero', site: 'Contact and footer', sections: 'Sections', roles: 'Experience',
};

let sb = null;
let previewed = null;

export function init(client) {
  sb = client;
  $('pub-preview').addEventListener('click', onPreview);
  $('pub-confirm').addEventListener('change', syncPublishButton);
  $('pub-publish').addEventListener('click', onPublish);
  $('pub-check').addEventListener('click', onCheck);
}

async function call(action, extra = {}) {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) throw new Error('Your session has ended. Sign in again to continue.');
  let res;
  try {
    res = await fetch(FUNCTION_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${session.access_token}`,
        apikey: SUPABASE_PUBLISHABLE_KEY,
      },
      body: JSON.stringify({ action, ...extra }),
    });
  } catch {
    throw new Error('The publishing service could not be reached. Check your connection. If this persists, the publish function may not be deployed yet.');
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || 'The publishing request did not complete.');
  return body;
}

// Called by the dashboard each time the Publishing panel opens.
export async function load() {
  setMsg($('pub-msg'), '');
  await Promise.all([loadStatus(), loadHistory()]);
}

async function loadStatus() {
  const box = $('pub-status');
  try {
    const s = await call('status');
    box.replaceChildren(
      card('Saved in the CMS', s.saved_sha256.slice(0, 12), 'Content as last saved. Not yet approved.'),
      card('Live on the website', s.published_sha256 ? s.published_sha256.slice(0, 12) : 'Nothing verified yet',
        s.published_at ? `Verified ${fmtDate(s.published_at)}` : 'No publish has been verified.'),
      card('Pending changes', s.pending ? 'Yes' : 'No',
        s.pending ? 'Saved content differs from what is live. Preview and approve to publish.' : 'Saved content matches the live website.'),
      card('Last result', s.last_result ? s.last_result.status : '–',
        s.last_result ? `${s.last_result.action} · ${fmtDate(s.last_result.created_at)}${s.last_result.error ? ` · ${s.last_result.error}` : ''}` : 'No publishing activity yet.'),
    );
  } catch (err) {
    box.replaceChildren(el('p', { className: 'adm-empty', textContent: err.message }));
  }
}

function card(label, value, note) {
  return el('article', { className: 'adm-card adm-kpi' }, [
    el('span', { className: 'adm-kpi-label', textContent: label }),
    el('span', { className: 'adm-kpi-value', textContent: value }),
    el('span', { className: 'adm-kpi-note', textContent: note }),
  ]);
}

async function onPreview() {
  const btn = $('pub-preview');
  btn.disabled = true;
  setMsg($('pub-msg'), 'Preparing the preview…');
  try {
    previewed = await call('preview');
    renderChanges(previewed);
    setMsg($('pub-msg'), previewed.changed.length ? 'Preview ready. Review the changes before approving.' : 'Nothing has changed since the last publish.', previewed.changed.length ? '' : 'ok');
  } catch (err) {
    previewed = null;
    renderChanges(null);
    setMsg($('pub-msg'), err.message, 'err');
  } finally {
    btn.disabled = false;
    $('pub-confirm').checked = false;
    syncPublishButton();
  }
}

function renderChanges(p) {
  const box = $('pub-changes');
  if (!p) { box.replaceChildren(); return; }
  if (!p.changed.length) {
    box.replaceChildren(el('p', { className: 'adm-empty', textContent: 'No content differs from the live website.' }));
    return;
  }
  const groups = new Map();
  for (const path of p.changed) {
    const [top] = path.split('.');
    const label = SECTION_LABEL[top] ?? top;
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(path);
  }
  const images = (p.assets ?? []).map((a) => el('li', {}, [
    el('span', { textContent: 'Image copied into the site' }),
    el('span', { className: 'adm-hbar-value', textContent: `${a.path} · ${(a.bytes / 1024).toFixed(1)} KB` }),
  ]));
  box.replaceChildren(
    el('p', { className: 'adm-note', textContent: `${p.changed.length} field(s) changed. Page size ${(p.html_bytes / 1024).toFixed(1)} KB.` }),
    ...(images.length ? [el('ul', { className: 'adm-geo-list' }, images)] : []),
    el('ul', { className: 'adm-geo-list' }, [...groups].map(([label, paths]) =>
      el('li', {}, [el('span', { textContent: label }), el('span', { className: 'adm-hbar-value', textContent: paths.join(', ') })]))),
  );
}

function syncPublishButton() {
  $('pub-publish').disabled = !(previewed && previewed.changed.length && $('pub-confirm').checked);
}

async function onPublish() {
  if (!previewed) return;
  const btn = $('pub-publish');
  btn.disabled = true;
  setMsg($('pub-msg'), 'Committing the approved version to GitHub…');
  try {
    const res = await call('publish', {
      content_sha256: previewed.content_sha256,
      html_sha256: previewed.html_sha256,
      assets_sha256: previewed.assets_sha256 ?? {},
      message: 'Approved from the admin',
    });
    previewed = null;
    $('pub-confirm').checked = false;
    renderChanges(null);
    setMsg($('pub-msg'), `Committed (${res.commit_sha.slice(0, 7)}). Cloudflare Pages is rebuilding the site. Use "Check live page" once it has finished.`, 'ok');
    await load();
  } catch (err) {
    setMsg($('pub-msg'), err.message, 'err');
    syncPublishButton();
  }
}

async function onCheck() {
  setMsg($('pub-msg'), 'Checking the live page…');
  try {
    const res = await call('verify');
    const text = {
      verified: 'The live page matches the approved version. Publishing is complete.',
      deploying: 'The live page is not updated yet. Check again in a few minutes.',
      failed: 'The live page did not match within the time limit. Restore the previous version from the history below if the site looks wrong.',
      idle: 'Nothing is waiting for verification.',
    }[res.status] ?? 'Unknown result.';
    setMsg($('pub-msg'), text, res.status === 'failed' ? 'err' : res.status === 'verified' ? 'ok' : '');
    await load();
  } catch (err) {
    setMsg($('pub-msg'), err.message, 'err');
  }
}

async function loadHistory() {
  const box = $('pub-history');
  const { data, error } = await sb.from('publish_events')
    .select('id,action,status,commit_sha,created_at,message,error')
    .order('created_at', { ascending: false }).limit(25);
  if (error) { box.replaceChildren(el('p', { className: 'adm-empty', textContent: 'History could not be loaded.' })); return; }
  if (!data.length) { box.replaceChildren(el('p', { className: 'adm-empty', textContent: 'No publishing activity yet.' })); return; }
  box.replaceChildren(el('table', { className: 'adm-geo-table' }, [
    el('thead', {}, [el('tr', {}, ['When', 'Action', 'Status', 'Commit', 'Note', ''].map((t) => el('th', { scope: 'col', textContent: t })))]),
    el('tbody', {}, data.map((row) => el('tr', {}, [
      el('td', { textContent: fmtDate(row.created_at) }),
      el('td', { textContent: row.action }),
      el('td', { textContent: row.status }),
      el('td', { textContent: row.commit_sha ? row.commit_sha.slice(0, 7) : '–' }),
      el('td', { textContent: row.error || row.message || '' }),
      el('td', {}, row.status === 'verified' && row.commit_sha ? [restoreButton(row)] : []),
    ]))),
  ]));
}

function restoreButton(row) {
  return el('button', {
    type: 'button', className: 'adm-btn ghost', style: 'width:auto;margin:0',
    textContent: 'Restore this version',
    onclick: () => restore(row),
  });
}

async function restore(row) {
  const ok = window.confirm(`Restore the website to the version committed ${row.commit_sha.slice(0, 7)}? This creates a new commit; the newer history is kept.`);
  if (!ok) return;
  setMsg($('pub-msg'), 'Restoring…');
  try {
    const res = await call('rollback', { target_commit: row.commit_sha });
    setMsg($('pub-msg'), `Restore committed (${res.commit_sha.slice(0, 7)}). Check the live page once Cloudflare has rebuilt the site.`, 'ok');
    await load();
  } catch (err) {
    setMsg($('pub-msg'), err.message, 'err');
  }
}
