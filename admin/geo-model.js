// Pure data helpers for Geographic Insights. No DOM and no network, so they can be tested in Node.
// Input is the analytics_geo report. Country codes are ISO 3166-1 alpha-2, or "Unknown".

export const MAP_W = 960;
export const MAP_H = 480;
export const TOP_COUNTRIES = 8;

const regionNames = (() => {
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' });
  } catch {
    return null;
  }
})();

export function countryName(code) {
  if (code === 'Unknown') return 'Unknown';
  try {
    return regionNames?.of(code) || code;
  } catch {
    return code;
  }
}

export function utcDay(d) {
  return d.toISOString().slice(0, 10);
}

// Every UTC date from `from` to `to`, inclusive.
export function dateSpan(from, to) {
  const out = [];
  const start = new Date(`${from}T00:00:00Z`).getTime();
  const end = new Date(`${to}T00:00:00Z`).getTime();
  for (let t = start; t <= end; t += 86400000) out.push(utcDay(new Date(t)));
  return out;
}

// Turns the report into what the page needs. Shares are of all visits in the range, Unknown included.
export function summarise(report) {
  const byCountry = report.by_country || [];
  const totalVisits = byCountry.reduce((s, r) => s + Number(r.visits), 0);
  const rows = byCountry.map((r) => ({
    code: r.code,
    name: countryName(r.code),
    visits: Number(r.visits),
    uniques: Number(r.uniques),
    share: totalVisits ? (Number(r.visits) / totalVisits) * 100 : 0,
  }));

  const pagesByCountry = new Map();
  for (const p of report.top_pages_by_country || []) {
    if (!pagesByCountry.has(p.code)) pagesByCountry.set(p.code, []);
    pagesByCountry.get(p.code).push({ path: p.path, visits: Number(p.visits) });
  }

  const days = dateSpan(report.range.from, report.range.to);
  const dayIndex = new Map(days.map((d, i) => [d, i]));
  const sparkCodes = [...new Set((report.daily_by_country || []).map((r) => r.code))];
  const daily = sparkCodes.map((code) => {
    const values = new Array(days.length).fill(0);
    for (const r of report.daily_by_country || []) {
      if (r.code === code && dayIndex.has(r.d)) values[dayIndex.get(r.d)] += Number(r.visits);
    }
    return { code, name: countryName(code), total: values.reduce((s, v) => s + v, 0), values };
  }).sort((a, b) => b.total - a.total || a.code.localeCompare(b.code));

  return {
    totalVisits,
    totalUniques: Number(report.totals?.uniques ?? 0),
    countriesReached: Number(report.totals?.countries_reached ?? 0),
    rows,
    topFive: rows.filter((r) => r.code !== 'Unknown').slice(0, 5),
    pagesByCountry,
    days,
    daily,
  };
}

// Colour step 0 (no visits) to 4 (most visits). A square root scale keeps small countries visible.
export function shadeStep(visits, maxVisits) {
  if (!visits || !maxVisits) return 0;
  const t = Math.sqrt(visits / maxVisits);
  if (t <= 0.2) return 1;
  if (t <= 0.4) return 2;
  if (t <= 0.6) return 3;
  return 4;
}

// Polyline points for a sparkline of `values` in a w by h box.
export function sparkPoints(values, w, h) {
  const max = Math.max(1, ...values);
  const n = values.length;
  return values.map((v, i) => {
    const x = n > 1 ? (i / (n - 1)) * w : w / 2;
    const y = h - (v / max) * h;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');
}

// Decodes the arcs of a quantised TopoJSON object into [lon, lat] rings.
function decodeArcs(topo) {
  const [sx, sy] = topo.transform.scale;
  const [tx, ty] = topo.transform.translate;
  return topo.arcs.map((arc) => {
    let x = 0;
    let y = 0;
    return arc.map(([dx, dy]) => {
      x += dx;
      y += dy;
      return [x * sx + tx, y * sy + ty];
    });
  });
}

function ringPoints(ring, arcs) {
  const pts = [];
  for (const idx of ring) {
    const arc = idx >= 0 ? arcs[idx] : [...arcs[~idx]].reverse();
    pts.push(...(pts.length ? arc.slice(1) : arc));
  }
  return pts;
}

// SVG path data for one ring. Equirectangular projection; the path breaks where a ring crosses the date line.
function ringPath(points) {
  const proj = points.map(([lon, lat]) => [((lon + 180) / 360) * MAP_W, ((90 - lat) / 180) * MAP_H]);
  let d = '';
  let prev = null;
  for (const [x, y] of proj) {
    const jump = prev && Math.abs(x - prev[0]) > MAP_W / 2;
    d += `${prev === null || jump ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`;
    prev = [x, y];
  }
  return d ? `${d}Z` : '';
}

// Country outlines as { id, name, d }. Antarctica is left out because it dominates the frame and has no visits.
export function mapOutlines(topo) {
  const arcs = decodeArcs(topo);
  const geoms = topo.objects.countries.geometries;
  const out = [];
  for (const g of geoms) {
    const id = String(g.id).padStart(3, '0');
    if (id === '010') continue;
    const polygons = g.type === 'MultiPolygon' ? g.arcs : g.type === 'Polygon' ? [g.arcs] : [];
    const d = polygons.map((rings) => rings.map((ring) => ringPath(ringPoints(ring, arcs))).join('')).join('');
    if (d) out.push({ id, name: g.properties?.name ?? id, d });
  }
  return out;
}
