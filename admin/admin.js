import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from './config.js';
import * as ops from './ops.js';
import * as media from './media.js';
import * as resume from './resume.js';
import * as insights from './insights.js';
import * as content from './content.js';
import * as publishing from './publishing.js';
import { $ } from './util.js';
import { mountPicker, isValidSocialImage, DEFAULT_SOCIAL_IMAGE } from './asset-picker.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD = 12;

// Implicit flow: sign-in and reset links return tokens in the URL, so they work on any device.
// Token validation is still performed by Supabase.
const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: { flowType: 'implicit', detectSessionInUrl: true, persistSession: true, autoRefreshToken: true },
});

ops.init(sb);
media.init(sb);
resume.init(sb);
insights.init(sb);
content.init(sb);
publishing.init(sb);

let routing = false;
let recoveryMode = false;
let currentPanel = 'overview';

const PANELS = ['overview', 'content', 'hero', 'contact', 'footer', 'achievements', 'experience', 'capabilities', 'media', 'resume', 'health', 'activity', 'analytics', 'publishing', 'settings', 'account'];

function show(view) {
  for (const v of ['signin', 'recovery', 'denied', 'dashboard']) $(`view-${v}`).hidden = v !== view;
  const inside = view === 'dashboard';
  for (const id of ['btn-menu', 'cmd-search', 'acct-wrap']) $(id).hidden = !inside;
  if (!inside) {
    closeNav();
    closeAcctMenu();
  }
}

function msg(el, text, kind = '') {
  el.textContent = text;
  el.className = `adm-msg ${kind}`.trim();
}

function busy(button, on, label) {
  button.disabled = on;
  button.textContent = on ? 'Please wait…' : label;
}

// Read an error returned by a sign-in or reset link (expired, reused or invalid).
function linkErrorFromUrl() {
  const hash = new URLSearchParams(window.location.hash.slice(1));
  const search = new URLSearchParams(window.location.search);
  const code = hash.get('error_code') || search.get('error_code');
  const desc = hash.get('error_description') || search.get('error_description') || '';
  if (!code && !hash.get('error') && !search.get('error')) return '';
  history.replaceState(null, '', window.location.pathname);
  return code === 'otp_expired'
    ? 'This link has expired or was already used. Request a new one below.'
    : `Sign-in did not complete${desc ? `: ${desc.replace(/\+/g, ' ')}` : '.'} Request a new link below.`;
}

function passwordProblem(pw, confirm) {
  if (pw.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters.`;
  if (confirm !== undefined && pw !== confirm) return 'The two passwords do not match.';
  return '';
}

async function loadDatabaseStatus() {
  const { error, count } = await sb.from('site_settings').select('id', { count: 'exact', head: true });
  const status = $('db-status');
  if (error) {
    msg(status, 'Could not reach the database.', 'err');
    status.className = 'adm-status err';
    $('conn-indicator').textContent = 'Database: error';
  } else {
    status.textContent = `Connected. Settings rows visible to you: ${count ?? 0}.`;
    status.className = 'adm-status ok';
    $('conn-indicator').textContent = 'Database: connected';
  }
}

// Signed in is not enough: the database must confirm administrator status.
async function route() {
  if (routing) return;
  routing = true;
  try {
    const { data: { session } } = await sb.auth.getSession();
    if (!session) {
      recoveryMode = false;
      show('signin');
      stopIdle();
      if (takeExpiredNotice()) {
        msg($('signin-msg'), 'Your session ended after a period without activity. Sign in again to continue.', 'err');
      }
      return;
    }
    if (recoveryMode) {
      show('recovery');
      return;
    }
    const { data: isAdmin, error } = await sb.rpc('is_admin');
    if (error || isAdmin !== true) {
      await sb.auth.signOut();
      msg($('denied-msg'), error
        ? 'Could not verify administrator access. Please try again later.'
        : 'This account is not authorised for administration.');
      show('denied');
      return;
    }
    const email = session.user.email ?? '–';
    currentEmail = session.user.email ?? '';
    $('acct-email').textContent = email;
    $('acct-email-full').textContent = email;
    $('btn-avatar').textContent = email === '–' ? 'A' : email.charAt(0).toUpperCase();
    $('menu-email').textContent = email;
    show('dashboard');
    greet();
    setPanel('overview');
    loadDatabaseStatus();
    startIdle();
  } finally {
    routing = false;
  }
}

// Password sign-in. Errors are generic so they do not reveal which addresses have accounts.
$('form-password').addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = $('inp-email').value.trim().toLowerCase();
  const password = $('inp-password').value;
  const out = $('signin-msg');
  if (!EMAIL_RE.test(email) || !password) {
    msg(out, 'Enter your email address and password.', 'err');
    return;
  }
  const button = $('btn-signin');
  busy(button, true, 'Sign in');
  const { error } = await sb.auth.signInWithPassword({ email, password });
  busy(button, false, 'Sign in');
  $('inp-password').value = '';
  setPwVisible('inp-password', false);
  if (error) {
    msg(out, /rate limit|too many/i.test(error.message)
      ? 'Too many attempts. Wait a few minutes before trying again.'
      : 'Email or password is not correct.', 'err');
  }
  // On success, the onAuthStateChange handler routes to the dashboard.
});

// Reset email. Same message whether or not the address is authorised.
$('btn-forgot').addEventListener('click', async () => {
  const email = $('inp-email').value.trim().toLowerCase();
  const out = $('signin-msg');
  if (!EMAIL_RE.test(email)) {
    msg(out, 'Enter your email address first, then choose "Forgot password?".', 'err');
    return;
  }
  const { error } = await sb.auth.resetPasswordForEmail(email, {
    redirectTo: `${window.location.origin}/admin/`,
  });
  if (error && /rate limit|too many/i.test(error.message)) {
    msg(out, 'Too many requests. Wait a few minutes before requesting another email.', 'err');
    return;
  }
  msg(out, 'If this address is authorised, a password reset link has been sent.', 'ok');
});

// Sign-in link option (backup, works on any device).
$('btn-link').addEventListener('click', () => {
  $('form-password').hidden = true;
  $('form-link').hidden = false;
  msg($('signin-msg'), '');
});

$('btn-back-pw').addEventListener('click', () => {
  $('form-link').hidden = true;
  $('form-password').hidden = false;
  msg($('signin-msg'), '');
});

$('form-link').addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = $('inp-email').value.trim().toLowerCase();
  const out = $('signin-msg');
  if (!EMAIL_RE.test(email)) {
    msg(out, 'Enter your email address in the field above first.', 'err');
    return;
  }
  const button = $('btn-send-link');
  busy(button, true, 'Send sign-in link');
  const { error } = await sb.auth.signInWithOtp({
    email,
    options: { shouldCreateUser: false, emailRedirectTo: `${window.location.origin}/admin/` },
  });
  busy(button, false, 'Send sign-in link');
  if (error && /rate limit|too many/i.test(error.message)) {
    msg(out, 'Too many requests. Wait a few minutes before requesting another link.', 'err');
    return;
  }
  if (error && !/signups? not allowed|user not found/i.test(error.message)) {
    msg(out, 'Something went wrong sending the link. Please try again.', 'err');
    return;
  }
  msg(out, 'If this address is authorised, a sign-in link has been sent.', 'ok');
  button.disabled = true;
  setTimeout(() => { button.disabled = false; }, 30000);
});

// Choose a new password after following a reset link.
$('form-recovery').addEventListener('submit', async (e) => {
  e.preventDefault();
  const pw = $('inp-new-pw').value;
  const pw2 = $('inp-new-pw2').value;
  const out = $('recovery-msg');
  const problem = passwordProblem(pw, pw2);
  if (problem) {
    msg(out, problem, 'err');
    return;
  }
  const button = $('btn-recovery');
  busy(button, true, 'Save password');
  const { error } = await sb.auth.updateUser({ password: pw });
  busy(button, false, 'Save password');
  if (error) {
    msg(out, 'Could not save the password. Try the reset link again.', 'err');
    return;
  }
  $('inp-new-pw').value = '';
  $('inp-new-pw2').value = '';
  setPwVisible('inp-new-pw', false);
  setPwVisible('inp-new-pw2', false);
  recoveryMode = false;
  msg(out, '');
  route();
});

// Password change. The current password is verified first. The new password is saved only when
// Save password is clicked, and it is never stored in browser storage, a table or a log.
const PW_MIN = 12;
let currentEmail = '';
let suppressAuthRoute = false;   // the password check signs in again; that must not re-route the dashboard

function passwordRule(pw, current) {
  if (pw.length < PW_MIN) return `Use at least ${PW_MIN} characters.`;
  if (pw.length > 128) return 'Use 128 characters or fewer.';
  if (!/[A-Za-z]/.test(pw) || !/[0-9]/.test(pw)) return 'Use at least one letter and one number.';
  if (pw === current) return 'The new password must be different from the current password.';
  return '';
}

function syncPwForm() {
  const cur = $('inp-cur-pw').value;
  const pw = $('inp-set-pw').value;
  const pw2 = $('inp-set-pw2').value;
  const mismatch = pw2.length > 0 && pw !== pw2;
  $('set-pw-match').hidden = !mismatch;
  const rule = pw.length ? passwordRule(pw, cur) : '';
  $('set-pw-rule').textContent = rule || 'At least 12 characters, with a letter and a number.';
  $('btn-set-pw').disabled = !(cur && pw && pw2 && !mismatch && !rule) || suppressAuthRoute;
}

function clearPwForm() {
  for (const id of ['inp-cur-pw', 'inp-set-pw', 'inp-set-pw2']) {
    $(id).value = '';
    setPwVisible(id, false);
  }
  syncPwForm();
}

$('form-set-pw').addEventListener('input', syncPwForm);

$('form-set-pw').addEventListener('submit', async (e) => {
  e.preventDefault();
  const out = $('set-pw-msg');
  const cur = $('inp-cur-pw').value;
  const pw = $('inp-set-pw').value;
  const pw2 = $('inp-set-pw2').value;
  if (!cur) { msg(out, 'Enter your current password.', 'err'); return; }
  const rule = passwordRule(pw, cur);
  if (rule) { msg(out, rule, 'err'); return; }
  if (pw !== pw2) { msg(out, 'The two new passwords do not match.', 'err'); return; }
  const button = $('btn-set-pw');
  busy(button, true, 'Save password');
  suppressAuthRoute = true;
  try {
    const { error: verifyError } = await sb.auth.signInWithPassword({ email: currentEmail, password: cur });
    if (verifyError) {
      msg(out, 'Could not verify the current password. Check it and try again.', 'err');
      return;
    }
    const { error } = await sb.auth.updateUser({ password: pw });
    if (error) {
      msg(out, 'The password was not changed. Try again.', 'err');
      return;
    }
    clearPwForm();
    msg(out, 'Password changed. Use the new password the next time you sign in.', 'ok');
  } finally {
    suppressAuthRoute = false;
    busy(button, false, 'Save password');
    syncPwForm();
  }
});


// Show or hide a password field, and keep the button label and icon in step.
function setPwVisible(id, visible) {
  const input = $(id);
  input.type = visible ? 'text' : 'password';
  const btn = document.querySelector(`.adm-eye[data-for="${id}"]`);
  if (!btn) return;
  btn.setAttribute('aria-pressed', String(visible));
  btn.setAttribute('aria-label', visible ? 'Hide password' : 'Show password');
  btn.querySelector('.eye-on').hidden = visible;
  btn.querySelector('.eye-off').hidden = !visible;
}

document.querySelectorAll('.adm-eye').forEach((btn) => {
  btn.addEventListener('click', () => {
    const id = btn.dataset.for;
    setPwVisible(id, $(id).type === 'password');
    $(id).focus();
  });
});

const signOut = async () => { await sb.auth.signOut(); };
$('btn-settings-signout').addEventListener('click', signOut);

$('btn-denied-back').addEventListener('click', () => {
  show('signin');
  msg($('signin-msg'), '');
});

sb.auth.onAuthStateChange((event) => {
  if (suppressAuthRoute) return;
  if (event === 'PASSWORD_RECOVERY') {
    recoveryMode = true;
    route();
  } else if (event === 'SIGNED_IN' || event === 'SIGNED_OUT') {
    route();
  }
});

// ---------- Dashboard shell: navigation, drawer, search, theme, greeting ----------

function greet() {
  const h = new Date().getHours();
  const part = h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  $('dash-title').textContent = `${part}, Mohamed`;
  $('today').textContent = new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}

function setPanel(name) {
  if (!PANELS.includes(name)) name = 'overview';
  if (name !== currentPanel && currentPanel === 'hero' && heroIsDirty()
      && !window.confirm('Leave without saving your hero edits? They are not saved to the CMS yet.')) {
    return;
  }
  if (name !== currentPanel && (currentPanel === 'experience' || currentPanel === 'capabilities') && content.contentIsDirty()
      && !window.confirm('Leave without saving your edits? They are not saved to the CMS yet.')) {
    return;
  }
  if (name !== currentPanel && currentPanel === 'achievements' && achAnyDirty()
      && !window.confirm('Leave without saving your achievement edits? They are not saved to the CMS yet.')) {
    return;
  }
  if (name === 'publishing') publishing.load();
  currentPanel = name;
  for (const p of PANELS) {
    const node = $(`panel-${p}`);
    if (node) node.hidden = p !== name;
  }
  document.querySelectorAll('.adm-side .adm-navbtn').forEach((b) => {
    const on = b.dataset.panel === name;
    b.classList.toggle('on', on);
    b.setAttribute('aria-current', on ? 'page' : 'false');
  });
  closeNav();
  if (name === 'overview') ops.loadOverview();
  if (name === 'hero') loadHero();
  if (name === 'contact' || name === 'footer') loadSite();
  if (name === 'achievements') loadAchievements();
  if (name === 'experience') content.loadExperience();
  if (name === 'capabilities') content.loadSections();
  if (name === 'media') media.load();
  if (name === 'resume') resume.load();
  if (name === 'health') ops.runChecks();
  if (name === 'activity') ops.loadActivity();
  if (name === 'analytics') insights.load();
}

// Any element with data-panel navigates (sidebar, overview shortcuts, content list).
document.querySelectorAll('[data-panel]').forEach((b) => {
  b.addEventListener('click', () => setPanel(b.dataset.panel));
});

// Mobile drawer
const side = $('side-nav');
const scrim = $('scrim');
function openNav() {
  side.classList.add('open');
  scrim.hidden = false;
  $('btn-menu').setAttribute('aria-expanded', 'true');
}
function closeNav() {
  side.classList.remove('open');
  scrim.hidden = true;
  $('btn-menu').setAttribute('aria-expanded', 'false');
}
$('btn-menu').addEventListener('click', () => (side.classList.contains('open') ? closeNav() : openNav()));
scrim.addEventListener('click', closeNav);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeNav(); });

// Page search: Enter opens the first matching page.
$('cmd-search').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  const q = e.target.value.trim().toLowerCase();
  if (!q) return;
  const match = [...document.querySelectorAll('.adm-side .adm-navbtn')]
    .find((b) => b.textContent.trim().toLowerCase().includes(q));
  if (match) {
    e.target.value = '';
    setPanel(match.dataset.panel);
  }
});


// Theme: follows the system until the administrator chooses. Stored on this device only,
// under its own key, so it is independent of the public site's theme.
const THEME_KEY = 'adm-theme';
const systemDark = window.matchMedia('(prefers-color-scheme: dark)');
function savedTheme() {
  try {
    const v = localStorage.getItem(THEME_KEY);
    return v === 'light' || v === 'dark' ? v : null;
  } catch { return null; }
}
function effectiveTheme() {
  return savedTheme() ?? (systemDark.matches ? 'dark' : 'light');
}
function renderTheme() {
  const saved = savedTheme();
  if (saved) document.documentElement.setAttribute('data-theme', saved);
  else document.documentElement.removeAttribute('data-theme');
  const pill = $('thm');
  const current = effectiveTheme();
  pill.classList.toggle('is-light', current === 'light');
  pill.setAttribute('aria-label', current === 'light' ? 'Switch to dark theme' : 'Switch to light theme');
}
function toggleTheme() {
  const next = effectiveTheme() === 'light' ? 'dark' : 'light';
  try { localStorage.setItem(THEME_KEY, next); } catch { /* storage unavailable: applies for this visit */ }
  renderTheme();
}
$('thm').addEventListener('click', toggleTheme);
$('thm').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    toggleTheme();
  }
});
systemDark.addEventListener('change', () => { if (!savedTheme()) renderTheme(); });
renderTheme();

// ---------- Hero editor (saves to the CMS hero record) ----------

const HERO_MAX = { name: 80, eyebrow: 120, role_line: 200, positioning: 400, proof_line: 400, credibility_line: 160, quote: 300 };
const KIND_TEXT = { anchor: 'Section link', resume: 'Resume viewer', external: 'External link' };
let heroSaved = null;

function heroEl(tag, props = {}, children = []) {
  const n = document.createElement(tag);
  Object.assign(n, props);
  for (const c of children) n.append(c);
  return n;
}

function textField(id, label, value, max, multiline = false) {
  const input = heroEl(multiline ? 'textarea' : 'input', { id, value: multiline ? '' : value, maxLength: max, className: `adm-input${multiline ? ' adm-textarea' : ''}` });
  if (multiline) input.value = value;
  if (!multiline) input.type = 'text';
  return heroEl('div', { className: 'adm-field' }, [heroEl('label', { className: 'adm-label', htmlFor: id, textContent: label }), input]);
}

function renderHeroRows(p) {
  const cta = $('h-cta');
  cta.replaceChildren(...p.cta_buttons.map((b, i) => heroEl('div', { className: 'adm-row-card' }, [
    heroEl('p', { className: 'adm-note', textContent: `Button ${i + 1} · ${KIND_TEXT[b.kind] || b.kind}` }),
    heroEl('div', { className: 'adm-row' }, [
      textField(`h-cta-${i}-label`, 'Label', b.label, 60),
      b.kind === 'resume'
        ? heroEl('div', { className: 'adm-field' }, [heroEl('span', { className: 'adm-label', textContent: 'Destination (fixed)' }), heroEl('p', { className: 'adm-readonly', textContent: 'Opens the Resume viewer' })])
        : textField(`h-cta-${i}-href`, b.kind === 'anchor' ? 'Section (starts with #)' : 'Destination (https://)', b.href, 200),
    ]),
  ])));

  $('h-metrics').replaceChildren(...p.metrics_strip.map((m, i) => heroEl('div', { className: 'adm-row' }, [
    textField(`h-m-${i}-value`, `Metric ${i + 1} value`, m.value, 40),
    textField(`h-m-${i}-label`, `Metric ${i + 1} label`, m.label, 40),
  ])));

  $('h-stats').replaceChildren(...p.stats.map((s, i) => heroEl('div', { className: 'adm-row' }, [
    textField(`h-s-${i}-value`, `Counter ${i + 1} number`, s.value, 6),
    textField(`h-s-${i}-suffix`, 'Suffix', s.suffix, 12),
    textField(`h-s-${i}-label`, 'Label', s.label, 60),
  ])));
}

function heroToPayload(row) {
  return {
    name: row.name, eyebrow: row.eyebrow ?? '', role_line: row.role_line, positioning: row.positioning,
    proof_line: row.proof_line ?? '', credibility_line: row.credibility_line, quote: row.quote ?? '',
    cta_buttons: row.cta_buttons || [], metrics_strip: row.metrics_strip || [], stats: row.stats || [],
  };
}

function fillHero(p) {
  $('h-name').value = p.name;
  $('h-eyebrow').value = p.eyebrow;
  $('h-role').value = p.role_line;
  $('h-positioning').value = p.positioning;
  $('h-proof').value = p.proof_line;
  $('h-cred').value = p.credibility_line;
  $('h-quote').value = p.quote;
  renderHeroRows(p);
}

// Build the draft from the form. Resume buttons keep their stored destination.
function collectHero() {
  const base = heroSaved;
  return {
    name: $('h-name').value.trim(),
    eyebrow: $('h-eyebrow').value.trim(),
    role_line: $('h-role').value.trim(),
    positioning: $('h-positioning').value.trim(),
    proof_line: $('h-proof').value.trim(),
    credibility_line: $('h-cred').value.trim(),
    quote: $('h-quote').value.trim(),
    cta_buttons: base.cta_buttons.map((b, i) => ({
      kind: b.kind,
      label: ($(`h-cta-${i}-label`)?.value ?? b.label).trim(),
      href: b.kind === 'resume' ? b.href : ($(`h-cta-${i}-href`)?.value ?? b.href).trim(),
    })),
    metrics_strip: base.metrics_strip.map((_, i) => ({
      value: $(`h-m-${i}-value`).value.trim(), label: $(`h-m-${i}-label`).value.trim(),
    })),
    stats: base.stats.map((_, i) => ({
      value: $(`h-s-${i}-value`).value.trim(), suffix: $(`h-s-${i}-suffix`).value.trim(), label: $(`h-s-${i}-label`).value.trim(),
    })),
  };
}

// Mirrors the database limits. The database still enforces them on save.
function validateHero(p) {
  const req = [['name', 'Name'], ['eyebrow', 'Eyebrow line'], ['role_line', 'Role line'],
    ['positioning', 'Positioning statement'], ['credibility_line', 'Credibility line']];
  for (const [k, label] of req) {
    if (!p[k]) return `${label} is required.`;
  }
  const HERO_LABEL = { name: 'Name', eyebrow: 'Eyebrow line', role_line: 'Role line', positioning: 'Positioning statement', proof_line: 'Proof line', credibility_line: 'Credibility line', quote: 'Pull quote' };
  for (const [k, max] of Object.entries(HERO_MAX)) {
    if (p[k] && p[k].length > max) return `${HERO_LABEL[k] || k} must be ${max} characters or fewer.`;
  }
  for (const b of p.cta_buttons) {
    if (!b.label) return 'Each button needs a label.';
    if (b.label.length > 60) return 'Button labels must be 60 characters or fewer.';
    if (b.kind === 'anchor' && !/^#[a-z][a-z0-9-]*$/i.test(b.href)) return 'Section links must look like #career.';
    if (b.kind === 'external' && !/^https:\/\/\S+$/.test(b.href)) return 'External links must start with https://.';
  }
  for (const m of p.metrics_strip) {
    if (!m.value || !m.label) return 'Each metric needs a value and a label.';
    if (m.value.length > 40 || m.label.length > 40) return 'Metric values and labels must be 40 characters or fewer.';
  }
  for (const s of p.stats) {
    if (!/^\d{1,6}$/.test(s.value)) return 'Counter numbers must be whole numbers.';
    if (s.suffix.length > 12) return 'Counter suffixes must be 12 characters or fewer.';
    if (!s.label || s.label.length > 60) return 'Each counter needs a label of 60 characters or fewer.';
  }
  return '';
}

// Key-order independent serialisation. Postgres jsonb returns object keys in its own order, so a plain
// JSON.stringify comparison would report edits that were never made.
function canonicalJson(v) {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}

function heroIsDirty() {
  return heroSaved !== null && canonicalJson(collectHero()) !== canonicalJson(heroSaved);
}

function updateHeroStatus() {
  if (!heroSaved) return;
  msg($('h-status'), heroIsDirty() ? 'You have unsaved changes. They are not saved to the CMS yet.' : 'Loaded from CMS. No unsaved changes.', heroIsDirty() ? '' : 'ok');
}

async function loadHero() {
  msg($('h-status'), 'Loading from CMS…');
  const { data, error } = await sb.from('hero').select('*').eq('id', 1).maybeSingle();
  if (error) {
    console.error(error);
    msg($('h-status'), isSessionError(error)
      ? 'Your session has ended. Sign in again to load the hero content.'
      : 'Could not load from the CMS. Check your connection and try again.', 'err');
    return;
  }
  if (!data) {
    msg($('h-status'), 'No hero record exists in the CMS yet. The initial content seed has not been run.', 'err');
    return;
  }
  heroSaved = heroToPayload(data);
  fillHero(heroSaved);
  updateHeroStatus();
  updateHeroCompleteness(heroSaved);
}

// Completeness counts only: how many fields of the saved CMS record are filled. No percentage is invented.
const HERO_REQUIRED = ['name', 'eyebrow', 'role_line', 'positioning', 'credibility_line'];
const HERO_OPTIONAL = ['proof_line', 'quote'];
function updateHeroCompleteness(p) {
  const filled = (keys) => keys.filter((k) => (p[k] ?? '').trim() !== '').length;
  $('hc-required').textContent = `${filled(HERO_REQUIRED)} of ${HERO_REQUIRED.length}`;
  $('hc-optional').textContent = `${filled(HERO_OPTIONAL)} of ${HERO_OPTIONAL.length}`;
}

// Expired or invalid JWT, as reported by PostgREST.
function isSessionError(error) {
  return ['PGRST301', 'PGRST303'].includes(error?.code) || /jwt|expired/i.test(error?.message || '');
}

function saveErrorText(error) {
  console.error(error);
  if (isSessionError(error)) return 'Your session has expired. Your edits are still on screen. Sign in again, then save.';
  if (error.code === '23514') return 'One value is outside the allowed limits. Check the fields and try again.';
  if (error.code === '42501') return 'You are not authorised to save. Sign in again.';
  if (error.code === 'PGRST116') return 'No hero record was updated. Reload the panel and try again.';
  return 'Could not save to the CMS. Your edits are still on screen. Try again.';
}

$('form-hero').addEventListener('input', updateHeroStatus);

let heroSaving = false;

$('form-hero').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (heroSaving) return;
  if (!heroSaved) {
    msg($('h-msg'), 'The hero content has not loaded. Reload the panel before saving.', 'err');
    return;
  }
  const payload = collectHero();
  const problem = validateHero(payload);
  if (problem) {
    msg($('h-msg'), problem, 'err');
    return;
  }
  const { data: { session } } = await sb.auth.getSession();
  if (!session) {
    msg($('h-msg'), 'Your session has ended. Sign in again to save your edits.', 'err');
    return;
  }
  heroSaving = true;
  const button = $('h-save');
  busy(button, true, 'Save to CMS');
  msg($('h-msg'), 'Saving…');
  const { data, error } = await sb.from('hero').update(payload).eq('id', 1).select().single();
  heroSaving = false;
  busy(button, false, 'Save to CMS');
  if (error) {
    msg($('h-msg'), saveErrorText(error), 'err');
    return;
  }
  heroSaved = heroToPayload(data);
  fillHero(heroSaved);
  updateHeroCompleteness(heroSaved);
  msg($('h-msg'), 'Saved to CMS. The public website has not changed.', 'ok');
  updateHeroStatus();
});

$('h-discard').addEventListener('click', async () => {
  msg($('h-msg'), '');
  await loadHero();
});

// Warn before leaving the page with unsaved hero edits.
window.addEventListener('beforeunload', (e) => {
  if (heroIsDirty()) {
    e.preventDefault();
    e.returnValue = '';
  }
});

// ---------- Contact, footer and search editor (site_settings, row 1) ----------
// Saves to the CMS record. The public website does not change until a publishing step is available.

const SITE_FIELDS = {
  contact: [
    { key: 'phone_primary', label: 'Primary phone (India)', max: 40, required: true, phone: true },
    { key: 'phone_secondary', label: 'Secondary phone (Kenya)', max: 40, phone: true },
    { key: 'email', label: 'Email address', max: 120, required: true, email: true },
    { key: 'location', label: 'Location line', max: 160, required: true },
    { key: 'linkedin_url', label: 'LinkedIn URL', max: 200, url: true },
    { key: 'whatsapp_url', label: 'WhatsApp URL (primary)', max: 200, url: true },
    { key: 'kenya_whatsapp_url', label: 'WhatsApp URL (Kenya)', max: 200, url: true },
  ],
  footer: [
    { key: 'footer_position', label: 'Footer position line', max: 200 },
    { key: 'footer_location', label: 'Footer location line', max: 160 },
    { key: 'footer_copyright', label: 'Footer copyright line', max: 200 },
    { key: 'copyright_year', label: 'Copyright year', max: 4, year: true },
    { key: 'seo_title', label: 'Search title', max: 70, required: true },
    { key: 'seo_description', label: 'Search description', max: 160, required: true },
    { key: 'og_title', label: 'Sharing title', max: 70 },
    { key: 'og_description', label: 'Sharing description', max: 200 },
    { key: 'og_url', label: 'Sharing URL', max: 200, url: true },
    { key: 'og_image_alt', label: 'Sharing image description', max: 200 },
    { key: 'og_image_path', label: 'Sharing image', max: 200, required: true, asset: true },
    { key: 'canonical_url', label: 'Canonical URL', max: 200, url: true },
    { key: 'twitter_card', label: 'Card type', select: ['summary', 'summary_large_image'] },
    { key: 'twitter_image_alt', label: 'Card image description', max: 200 },
  ],
};
const SITE_ALL = [...SITE_FIELDS.contact, ...SITE_FIELDS.footer];
let siteSaved = null;      // saved values as strings (null shown as empty)
let siteSaving = false;

function siteInputId(key) { return `s-${key}`; }

// Sharing image: the value is a repository path. Library images are copied into the site when a publish is approved.
function socialImageField(f) {
  const hidden = heroEl('input', { id: siteInputId(f.key), type: 'hidden' });
  const current = heroEl('p', { className: 'adm-note', id: 's-og-current' });
  const picker = heroEl('div', { id: 's-og-picker', hidden: true });
  const chooseBtn = heroEl('button', { type: 'button', className: 'adm-btn ghost', style: 'width:auto;margin:0', textContent: 'Choose from media library' });
  const defaultBtn = heroEl('button', { type: 'button', className: 'adm-btn ghost', style: 'width:auto;margin:0', textContent: 'Use the default image' });
  const setValue = (path) => { hidden.value = path; refreshSocialImageLabel(); picker.hidden = true; };
  chooseBtn.addEventListener('click', async () => {
    picker.hidden = !picker.hidden;
    if (!picker.hidden) await mountPicker(sb, picker, (path) => setValue(path));
  });
  defaultBtn.addEventListener('click', () => setValue(DEFAULT_SOCIAL_IMAGE));
  return heroEl('div', { className: 'adm-field' }, [
    heroEl('span', { className: 'adm-label', textContent: f.label }),
    current, hidden,
    heroEl('div', { className: 'adm-actions' }, [chooseBtn, defaultBtn]),
    picker,
  ]);
}

function refreshSocialImageLabel() {
  const node = document.getElementById('s-og-current');
  const input = document.getElementById(siteInputId('og_image_path'));
  if (node && input) node.textContent = `Current image: ${input.value || 'not set'}`;
}

// Build the form from one saved row. Null becomes an empty string, so the dirty check compares like with like.
function siteToForm(row) {
  return Object.fromEntries(SITE_ALL.map(f => [f.key, row[f.key] === null || row[f.key] === undefined ? '' : String(row[f.key])]));
}

function renderSiteFields(group, containerId) {
  const box = $(containerId);
  box.replaceChildren(...SITE_FIELDS[group].map(f => {
    if (f.asset) return socialImageField(f);
    if (f.select) {
      const sel = heroEl('select', { id: siteInputId(f.key), className: 'adm-input' });
      for (const opt of f.select) sel.append(heroEl('option', { value: opt, textContent: opt }));
      return heroEl('div', { className: 'adm-field' }, [heroEl('label', { className: 'adm-label', htmlFor: siteInputId(f.key), textContent: f.label }), sel]);
    }
    const input = heroEl('input', { id: siteInputId(f.key), className: 'adm-input', type: 'text', maxLength: f.max });
    return heroEl('div', { className: 'adm-field' }, [heroEl('label', { className: 'adm-label', htmlFor: siteInputId(f.key), textContent: f.label }), input]);
  }));
}

function fillSite(form) {
  for (const f of SITE_ALL) $(siteInputId(f.key)).value = form[f.key] ?? '';
  refreshSocialImageLabel();
}

function collectSite() {
  return Object.fromEntries(SITE_ALL.map(f => [f.key, ($(siteInputId(f.key))?.value ?? '').trim()]));
}

function siteIsDirty() {
  return siteSaved !== null && canonicalJson(collectSite()) !== canonicalJson(siteSaved);
}

function updateSiteStatus() {
  if (!siteSaved) return;
  for (const id of ['c-status', 'f-status']) {
    msg($(id), siteIsDirty() ? 'You have unsaved changes. They are not saved to the CMS yet.' : 'Loaded from CMS. No unsaved changes.', siteIsDirty() ? '' : 'ok');
  }
}

// Returns the first problem, or ''. Mirrors the database limits and adds format checks.
function validateSite(form, group) {
  const fields = SITE_FIELDS[group] || SITE_ALL;
  for (const f of fields) {
    const v = form[f.key] ?? '';
    if (f.required && !v) return `${f.label} is required.`;
    if (v && f.max && v.length > f.max) return `${f.label} must be ${f.max} characters or fewer.`;
    if (v && f.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return `${f.label} must look like name@example.com.`;
    if (v && f.phone && !/^\+?[0-9][0-9 ()-]{5,39}$/.test(v)) return `${f.label} must be a phone number (digits, spaces, brackets or dashes; may start with +).`;
    if (v && f.url && !/^https:\/\/\S+$/.test(v)) return `${f.label} must start with https://.`;
    if (v && f.year && !/^\d{4}$/.test(v)) return `${f.label} must be a four-digit year.`;
    if (v && f.year && (Number(v) < 2020 || Number(v) > 2100)) return `${f.label} must be between 2020 and 2100.`;
    if (f.select && v && !f.select.includes(v)) return `${f.label} must be one of the listed options.`;
    if (f.asset && v && !isValidSocialImage(v)) return `${f.label} must be the default image or an image chosen from the library.`;
  }
  return '';
}

// Converts the form to database values. Blank optional text becomes null; the year becomes a number.
function sitePayload(form, group) {
  const fields = SITE_FIELDS[group];
  return Object.fromEntries(fields.map(f => {
    const v = form[f.key] ?? '';
    if (f.year) return [f.key, v === '' ? null : Number(v)];
    if (v === '' && !f.required) return [f.key, null];
    return [f.key, v];
  }));
}

function siteLoadErrorText(error) {
  console.error(error);
  if (isSessionError(error)) return 'Your session has ended. Sign in again to load the content.';
  return 'Could not load from the CMS. Check your connection and try again.';
}

async function loadSite() {
  msg($('c-status'), 'Loading from CMS…');
  msg($('f-status'), 'Loading from CMS…');
  const { data, error } = await sb.from('site_settings').select('*').eq('id', 1).maybeSingle();
  if (error) {
    msg($('c-status'), siteLoadErrorText(error), 'err');
    msg($('f-status'), siteLoadErrorText(error), 'err');
    return;
  }
  if (!data) {
    msg($('c-status'), 'No site settings record exists in the CMS yet. The initial content seed has not been run.', 'err');
    msg($('f-status'), 'No site settings record exists in the CMS yet. The initial content seed has not been run.', 'err');
    return;
  }
  siteSaved = siteToForm(data);
  fillSite(siteSaved);
  updateSiteStatus();
}

async function saveSite(group, statusId, button) {
  if (siteSaving) return;
  if (!siteSaved) {
    msg($(statusId), 'The content has not loaded. Reload the panel before saving.', 'err');
    return;
  }
  const form = collectSite();
  const problem = validateSite(form, group);
  if (problem) {
    msg($(statusId), problem, 'err');
    return;
  }
  const { data: { session } } = await sb.auth.getSession();
  if (!session) {
    msg($(statusId), 'Your session has ended. Sign in again to save your edits.', 'err');
    return;
  }
  siteSaving = true;
  busy(button, true, 'Save to CMS');
  msg($(statusId), 'Saving…');
  // Only this group's fields are sent. Other site settings are left untouched.
  const payload = sitePayload(form, group);
  const { data, error } = await sb.from('site_settings').update(payload).eq('id', 1).select().single();
  siteSaving = false;
  busy(button, false, 'Save to CMS');
  if (error) {
    msg($(statusId), saveErrorText(error), 'err');
    return;
  }
  // Refresh the saved snapshot for this group only, keeping unsaved edits in the other group.
  const savedForm = siteToForm(data);
  for (const f of SITE_FIELDS[group]) siteSaved[f.key] = savedForm[f.key];
  for (const f of SITE_FIELDS[group]) $(siteInputId(f.key)).value = savedForm[f.key];
  updateSiteStatus();
  msg($(statusId), 'Saved to CMS. The public website has not changed.', 'ok');
}

renderSiteFields('contact', 'c-fields');
renderSiteFields('footer', 'f-fields');
$('form-contact').addEventListener('input', updateSiteStatus);
$('form-footer').addEventListener('input', updateSiteStatus);
$('form-contact').addEventListener('submit', (e) => { e.preventDefault(); saveSite('contact', 'c-status', $('c-save')); });
$('form-footer').addEventListener('submit', (e) => { e.preventDefault(); saveSite('footer', 'f-status', $('f-save')); });

// ---------- Achievements editor (existing rows only; no create or delete) ----------
// Saves to the CMS record. Rows with formatted detail (bold parts) are read-only so their formatting is never lost.

const ACH_CATEGORIES = ['performance', 'impact'];
const achSaved = new Map();   // id -> saved form values
let achRows = [];

function achDetailEditable(row) {
  const segs = row.detail_segments;
  return Array.isArray(segs) && segs.length === 1 && segs[0].strong === false && segs[0].text === row.detail;
}

function achToForm(row) {
  return {
    headline: row.headline ?? '', category: row.category ?? 'performance',
    metric_value: row.metric_value ?? '', metric_label: row.metric_label ?? '',
    sort_order: String(row.sort_order ?? 0), is_visible: row.is_visible === true ? 'yes' : 'no',
    detail: achDetailEditable(row) ? row.detail : '',
  };
}

function achCollect(id) {
  const g = (k) => $(`a-${k}-${id}`);
  return {
    headline: g('headline').value.trim(), category: g('category').value,
    metric_value: g('metric_value').value.trim(), metric_label: g('metric_label').value.trim(),
    sort_order: g('sort_order').value.trim(), is_visible: g('is_visible').checked ? 'yes' : 'no',
    detail: g('detail') ? g('detail').value.trim() : '',
  };
}

function achIsDirty(id) {
  return achSaved.has(id) && canonicalJson(achCollect(id)) !== canonicalJson(achSaved.get(id));
}

function achAnyDirty() {
  return [...achSaved.keys()].some(achIsDirty);
}

function achValidate(form, row) {
  if (!form.headline) return 'Headline is required.';
  if (form.headline.length > 200) return 'Headline must be 200 characters or fewer.';
  if (!ACH_CATEGORIES.includes(form.category)) return 'Category must be performance or impact.';
  if (form.metric_value.length > 40) return 'Metric value must be 40 characters or fewer.';
  if (form.metric_label.length > 40) return 'Metric label must be 40 characters or fewer.';
  if (!/^\d{1,3}$/.test(form.sort_order) || Number(form.sort_order) > 999) return 'Sort order must be a whole number from 0 to 999.';
  if (achDetailEditable(row) && !form.detail) return 'Detail text cannot be empty.';
  return '';
}

function achPayload(form, row) {
  const payload = {
    headline: form.headline, category: form.category,
    metric_value: form.metric_value === '' ? null : form.metric_value,
    metric_label: form.metric_label === '' ? null : form.metric_label,
    sort_order: Number(form.sort_order), is_visible: form.is_visible === 'yes',
  };
  if (achDetailEditable(row) && form.detail !== row.detail) {
    payload.detail = form.detail;
    payload.detail_segments = [{ text: form.detail, strong: false }];
  }
  return payload;
}

function achCard(row) {
  const id = row.id;
  const form = achToForm(row);
  const field = (k, label, extra = {}) => {
    const input = heroEl(extra.tag || 'input', { id: `a-${k}-${id}`, className: 'adm-input', ...(extra.props || {}) });
    if (extra.tag !== 'select') input.value = form[k];
    return heroEl('div', { className: 'adm-field' }, [heroEl('label', { className: 'adm-label', htmlFor: `a-${k}-${id}`, textContent: label }), input]);
  };
  const cat = heroEl('select', { id: `a-category-${id}`, className: 'adm-input' });
  for (const c of ACH_CATEGORIES) cat.append(heroEl('option', { value: c, textContent: c, selected: c === form.category }));
  const vis = heroEl('input', { id: `a-is_visible-${id}`, type: 'checkbox', checked: form.is_visible === 'yes' });
  const detailBlock = achDetailEditable(row)
    ? heroEl('div', { className: 'adm-field adm-wide' }, [heroEl('label', { className: 'adm-label', htmlFor: `a-detail-${id}`, textContent: 'Detail' }),
        Object.assign(heroEl('textarea', { id: `a-detail-${id}`, className: 'adm-input adm-textarea', rows: 3 }), { value: form.detail })])
    : heroEl('div', { className: 'adm-field adm-wide' }, [heroEl('span', { className: 'adm-label', textContent: 'Detail (formatted)' }),
        heroEl('p', { className: 'adm-readonly', textContent: `${row.detail} Formatting in this text is kept as stored; edit it in the database.` })]);
  const saveBtn = heroEl('button', { className: 'adm-btn', type: 'button', id: `a-save-${id}`, textContent: 'Save to CMS' });
  const status = heroEl('p', { className: 'adm-msg', id: `a-msg-${id}`, role: 'status' });
  saveBtn.addEventListener('click', () => saveAch(id, saveBtn, status));
  return heroEl('article', { className: 'adm-card', id: `a-card-${id}` }, [
    heroEl('p', { className: 'adm-note', textContent: `${row.category} · ${row.id.slice(-4)}` }),
    heroEl('div', { className: 'adm-fields' }, [
      field('headline', 'Headline', { props: { maxLength: 200 } }),
      heroEl('div', { className: 'adm-field' }, [heroEl('label', { className: 'adm-label', htmlFor: `a-category-${id}`, textContent: 'Category' }), cat]),
      field('metric_value', 'Metric value', { props: { maxLength: 40 } }),
      field('metric_label', 'Metric label', { props: { maxLength: 40 } }),
      field('sort_order', 'Sort order', { props: { maxLength: 3, inputMode: 'numeric' } }),
      heroEl('div', { className: 'adm-field' }, [heroEl('label', { className: 'adm-label', htmlFor: `a-is_visible-${id}`, textContent: 'Show on website' }), vis]),
      detailBlock,
    ]),
    heroEl('div', { className: 'adm-actions' }, [saveBtn]),
    status,
  ]);
}

function renderAchievements() {
  const list = $('ach-list');
  const sorted = [...achRows].sort((a, b) => ACH_CATEGORIES.indexOf(a.category) - ACH_CATEGORIES.indexOf(b.category) || a.sort_order - b.sort_order);
  list.replaceChildren(...sorted.map(achCard));
}

async function loadAchievements() {
  msg($('ach-status'), 'Loading from CMS…');
  const { data, error } = await sb.from('achievements').select('*').order('sort_order');
  if (error) {
    msg($('ach-status'), isSessionError(error) ? 'Your session has ended. Sign in again to load the achievements.' : 'Could not load from the CMS. Check your connection and try again.', 'err');
    return;
  }
  achRows = data || [];
  achSaved.clear();
  for (const row of achRows) achSaved.set(row.id, achToForm(row));
  renderAchievements();
  msg($('ach-status'), achRows.length ? `${achRows.length} achievements loaded from CMS. No unsaved changes.` : 'No achievements exist in the CMS yet.', achRows.length ? 'ok' : 'err');
}

async function saveAch(id, button, status) {
  const row = achRows.find(r => r.id === id);
  if (!row) return;
  const form = achCollect(id);
  const problem = achValidate(form, row);
  if (problem) {
    msg(status, problem, 'err');
    return;
  }
  const { data: { session } } = await sb.auth.getSession();
  if (!session) {
    msg(status, 'Your session has ended. Sign in again to save your edits.', 'err');
    return;
  }
  busy(button, true, 'Save to CMS');
  msg(status, 'Saving…');
  const { data, error } = await sb.from('achievements').update(achPayload(form, row)).eq('id', id).select().single();
  busy(button, false, 'Save to CMS');
  if (error) {
    msg(status, saveErrorText(error), 'err');
    return;
  }
  const i = achRows.findIndex(r => r.id === id);
  achRows[i] = data;
  achSaved.set(id, achToForm(data));
  msg(status, 'Saved to CMS. The public website has not changed.', 'ok');
}

$('ach-refresh').addEventListener('click', async () => {
  if (achAnyDirty() && !window.confirm('Reload from the CMS? Your unsaved achievement edits will be lost.')) return;
  await loadAchievements();
});

// ---------- Account menu (avatar): account info, account settings, sign out at the bottom ----------

const avatar = $('btn-avatar');
const acctMenu = $('acct-menu');

function openAcctMenu() {
  acctMenu.hidden = false;
  avatar.setAttribute('aria-expanded', 'true');
  $('menu-account').focus();
}

function closeAcctMenu() {
  acctMenu.hidden = true;
  avatar.setAttribute('aria-expanded', 'false');
  $('signout-confirm').hidden = true;
}

avatar.addEventListener('click', (e) => {
  e.stopPropagation();
  if (acctMenu.hidden) openAcctMenu();
  else closeAcctMenu();
});
document.addEventListener('click', (e) => {
  if (!acctMenu.hidden && !$('acct-wrap').contains(e.target)) closeAcctMenu();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !acctMenu.hidden) {
    closeAcctMenu();
    avatar.focus();
  }
});
$('menu-account').addEventListener('click', () => {
  closeAcctMenu();
  setPanel('account');
});
// Sign out is a two-step action: the menu asks for confirmation before ending the session.
$('btn-signout').addEventListener('click', () => {
  $('signout-confirm').hidden = false;
  $('signout-yes').focus();
});
$('signout-no').addEventListener('click', () => {
  $('signout-confirm').hidden = true;
  $('btn-signout').focus();
});
$('signout-yes').addEventListener('click', () => {
  closeAcctMenu();
  signOut();
});

// ---------- Inactivity: sign out after 15 minutes without genuine activity; warn at 13 minutes ----------

const IDLE_MS = 15 * 60 * 1000;
const WARN_MS = 2 * 60 * 1000;
const ACTIVITY_KEY = 'adm-last-activity';   // shared by every tab of this browser
const EXPIRED_KEY = 'adm-expired';          // one-time notice on the sign-in screen
let lastActivity = Date.now();
let lastWrite = 0;
let idleTimer = null;
let idleOn = false;

function lastKnownActivity() {
  let shared = 0;
  try { shared = Number(localStorage.getItem(ACTIVITY_KEY)) || 0; } catch { /* storage unavailable */ }
  return Math.max(lastActivity, shared);
}

// Only genuine input calls this. Timers and polling never do.
function recordActivity(e) {
  if (!idleOn) return;
  // Input inside the warning is handled by its own buttons and must not dismiss it by accident.
  if (e && $('idle-modal').contains(e.target)) return;
  const now = Date.now();
  lastActivity = now;
  if (now - lastWrite > 5000) {
    lastWrite = now;
    try { localStorage.setItem(ACTIVITY_KEY, String(now)); } catch { /* ignore */ }
  }
  hideWarning();
}

function showWarning(msLeft, mode, hasEdits) {
  const modal = $('idle-modal');
  const wasHidden = modal.hidden;
  modal.hidden = false;
  $('idle-secs').textContent = String(Math.max(0, Math.ceil(msLeft / 1000)));
  if (mode === 'discard') {
    $('idle-msg').textContent = 'Signing out will discard your unsaved Hero edits. Save them to the CMS, or stay signed in to keep working.';
    $('idle-lead').textContent = 'You will be signed out automatically in';
  } else if (hasEdits) {
    $('idle-msg').textContent = 'You have been inactive for a while, and there are unsaved Hero edits.';
    $('idle-lead').textContent = 'The discard warning appears in';
  } else {
    $('idle-msg').textContent = 'You have been inactive for a while.';
    $('idle-lead').textContent = 'You will be signed out in';
  }
  $('idle-pending').hidden = true;
  $('idle-out').textContent = hasEdits ? 'Sign out and discard changes' : 'Sign out now';
  if (wasHidden) $('idle-stay').focus();
}

function hideWarning() {
  $('idle-modal').hidden = true;
}

// Sequence. Without unsaved edits: warning at 13 minutes, sign-out at 15.
// With unsaved Hero edits: warning at 13, discard warning at 15, automatic sign-out at 17.
function checkIdle() {
  if (!idleOn) return;
  // A genuine upload in progress holds the timeout. The hold ends when the upload completes or fails.
  if (media.isBusy() || resume.isBusy()) {
    recordActivity();
    return;
  }
  const last = lastKnownActivity();
  const idle = Date.now() - last;
  const hasEdits = heroIsDirty();
  if (idle < IDLE_MS - WARN_MS) {
    hideWarning();
    return;
  }
  if (!hasEdits) {
    if (idle < IDLE_MS) showWarning(IDLE_MS - idle, 'idle', false);
    else expireSession();
    return;
  }
  if (idle < IDLE_MS) {
    showWarning(IDLE_MS - idle, 'idle', true);
    return;
  }
  const finalAt = last + IDLE_MS + WARN_MS;
  if (Date.now() >= finalAt) {
    expireSession();
    return;
  }
  showWarning(finalAt - Date.now(), 'discard', true);
}

async function expireSession() {
  stopIdle();
  try { sessionStorage.setItem(EXPIRED_KEY, '1'); } catch { /* ignore */ }
  // Clears the local Supabase session. The SIGNED_OUT event then returns to the sign-in screen.
  await sb.auth.signOut();
}

function takeExpiredNotice() {
  try {
    const flagged = sessionStorage.getItem(EXPIRED_KEY) === '1';
    sessionStorage.removeItem(EXPIRED_KEY);
    return flagged;
  } catch { return false; }
}

function startIdle() {
  if (idleOn) return;
  idleOn = true;
  recordActivity();
  idleTimer = setInterval(checkIdle, 1000);   // reads timestamps only; it does not count as activity
}

function stopIdle() {
  idleOn = false;
  if (idleTimer) clearInterval(idleTimer);
  idleTimer = null;
  hideWarning();
}

['pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll'].forEach((type) => {
  window.addEventListener(type, recordActivity, { capture: true, passive: true });
});
// Activity in another tab extends this tab's session too.
window.addEventListener('storage', (e) => { if (e.key === ACTIVITY_KEY) checkIdle(); });

$('idle-stay').addEventListener('click', () => {
  recordActivity();
  hideWarning();
});
$('idle-out').addEventListener('click', () => {
  stopIdle();
  signOut();
});

// ---------- Sidebar: icons, keyboard focus and optional pin ----------

const ICON_PATHS = {
  overview: '<rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/>',
  content: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="16" y2="17"/>',
  hero: '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>',
  media: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/>',
  resume: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/>',
  health: '<polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/>',
  activity: '<line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/>',
  analytics: '<line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/>',
  publishing: '<line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  account: '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
  pin: '<line x1="12" y1="17" x2="12" y2="22"/><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24z"/>',
};

document.querySelectorAll('.adm-navbtn[data-icon]').forEach((b) => {
  const icon = document.createElement('span');
  icon.className = 'adm-navicon';
  icon.setAttribute('aria-hidden', 'true');
  icon.innerHTML = `<svg viewBox="0 0 24 24">${ICON_PATHS[b.dataset.icon] ?? ''}</svg>`;
  b.prepend(icon);
});

// KPI cards carry a meaningful icon. Decorative only; the figures come from the database.
document.querySelectorAll('.adm-kpi[data-icon]').forEach((card) => {
  const icon = document.createElement('span');
  icon.className = 'adm-kpi-icon';
  icon.setAttribute('aria-hidden', 'true');
  icon.innerHTML = `<svg viewBox="0 0 24 24">${ICON_PATHS[card.dataset.icon] ?? ''}</svg>`;
  card.prepend(icon);
});

const PIN_KEY = 'adm-sidebar-pinned';
let pinned = false;
try { pinned = localStorage.getItem(PIN_KEY) === '1'; } catch { /* storage unavailable */ }

function renderPin(on) {
  const pin = $('side-pin');
  pin.classList.toggle('on', on);
  pin.setAttribute('aria-pressed', String(on));
  pin.title = on ? 'Let the sidebar collapse' : 'Keep the sidebar open';
  pin.querySelector('.adm-navlabel').textContent = on ? 'Sidebar kept open' : 'Keep sidebar open';
  $('side-nav').classList.toggle('pinned', on);
  document.querySelector('.adm-shell').classList.toggle('pinned', on);
}

$('side-pin').addEventListener('click', () => {
  pinned = !pinned;
  try { localStorage.setItem(PIN_KEY, pinned ? '1' : '0'); } catch { /* ignore */ }
  renderPin(pinned);
});
renderPin(pinned);

const linkError = linkErrorFromUrl();
if (linkError) msg($('signin-msg'), linkError, 'err');
route();
