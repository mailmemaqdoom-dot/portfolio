// Geographic Insights. Reads the aggregated analytics_geo report (admin-only) and draws a locally bundled map.
// Map data is served from ./vendor (no third-party map service). Countries are shown only as totals.
import { $, el, setMsg } from './util.js';
import { MAP_W, MAP_H, TOP_COUNTRIES, summarise, shadeStep, sparkPoints, mapOutlines } from './geo-model.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
let seq = 0;
let mapCache = null;

function loadMapData() {
  if (!mapCache) {
    mapCache = Promise.all([
      fetch('vendor/countries-110m.json').then((r) => { if (!r.ok) throw new Error('map'); return r.json(); }),
      fetch('vendor/country-numeric-to-alpha2.json').then((r) => { if (!r.ok) throw new Error('map'); return r.json(); }),
    ]).catch((err) => {
      mapCache = null;
      throw err;
    });
  }
  return mapCache;
}

// Loads the report and renders it. A newer request makes older responses harmless.
export async function loadGeo(sb, range) {
  const mine = ++seq;
  const msg = $('geo-msg');
  setMsg(msg, 'Loading geographic insights…');
  const { data, error } = await sb.rpc('analytics_geo', { p_from: range.from, p_to: range.to });
  if (mine !== seq) return;
  if (error) {
    clear();
    const text = error.code === '42501' ? 'You are not authorised to view geographic insights.'
      : error.code === '22023' ? 'That date range is not valid for geographic insights.'
        : error.code === 'PGRST202' || /analytics_geo/.test(error.message || '')
          ? 'Geographic insights are not available yet. The database update that adds country data has not been applied.'
          : 'Geographic insights could not be loaded. Check your connection and try again.';
    setMsg(msg, text, 'err');
    return;
  }
  if (!data || typeof data !== 'object' || !data.range || !data.totals) {
    clear();
    setMsg(msg, 'Geographic insights could not be loaded. The response was not in the expected form.', 'err');
    return;
  }
  let map;
  try {
    map = await loadMapData();
  } catch {
    map = null;
  }
  if (mine !== seq) return;
  setMsg(msg, '');
  render(data, map, range);
}

function clear() {
  $('geo-kpis').replaceChildren();
  $('geo-map').replaceChildren();
  $('geo-table').replaceChildren();
  $('geo-top').replaceChildren();
  $('geo-pages').replaceChildren();
  $('geo-daily').replaceChildren();
  $('geo-empty').hidden = true;
  $('geo-body').hidden = true;
}

function kpi(label, value, note) {
  return el('article', { className: 'adm-card adm-kpi' }, [
    el('span', { className: 'adm-kpi-label', textContent: label }),
    el('span', { className: 'adm-kpi-value', textContent: value }),
    el('span', { className: 'adm-kpi-note', textContent: note }),
  ]);
}

function render(report, mapData, range) {
  const s = summarise(report);
  const empty = s.totalVisits === 0;
  $('geo-empty').hidden = !empty;
  $('geo-body').hidden = empty;
  if (empty) {
    $('geo-empty').textContent = `No page views with country data between ${range.from} and ${range.to}.`;
    return;
  }

  const unknown = s.rows.find((r) => r.code === 'Unknown')?.visits ?? 0;
  const unknownShare = s.totalVisits ? Math.round((unknown / s.totalVisits) * 100) : 0;
  $('geo-kpis').replaceChildren(
    kpi('Countries reached', String(s.countriesReached), 'Distinct countries with at least one page view'),
    kpi('Page views with a country', String(s.totalVisits - unknown), `${100 - unknownShare}% of page views in this range`),
    kpi('Unknown country', String(unknown), 'Visits with no country from Cloudflare (or not recorded)'),
  );

  renderMap(s, mapData);
  renderTable(s);
  renderTop(s);
  renderPages(s);
  renderDaily(s);
}

function renderMap(s, mapData) {
  const host = $('geo-map');
  if (!mapData) {
    host.replaceChildren(el('p', { className: 'adm-empty', textContent: 'The map could not be loaded. The table below shows the same figures.' }));
    return;
  }
  const [topo, numToAlpha2] = mapData;
  const visitsByCode = new Map(s.rows.map((r) => [r.code, r]));
  const max = Math.max(0, ...s.rows.filter((r) => r.code !== 'Unknown').map((r) => r.visits));
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${MAP_W} ${MAP_H}`);
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `World map. ${s.countriesReached} countries reached. The table below lists every country.`);
  svg.setAttribute('class', 'adm-geo-svg');
  for (const outline of mapOutlines(topo)) {
    const code = numToAlpha2[outline.id];
    const row = code ? visitsByCode.get(code) : null;
    const step = row ? shadeStep(row.visits, max) : 0;
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', outline.d);
    path.setAttribute('class', `geo-q${step}`);
    const title = document.createElementNS(SVG_NS, 'title');
    title.textContent = row
      ? `${outline.name}: ${row.visits} page views (${row.share.toFixed(1)}%)`
      : `${outline.name}: no page views`;
    path.append(title);
    svg.append(path);
  }
  host.replaceChildren(svg);
}

function renderTable(s) {
  const head = el('thead', {}, [el('tr', {}, ['Country', 'Page views', 'Share', 'Unique visitors'].map((t, i) =>
    el('th', { scope: 'col', textContent: t, className: i ? 'num' : '' })))]);
  const body = el('tbody', {}, s.rows.map((r) => el('tr', {}, [
    el('th', { scope: 'row', textContent: r.name }),
    el('td', { className: 'num', textContent: String(r.visits) }),
    el('td', { className: 'num', textContent: `${r.share.toFixed(1)}%` }),
    el('td', { className: 'num', textContent: String(r.uniques) }),
  ])));
  const table = el('table', { className: 'adm-geo-table' }, [head, body]);
  $('geo-table').replaceChildren(table);
}

function renderTop(s) {
  const max = Math.max(1, ...s.topFive.map((r) => r.visits));
  const rows = s.topFive.map((r) => el('div', { className: 'adm-hbar' }, [
    el('span', { className: 'adm-hbar-label', textContent: r.name }),
    el('span', { className: 'adm-track' }, [el('span', { className: 'adm-fill', style: `width:${Math.round((r.visits / max) * 100)}%` })]),
    el('span', { className: 'adm-hbar-value', textContent: `${r.share.toFixed(1)}%` }),
  ]));
  $('geo-top').replaceChildren(...(rows.length ? rows : [el('p', { className: 'adm-empty', textContent: 'No countries recorded yet.' })]));
}

function renderPages(s) {
  const countries = s.rows.filter((r) => r.code !== 'Unknown' && s.pagesByCountry.has(r.code)).slice(0, TOP_COUNTRIES);
  if (!countries.length) {
    $('geo-pages').replaceChildren(el('p', { className: 'adm-empty', textContent: 'No country-specific page views yet.' }));
    return;
  }
  $('geo-pages').replaceChildren(...countries.map((c) => el('div', { className: 'adm-geo-block' }, [
    el('h4', { className: 'adm-geo-sub', textContent: c.name }),
    el('ul', { className: 'adm-geo-list' }, s.pagesByCountry.get(c.code).map((p) =>
      el('li', {}, [el('span', { textContent: p.path }), el('span', { className: 'adm-hbar-value', textContent: String(p.visits) })]))),
  ])));
}

function renderDaily(s) {
  const top = s.daily.filter((d) => d.code !== 'Unknown').slice(0, TOP_COUNTRIES);
  if (!top.length) {
    $('geo-daily').replaceChildren(el('p', { className: 'adm-empty', textContent: 'No daily country data yet.' }));
    return;
  }
  const W = 240;
  const H = 40;
  const rows = top.map((d) => {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('class', 'adm-spark');
    svg.setAttribute('aria-hidden', 'true');
    const line = document.createElementNS(SVG_NS, 'polyline');
    line.setAttribute('points', sparkPoints(d.values, W, H));
    line.setAttribute('class', 'adm-spark-line');
    svg.append(line);
    const first = s.days[0];
    const last = s.days[s.days.length - 1];
    return el('div', { className: 'adm-spark-row' }, [
      el('span', { className: 'adm-hbar-label', textContent: d.name }),
      svg,
      el('span', { className: 'adm-hbar-value', textContent: `${d.total} · ${first.slice(5)} to ${last.slice(5)}` }),
    ]);
  });
  $('geo-daily').replaceChildren(...rows);
}
