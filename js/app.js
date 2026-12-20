(() => {
'use strict';
const $ = s => document.querySelector(s);
const NS = 'http://www.w3.org/2000/svg';
const LS = {
  get(k, d) { try { const v = localStorage.getItem('memento.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('memento.' + k, JSON.stringify(v)); } catch {} },
  del(k) { try { localStorage.removeItem('memento.' + k); } catch {} },
};

/* ---------- data ---------- */
const DEFAULTS = window.DEFAULT_COUNTRIES;
const WORLD = window.WORLD_MAP;
const defaultById = new Map(DEFAULTS.map(c => [c.id, c]));
const flagToCode = e => {
  const cps = [...(e || '')].map(c => c.codePointAt(0));
  if (cps.length !== 2 || cps.some(c => c < 0x1F1E6 || c > 0x1F1FF)) return null;
  return cps.map(c => String.fromCharCode(c - 0x1F1E6 + 65)).join('');
};

let customData = LS.get('custom', null);          // null = built-in data
let countries = customData || DEFAULTS;
let known = new Set(LS.get('known', []));         // keyed by country name
let state = Object.assign({
  status: 'all', region: 'all', quiz: false,
  shuffle: false, interval: 8, order: null, current: null, min: {},
}, LS.get('state', {}));

let order = [];       // names, in play order
let byName = new Map();
let cur = null;       // current country name
let revealed = false;
let auto = false, timer = null, revealTimer = null;

const saveState = () => LS.set('state', { status: state.status, region: state.region, quiz: state.quiz,
  shuffle: state.shuffle, interval: state.interval, order, current: cur, min: state.min });
const saveKnown = () => LS.set('known', [...known]);

/* ---------- deck ---------- */
function shuffled(a) { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.random() * (i + 1) | 0; [a[i], a[j]] = [a[j], a[i]]; } return a; }
function buildIndex() {
  byName = new Map(countries.map(c => [c.name, c]));
  const names = countries.map(c => c.name);
  const saved = state.order;
  if (state.shuffle && Array.isArray(saved) && saved.length === names.length && names.every(n => saved.includes(n))) order = saved;
  else order = state.shuffle ? shuffled(names) : names;
  known = new Set([...known].filter(n => byName.has(n)));
}
const inRegion = c => state.region === 'all' || c.region === state.region;
const matches = c => inRegion(c) && (state.status === 'all' || (state.status === 'known') === known.has(c.name));
const visible = () => order.filter(n => matches(byName.get(n)));

function step(dir) {
  const n = order.length; if (!n) return null;
  let i = Math.max(0, order.indexOf(cur));
  for (let k = 0; k < n; k++) {
    i = (i + dir + n) % n;
    if (matches(byName.get(order[i]))) return order[i];
  }
  return null;
}

/* ---------- map ---------- */
function buildMaps() {
  const land = Object.entries(WORLD.shapes).map(([id, d]) => `<path class="land" data-id="${id}" d="${d}"/>`).join('')
    + WORLD.other.map(d => `<path class="land" d="${d}"/>`).join('');
  for (const id of ['#map-world', '#map-zoom']) {
    const svg = $(id);
    svg.setAttribute('viewBox', `0 0 ${WORLD.w} ${WORLD.h}`);
    svg.setAttribute('preserveAspectRatio', 'xMidYMid slice');
    svg.innerHTML = `<path class="sea" d="${WORLD.outline}"/>${land}<g class="pin"></g>`;
  }
  $('#map-world').setAttribute('preserveAspectRatio', 'xMidYMid meet');
}
function pin(svg, x, y, r) {
  const g = svg.querySelector('.pin');
  g.innerHTML = `<circle class="pin-ring" cx="${x}" cy="${y}" r="${r}"/><circle class="pin-dot" cx="${x}" cy="${y}" r="${r * .38}"/>`;
}
function showOnMap(c) {
  const geo = c && defaultById.get(flagToCode(c.flag) || c.id);
  for (const s of document.querySelectorAll('.map svg')) {
    s.querySelectorAll('.hl').forEach(e => e.classList.remove('hl'));
    s.querySelector('.pin').innerHTML = '';
  }
  document.querySelectorAll('.map').forEach(m => m.style.visibility = geo && geo.x != null ? '' : 'hidden');
  if (!geo || geo.x == null) return;
  document.querySelectorAll(`.map path[data-id="${geo.id}"]`).forEach(e => e.classList.add('hl'));
  pin($('#map-world'), geo.x, geo.y, 12);
  // zoom: window size follows the country's size
  const zw = Math.min(520, Math.max(110, Math.sqrt(geo.area || 1000) / 40 * 3.4));
  const zh = zw * .625;
  const x = Math.min(WORLD.w - zw, Math.max(0, geo.x - zw / 2));
  const y = Math.min(WORLD.h - zh, Math.max(0, geo.y - zh / 2));
  const z = $('#map-zoom');
  z.setAttribute('viewBox', `${x.toFixed(1)} ${y.toFixed(1)} ${zw.toFixed(1)} ${zh.toFixed(1)}`);
  pin(z, geo.x, geo.y, Math.max(3, zw * .03));
}

/* ---------- exchange rates (USD base) ---------- */
let rates = window.USD_RATES.rates, ratesTime = window.USD_RATES.updated;   // snapshot baked in at build time
const RATE_URL = 'https://open.er-api.com/v6/latest/USD';
async function refreshRates() {
  const cached = LS.get('rates', null);
  if (cached && Date.now() - cached.fetched < 6 * 3600e3) { rates = cached.rates; ratesTime = cached.updated; return; }
  try {
    const r = await (await fetch(RATE_URL)).json();
    if (r.result !== 'success') throw 0;
    rates = r.rates; ratesTime = r.time_last_update_unix;
    LS.set('rates', { fetched: Date.now(), updated: ratesTime, rates });
  } catch { /* offline: keep the snapshot */ }
}
function rateText(c) {
  const cur = c.cur || (defaultById.get(c.id) || {}).cur;
  if (!cur) return '';
  if (cur === 'USD') return '米ドルを使用';
  const v = rates[cur]; if (v == null) return '';
  const d = new Date(ratesTime * 1000);
  const f = v >= 1000 ? 0 : v >= 100 ? 1 : v >= 1 ? 2 : 4;
  return `1 USD ≈ ${v.toLocaleString('en-US', { maximumFractionDigits: f, minimumFractionDigits: f })} ${cur}（${d.getMonth() + 1}/${d.getDate()}時点）`;
}

function currencyText(c) {
  const code = c.cur || (defaultById.get(c.id) || {}).cur;
  if (!code) return c.currency;
  const sym = window.CUR_SYMBOLS[code];
  const name = sym ? c.currency.split(`（${sym}）`).join('') : c.currency;   // avoid repeating a symbol the name already carries
  return `${name}（${sym && sym !== code ? sym + ' ' : ''}${code}）`;   // rendered as a small annotation
}

/* ---------- flag preloading ---------- */
const flagCache = new Map();   // keeps decoded images referenced so the browser doesn't evict them
const flagSrc = c => { const code = flagToCode(c.flag) || c.id; return code ? `flags/${code.toLowerCase()}.svg` : null; };
function preload(src) {
  if (!src || flagCache.has(src)) return;
  const im = new Image(); im.decoding = 'async'; im.src = src; flagCache.set(src, im);
  im.decode && im.decode().catch(() => {});
}
function preloadAround() {
  // the next few cards (and one back) right away ...
  let n = cur;
  for (let i = 0; i < 6; i++) { n = stepFrom(n); if (!n) break; preload(flagSrc(byName.get(n))); }
  const p = step(-1); if (p) preload(flagSrc(byName.get(p)));
}
function preloadAllWhenIdle() {  // ... and everything else when the browser is idle (~2MB in total)
  const rest = countries.map(flagSrc).filter(Boolean);
  const pump = () => { for (let i = 0; i < 8 && rest.length; i++) preload(rest.shift()); if (rest.length) (window.requestIdleCallback || setTimeout)(pump); };
  (window.requestIdleCallback || setTimeout)(pump);
}

/* ---------- render ---------- */
function setText(sel, v) { $(sel).textContent = v || ''; }
// text in （…） / (…) is an annotation: render it smaller
function setRich(sel, v) {
  const el = $(sel); el.textContent = '';
  for (const part of (v || '').split(/([（(][^）)]*[）)])/)) {
    if (!part) continue;
    if (/^[（(]/.test(part)) { const sp = document.createElement('span'); sp.className = 'anno'; sp.textContent = part; el.append(sp); }
    else el.append(part);
  }
}
function render() {
  const c = cur && byName.get(cur);
  const vis = visible();
  $('#empty').hidden = !!c && matches(c);
  if (!c || !matches(c)) {
    stopAuto();
    $('#empty-msg').textContent = !countries.length ? 'データがありません' :
      state.status === 'unknown' ? '未記憶の国はもうありません。全部覚えました！' :
      state.status === 'known' ? '記憶済みの国はまだありません' : '該当する国がありません';
    updateCounts(); return;
  }
  const code = flagToCode(c.flag) || c.id;
  const box = $('.flagbox'), img = $('#flag-img');
  box.classList.remove('noimg');
  img.onerror = () => box.classList.add('noimg');
  img.alt = c.name + 'の国旗';
  img.src = flagSrc(c) || '';
  if (!code) box.classList.add('noimg');
  setText('#flag-emoji', c.flag);
  $('#name').replaceChildren(...c.name.split(/(?<=・)/).flatMap((t, i) => i ? [document.createElement('wbr'), t] : [t]));  // allow a line break after ・
  setText('#name-en', c.en || (defaultById.get(c.id) || {}).en);
  { const nat = c.nat || (defaultById.get(c.id) || {}).nat; setText('#name-native', nat && nat !== $('#name-en').textContent && nat !== c.name ? nat : ''); }   // hide when identical to the English or Japanese name
  fitName();
  setText('#region-chip', c.region);
  $('#region-chip').hidden = !c.region;
  setRich('#f-capital', c.capital); setRich('#f-currency', currencyText(c));
  setRich('#f-languages', c.languages); setText('#f-note', c.note);
  const eco = defaultById.get(c.id) || {};
  const gdp = c.gdp ?? eco.gdp, yr = c.gdp != null ? c.gdpYear : eco.gdpYear;
  setRich('#f-gdp', gdp != null ? `US$ ${Number(gdp).toLocaleString('en-US')}${yr ? `（${yr}年）` : ''}` : '');
  setRich('#f-industries', c.industries ?? eco.industries);
  setRich('#f-rate', rateText(c));
  for (const f of document.querySelectorAll('.fact')) f.hidden = !f.querySelector('dd').textContent;
  const k = known.has(c.name);
  document.body.classList.toggle('is-known', k);
  const sb = $('#state-badge'); sb.textContent = k ? '✓ 記憶済み' : ''; sb.classList.toggle('known', k);
  showOnMap(c);
  revealed = false; applyQuiz();
  const i = vis.indexOf(cur) + 1;
  $('#pos').textContent = `${i} / ${vis.length}`;
  updateCounts();
  saveState();
  preloadAround();
}
function fitNameOnly() {
  const h = $('#name'), n = [...h.textContent].length;
  const lines = n <= 6 ? 1 : 2;      // up to 6 chars: never wrap
  h.classList.toggle('nowrap', n <= 6);
  h.style.fontSize = '';
  let fs = parseFloat(getComputedStyle(h).fontSize);
  if (n > 6) { fs *= Math.max(.55, Math.pow(6.5 / n, .6)); h.style.fontSize = fs + 'px'; }   // the longer the name, the smaller (gradually)
  const over = () => h.scrollWidth > h.clientWidth + 1 || h.getBoundingClientRect().height > fs * 1.15 * lines + 2;
  while (over() && fs > 14) { fs -= 2; h.style.fontSize = fs + 'px'; }
}
/* ---------- layout: spacing / overall size / auto-fit to the screen ---------- */
const LAYOUT_DEFAULT = { sp: .4, zoom: 1, fit: true };
let layout = Object.assign({}, LAYOUT_DEFAULT, LS.get('layout2', {}));
let fitting = false;
function fitName() { fitLayout(); }
function fitLayout() {
  if (fitting) return; fitting = true;
  const root = document.documentElement, st = $('#stage');
  root.style.setProperty('--sp', layout.sp); root.style.setProperty('--zoom', layout.zoom);
  let f = 1; root.style.setProperty('--fit', f); fitNameOnly();
  const over = () => st.scrollHeight > st.clientHeight + 1 || st.scrollWidth > st.clientWidth + 1;
  if (layout.fit) {
    for (let i = 0; i < 24 && over() && f > .35; i++) { f = +(f * .94).toFixed(3); root.style.setProperty('--fit', f); fitNameOnly(); }
  }
  st.style.overflow = over() ? 'auto' : 'hidden';   // only scrolls as a last resort
  fitting = false;
}
function setLayout(patch) { layout = { ...layout, ...patch }; LS.set('layout2', layout); fitLayout(); syncLayoutUI(); }
function syncLayoutUI() {
  $('#lo-sp').value = layout.sp; $('#lo-sp-o').textContent = Math.round(layout.sp * 100) + '%';
  $('#lo-zoom').value = layout.zoom; $('#lo-zoom-o').textContent = Math.round(layout.zoom * 100) + '%';
  $('#lo-fit').checked = layout.fit;
  if (!$('#viewpanel').hidden) refreshPx();
}

function updateCounts() {
  const base = countries.filter(inRegion);
  $('#n-all').textContent = base.length;
  $('#n-known').textContent = base.filter(c => known.has(c.name)).length;
  $('#n-unknown').textContent = base.filter(c => !known.has(c.name)).length;
  document.querySelectorAll('#status-seg button').forEach(b => b.classList.toggle('on', b.dataset.status === state.status));
}
function applyQuiz() {
  document.body.classList.toggle('quiz', state.quiz);
  document.body.classList.toggle('hidden-answer', state.quiz && !revealed);
  $('#reveal').hidden = !(state.quiz && !revealed);
  $('#btn-quiz').classList.toggle('on', state.quiz);
}
function reveal() { revealed = true; applyQuiz(); }

/* ---------- navigation ---------- */
function go(name) { cur = name; render(); if (auto) schedule(); }
function next() { const n = step(1); if (n) go(n); else render(); }
function prev() { const n = step(-1); if (n) go(n); else render(); }
function ensureCurrent() {
  if (cur && byName.has(cur) && matches(byName.get(cur))) return;
  const keep = cur; if (!byName.has(cur)) cur = order[0];
  const n = matches(byName.get(cur)) ? cur : step(1);
  cur = n || keep;
}

/* ---------- autoplay ---------- */
function schedule() {
  clearTimeout(timer); clearTimeout(revealTimer);
  const bar = $('#progress-bar');
  bar.classList.remove('run'); void bar.offsetWidth;
  if (!auto) return;
  const ms = state.interval * 1000;
  bar.style.setProperty('--dur', state.interval + 's'); bar.classList.add('run');
  if (state.quiz) revealTimer = setTimeout(reveal, ms * .5);
  timer = setTimeout(next, ms);
}
function startAuto() {
  if (state.status !== 'unknown') { state.status = 'unknown'; }
  ensureCurrent();
  auto = true; document.body.classList.add('autoplaying'); window.__wake && window.__wake();
  $('#auto-label').textContent = '■ 停止'; $('#btn-auto').classList.add('on');
  render(); schedule();
}
function stopAuto() {
  auto = false; document.body.classList.remove('autoplaying', 'idle');
  clearTimeout(timer); clearTimeout(revealTimer);
  $('#progress-bar').classList.remove('run');
  $('#auto-label').innerHTML = '▶ <span class="lbl-x">未記憶を</span>オートプレイ'; $('#btn-auto').classList.remove('on');
}
const toggleAuto = () => auto ? stopAuto() : startAuto();

/* ---------- actions ---------- */
function toggleKnown() {
  if (!cur) return;
  const wasKnown = known.has(cur);
  wasKnown ? known.delete(cur) : known.add(cur);
  saveKnown();
  // marking as memorized moves on to the next card; un-marking stays (unless it drops out of the filter)
  if (!wasKnown || !matches(byName.get(cur))) { const n = stepFrom(cur); cur = n || cur; }
  render(); if (auto) schedule();
}
function stepFrom(name) { // next visible after `name` even if `name` no longer matches
  const n = order.length; let i = order.indexOf(name);
  for (let k = 0; k < n; k++) { i = (i + 1) % n; if (matches(byName.get(order[i]))) return order[i]; }
  return null;
}
function setStatus(s) { state.status = s; ensureCurrent(); render(); if (auto) schedule(); }
function setRegion(r) { state.region = r; ensureCurrent(); render(); if (auto) schedule(); }
function setShuffle(on, reshuffle) {
  state.shuffle = on;
  if (on) order = shuffled(order); else order = countries.map(c => c.name);
  $('#btn-shuffle').classList.toggle('on', on);
  ensureCurrent(); render();
}
function fillRegions() {
  const sel = $('#region');
  const regs = [...new Set(countries.map(c => c.region).filter(Boolean))];
  sel.innerHTML = '<option value="all">全地域</option>' + regs.map(r => `<option>${r}</option>`).join('');
  if (!regs.includes(state.region)) state.region = 'all';
  sel.value = state.region;
}
function toggleFull() {
  try {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen();
  } catch {}
}

/* ---------- CSV import ---------- */
function parseCSV(t) {
  t = t.replace(/^\uFEFF/, '');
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
function importCSV(text) {
  const rows = parseCSV(text); rows.shift();
  const list = rows.map(r => r.map(s => (s || '').trim())).filter(r => r[1])
    .map(([flag, name, capital, currency, languages, region, note, gdp, industries]) => {
      const o = { id: flagToCode(flag) || '', flag, name, capital, currency, languages, region, note };
      const g = parseFloat((gdp || '').replace(/[,$\s]/g, '')); if (g > 0) o.gdp = Math.round(g);
      if (industries) o.industries = industries;
      return o;
    });
  if (!list.length) throw new Error('読み込める行がありませんでした（1行目は見出し行として無視されます）');
  customData = list; LS.set('custom', list); applyDataset();
  return list.length;
}
function applyDataset() {
  countries = customData || DEFAULTS;
  state.order = null; cur = null;
  buildIndex(); fillRegions(); ensureCurrent(); render(); refreshInfo();
}
function refreshInfo() {
  $('#dataset-info').textContent = `現在のデータ: ${customData ? 'CSVから読み込み' : '標準データ（世界の国々）'} / ${countries.length}件`;
  $('#progress-info').textContent = `記憶済み ${known.size} / ${countries.length}`;
}

/* ---------- per-user view options (floating, translucent panel) ----------
   Importance is expressed ONLY through three shared tiers (強調 / 標準 / サブ). Every independent item is assigned to a tier,
   so two items in the same tier always look alike; no item gets a hidden size or colour of its own.
   Dependent items (英語名・現地表記 → 国名, 為替レート → 通貨) may instead "follow" their parent. */
// [key, label, element selector, kind, parent+factor for dependents, selector whose rendered font-size we report]
const VIEW_ITEMS = [
  ['name', '国名', '#name', 'text', null, '#name'],
  ['nameEn', '　└ 英語名', '#name-en', 'text', ['name', .42], '#name-en'],
  ['nameNative', '　└ 現地での表記', '#name-native', 'text', ['name', .37], '#name-native'],
  ['region', '地域タグ', '#region-chip', 'text', null, '#region-chip'],
  ['flag', '国旗（幅）', '.flagbox', 'flag', null, '.flagbox'],
  ['capital', '首都', '.fact[data-k=capital]', 'text', null, '.fact[data-k=capital] dd'],
  ['currency', '通貨', '.fact[data-k=currency]', 'text', null, '.fact[data-k=currency] dd'],
  ['rate', '　└ 為替レート', '#f-rate', 'text', ['currency', .68], '#f-rate'],
  ['gdp', '1人当たりGDP', '.fact[data-k=gdp]', 'text', null, '.fact[data-k=gdp] dd'],
  ['languages', '公用語', '.fact[data-k=languages]', 'text', null, '.fact[data-k=languages] dd'],
  ['industries', '主要産業', '.fact[data-k=industries]', 'text', null, '.fact[data-k=industries] dd'],
  ['note', 'ポイント', '.fact[data-k=note]', 'text', null, '.fact[data-k=note] dd'],
  ['world', '世界地図', '.map.main', 'toggle'],
  ['zoom', '周辺の拡大図', '.map.zoom', 'toggle'],
];
const ITEM = Object.fromEntries(VIEW_ITEMS.map(i => [i[0], i]));
const TIERS_DEFAULT = { em: 3.8, normal: 2.2, sub: 1.6, emColor: '#ffb84d' };   // font sizes in --u units
const FLAG_DEFAULT = 27;
// which tier each item sits in by default ('follow' = relative to its parent item)
const DEFAULT_TIER = { name: 'em', capital: 'em', currency: 'normal', languages: 'normal', gdp: 'sub', industries: 'sub', note: 'sub', region: 'sub',
  nameEn: 'follow', nameNative: 'follow', rate: 'follow' };
const TIER_LABEL = { em: '強', normal: '標', sub: 'サ', follow: '従' };
const TIER_TITLE = { em: '強調', normal: '標準', sub: 'サブ情報', follow: '親項目に従う（親より控えめ）' };

let view = LS.get('view2', {});           // { key: { show, tier, custom } }  custom = explicit size (u) overriding the tier
let tiers = Object.assign({}, TIERS_DEFAULT, LS.get('tiers2', {}));
const vget = k => Object.assign({ show: true, tier: DEFAULT_TIER[k] || null, custom: null }, view[k]);
const vset = (k, patch) => { view[k] = { ...vget(k), ...patch }; LS.set('view2', view); };
const saveTiers = () => LS.set('tiers2', tiers);
function fsOf(k) {                          // effective size (u) of an item
  const v = vget(k), it = ITEM[k];
  if (it[3] === 'flag') return v.custom ?? FLAG_DEFAULT;
  if (v.custom != null) return v.custom;
  if (v.tier === 'follow' && it[4]) return fsOf(it[4][0]) * it[4][1];
  return tiers[v.tier === 'follow' ? 'sub' : v.tier] ?? tiers.sub;
}
function applyView() {
  const root = document.documentElement;
  root.style.setProperty('--em-color', tiers.emColor);
  for (const [k, , sel, kind] of VIEW_ITEMS) {
    const v = vget(k);
    const role = kind === 'text' ? (v.tier === 'follow' && !ITEM[k][4] ? 'sub' : v.tier) : null;
    document.querySelectorAll(sel).forEach(e => {
      e.classList.toggle('off', !v.show);
      for (const r of ['em', 'normal', 'sub', 'follow']) e.classList.toggle('role-' + r, role === r);
    });
    if (kind !== 'toggle') root.style.setProperty('--fs-' + k, +fsOf(k).toFixed(2));
    if (k === 'flag' || k === 'world' || k === 'zoom') document.body.classList.toggle(k + '-off', !v.show);
  }
  document.body.classList.toggle('maps-off', !vget('world').show && !vget('zoom').show);
  fitName();
  if (!$('#viewpanel').hidden) { refreshPx(); syncRows(); }
}
function renderedPx(k) {
  const it = ITEM[k], e = it[5] && document.querySelector(it[5]);
  if (!e || e.classList.contains('off') || e.offsetParent === null) return '–';
  return Math.round(k === 'flag' ? e.getBoundingClientRect().width : parseFloat(getComputedStyle(e).fontSize)) + 'px';
}
function uPx() { const p = $('#uprobe'); return p ? p.getBoundingClientRect().width : 0; }
function refreshPx() {
  for (const o of document.querySelectorAll('#view-opts output[data-k]')) o.textContent = renderedPx(o.dataset.k);
  const u = uPx();
  for (const t of ['em', 'normal', 'sub']) { const o = $('#tier-' + t + '-o'); if (o) o.textContent = Math.round(tiers[t] * u) + 'px'; }
}
const rowRefs = {};
function syncRows() {
  for (const [k, r] of Object.entries(rowRefs)) {
    const v = vget(k);
    if (document.activeElement !== r.range) r.range.value = +fsOf(k).toFixed(1);
    r.seg.querySelectorAll('button').forEach(b => b.classList.toggle('on', v.custom == null && b.dataset.tier === v.tier));
  }
}

// presets only re-assign tiers / visibility; the tier sizes themselves are edited separately
const PRESETS = {
  '標準': {},
  '国名を強調': { capital: { tier: 'normal' } },
  '首都を強調': { name: { tier: 'normal' } },
  '通貨を強調': { name: { tier: 'normal' }, capital: { tier: 'normal' }, currency: { tier: 'em' } },
  '経済を強調': { name: { tier: 'normal' }, capital: { tier: 'normal' }, currency: { tier: 'em' }, gdp: { tier: 'em' }, industries: { tier: 'em' }, languages: { tier: 'sub' } },
  'シンプル': { nameEn: { show: false }, nameNative: { show: false }, region: { show: false }, currency: { show: false }, rate: { show: false }, gdp: { show: false },
    languages: { show: false }, industries: { show: false }, note: { show: false }, zoom: { show: false } },
};
function applyPreset(name) {
  view = {};
  for (const [k, p] of Object.entries(PRESETS[name])) view[k] = { ...p };
  LS.set('view2', view); buildViewOpts(); applyView();
}
function buildViewOpts() {
  const box = $('#view-opts'); box.innerHTML = '';
  for (const k in rowRefs) delete rowRefs[k];
  $('#vp-presets').replaceChildren(...Object.keys(PRESETS).map(n => { const b = document.createElement('button'); b.type = 'button'; b.textContent = n; b.onclick = () => applyPreset(n); return b; }));
  // --- shared tiers
  const tbox = $('#tier-opts'); tbox.innerHTML = '';
  for (const [t, label] of [['em', '強調'], ['normal', '標準'], ['sub', 'サブ']]) {
    const lab = document.createElement('span'); lab.textContent = label;
    const r = document.createElement('input'); r.type = 'range'; r.min = .8; r.max = 10; r.step = .1; r.value = tiers[t];
    const o = document.createElement('output'); o.id = `tier-${t}-o`;
    r.oninput = () => { tiers[t] = +r.value; saveTiers(); applyView(); };
    tbox.append(lab, r, o);
  }
  const cl = document.createElement('span'); cl.textContent = '強調色';
  const c = document.createElement('input'); c.type = 'color'; c.value = tiers.emColor;
  c.oninput = () => { tiers.emColor = c.value; saveTiers(); applyView(); };
  tbox.append(cl, c, document.createElement('span'));
  // --- per item
  for (const [k, label, , kind, dep] of VIEW_ITEMS) {
    const v = vget(k);
    const l = document.createElement('label'); l.className = 'show';
    l.innerHTML = '<input type="checkbox"> <span></span>'; l.querySelector('span').textContent = label;
    const cb = l.querySelector('input'); cb.checked = v.show;
    const cells = [l];
    if (kind !== 'toggle') {
      const seg = document.createElement('div'); seg.className = 'rseg';
      const range = document.createElement('input'); range.type = 'range';
      const out = document.createElement('output'); out.dataset.k = k;
      if (kind === 'flag') { range.min = 8; range.max = 44; }
      else {
        range.min = .8; range.max = 12;
        for (const tier of dep ? ['follow', 'em', 'normal', 'sub'] : ['em', 'normal', 'sub']) {
          const b = document.createElement('button'); b.type = 'button'; b.dataset.tier = tier; b.textContent = TIER_LABEL[tier]; b.title = TIER_TITLE[tier];
          b.onclick = () => { vset(k, { tier, custom: null }); applyView(); };
          seg.append(b);
        }
      }
      range.step = .1;
      range.oninput = () => { vset(k, { custom: +range.value }); applyView(); };
      rowRefs[k] = { range, seg };
      cells.push(kind === 'flag' ? Object.assign(document.createElement('span'), { className: 'na', textContent: '' }) : seg, range, out);
      if (kind === 'flag') cells.splice(1, 1, document.createElement('span'));
    } else {
      const n = document.createElement('span'); n.className = 'na'; n.textContent = '表示／非表示のみ'; cells.push(n);
    }
    cb.onchange = () => { vset(k, { show: cb.checked }); cells.forEach(c => c.classList.toggle('row-off', !cb.checked)); applyView(); };
    cells.forEach(c => c.classList.toggle('row-off', !v.show));
    box.append(...cells);
  }
  syncRows(); refreshPx();
}
function toggleViewPanel(force) {
  const p = $('#viewpanel'); const open = force ?? p.hidden;
  p.hidden = !open; if (open) { buildViewOpts(); } $('#btn-view').classList.toggle('on', open);
}

/* ---------- minimizable panels ---------- */
function applyMin() {
  for (const el of document.querySelectorAll('.panel')) {
    const m = !!state.min[el.dataset.panel];
    el.classList.toggle('min', m);
    const b = el.querySelector(':scope>.min-btn');
    b.textContent = m ? '＋' : '–';
    b.title = (m ? '元に戻す: ' : '最小化: ') + el.dataset.label;
  }
  document.body.classList.toggle('maps-min', !!(state.min.world && state.min.zoom));
  fitName();
}
function toggleMin(id) { state.min[id] = !state.min[id]; applyMin(); saveState(); }
function initPanels() {
  for (const el of document.querySelectorAll('.panel')) {
    const b = document.createElement('button');
    b.className = 'min-btn'; b.type = 'button';
    b.onclick = e => { e.stopPropagation(); toggleMin(el.dataset.panel); };
    el.prepend(b);
    el.addEventListener('click', e => { if (el.classList.contains('min') && !e.target.closest('.min-btn')) toggleMin(el.dataset.panel); });
  }
  applyMin();
}
let toastT;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, 2200); }
function cycle(sel) { const o = [...sel.options]; sel.selectedIndex = (sel.selectedIndex + 1) % o.length; sel.dispatchEvent(new Event('change')); }
function toggleBar() {
  const off = document.body.classList.toggle('controls-off');
  if (off) toast('H キーで操作バーを再表示'); fitName();
}

/* ---------- wiring ---------- */
function init() {
  buildMaps();
  buildIndex(); fillRegions(); initPanels(); applyView();
  cur = state.current && byName.has(state.current) ? state.current : order[0];
  $('#interval').value = String(state.interval);
  $('#btn-shuffle').classList.toggle('on', state.shuffle);
  ensureCurrent(); render(); refreshInfo();
  preloadAllWhenIdle();
  refreshRates().then(() => { const c = byName.get(cur); if (c) setRich('#f-rate', rateText(c)); });

  $('#btn-next').onclick = () => { next(); };
  $('#btn-prev').onclick = () => { prev(); };
  $('#btn-known').onclick = $('#btn-unknown').onclick = toggleKnown;
  $('#btn-auto').onclick = toggleAuto;
  $('#btn-quiz').onclick = () => { state.quiz = !state.quiz; revealed = false; applyQuiz(); saveState(); if (auto) schedule(); };
  $('#btn-shuffle').onclick = () => setShuffle(!state.shuffle);
  $('#btn-full').onclick = toggleFull;
  $('#btn-hide').onclick = toggleBar;
  addEventListener('resize', fitName);
  $('#reveal').onclick = reveal;
  $('#stage').addEventListener('click', e => { if (state.quiz && !revealed && !e.target.closest('button')) reveal(); });
  $('#btn-show-all').onclick = () => { state.region = 'all'; $('#region').value = 'all'; setStatus('all'); };
  $('#region').onchange = e => setRegion(e.target.value);
  $('#interval').onchange = e => { state.interval = +e.target.value; saveState(); if (auto) schedule(); };
  document.querySelectorAll('#status-seg button').forEach(b => b.onclick = () => setStatus(b.dataset.status));

  const dlg = $('#dlg');
  const openSettings = () => { refreshInfo(); $('#csv-msg').textContent = ''; dlg.showModal(); };
  $('#btn-settings').onclick = openSettings;
  $('#dlg-close').onclick = () => dlg.close();
  dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });   // click on the backdrop / padding closes
  document.addEventListener('pointerdown', e => {                                 // click or tap outside the view panel closes it
    if (!$('#viewpanel').hidden && !e.target.closest('#viewpanel, #btn-view')) toggleViewPanel(false);
  });
  $('#csv-file').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    const m = $('#csv-msg'); m.classList.remove('err');
    try { m.textContent = `${importCSV(await f.text())}件を読み込みました`; }
    catch (err) { m.textContent = err.message; m.classList.add('err'); }
    e.target.value = '';
  };
  $('#btn-default-data').onclick = () => { customData = null; LS.del('custom'); applyDataset(); $('#csv-msg').textContent = '標準データに戻しました'; };
  $('#btn-reset-view').onclick = () => { view = {}; LS.del('view2'); tiers = { ...TIERS_DEFAULT }; LS.del('tiers2'); layout = { ...LAYOUT_DEFAULT }; LS.del('layout2'); buildViewOpts(); applyView(); syncLayoutUI(); fitLayout(); };
  $('#lo-sp').oninput = e => setLayout({ sp: +e.target.value });
  $('#lo-zoom').oninput = e => setLayout({ zoom: +e.target.value });
  $('#lo-fit').onchange = e => setLayout({ fit: e.target.checked });
  syncLayoutUI();
  $('#btn-view').onclick = () => toggleViewPanel();
  $('#vp-close').onclick = () => toggleViewPanel(false);
  const op = $('#vp-op'); op.value = LS.get('vpOpacity', .8);
  const setOp = () => { document.documentElement.style.setProperty('--vp-a', op.value); LS.set('vpOpacity', +op.value); };
  op.oninput = setOp; setOp();
  addEventListener('resize', () => { if (!$('#viewpanel').hidden) refreshPx(); });
  $('#btn-reset-progress').onclick = () => { known.clear(); saveKnown(); ensureCurrent(); render(); refreshInfo(); };

  addEventListener('keydown', e => {
    if (dlg.open || e.target.matches('select,input') || e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 'arrowright') next();
    else if (k === 'arrowleft') prev();
    else if (k === ' ') { e.preventDefault(); (state.quiz && !revealed) ? reveal() : next(); }
    else if (k === 'k') toggleKnown();
    else if (k === 'p') toggleAuto();
    else if (k === 'q') $('#btn-quiz').click();
    else if (k === 's') $('#btn-shuffle').click();
    else if (k === 'f') toggleFull();
    else if (k === 'h') toggleBar();
    else if (k === '1') setStatus('all');
    else if (k === '2') setStatus('unknown');
    else if (k === '3') setStatus('known');
    else if (k === 'r') { cycle($('#region')); toast('地域: ' + $('#region').selectedOptions[0].textContent); }
    else if (k === 'i') { cycle($('#interval')); toast('間隔: ' + $('#interval').selectedOptions[0].textContent); }
    else if (k === 'm') toggleMin('world');
    else if (k === 'z') toggleMin('zoom');
    else if (k === 'g') toggleMin('flag');
    else if (k === 'o') openSettings();
    else if (k === 'v') toggleViewPanel();
    else if (k === 'escape') toggleViewPanel(false);
  });
  // auto-hide the bars while a slideshow is running
  let idleT;
  const wake = () => { document.body.classList.remove('idle'); clearTimeout(idleT); if (auto) idleT = setTimeout(() => document.body.classList.add('idle'), 3000); };
  ['mousemove', 'pointerdown', 'keydown', 'touchstart'].forEach(ev => addEventListener(ev, wake, { passive: true }));
  window.__wake = wake;
}
init();
})();
