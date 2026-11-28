// Experience (career_roles) and Capabilities and projects (sections) editors.
// Saves to the CMS records. The public website does not change until a publishing step is available.
import { $, el } from './util.js';
import { bulletsToForm, formToBullets, canonical, pointToMarkup } from './cms-format.js';

let sb = null;
export function init(client) { sb = client; }

const SAVE_OK = 'Saved to CMS. The public website has not changed.';
const LOADED = 'Loaded from CMS. No unsaved changes.';
const NOT_LOADED = 'The content has not loaded. Reload the panel before saving.';

function msgOf(node, text, kind = '') { node.textContent = text; node.className = `adm-msg ${kind}`.trim(); }
function busyBtn(button, on, label) { button.disabled = on; button.textContent = on ? 'Please wait…' : label; }
function sessionProblem(error) { return ['PGRST301', 'PGRST303'].includes(error?.code) || /jwt|expired/i.test(error?.message || ''); }
function saveErr(error) {
  console.error(error);
  if (sessionProblem(error)) return 'Your session has expired. Your edits are still on screen. Sign in again, then save.';
  if (error.code === '23514') return 'One value is outside the allowed limits. Check the fields and try again.';
  if (error.code === '42501') return 'You are not authorised to save. Sign in again.';
  return 'Could not save to the CMS. Your edits are still on screen. Try again.';
}
async function hasSession() {
  const { data: { session } } = await sb.auth.getSession();
  return !!session;
}
function field(id, label, value, opts = {}) {
  const props = { id, className: `adm-input${opts.multiline ? ' adm-textarea' : ''}` };
  if (opts.multiline) props.rows = opts.rows || 3;
  if (opts.max) props.maxLength = opts.max;
  const input = el(opts.multiline ? 'textarea' : 'input', props);
  input.value = value ?? '';
  return el('div', { className: 'adm-field' + (opts.wide ? ' adm-wide' : '') }, [el('label', { className: 'adm-label', htmlFor: id, textContent: label }), input]);
}

// ---------- Experience (career_roles) ----------

const ROLE_FIELDS = [
  { key: 'company', label: 'Company', max: 120, required: true },
  { key: 'title', label: 'Role title', max: 120, required: true },
  { key: 'location', label: 'Location' },
  { key: 'period_label', label: 'Period (short)' },
  { key: 'period_detail', label: 'Period (detail)' },
  { key: 'timeline_company', label: 'Timeline company line' },
  { key: 'timeline_summary', label: 'Timeline summary', multiline: true, wide: true },
  { key: 'context', label: 'Context line', multiline: true, wide: true },
  { key: 'tag', label: 'Tag' },
];
const roles = new Map();       // id -> last saved row
const roleSaved = new Map();   // id -> canonical form of last saved values

// Form values for one role, as the editor reads them. Points are markup strings.
function roleFormFromRow(row) {
  const f = {};
  for (const r of ROLE_FIELDS) f[r.key] = row[r.key] ?? '';
  f.is_visible = row.is_visible === true ? 'yes' : 'no';
  f.bullets = bulletsToForm(row.bullets || []);
  return f;
}

function roleFormFromInputs(id) {
  const f = {};
  for (const r of ROLE_FIELDS) f[r.key] = $(`x-${r.key}-${id}`).value;
  f.is_visible = $(`x-visible-${id}`).checked ? 'yes' : 'no';
  const row = roles.get(id);
  f.bullets = row.bullets.map((g, gi) => ({
    title: $(`x-gt-${id}-${gi}`).value,
    points: g.points.map((_, pi) => $(`x-gp-${id}-${gi}-${pi}`).value),
  }));
  return f;
}

function roleIsDirty(id) {
  return roleSaved.has(id) && canonical(roleFormFromInputs(id)) !== roleSaved.get(id);
}

function roleCard(row) {
  const id = row.id;
  const groups = (row.bullets || []).map((g, gi) => el('div', { className: 'adm-row-card' }, [
    field(`x-gt-${id}-${gi}`, 'Group heading', g.title),
    ...g.points.map((p, pi) => {
      const wrap = field(`x-gp-${id}-${gi}-${pi}`, `Point ${pi + 1}`, pointToMarkup(p), { multiline: true, rows: 3, wide: true });
      return wrap;
    }),
  ]));
  const vis = el('input', { id: `x-visible-${id}`, type: 'checkbox', checked: row.is_visible === true });
  const saveBtn = el('button', { className: 'adm-btn', type: 'button', id: `x-save-${id}`, textContent: 'Save to CMS' });
  const status = el('p', { className: 'adm-msg', id: `x-msg-${id}`, role: 'status' });
  saveBtn.addEventListener('click', () => saveRole(id, saveBtn, status));
  return el('article', { className: 'adm-card', id: `x-card-${id}` }, [
    el('p', { className: 'adm-note', textContent: `${row.panel_key ?? ''} · ${row.period_label ?? ''}` }),
    el('div', { className: 'adm-fields' }, [
      ...ROLE_FIELDS.map(r => field(`x-${r.key}-${id}`, r.label, row[r.key], { multiline: r.multiline, wide: r.wide, max: r.max })),
      el('div', { className: 'adm-field' }, [el('label', { className: 'adm-label', htmlFor: `x-visible-${id}`, textContent: 'Show on website' }), vis]),
    ]),
    el('p', { className: 'adm-label', textContent: 'Bullets (use **text** for bold)' }),
    el('div', { className: 'adm-stack' }, groups),
    el('div', { className: 'adm-actions' }, [saveBtn]),
    status,
  ]);
}

function renderRoles() {
  const list = $('x-list');
  const sorted = [...roles.values()].sort((a, b) => a.sort_order - b.sort_order);
  list.replaceChildren(...sorted.map(roleCard));
}

export async function loadExperience() {
  msgOf($('x-status'), 'Loading from CMS…');
  const { data, error } = await sb.from('career_roles').select('*').order('sort_order');
  if (error) {
    msgOf($('x-status'), sessionProblem(error) ? 'Your session has ended. Sign in again to load the experience.' : 'Could not load from the CMS. Check your connection and try again.', 'err');
    return;
  }
  roles.clear(); roleSaved.clear();
  for (const row of data || []) { roles.set(row.id, row); roleSaved.set(row.id, canonical(roleFormFromRow(row))); }
  renderRoles();
  msgOf($('x-status'), roles.size ? `${roles.size} roles loaded from CMS. No unsaved changes.` : 'No career roles exist in the CMS yet.', roles.size ? 'ok' : 'err');
}

function roleProblem(f) {
  for (const r of ROLE_FIELDS) {
    if (r.required && !f[r.key].trim()) return `${r.label} is required.`;
    if (r.max && f[r.key].length > r.max) return `${r.label} must be ${r.max} characters or fewer.`;
  }
  return '';
}

async function saveRole(id, button, status) {
  const row = roles.get(id);
  if (!row) return msgOf(status, NOT_LOADED, 'err');
  const f = roleFormFromInputs(id);
  const problem = roleProblem(f);
  if (problem) return msgOf(status, problem, 'err');
  let bullets;
  try { bullets = formToBullets(row.bullets, f.bullets); } catch (e) { return msgOf(status, e.message, 'err'); }
  if (!(await hasSession())) return msgOf(status, 'Your session has ended. Sign in again to save your edits.', 'err');
  const payload = { bullets, is_visible: f.is_visible === 'yes' };
  for (const r of ROLE_FIELDS) payload[r.key] = f[r.key] === '' && !r.required ? null : f[r.key];
  busyBtn(button, true, 'Save to CMS');
  msgOf(status, 'Saving…');
  const { data, error } = await sb.from('career_roles').update(payload).eq('id', id).select().single();
  busyBtn(button, false, 'Save to CMS');
  if (error) return msgOf(status, saveErr(error), 'err');
  roles.set(id, data);
  roleSaved.set(id, canonical(roleFormFromRow(data)));
  msgOf(status, SAVE_OK, 'ok');
}

// ---------- Capabilities and projects (sections) ----------
// These sections store plain text only (no bold formatting), so no markers are used here.

const sectionRows = new Map();   // section_key -> row
const sectionSaved = new Map();  // section_key -> canonical form of last saved values

function capForm(body) {
  return { eyebrow: body.eyebrow ?? '', heading: body.heading ?? '', intro: [...(body.intro ?? [])],
    groups: (body.groups ?? []).map(g => ({ icon: g.icon ?? '', title: g.title ?? '', items: [...g.items] })) };
}
function capFromInputs() {
  const row = sectionRows.get('capabilities');
  return { eyebrow: $('k-eyebrow').value, heading: $('k-heading').value,
    intro: row.body.intro.map((_, i) => $(`k-intro-${i}`).value),
    groups: row.body.groups.map((g, gi) => ({ icon: $(`k-gi-${gi}`).value, title: $(`k-gt-${gi}`).value, items: g.items.map((_, ii) => $(`k-gitem-${gi}-${ii}`).value) })) };
}
function projForm(body) {
  return { eyebrow: body.eyebrow ?? '', heading: body.heading ?? '', items: body.items.map(i => ({ label: i.label ?? '', title: i.title ?? '', org: i.org ?? '', description: i.description ?? '', result: i.result ?? '' })) };
}
function projFromInputs() {
  const row = sectionRows.get('projects');
  return { eyebrow: $('p-eyebrow').value, heading: $('p-heading').value,
    items: row.body.items.map((_, i) => ({ label: $(`p-label-${i}`).value, title: $(`p-title-${i}`).value, org: $(`p-org-${i}`).value, description: $(`p-description-${i}`).value, result: $(`p-result-${i}`).value })) };
}

function renderCapabilities(row) {
  const b = row.body;
  const box = $('k-fields');
  box.replaceChildren(
    field('k-eyebrow', 'Eyebrow line', b.eyebrow),
    field('k-heading', 'Heading', b.heading),
    ...b.intro.map((t, i) => field(`k-intro-${i}`, `Intro paragraph ${i + 1}`, t, { multiline: true, rows: 2, wide: true })),
    ...b.groups.map((g, gi) => el('div', { className: 'adm-row-card' }, [
      field(`k-gi-${gi}`, `Group ${gi + 1} icon`, g.icon),
      field(`k-gt-${gi}`, `Group ${gi + 1} title`, g.title),
      ...g.items.map((t, ii) => field(`k-gitem-${gi}-${ii}`, `Item ${ii + 1}`, t, { wide: true })),
    ])),
  );
}

function renderProjects(row) {
  const b = row.body;
  const box = $('p-fields');
  box.replaceChildren(
    field('p-eyebrow', 'Eyebrow line', b.eyebrow),
    field('p-heading', 'Heading', b.heading),
    ...b.items.flatMap((it, i) => [el('p', { className: 'adm-label', textContent: `Project ${i + 1}` }),
      field(`p-label-${i}`, 'Label', it.label), field(`p-title-${i}`, 'Title', it.title), field(`p-org-${i}`, 'Organisation and dates', it.org),
      field(`p-description-${i}`, 'Description', it.description, { multiline: true, rows: 3, wide: true }),
      field(`p-result-${i}`, 'Result', it.result, { wide: true })]),
  );
}

function capIsDirty() { return sectionSaved.has('capabilities') && canonical(capFromInputs()) !== sectionSaved.get('capabilities'); }
function projIsDirty() { return sectionSaved.has('projects') && canonical(projFromInputs()) !== sectionSaved.get('projects'); }
export function contentIsDirty() { return capIsDirty() || projIsDirty() || [...roles.keys()].some(roleIsDirty); }

export async function loadSections() {
  for (const id of ['cap-status', 'prj-status']) msgOf($(id), 'Loading from CMS…');
  const { data, error } = await sb.from('sections').select('*').in('section_key', ['capabilities', 'projects']);
  if (error) {
    const text = sessionProblem(error) ? 'Your session has ended. Sign in again to load the content.' : 'Could not load from the CMS. Check your connection and try again.';
    for (const id of ['cap-status', 'prj-status']) msgOf($(id), text, 'err');
    return;
  }
  for (const row of data || []) sectionRows.set(row.section_key, row);
  if (sectionRows.has('capabilities')) {
    const row = sectionRows.get('capabilities');
    sectionSaved.set('capabilities', canonical(capForm(row.body)));
    renderCapabilities(row);
    msgOf($('cap-status'), LOADED, 'ok');
  } else msgOf($('cap-status'), 'No capabilities section exists in the CMS yet.', 'err');
  if (sectionRows.has('projects')) {
    const row = sectionRows.get('projects');
    sectionSaved.set('projects', canonical(projForm(row.body)));
    renderProjects(row);
    msgOf($('prj-status'), LOADED, 'ok');
  } else msgOf($('prj-status'), 'No projects section exists in the CMS yet.', 'err');
}

function sectionProblem(form, kind) {
  if (!form.eyebrow.trim() || !form.heading.trim()) return 'Eyebrow line and heading are required.';
  if (kind === 'capabilities') {
    if (form.intro.some(t => !t.trim())) return 'Intro paragraphs cannot be empty.';
    for (const g of form.groups) {
      if (!g.title.trim()) return 'Each group needs a title.';
      if (g.items.some(t => !t.trim())) return 'Items cannot be empty.';
    }
  } else {
    for (const it of form.items) {
      for (const k of ['label', 'title', 'org', 'description', 'result']) if (!it[k].trim()) return 'Every project field needs text.';
    }
  }
  return '';
}

async function saveSection(kind, statusId, button) {
  const row = sectionRows.get(kind);
  if (!row) return msgOf($(statusId), NOT_LOADED, 'err');
  const form = kind === 'capabilities' ? capFromInputs() : projFromInputs();
  const problem = sectionProblem(form, kind);
  if (problem) return msgOf($(statusId), problem, 'err');
  if (!(await hasSession())) return msgOf($(statusId), 'Your session has ended. Sign in again to save your edits.', 'err');
  // Keep every key the editor does not own (for example, section ordering data), and the stored item order.
  const body = kind === 'capabilities'
    ? { ...row.body, eyebrow: form.eyebrow, heading: form.heading, intro: form.intro,
        groups: row.body.groups.map((g, gi) => ({ ...g, icon: form.groups[gi].icon, title: form.groups[gi].title, items: form.groups[gi].items })) }
    : { ...row.body, eyebrow: form.eyebrow, heading: form.heading,
        items: row.body.items.map((it, i) => ({ ...it, ...form.items[i] })) };
  busyBtn(button, true, 'Save to CMS');
  msgOf($(statusId), 'Saving…');
  const { data, error } = await sb.from('sections').update({ body }).eq('id', row.id).select().single();
  busyBtn(button, false, 'Save to CMS');
  if (error) return msgOf($(statusId), saveErr(error), 'err');
  sectionRows.set(kind, data);
  sectionSaved.set(kind, canonical(kind === 'capabilities' ? capForm(data.body) : projForm(data.body)));
  msgOf($(statusId), SAVE_OK, 'ok');
}

// ---------- Wiring ----------
$('x-refresh').addEventListener('click', async () => {
  if (roles.size && [...roles.keys()].some(roleIsDirty) && !window.confirm('Reload from the CMS? Your unsaved experience edits will be lost.')) return;
  await loadExperience();
});
$('form-cap').addEventListener('submit', (e) => { e.preventDefault(); saveSection('capabilities', 'cap-status', $('cap-save')); });
$('form-prj').addEventListener('submit', (e) => { e.preventDefault(); saveSection('projects', 'prj-status', $('prj-save')); });
