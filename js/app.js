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
  shuffle: false, interval: 8, revealAt: .5, order: null, current: null, min: {},
}, LS.get('state', {}));

let order = [];       // names, in play order
let byName = new Map();
let cur = null;       // current country name
let revealed = false;
let auto = false, timer = null, revealTimer = null;

const saveState = () => LS.set('state', { status: state.status, region: state.region, quiz: state.quiz,
  shuffle: state.shuffle, interval: state.interval, revealAt: state.revealAt, order, current: cur, min: state.min, barOff: document.body.classList.contains('controls-off') });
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
let study = null;       // active study session (see below)
const matches = c => !!study || inRegion(c) && (state.status === 'all' || (state.status === 'known') === known.has(c.name));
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
  zoomGeo = geo;
  drawZoom();
}

/* ---------- zoom map: view window + neighbouring countries (name + flag) ----------
   The neighbour set is fixed per country (build time: land borders + close sea neighbours), so it never depends on the screen size.
   The window is derived from the country and its neighbours (their nearest outline points), then widened to the panel's aspect ratio. */
let zoomGeo = null;
const bboxCache = new Map();
const rectsHit = (a, b, pad = 0) => a.x < b.x + b.w + pad && a.x + a.w + pad > b.x && a.y < b.y + b.h + pad && a.y + a.h + pad > b.y;
function bboxOf(el, id) {
  let bb = bboxCache.get(id);
  if (!bb) { const r = el.getBBox(); bb = { x: r.x, y: r.y, w: r.width, h: r.height }; bboxCache.set(id, bb); }
  return bb;
}
// the target's main landmass (overseas territories like French Guiana must not stretch the window)
function targetBox(geo) { return geo.mb ? { x: geo.mb[0], y: geo.mb[1], w: Math.max(2, geo.mb[2] - geo.mb[0]), h: Math.max(2, geo.mb[3] - geo.mb[1]) } : { x: geo.x - 2, y: geo.y - 2, w: 4, h: 4 }; }
function drawZoom() {
  const geo = zoomGeo, z = $('#map-zoom');
  if (!geo || !z) return;
  const box = z.getBoundingClientRect();
  const asp = box.width > 20 && box.height > 20 ? box.width / box.height : 1.6;
  const ob = targetBox(geo);
  // bounds: the country + the nearest outline point of every neighbour
  let x0 = ob.x, y0 = ob.y, x1 = ob.x + ob.w, y1 = ob.y + ob.h;
  const nbs = (geo.nb || []).map(([id, nx, ny]) => ({ c: defaultById.get(id), nx, ny })).filter(n => n.c);
  for (const n of nbs) { x0 = Math.min(x0, n.nx); y0 = Math.min(y0, n.ny); x1 = Math.max(x1, n.nx); y1 = Math.max(y1, n.ny); }
  let w = x1 - x0, h = y1 - y0;
  const padX = Math.max(w * .6, 30), padY = Math.max(h * .6, 20);   // generous margins: room for the labels
  w += padX * 2; h += padY * 2;
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  // match the panel's aspect ratio without squashing: grow the shorter side
  let zw = Math.max(w, h * asp, 80 * asp), zh = zw / asp;
  if (zw > WORLD.w) { zw = WORLD.w; zh = zw / asp; }
  if (zh > WORLD.h) { zh = WORLD.h; zw = zh * asp; }
  const x = Math.min(WORLD.w - zw, Math.max(0, cx - zw / 2)), y = Math.min(WORLD.h - zh, Math.max(0, cy - zh / 2));
  z.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  z.setAttribute('viewBox', `${x.toFixed(1)} ${y.toFixed(1)} ${zw.toFixed(1)} ${zh.toFixed(1)}`);
  pin(z, geo.x, geo.y, Math.max(3, zw * .03 * Math.min(1, 160 / Math.max(zw, 160) * 3)));
  z.querySelectorAll('.nbr').forEach(e => e.remove());
  z.querySelectorAll('.land.nb').forEach(e => e.classList.remove('nb'));
  for (const n of nbs) z.querySelector(`path[data-id="${n.c.id}"]`)?.classList.add('nb');   // neighbours get a slightly lighter fill
  if (box.height < 60) return;
  drawNeighbours(z, geo, nbs, { x, y, w: zw, h: zh }, zh / box.height, box.height);
}
function drawNeighbours(z, geo, nbs, vis, upp, boxH) {          // upp = user units per screen pixel
  const baseFs = Math.min(20, Math.max(10, boxH * .07)), baseFw = Math.min(38, Math.max(18, boxH * .14));
  const g = document.createElementNS(NS, 'g'); g.setAttribute('class', 'nbr');
  if (!vget('nbr').show) g.classList.add('off');
  const ob = targetBox(geo);
  const c0 = { x: ob.x + ob.w / 2, y: ob.y + ob.h / 2 };            // bearings are measured from the target's centre
  const anchors = nbs.map(n => ({ ...n, a: anchorFor(n, vis, z) })).filter(n => n.a)
    .sort((p, q) => Math.hypot(p.a.x - c0.x, p.a.y - c0.y) - Math.hypot(q.a.x - c0.x, q.a.y - c0.y));
  let result = [];
  // Each label slides only along the ray from the target through its country, so compass directions stay true
  // (Poland never ends up west of Germany). Labels shrink step by step until every neighbour fits.
  for (const scale of [1, .85, .72, .6, .5]) {
    const fs = baseFs * scale * upp, fw = baseFw * scale * upp, fh = fw * .75, m = fs * .3;
    const placed = [{ x: ob.x - m, y: ob.y - m, w: ob.w + 2 * m, h: ob.h + 2 * m }];   // never cover the target itself
    const out = []; let all = true;
    for (const n of anchors) {
      const tw = [...n.c.name].length * fs * 1.02, w = Math.max(fw, tw), h = fh + fs * .3 + fs * 1.15;
      let dx = n.a.x - c0.x, dy = n.a.y - c0.y; const len = Math.hypot(dx, dy) || 1; dx /= len; dy /= len;
      if (len < 1e-3) { dx = 0; dy = -1; }
      const rectAt = s => ({ x: c0.x + dx * s - w / 2, y: c0.y + dy * s - h / 2, w, h });
      const inside = r => r.x >= vis.x + m && r.y >= vis.y + m && r.x + r.w <= vis.x + vis.w - m && r.y + r.h <= vis.y + vis.h - m;
      const step = h * .5, spots = [];
      for (let k = 0; k <= 40; k++) spots.push(len + k * step);            // anchor first, then further out along the ray
      for (let k = 1; k <= 12; k++) spots.push(len - k * step);            // or closer in
      let spot = null;
      for (const sv of spots) { if (sv < 0) continue; const r = rectAt(sv); if (inside(r) && !placed.some(p => rectsHit(r, p, m))) { spot = r; break; } }
      if (!spot) {   // the ray leaves the window before there is room: take the farthest in-window point on the ray
        for (let sv = len; sv > 0; sv -= step * .5) { const r = rectAt(sv); if (inside(r) && !placed.some(p => rectsHit(r, p, m))) { spot = r; break; } }
      }
      if (!spot) { all = false; if (scale > .5) break; continue; }
      placed.push(spot); out.push({ n, spot, fs, fw, fh, a: n.a });
    }
    result = out;
    if (all) break;
  }
  for (const { n, spot, fs, fw, fh, a } of result) {
    const code = (flagToCode(n.c.flag) || n.c.id).toLowerCase(), cx = spot.x + spot.w / 2;
    const away = Math.hypot(cx - a.x, spot.y + spot.h / 2 - a.y) > Math.max(spot.w, spot.h) * .6;   // label had to move off its country: draw a leader
    if (away) g.insertAdjacentHTML('beforeend', `<line class="nbr-lead" x1="${a.x.toFixed(2)}" y1="${a.y.toFixed(2)}" x2="${cx.toFixed(2)}" y2="${(spot.y + fh / 2).toFixed(2)}"/><circle class="nbr-dot" cx="${a.x.toFixed(2)}" cy="${a.y.toFixed(2)}" r="${(fs * .22).toFixed(2)}"/>`);
    g.insertAdjacentHTML('beforeend', `<image href="flags/${code}.svg" x="${(cx - fw / 2).toFixed(2)}" y="${spot.y.toFixed(2)}" width="${fw.toFixed(2)}" height="${fh.toFixed(2)}" preserveAspectRatio="xMidYMid slice"/>`
      + `<rect class="nbr-frame" x="${(cx - fw / 2).toFixed(2)}" y="${spot.y.toFixed(2)}" width="${fw.toFixed(2)}" height="${fh.toFixed(2)}"/>`
      + `<text class="nbr-name" x="${cx.toFixed(2)}" y="${(spot.y + fh + fs * 1.05).toFixed(2)}" font-size="${fs.toFixed(2)}" text-anchor="middle" stroke-width="${(fs * .24).toFixed(2)}">${n.c.name.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</text>`);
  }
  z.insertBefore(g, z.querySelector('.pin'));
}
// a point inside the neighbour's *visible* part, as close as possible to the target (so the label sits on screen even for huge countries)
function anchorFor(n, vis, z) {
  const el = z.querySelector(`path[data-id="${n.c.id}"]`);
  if (!el) return { x: n.nx, y: n.ny };                       // no outline (tiny country): use its point
  const bb = bboxOf(el, n.c.id);
  const x0 = Math.max(bb.x, vis.x), y0 = Math.max(bb.y, vis.y), x1 = Math.min(bb.x + bb.w, vis.x + vis.w), y1 = Math.min(bb.y + bb.h, vis.y + vis.h);
  if (x1 <= x0 || y1 <= y0) return { x: Math.min(vis.x + vis.w, Math.max(vis.x, n.nx)), y: Math.min(vis.y + vis.h, Math.max(vis.y, n.ny)) };
  let best = null, bestD = Infinity;
  const N = 16;
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
    const px = x0 + (x1 - x0) * (i + .5) / N, py = y0 + (y1 - y0) * (j + .5) / N;
    if (!el.isPointInFill(new DOMPoint(px, py))) continue;
    const d = Math.hypot(px - n.nx, py - n.ny);
    if (d < bestD) { bestD = d; best = { x: px, y: py }; }
  }
  return best || { x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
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
  $('#pos').textContent = study ? `残り ${study.deck.length}` : `${i} / ${vis.length}`;
  updateCounts();
  fitName();          // after ALL texts are in place, so the first card is fitted too
  saveState();
  preloadAround();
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
    const floor = matchMedia('(max-width:520px)').matches ? .8 : .35;   // phones: keep text readable, scroll instead of shrinking further
    for (let i = 0; i < 24 && over() && f > floor; i++) { f = +(f * .94).toFixed(3); root.style.setProperty('--fit', f); fitNameOnly(); }
  }
  st.style.overflow = over() ? 'auto' : 'hidden';   // only scrolls as a last resort
  fitting = false;
}
function setLayout(patch) { layout = { ...layout, ...patch }; LS.set('layout2', layout); fitLayout(); syncLayoutUI(); }
// autoplay wait time (seconds): one value, shown in the bar's select and in the settings panel
function ensureIntervalOption(sec) {
  const sel = $('#interval');
  if (![...sel.options].some(o => +o.value === sec)) {
    const o = new Option(sec + '秒', sec);
    const after = [...sel.options].find(x => +x.value > sec);
    sel.add(o, after || null);
  }
  sel.value = String(sec);
}
function setIntervalSec(sec) {
  state.interval = Math.min(60, Math.max(2, Math.round(sec)));
  ensureIntervalOption(state.interval); syncLayoutUI(); saveState(); if (auto) schedule();
}
function syncLayoutUI() {
  $('#lo-rv').value = Math.round(state.revealAt * 100); $('#lo-rv-o').textContent = Math.round(state.revealAt * 100) + '%';
  $('#lo-int').value = state.interval; $('#lo-int-o').textContent = state.interval + '秒';
  $('#lo-sp').value = layout.sp; $('#lo-sp-o').textContent = Math.round(layout.sp * 100) + '%';
  $('#lo-fit').checked = layout.fit;
}

function updateCounts() {
  const base = countries.filter(inRegion);
  $('#n-all').textContent = base.length;
  $('#n-known').textContent = base.filter(c => known.has(c.name)).length;
  $('#n-unknown').textContent = base.filter(c => !known.has(c.name)).length;
  document.querySelectorAll('#status-seg button').forEach(b => b.classList.toggle('on', b.dataset.status === state.status));
}
// which items the flash-card mode blinds (blurs) in its first phase
let blind = new Set(LS.get('blind', ['name', 'nameEn', 'nameNative', 'capital']));
function applyBlind() {
  for (const [k, , sel, isText, , fitSel] of VIEW_ITEMS) {
    if (!isText) continue;
    const el = document.querySelector(fitSel || sel);
    if (el) el.classList.toggle('blindable', blind.has(k));
  }
}
function applyQuiz() {
  const blindOn = state.quiz || !!study;                 // a study session always starts each card blinded
  document.body.classList.toggle('quiz', blindOn);
  document.body.classList.toggle('hidden-answer', blindOn && !revealed);
  document.documentElement.style.setProperty('--rv', state.revealAt);
  $('#reveal').hidden = !(blindOn && !revealed);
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
  bar.classList.remove('revealed');
  if (state.quiz) revealTimer = setTimeout(() => { reveal(); bar.classList.add('revealed'); }, ms * state.revealAt);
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
  $('#auto-label').innerHTML = '▶ <span class="lbl-x">未記憶を</span>オート<span class="lbl-y">プレイ</span>'; $('#btn-auto').classList.remove('on');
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
   Every text item is placed in one of three roles: 主要情報 / 情報 / 副情報. A role is a frame with its own maximum font size and
   style; inside it, each text shrinks automatically until it fits (long names, long lists...). No manual font sizes anywhere. */
const ROLES = { em: { label: '主要', title: '主要情報（大きく強調）', max: 3.8 }, normal: { label: '情報', title: '情報（標準）', max: 2.2 }, sub: { label: '副', title: '副情報（小さく控えめ）', max: 1.5 } };
// [key, label, element selector, text?, max lines, element that carries the text (auto-fitted)]
const VIEW_ITEMS = [
  ['name', '国名', '#name', true, 2, '#name'],
  ['nameEn', '　└ 英語名', '#name-en', true, 2, '#name-en'],
  ['nameNative', '　└ 現地での表記', '#name-native', true, 2, '#name-native'],
  ['region', '地域タグ', '#region-chip', true, 1, null],
  ['capital', '首都', '.fact[data-k=capital]', true, 2, '.fact[data-k=capital] dd'],
  ['currency', '通貨', '.fact[data-k=currency]', true, 2, '.fact[data-k=currency] dd'],
  ['rate', '　└ 為替レート', '#f-rate', true, 1, '#f-rate'],
  ['gdp', '1人当たりGDP', '.fact[data-k=gdp]', true, 1, '.fact[data-k=gdp] dd'],
  ['languages', '公用語', '.fact[data-k=languages]', true, 2, '.fact[data-k=languages] dd'],
  ['industries', '主要産業', '.fact[data-k=industries]', true, 2, '.fact[data-k=industries] dd'],
  ['note', 'ポイント', '.fact[data-k=note]', true, 2, '.fact[data-k=note] dd'],
  ['nbr', '隣接国の国名・国旗', '.nbr', false],
  ['flag', '国旗', '.flagbox', false],
  ['world', '世界地図', '.map.main', false],
  ['zoom', '周辺の拡大図', '.map.zoom', false],
];
const ITEM = Object.fromEntries(VIEW_ITEMS.map(i => [i[0], i]));
const DEFAULT_ROLE = { name: 'em', capital: 'em', currency: 'normal', languages: 'normal', gdp: 'normal', industries: 'normal',
  nameEn: 'sub', nameNative: 'sub', region: 'sub', rate: 'sub', note: 'sub' };

let view = LS.get('view3', {});           // { key: { show, role } }
const vget = k => Object.assign({ show: true, role: DEFAULT_ROLE[k] || null }, view[k]);
const vset = (k, patch) => { view[k] = { ...vget(k), ...patch }; LS.set('view3', view); };

function applyView() {
  const root = document.documentElement;
  for (const [k, , sel, isText] of VIEW_ITEMS) {
    const v = vget(k);
    document.querySelectorAll(sel).forEach(e => {
      e.classList.toggle('off', !v.show);
      for (const r in ROLES) e.classList.toggle('role-' + r, isText && v.role === r);
    });
    if (isText) root.style.setProperty('--fs-' + k, ROLES[v.role].max);   // the role's frame: maximum size, auto-fit shrinks below it
    if (k === 'flag' || k === 'world' || k === 'zoom') document.body.classList.toggle(k + '-off', !v.show);
  }
  document.body.classList.toggle('maps-off', !vget('world').show && !vget('zoom').show);
  fitName();
  if (!$('#viewpanel').hidden) syncRows();
}
// shrink an element's font until it fits its box (width, and at most `lines` lines)
function fitText(el, lines) {
  el.style.fontSize = '';
  if (!el.offsetParent) return;
  let fs = parseFloat(getComputedStyle(el).fontSize);
  const lh = parseFloat(getComputedStyle(el).lineHeight) / fs || 1.3;
  const over = () => el.scrollWidth > el.clientWidth + 1 || el.getBoundingClientRect().height > fs * lh * lines + 2;
  for (let i = 0; i < 14 && over() && fs > 9; i++) { fs *= .92; el.style.fontSize = fs + 'px'; }
}
function fitNameOnly() {
  const h = $('#name'), n = [...h.textContent].length;
  h.classList.toggle('nowrap', n <= 6);                       // up to 6 chars: never wrap
  for (const [, , , isText, lines, fitSel] of VIEW_ITEMS) {
    if (!isText || !fitSel) continue;
    const el = document.querySelector(fitSel);
    if (el) fitText(el, el === h && n <= 6 ? 1 : lines);
  }
}

const PRESETS = {
  '標準': {},
  '国名を主役に': { capital: { role: 'normal' } },
  '首都を主役に': { name: { role: 'normal' } },
  '通貨を主役に': { name: { role: 'normal' }, capital: { role: 'normal' }, currency: { role: 'em' }, rate: { role: 'normal' } },
  '経済を主役に': { name: { role: 'normal' }, capital: { role: 'normal' }, currency: { role: 'em' }, gdp: { role: 'em' }, industries: { role: 'em' }, languages: { role: 'sub' } },
  'シンプル': { nameEn: { show: false }, nameNative: { show: false }, region: { show: false }, currency: { show: false }, rate: { show: false }, gdp: { show: false },
    languages: { show: false }, industries: { show: false }, note: { show: false }, zoom: { show: false } },
};
function applyPreset(name) {
  view = {};
  for (const [k, p] of Object.entries(PRESETS[name])) view[k] = { ...p };
  LS.set('view3', view); buildViewOpts(); applyView();
}
const rowRefs = {};
function syncRows() {
  for (const [k, seg] of Object.entries(rowRefs)) seg.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.role === vget(k).role));
}
function buildViewOpts() {
  const box = $('#view-opts'); box.innerHTML = '';
  for (const k in rowRefs) delete rowRefs[k];
  $('#vp-presets').replaceChildren(...Object.keys(PRESETS).map(n => { const b = document.createElement('button'); b.type = 'button'; b.textContent = n; b.onclick = () => applyPreset(n); return b; }));
  for (const t of ['項目', '重要度', '🃏 隠す']) { const h = document.createElement('span'); h.className = 'hd'; h.textContent = t; box.append(h); }
  for (const [k, label, , isText] of VIEW_ITEMS) {
    const v = vget(k);
    const l = document.createElement('label'); l.className = 'show';
    l.innerHTML = '<input type="checkbox"> <span></span>'; l.querySelector('span').textContent = label;
    const cb = l.querySelector('input'); cb.checked = v.show;
    const cells = [l];
    if (isText) {
      const seg = document.createElement('div'); seg.className = 'rseg';
      for (const [role, r] of Object.entries(ROLES)) {
        const b = document.createElement('button'); b.type = 'button'; b.dataset.role = role; b.textContent = r.label; b.title = r.title;
        b.onclick = () => { vset(k, { role }); applyView(); };
        seg.append(b);
      }
      rowRefs[k] = seg; cells.push(seg);
      const bl = document.createElement('label'); bl.className = 'blind'; bl.title = 'フラッシュカードで前半に隠す';
      bl.innerHTML = '<input type="checkbox"> 隠す'; const bc = bl.querySelector('input'); bc.checked = blind.has(k);
      bc.onchange = () => { bc.checked ? blind.add(k) : blind.delete(k); LS.set('blind', [...blind]); applyBlind(); };
      cells.push(bl);
    } else { const n = document.createElement('span'); n.className = 'na'; n.textContent = '表示／非表示のみ'; cells.push(n); }
    cb.onchange = () => { vset(k, { show: cb.checked }); cells.forEach(c => c.classList.toggle('row-off', !cb.checked)); applyView(); };
    cells.forEach(c => c.classList.toggle('row-off', !v.show));
    box.append(...cells);
  }
  syncRows();
}
function toggleViewPanel(force) {
  const p = $('#viewpanel'); const open = force ?? p.hidden;
  p.hidden = !open; if (open) { buildViewOpts(); } $('#btn-view').classList.toggle('on', open);
}

/* ---------- study session: choose a set, blind -> tap to reveal -> flick left (memorized) / right (back to unmemorized) ---------- */
const STUDY_ALL = '__all__';
function openStudyDialog() {
  if (study) return;
  stopAuto();
  const o = LS.get('studyOpts', { unk: true, shuf: true });
  $('#st-unk').checked = o.unk; $('#st-shuf').checked = o.shuf;
  const box = $('#study-sets'); box.innerHTML = '';
  const regions = [...new Set(countries.map(c => c.region).filter(Boolean))];
  const sets = [[STUDY_ALL, 'すべての国', countries], ...regions.map(r => [r, r, countries.filter(c => c.region === r)])];
  for (const [key, label, list] of sets) {
    const unk = list.filter(c => !known.has(c.name)).length;
    const b = document.createElement('button'); b.type = 'button';
    b.innerHTML = '<b></b><small></small>'; b.querySelector('b').textContent = label;
    b.querySelector('small').textContent = `未記憶 ${unk} / 全 ${list.length}`;
    if ((state.region === 'all' ? STUDY_ALL : state.region) === key) b.classList.add('cur');   // preselect the current filter
    b.onclick = () => { LS.set('studyOpts', { unk: $('#st-unk').checked, shuf: $('#st-shuf').checked }); $('#studydlg').close(); startStudy(key, label); };
    box.append(b);
  }
  $('#studydlg').showModal();
}
function startStudy(key, label) {
  const unkOnly = $('#st-unk').checked, shuf = $('#st-shuf').checked;
  let list = countries.filter(c => key === STUDY_ALL || c.region === key);
  if (unkOnly) list = list.filter(c => !known.has(c.name));
  if (!list.length) { toast('このセットに未記憶のカードはありません'); return; }
  let deck = list.map(c => c.name);
  if (shuf) deck = shuffled(deck);
  study = { label, key, unkOnly, shuf, deck, total: deck.length, done: 0, again: 0, history: [] };
  document.body.classList.add('study');
  $('#studybar').hidden = false; $('#study-title').hidden = false; $('#study-title').textContent = '📚 ' + label;
  $('#studydone').hidden = true;
  studyShow();
}
function studyShow() {
  if (!study.deck.length) { studyFinish(); return; }
  cur = study.deck[0];
  render();                                   // blinded card (hidden-answer comes from applyQuiz)
  $('#sb-info').innerHTML = `残り ${study.deck.length}　暗記 ${study.done}/${study.total}`;
  fitName();
}
function studyAnswer(memorized) {
  if (!study || !study.deck.length) return;
  const name = study.deck.shift();
  study.history.push({ name, memorized, wasKnown: known.has(name), pos: 0 });
  if (memorized) { known.add(name); study.done++; }
  else { known.delete(name); study.again++; study.deck.splice(Math.min(study.deck.length, 4), 0, name); }   // comes back a few cards later
  saveKnown(); updateCounts();
  studyShow();
}
function studyUndo() {
  if (!study || !study.history.length) return;
  const h = study.history.pop();
  if (h.memorized) { study.done--; } else { study.again--; const i = study.deck.indexOf(h.name); if (i >= 0) study.deck.splice(i, 1); }
  h.wasKnown ? known.add(h.name) : known.delete(h.name); saveKnown(); updateCounts();
  study.deck.unshift(h.name);
  $('#studydone').hidden = true; studyShow();
}
function studyFinish() {
  $('#studydone-msg').textContent = `${study.label}：${study.done} 枚を暗記しました（未記憶に戻した回数 ${study.again}）`;
  $('#studydone').hidden = false; $('#sb-info').textContent = '完了';
}
function endStudy() {
  if (!study) return;
  study = null; document.body.classList.remove('study');
  $('#studybar').hidden = true; $('#study-title').hidden = true; $('#studydone').hidden = true;
  const st = $('#stage'); st.style.transform = ''; st.style.opacity = '';
  ensureCurrent(); render();
}
function studyKey(k, e) {
  if (k === 'escape') { if (!$('#viewpanel').hidden) return false; endStudy(); return true; }
  if (!$('#studydone').hidden) { if (k === 'enter' || k === ' ') { e.preventDefault(); $('#sd-again').click(); return true; } return false; }
  if (k === ' ' || k === 'enter') { e.preventDefault(); if (!revealed) reveal(); return true; }
  if (k === 'arrowleft') { e.preventDefault(); revealed ? flick(-1) : reveal(); return true; }
  if (k === 'arrowright') { e.preventDefault(); revealed ? flick(1) : reveal(); return true; }
  if (k === 'u') { studyUndo(); return true; }
  return false;
}
// animate the card off-screen, then apply the answer. dir -1 = left (memorized), +1 = right (back to unmemorized)
function flick(dir) {
  const st = $('#stage');
  st.style.transition = 'transform .22s ease-in, opacity .22s';
  st.style.transform = `translateX(${dir * innerWidth}px) rotate(${dir * 12}deg)`; st.style.opacity = '0';
  setTimeout(() => {
    st.style.transition = 'none'; st.style.transform = ''; st.style.opacity = '0';
    studyAnswer(dir < 0);
    requestAnimationFrame(() => { st.style.transition = 'opacity .18s'; st.style.opacity = ''; });
    setHints(0);
  }, 230);
}
function setHints(dx) {
  const t = Math.max(80, innerWidth * .22);
  $('.swipe-hint.l').style.opacity = dx < 0 ? Math.min(1, -dx / t) : 0;
  $('.swipe-hint.r').style.opacity = dx > 0 ? Math.min(1, dx / t) : 0;
}
function initStudy() {
  $('#btn-study').onclick = openStudyDialog;
  $('#studydlg-close').onclick = () => $('#studydlg').close();
  $('#studydlg').addEventListener('click', e => { if (e.target === $('#studydlg')) $('#studydlg').close(); });
  $('#sb-known').onclick = () => { if (!revealed) reveal(); else flick(-1); };
  $('#sb-again').onclick = () => { if (!revealed) reveal(); else flick(1); };
  $('#sb-undo').onclick = studyUndo; $('#sb-end').onclick = endStudy;
  $('#sd-end').onclick = endStudy;
  $('#sd-again').onclick = () => { const s0 = study; endStudy(); $('#st-unk').checked = s0.unkOnly; $('#st-shuf').checked = s0.shuf; startStudy(s0.key, s0.label); };
  // gestures on the card (touch + mouse)
  const st = $('#stage'); let g = null;
  st.addEventListener('pointerdown', e => {
    if (!study || e.button > 0 || e.target.closest('button,select,input')) return;
    g = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now(), dx: 0, moved: false };
  });
  st.addEventListener('pointermove', e => {
    if (!g || e.pointerId !== g.id) return;
    const dx = e.clientX - g.x, dy = e.clientY - g.y;
    if (!g.moved && (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy) * 1.2)) { g.moved = true; st.setPointerCapture(e.pointerId); st.classList.add('dragging'); st.style.transition = 'none'; }
    if (!g.moved) return;
    g.dx = dx;
    if (revealed) { st.style.transform = `translateX(${dx}px) rotate(${dx * .02}deg)`; setHints(dx); }
    else st.style.transform = `translateX(${dx * .15}px)`;        // before the reveal the card only wobbles
  });
  const end = e => {
    if (!g || e.pointerId !== g.id) return;
    const { dx, moved, t } = g; g = null; st.classList.remove('dragging');
    const v = Math.abs(dx) / Math.max(1, performance.now() - t);
    if (!moved) { if (!revealed && !$('#studydone').offsetParent) reveal(); return; }        // a tap
    const commit = revealed && (Math.abs(dx) > Math.max(80, innerWidth * .22) || (v > .5 && Math.abs(dx) > 40));
    if (commit) { flick(dx < 0 ? -1 : 1); return; }
    st.style.transition = 'transform .2s'; st.style.transform = ''; setHints(0);
    if (!revealed && Math.abs(dx) > 40) reveal();                                             // a flick before the reveal shows the answer
  };
  st.addEventListener('pointerup', end); st.addEventListener('pointercancel', end);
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
  if (off) toast('H キーで操作バーを再表示'); fitName(); saveState();
}

/* ---------- wiring ---------- */
function init() {
  buildMaps();
  if (state.barOff) document.body.classList.add('controls-off');
  try { navigator.storage?.persist?.(); } catch {}   // ask the browser not to evict our saved settings
  buildIndex(); fillRegions(); initPanels(); applyView(); applyBlind();
  cur = state.current && byName.has(state.current) ? state.current : order[0];
  ensureIntervalOption(state.interval);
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
  let zt; new ResizeObserver(() => { cancelAnimationFrame(zt); zt = requestAnimationFrame(drawZoom); }).observe($('#map-zoom').parentElement);
  $('#reveal').onclick = reveal;
  $('#stage').addEventListener('click', e => { if (!study && state.quiz && !revealed && !e.target.closest('button')) reveal(); });
  initStudy();
  $('#btn-show-all').onclick = () => { state.region = 'all'; $('#region').value = 'all'; setStatus('all'); };
  $('#region').onchange = e => setRegion(e.target.value);
  $('#interval').onchange = e => setIntervalSec(+e.target.value);
  $('#lo-int').oninput = e => setIntervalSec(+e.target.value);
  $('#lo-rv').oninput = e => { state.revealAt = +e.target.value / 100; document.documentElement.style.setProperty('--rv', state.revealAt); syncLayoutUI(); saveState(); if (auto) schedule(); };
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
  $('#btn-reset-view').onclick = () => { view = {}; LS.del('view3'); layout = { ...LAYOUT_DEFAULT }; LS.del('layout2'); blind = new Set(['name', 'nameEn', 'nameNative', 'capital']); LS.del('blind'); applyBlind(); buildViewOpts(); applyView(); syncLayoutUI(); fitLayout(); };
  $('#lo-sp').oninput = e => setLayout({ sp: +e.target.value });
  $('#lo-fit').onchange = e => setLayout({ fit: e.target.checked });
  syncLayoutUI();
  $('#btn-view').onclick = () => toggleViewPanel();
  $('#vp-close').onclick = () => toggleViewPanel(false);
  const op = $('#vp-op'); op.value = LS.get('vpOpacity', .8);
  const setOp = () => { document.documentElement.style.setProperty('--vp-a', op.value); LS.set('vpOpacity', +op.value); };
  op.oninput = setOp; setOp();
  
  $('#btn-reset-progress').onclick = () => { known.clear(); saveKnown(); ensureCurrent(); render(); refreshInfo(); };

  addEventListener('keydown', e => {
    if (dlg.open || $('#studydlg').open || e.target.matches('select,input') || e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (study) { if (studyKey(k, e)) return; }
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
    else if (k === 'l') openStudyDialog();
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
