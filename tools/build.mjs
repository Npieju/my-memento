// data/countries.csv -> js/data.js (+ flags/*.svg)
// usage: cd tools && npm i && node build.mjs
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { geoNaturalEarth1, geoPath } from 'd3-geo';
import { feature } from 'topojson-client';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
const world = require('world-countries');
const topo = require('world-atlas/countries-110m.json');
const flagDir = path.join(path.dirname(require.resolve('flag-icons/package.json')), 'flags/4x3');

// --- CSV (quoted fields supported)
function parseCSV(t) {
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '"') { if (t[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && t[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
    else f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows.filter(r => r.some(x => x.trim()));
}
const flagToCode = e => [...e].map(c => String.fromCodePoint(c.codePointAt(0) - 0x1F1E6 + 65)).join('');

const W = 1000, H = 500;
const sphere = { type: 'Sphere' };
const proj = geoNaturalEarth1().fitSize([W, H], sphere);
const gp = geoPath(proj).digits ? geoPath(proj).digits(1) : geoPath(proj);

const byNum = new Map(world.map(c => [c.ccn3, c]));
const fc = feature(topo, topo.objects.countries);
const shapes = {};          // cca2 -> path d
const unknownShapes = [];   // polygons not mapped to any cca2 (drawn as plain land)
for (const f of fc.features) {
  const c = byNum.get(String(f.id).padStart(3, '0'));
  const d = gp(f);
  if (!d) continue;
  if (c) shapes[c.cca2] = d; else unknownShapes.push(d);
}

// economy: GDP per capita (World Bank, latest non-empty value; downloaded once into data/) + industries
const gdpWb = JSON.parse(fs.readFileSync(path.join(root, 'data/gdp_per_capita_wb.json'), 'utf8'));  // keyed by ISO3
const industries = Object.fromEntries(parseCSV(fs.readFileSync(path.join(root, 'data/economy.csv'), 'utf8')).slice(1).map(r => [r[0], r.slice(1).join(',')]));
// currency codes (ISO 4217): first code in world-countries unless the CSV's currency differs
const CUR_OVERRIDE = { KH: 'KHR', BN: 'BND', BT: 'BTN', ZW: 'ZWG', NA: 'NAD', LS: 'LSL', SZ: 'SZL', PA: 'PAB', CU: 'CUP', BS: 'BSD', KI: 'AUD', TV: 'AUD', NR: 'AUD', FM: 'USD', MH: 'USD', PW: 'USD', KP: 'KPW' };
const usd = JSON.parse(fs.readFileSync(path.join(root, 'data/usd_rates.json'), 'utf8'));
// currency symbols: CLDR narrow symbols via Intl, with manual fills where CLDR has none
const SYM_FIX = { BTN: 'Nu.', MVR: 'Rf', UZS: 'soʻm', TMT: 'm', TJS: 'SM', IRR: '﷼', IQD: 'ع.د', SAR: '﷼', AED: 'د.إ', QAR: 'ر.ق', KWD: 'د.ك', BHD: '.د.ب', OMR: 'ر.ع.', YER: '﷼', JOD: 'د.ا',
  BGN: 'лв', RSD: 'дин.', MKD: 'ден', ALL: 'L', BYN: 'Br', MDL: 'L', LYD: 'ل.د', TND: 'د.ت', DZD: 'د.ج', MAD: 'د.م.', SDG: 'ج.س.', ETB: 'Br', ERN: 'Nfk', DJF: 'Fdj', SOS: 'Sh', KES: 'KSh', UGX: 'USh', TZS: 'TSh', BIF: 'FBu', CDF: 'FC', SLL: 'Le', MRU: 'UM', CVE: '$', MWK: 'MK', MZN: 'MT', ZWG: 'ZiG', LSL: 'L', SZL: 'E', SCR: 'SR', PAB: 'B/.', HTG: 'G', PEN: 'S/', VES: 'Bs.S', PGK: 'K', VUV: 'VT', WST: 'T', GMD: 'D', KGS: 'с', CHF: 'CHF', KPW: '₩', GBP: '£' };
const curSymbols = {};
const symOf = code => SYM_FIX[code] || new Intl.NumberFormat('en', { style: 'currency', currency: code, currencyDisplay: 'narrowSymbol' }).formatToParts(0).find(p => p.type === 'currency').value;
const natives = Object.fromEntries(parseCSV(fs.readFileSync(path.join(root, 'data/native_names.csv'), 'utf8')).slice(1).map(r => [r[0], r.slice(1).join(',')]));
const EN_FIX = { CV: 'Cabo Verde', CI: "Côte d'Ivoire" };
const rows = parseCSV(fs.readFileSync(path.join(root, 'data/countries.csv'), 'utf8'));
const head = rows.shift();
console.log('columns:', head.join(' | '));
fs.mkdirSync(path.join(root, 'flags'), { recursive: true });
const countries = [];
const missing = [];
for (const r of rows) {
  const [flag, name, capital, currency, languages, region, note] = r.map(s => (s ?? '').trim());
  const code = flagToCode(flag);
  const meta = world.find(c => c.cca2 === code);
  if (!meta) { missing.push(name); }
  const o = { id: code, en: EN_FIX[code] || meta?.name.common, flag, name, capital, currency, languages, region, note };
  if (meta) {
    const cur = CUR_OVERRIDE[code] || Object.keys(meta.currencies || {})[0];
    if (cur) { o.cur = cur; curSymbols[cur] = symOf(cur); if (usd.rates[cur] == null) console.warn('no rate for', cur, name); }
    if (natives[code]) o.nat = natives[code]; else console.warn('no native name', code, name);
    const bd = (meta.borders || []).map(b => world.find(w => w.cca3 === b)?.cca2).filter(Boolean); if (bd.length) o.bd = bd;   // neighbours by land border
    const g = gdpWb[meta.cca3]; if (g) { o.gdp = g[0]; o.gdpYear = +g[1]; }
    if (industries[code]) o.industries = industries[code]; else console.warn('no industries', code, name);
    const [lat, lng] = meta.latlng;
    const p = proj([lng, lat]);
    o.x = +p[0].toFixed(1); o.y = +p[1].toFixed(1);
    o.area = meta.area;
  }
  const src = path.join(flagDir, code.toLowerCase() + '.svg');
  if (fs.existsSync(src)) fs.copyFileSync(src, path.join(root, 'flags', code.toLowerCase() + '.svg'));
  else console.warn('no flag svg', code, name);
  countries.push(o);
}
console.log('countries', countries.length, 'no-meta', missing, 'no-shape', countries.filter(c => !shapes[c.id]).map(c => c.name).join(','));

// default order: alphabetical by English name
const collator = new Intl.Collator('en');
countries.sort((a, b) => collator.compare(a.en, b.en));

const out =
`// generated by tools/build.mjs — do not edit
window.DEFAULT_COUNTRIES = ${JSON.stringify(countries)};
window.CUR_SYMBOLS = ${JSON.stringify(curSymbols)};
window.USD_RATES = ${JSON.stringify({ updated: usd.updated, rates: Object.fromEntries(Object.entries(usd.rates).filter(([k]) => countries.some(c => c.cur === k))) })};
window.WORLD_MAP = ${JSON.stringify({ w: W, h: H, outline: gp(sphere), shapes, other: unknownShapes })};
`;
fs.writeFileSync(path.join(root, 'js/data.js'), out);
console.log('data.js', (out.length / 1024).toFixed(0) + 'KB');
