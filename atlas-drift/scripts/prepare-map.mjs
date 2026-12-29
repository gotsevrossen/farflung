/* Builds public/world.json and the map positions in lib/countries.json from
   the world-atlas and world-countries packages. Run: node scripts/prepare-map.mjs

   Shapes use a Miller projection on a 1080-unit-wide world. d3 cuts polygons at
   the antimeridian, so Russia, Fiji and Antarctica come out clean. Each shape
   has a detailed and a simplified set of rings; every ring is a flat list of
   integers at 1/50 unit: first point absolute, the rest deltas. */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { geoPath } from 'd3-geo';
import { geoMiller } from 'd3-geo-projection';
import { feature } from 'topojson-client';
import { presimplify, simplify, sphericalTriangleArea } from 'topojson-simplify';

const require = createRequire(import.meta.url);
const topology = require('world-atlas/countries-50m.json');
const source = require('world-countries/countries.json');
const UNITS = 50;
const nations = source.filter(c => c.unMember || ['VAT', 'PSE'].includes(c.cca3));
const codes = new Set(nations.map(c => c.cca3));
const parents = {GRL:'DNK',FRO:'DNK',ALA:'FIN',GUF:'FRA',GLP:'FRA',MTQ:'FRA',REU:'FRA',MYT:'FRA',NCL:'FRA',PYF:'FRA',SPM:'FRA',WLF:'FRA',ATF:'FRA',BLM:'FRA',MAF:'FRA',GUM:'USA',PRI:'USA',ASM:'USA',VIR:'USA',MNP:'USA',UMI:'USA',AIA:'GBR',BMU:'GBR',CYM:'GBR',FLK:'GBR',GIB:'GBR',MSR:'GBR',SHN:'GBR',TCA:'GBR',VGB:'GBR',SGS:'GBR',PCN:'GBR',IOT:'GBR',IMN:'GBR',JEY:'GBR',GGY:'GBR',ABW:'NLD',CUW:'NLD',SXM:'NLD',BES:'NLD',HKG:'CHN',MAC:'CHN',CXR:'AUS',CCK:'AUS',NFK:'AUS',HMD:'AUS',SJM:'NOR',BVT:'NOR',TKL:'NZL',COK:'NZL',NIU:'NZL'};
const lookup = new Map(source.map(c => [c.ccn3, c]));
const projection = geoMiller().scale(1080 / (2 * Math.PI)).translate([540, 400]).precision(0);

function rings(geometry) {
  const out = [];
  geoPath(projection, {
    moveTo: (x, y) => out.push([[x, y]]), lineTo: (x, y) => out.at(-1).push([x, y]),
    closePath() {}, arc() {}, beginPath() {},
  })(geometry);
  return out;
}
function area(ring) {
  let sum = 0;
  ring.forEach(([x, y], i) => { const [a, b] = ring[(i + 1) % ring.length]; sum += x * b - a * y; });
  return sum / 2;
}
function centroid(ring) {
  const a = area(ring) * 6; let cx = 0, cy = 0;
  ring.forEach(([x, y], i) => { const [p, q] = ring[(i + 1) % ring.length], k = x * q - p * y; cx += (x + p) * k; cy += (y + q) * k; });
  return Math.abs(a) < 1e-6 ? ring[0] : [cx / a, cy / a];
}
function inside([x, y], ring) {
  let hit = false;
  ring.forEach(([ax, ay], i) => { const [bx, by] = ring[(i + 1) % ring.length]; if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) hit = !hit; });
  return hit;
}
/* A labelled point that is on land: the centroid, or the middle of the widest run at its height. */
function anchor(ring) {
  const c = centroid(ring);
  if (inside(c, ring)) return c;
  const xs = [];
  ring.forEach(([ax, ay], i) => { const [bx, by] = ring[(i + 1) % ring.length]; if ((ay > c[1]) !== (by > c[1])) xs.push((bx - ax) * (c[1] - ay) / (by - ay) + ax); });
  xs.sort((a, b) => a - b);
  let best = ring[0], width = 0;
  for (let i = 0; i + 1 < xs.length; i += 2) if (xs[i + 1] - xs[i] > width) { width = xs[i + 1] - xs[i]; best = [(xs[i] + xs[i + 1]) / 2, c[1]]; }
  return best;
}
function pack(list) {
  const packed = [];
  for (const ring of list) {
    let px = 0, py = 0; const flat = [];
    for (const [x, y] of ring) {
      const ix = Math.round(x * UNITS), iy = Math.round(y * UNITS);
      if (flat.length && ix === px && iy === py) continue;
      flat.push(ix - px, iy - py); px = ix; py = iy;
    }
    if (flat.length >= 6) packed.push(flat);
  }
  return packed;
}

const weighted = presimplify(topology, sphericalTriangleArea);
const detailed = feature(topology, topology.objects.countries).features;
const rough = feature(simplify(weighted, 1.2e-5), weighted.objects.countries).features;
const main = new Map();
const shapes = detailed.map((f, i) => {
  const c = lookup.get(String(f.id ?? '').padStart(3, '0'));
  const code = c ? (codes.has(c.cca3) ? c.cca3 : parents[c.cca3] ?? null) : null;
  const list = rings(f);
  if (c && code === c.cca3) {
    const largest = list.reduce((a, b) => Math.abs(area(b)) > Math.abs(area(a)) ? b : a);
    const xs = largest.map(p => p[0]), ys = largest.map(p => p[1]);
    main.set(code, { at: anchor(largest), size: Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) });
  }
  const simple = pack(rings(rough[i])), full = pack(list);
  return { code, name: c?.name.common ?? f.properties.name, rings: full, simple: simple.length ? simple : full };
});
const round = n => Math.round(n * 100) / 100;
const countries = nations.map(c => {
  const m = main.get(c.cca3), [x, y] = m?.at ?? projection([c.latlng[1], c.latlng[0]]);
  return { code: c.cca3, name: c.name.common, flag: c.flag, x: round(x), y: round(y), size: round(m?.size ?? 0), aliases: [c.name.official, ...c.altSpellings] };
}).sort((a, b) => a.name.localeCompare(b.name));
fs.writeFileSync('public/world.json', JSON.stringify(shapes));
fs.writeFileSync('lib/countries.json', JSON.stringify(countries, null, 2) + '\n');
const points = key => shapes.reduce((s, f) => s + f[key].reduce((t, r) => t + r.length / 2, 0), 0);
console.log(`${countries.length} countries (${countries.filter(c => !c.size).map(c => c.code)} without a shape), ${shapes.length} shapes, ${points('rings')} detailed / ${points('simple')} simple points.`);
console.log('Not playable:', shapes.filter(s => !s.code).map(s => s.name).join(', '));
