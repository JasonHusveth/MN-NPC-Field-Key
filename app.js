import { plotIndex, keySpeciesPresent, rankClasses, rankUnits, runClassKey, runProbKey, floristicQuality, candidatesFor, keysForClass, binom, ecsLookup, distStatus, ltasNear, minerotrophic, mineroAdjust, completeness, PARAMS, structureAdjust, structureAdjust2, SAVANNA, PRAIRIE, autoTicks, groupLetter, systemPanel, scoreSystems, systemProbs, columnKey, systemClasses, stmtId, STMT_KINDS, keyReliability, keyPosterior, combineKeyRank, keyClasses, ENGINE_VERSION } from './engine.js';

// ---------------------------------------------------------------- storage (IndexedDB, saved on every change)
const DB = 'npc-field-key', STORE = 'kv';
const idb = () => new Promise((res, rej) => { const r = indexedDB.open(DB, 1); r.onupgradeneeded = () => r.result.createObjectStore(STORE); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
async function dbGet(k) { const d = await idb(); return new Promise(r => { const q = d.transaction(STORE).objectStore(STORE).get(k); q.onsuccess = () => r(q.result); q.onerror = () => r(undefined); }); }
async function dbPut(k, v) { const d = await idb(); return new Promise((r, j) => { const t = d.transaction(STORE, 'readwrite'); t.objectStore(STORE).put(v, k); t.oncomplete = () => r(); t.onerror = () => j(t.error); }); }
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

const today = () => new Date().toISOString().slice(0, 10);
let ECS = null, DIST = null, _ctx = { key: null, v: null };
const blankPlot = settings => ({ id: '', date: today(), observer: settings.observer || '', section: '', lat: '', lon: '', acc: '', county: '', muni: '', trs: '', plotSize: '20 x 20 m (400 m²)', notes: '',
  land: { upland: '', wooded: '', landform: '', slope: '', aspect: '', flooding: '', texture: '', drainage: '', organic: '', ph: '', water: '', notes: '' },
  species: [], layerCover: { C: '', S: '', H: '', G: '' }, keyChoices: {}, sysTicks: {}, system: null });
let S = { settings: { observer: 'Husveth, Jason J.', minFQI: 10, flagBelow: 20 }, plot: null, saved: [], tab: 'site' };
let D = null;            // data bundle
let saveTimer = null;
function save(now = false) {
  document.getElementById('savedState').textContent = 'Saving…';
  clearTimeout(saveTimer);
  const go = () => dbPut('state', JSON.parse(JSON.stringify(S))).then(() => { document.getElementById('savedState').textContent = 'Saved'; }).catch(() => { document.getElementById('savedState').textContent = 'NOT saved'; });
  if (now) go(); else saveTimer = setTimeout(go, 250);
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') save(true); });
window.addEventListener('pagehide', () => save(true));

// ---------------------------------------------------------------- helpers
const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const COVER = ['<5%', '5–10', '10–25', '25–50', '>50%'];
const LAYERS = [['C', 'Canopy', '>10 m; >5 m where no trees pass 10 m'], ['S', 'Subcanopy', '2–10 m; 2–5 m in short stands'], ['H', 'Shrub layer', '<2 m, woody'], ['G', 'Ground layer', 'forbs, graminoids, ferns']];
// tabs follow the DNR keying order: 1 section (Site) · 2 system group (Key 1) · plants · 3 system (System) · 4 class & type (Results)
const TABS = [['site', '1 Site'], ['land', '2 Key 1'], ['C', 'Canopy'], ['S', 'Subcanopy'], ['H', 'Shrub'], ['G', 'Ground'], ['system', '3 System'], ['results', '4 Class'], ['saved', 'Saved']];
const comm = code => D.communities.find(c => c.code === code);
function ask(title, body, okText = 'OK') {
  const d = $('#dlg'); $('#dlgTitle').textContent = title; $('#dlgBody').textContent = body; $('#dlgOk').textContent = okText;
  return new Promise(r => { d.onclose = () => r(d.returnValue === 'ok'); d.showModal(); });
}
// system groups (Key 1) for filtering candidates
const GROUP = code => {
  const sys = code.slice(0, 2);
  if (['FD', 'MH'].includes(sys)) return 'upland-wooded';
  if (['FF', 'WF', 'FP'].includes(sys)) return 'wetland-wooded';
  if (sys === 'AP') return ['APn80', 'APn81'].includes(code) ? 'wetland-wooded' : 'wetland-open';
  if (['CT', 'RO', 'UP', 'LK', 'RV'].includes(sys)) return 'upland-open';
  return 'wetland-open';
};

// ---------------------------------------------------------------- render shell
function renderTabs() {
  const counts = Object.fromEntries(LAYERS.map(([l]) => [l, S.plot.species.filter(s => s.layer === l).length]));
  $('#tabs').innerHTML = TABS.map(([id, name]) => `<button data-tab="${id}" class="${S.tab === id ? 'on' : ''}">${name}${counts[id] ? `<span class="n">${counts[id]}</span>` : ''}</button>`).join('');
  const n = S.plot.species.length, sec = S.plot.section || 'no section';
  $('#footInfo').textContent = `${S.plot.id || 'Unnamed plot'} · ${sec} · ${n} species`;
}
function render() {
  renderTabs();
  const m = $('#main');
  m.innerHTML = S.tab === 'site' ? siteTab() : S.tab === 'land' ? landTab() : S.tab === 'system' ? systemTab() : S.tab === 'results' ? resultsTab() : S.tab === 'saved' ? savedTab() : layerTab(S.tab);
  italicizeSci(m);
  if (LAYERS.some(([l]) => l === S.tab)) { const q = $('#q'); if (q && lastQuery.layer === S.tab) { q.value = lastQuery.text; showMatches(); } }
}
// ---------- scientific names in italics everywhere (DNR text, statements, species lists) ----------
// Genus + epithet (and infraspecific epithet after var./subsp./ssp./f.), "Genus spp.", abbreviated "A. epithet", and genus names alone.
// Only genera and epithets that occur in MNTaxa (plus the guides' moss and lichen genera) are matched; ranks and "spp." stay roman.
let SCI_RE = null;
function sciRegex() {
  if (SCI_RE) return SCI_RE;
  const gen = new Set(['Sphagnum', 'Polytrichum', 'Pleurozium', 'Dicranum', 'Hylocomium', 'Ptilium', 'Aulacomnium', 'Calliergon', 'Drepanocladus', 'Tomentypnum',
    'Campylium', 'Scorpidium', 'Bryum', 'Aneura', 'Anomodon', 'Thuidium', 'Climacium', 'Brachythecium', 'Rhytidiadelphus', 'Cladonia', 'Cladina', 'Peltigera', 'Usnea']);
  const ep = new Set();
  for (const x of D.species) { const w = x.n.split(' '); if (/^[A-Z][a-z-]+$/.test(w[0])) gen.add(w[0]); for (const t of w.slice(1)) if (/^[a-z][a-z-]{2,}$/.test(t) && !['var', 'subsp', 'ssp'].includes(t)) ep.add(t); }
  const G = [...gen].sort((a, b) => b.length - a.length).join('|'), E = [...ep].sort((a, b) => b.length - a.length).join('|');
  SCI_RE = new RegExp(`\\b(?:(${G})(?:\\s+(?:×\\s*|x\\s+)?(${E})\\b(?:\\s+(var\\.|subsp\\.|ssp\\.|f\\.)\\s+(${E})\\b)?)?|([A-Z])\\.\\s?(${E})\\b)`, 'g');
  return SCI_RE;
}
function italicizeSci(root) {
  const re = sciRegex(), skip = new Set(['I', 'EM', 'SCRIPT', 'STYLE', 'TEXTAREA', 'INPUT', 'SELECT', 'OPTION', 'CODE']);
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: n => {
    for (let e = n.parentElement; e && e !== root; e = e.parentElement) if (skip.has(e.tagName) || e.classList.contains('chip')) return NodeFilter.FILTER_REJECT;
    re.lastIndex = 0; return re.test(n.nodeValue) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT; } });
  const nodes = []; while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const n of nodes) {
    const t = n.nodeValue, frag = document.createDocumentFragment(); let last = 0; re.lastIndex = 0;
    for (const m of t.matchAll(re)) {
      if (m[5] && !/[A-Z][a-z]+ /.test(t.slice(0, m.index))) continue;     // "A. epithet" only after a genus has been named
      frag.append(t.slice(last, m.index));
      if (m[3]) { const i1 = document.createElement('i'); i1.textContent = m[0].slice(0, m[0].lastIndexOf(m[3])).trimEnd(); const i2 = document.createElement('i'); i2.textContent = m[4]; frag.append(i1, ` ${m[3]} `, i2); }
      else { const i = document.createElement('i'); i.textContent = m[0]; frag.append(i); }
      last = m.index + m[0].length;
    }
    frag.append(t.slice(last)); n.replaceWith(frag);
  }
}
$('#tabs').addEventListener('click', e => { const b = e.target.closest('button[data-tab]'); if (!b) return; S.tab = b.dataset.tab; save(); render(); window.scrollTo(0, 0); });

// ---------------------------------------------------------------- site & landscape
// ---------- county, city/township and TRS QQ from coordinates (online, like the voucher app) ----------
// County and city/township: US Census TIGERweb (MN cities, townships and unorganized territories are county subdivisions).
// TRS QQ: MnGeo PLS service first, BLM national PLSS (CadNSDI) as fallback; same parsing as the voucher app.
const _QMAP = { A: 'NE', B: 'NW', C: 'SW', D: 'SE', '1': 'NE', '2': 'NW', '3': 'SW', '4': 'SE' };
function fetchT(url, ms) { const c = new AbortController(); const t = setTimeout(() => c.abort(), ms); return fetch(url, { signal: c.signal }).finally(() => clearTimeout(t)); }
const titleCase = s => String(s || '').replace(/\b(city|township|unorganized territory|unorg\.?)\b/gi, w => w.replace(/\b\w/g, c => c.toUpperCase()));
async function arcPoint(url, lat, lon, fields, ms = 10000) {
  const q = new URLSearchParams({ geometry: `${lon},${lat}`, geometryType: 'esriGeometryPoint', inSR: '4326', spatialRel: 'esriSpatialRelIntersects', outFields: fields, returnGeometry: 'false', f: 'json' });
  const r = await fetchT(`${url}?${q}`, ms); if (!r.ok) throw new Error('HTTP ' + r.status);
  const d = await r.json(); if (d.error) throw new Error(d.error.message || 'service error');
  return d.features?.[0]?.attributes || null;
}
async function lookupCounty(lat, lon) {
  const a = await arcPoint('https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/State_County/MapServer/1/query', lat, lon, 'NAME,BASENAME,STATE');
  return a ? (a.STATE && a.STATE !== '27' ? `${a.NAME} (state FIPS ${a.STATE})` : a.NAME) : '';
}
async function lookupMuni(lat, lon) {
  const a = await arcPoint('https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/Places_CouSub_ConCity_SubMCD/MapServer/22/query', lat, lon, 'NAME,BASENAME');
  return a ? titleCase(a.NAME) : '';
}
function trsString(t, r, rdir, s, qq) { return [t && `T${t}N`, r && `R${r}${rdir}`, qq, s && `S${s}`].filter(Boolean).join(' '); }
async function lookupTRS(lat, lon) {
  try {
    const r = await fetchT(`https://imageserver.gisdata.mn.gov/cgi-bin/pls?latitude=${lat}&longitude=${lon}`, 8000);
    if (!r.ok) throw new Error('MnGeo HTTP ' + r.status);
    const txt = await r.text(); const g = tag => (txt.match(new RegExp(`<${tag}>([^<]*)</${tag}>`)) || [])[1]?.trim() || '';
    if (g('e')) throw new Error(g('e'));
    const twp = g('township'), rng = g('range'), sec = g('section'), c = g('quarters').toUpperCase();
    if (!twp || !rng) throw new Error('no MnGeo TRS');
    // "AD...": letter 1 = quarter (A = NE), letter 2 = quarter-quarter; written QQ puts the quarter-quarter first -> SENE
    const qq = c.length >= 2 && _QMAP[c[1]] && _QMAP[c[0]] ? _QMAP[c[1]] + _QMAP[c[0]] : '';
    return trsString(+twp, +rng, 'W', sec ? +sec : '', qq);
  } catch (e) {
    const a = await arcPoint('https://gis.blm.gov/arcgis/rest/services/Cadastral/BLM_Natl_PLSS_CadNSDI/MapServer/3/query', lat, lon, 'TWNSHPNO,TWNSHPDIR,RANGENO,RANGEDIR,FRSTDIVNO,QSEC,QQSEC', 12000);
    if (!a || !+a.TWNSHPNO) throw new Error('no PLSS data at this point');
    return trsString(+a.TWNSHPNO, +a.RANGENO, (a.RANGEDIR || 'W').trim().toUpperCase() === 'E' ? 'E' : 'W', a.FRSTDIVNO ? +a.FRSTDIVNO : '', (a.QQSEC || '').trim() + (a.QSEC || '').trim());
  }
}
async function placeLookup(auto) {
  const p = S.plot, lat = parseFloat(p.lat), lon = parseFloat(p.lon), msg = t => { const m = $('#placeMsg'); if (m) m.textContent = t; };
  if (!isFinite(lat) || !isFinite(lon) || !lat || !lon) { if (!auto) msg('Enter coordinates or use GPS first.'); return; }
  if (!navigator.onLine) { msg('No signal: tap the button again when you have service.'); return; }
  const btn = $('#placeLookup'); if (btn) btn.disabled = true; msg('Looking up…');
  const [c, m, t] = await Promise.allSettled([lookupCounty(lat, lon), lookupMuni(lat, lon), lookupTRS(lat, lon)]);
  if (S.plot !== p) return;                                  // plot was reset or switched meanwhile
  const set = (k, r) => { if (r.status === 'fulfilled' && r.value) p[k] = r.value; };
  set('county', c); set('muni', m); set('trs', t); p.placeFrom = `${lat.toFixed(6)},${lon.toFixed(6)}`;
  save();
  for (const k of ['county', 'muni', 'trs']) { const el = $(`[data-f="${k}"]`); if (el) el.value = p[k] || ''; }
  const failed = [['county', c], ['city/township', m], ['TRS QQ', t]].filter(([, r]) => r.status !== 'fulfilled' || !r.value).map(([n]) => n);
  msg(failed.length ? `Could not get ${failed.join(', ')}; check signal and try again, or type it in.` : 'Filled from coordinates. Edit if needed.');
  const b2 = $('#placeLookup'); if (b2) b2.disabled = false;
}
// ---------- DNR distribution maps: where each class is documented / possible, by LTA ----------
function locCtx() {
  const p = S.plot; if (!ECS || !DIST || !p.lat || !p.lon) return null;
  const key = `${p.lat},${p.lon}`; if (_ctx.key === key) return _ctx.v;
  const r = ecsLookup(p.lat, p.lon, ECS);
  const v = r && !r.outside && r.ltaCode ? { lta: r.ltaCode, ltaName: r.lta, near: ltasNear(p.lat, p.lon, ECS, 1).filter(c => c !== r.ltaCode), dist: DIST } : null;
  _ctx = { key, v }; return v;
}
const PRIOR = { D: 0, Dn: -0.7, R: 0, P: -1.5, Q: -1.5, N: -3 };   // from DNR relevés: how often a class turns up where the map says possible / not mapped
const STATUS_TXT = { D: 'documented in this LTA', Dn: 'documented in an adjacent LTA', R: 'in the DNR mapped range', P: 'possible in this LTA', Q: 'unknown here (DNR ?)', N: 'not mapped here' };
function classStatus(code, ctx) {
  if (!ctx) return null;
  const own = distStatus(code, [ctx.lta], ctx.dist); if (!own || own === 'D') return own;
  return ctx.near.length && distStatus(code, ctx.near, ctx.dist) === 'D' ? 'Dn' : own;
}
// one place that ranks classes the way the Results tab shows them: DNR map priors for the LTA, the minerotrophic
// rule for the acid peatlands, and absences weighted by how complete the species list is
function rankPlot(p, codes, ctx = locCtx()) {
  const pri = classPriors(codes, ctx);
  for (const [c, v] of Object.entries(mineroAdjust(codes, minerotrophic(p, D)))) pri[c] = (pri[c] || 0) + v;
  for (const [c, v] of Object.entries(structureAdjust(codes, p).adj)) pri[c] = (pri[c] || 0) + v;
  for (const [c, v] of Object.entries(structureAdjust2(codes, p))) pri[c] = (pri[c] || 0) + v;
  return rankClasses(p, D, codes, { ...PARAMS, absWeight: PARAMS.absWeight * completeness(p, p.listMode || 'auto') }, pri);
}
// Jason's field interpretation notes (expert/notes.json): shown when their conditions hold; never change the scoring
function fieldNotes(p, ranked, keyRes = []) {
  const top = n => new Set([...ranked.slice(0, n).map(r => r.code), ...keyRes]);
  return (D.fieldNotes || []).filter(nt => {
    const w = nt.when || {}, t = top(w.top || 3);
    if (w.any && !w.any.some(c => t.has(c))) return false;
    if (w.all && !w.all.every(c => t.has(c))) return false;
    if (w.subsection && !w.subsection.some(code => (p.subsection || '').includes(`(${code})`))) return false;
    return true;
  });
}
function classPriors(codes, ctx) { const o = {}; if (ctx) for (const c of codes) { const st = classStatus(c, ctx); if (st) o[c] = PRIOR[st]; } return o; }
function paletteClasses() {                      // every class in the section (keyed-only classes too), narrowed by the system answers
  const sec = D.sections.find(x => x.code === S.plot.section); if (!sec) return [];
  const { upland, wooded } = S.plot.land;
  return sec.classes.filter(code => { const g = GROUP(code); return (!upland || g.startsWith(upland)) && (!wooded || g.endsWith(wooded)); });
}
function paletteSystems() {
  const ss = S.plot.section ? sysState() : null; if (!ss?.panel) return '';
  return `<p class="muted" style="margin:6px 0">DNR system key ${esc(ss.panel.id)}: ${ss.chosen ? `<b>${esc(ss.chosen.system)}</b> chosen; species lists draw on its classes only.` : ss.scored.map(x => `${esc(x.system)} ${pct(x.p)}%`).join(' · ') + '. Species lists are weighted by these.'}</p>`;
}
function paletteCard() {
  const p = S.plot;
  if (!p.section) return '<div class="card" id="palette"><h2>Possible NPCs here</h2><p class="muted">Set the section (GPS or by hand) to see the classes that apply.</p></div>';
  const ctx = locCtx(), cls = paletteClasses();
  const groups = { D: [], Dn: [], R: [], P: [], Q: [], N: [], '': [] };
  for (const c of cls) groups[ctx ? (classStatus(c, ctx) || '') : ''].push(c);
  const item = c => `<div class="pal">${chip(c)} ${esc(comm(c)?.name || '')}</div>`;
  const block = (k, title, open = true) => groups[k].length ? `<details ${open ? 'open' : ''}><summary><b>${title}</b> (${groups[k].length})</summary>${groups[k].map(item).join('')}</details>` : '';
  const narrowed = p.land.upland || p.land.wooded ? ` · ${[p.land.upland, p.land.wooded].filter(Boolean).join(', ')} only` : '';
  return `<div class="card" id="palette"><h2>Possible NPCs here <span class="muted">${cls.length} classes in ${esc(p.section)}${narrowed}</span></h2>
    ${paletteSystems()}
    ${ctx ? `<p class="muted">From the DNR fact-sheet distribution maps for ${esc(ctx.ltaName)} (${esc(ctx.lta)}). Unlikely classes stay listed and can still win on the plants.</p>
      ${block('D', 'Documented in this LTA')}${block('Dn', 'Documented in an adjacent LTA (within 1 km)')}${block('R', 'In the DNR mapped range (classes mapped without plot data)')}${block('P', 'Possible in this LTA')}${block('Q', 'Occurrence unknown in this LTA (DNR “?”)')}${block('N', 'Not mapped in this LTA', false)}${block('', 'No distribution map', false)}`
    : `<p class="muted">${!p.lat ? 'Add coordinates (GPS) to sort these by the DNR distribution maps.' : 'Loading distribution maps…'}</p>${block('', 'All classes in this section', false)}`}
    <p class="muted">Answer wooded/open and upland/wetland on the Key 1 tab to narrow the list.</p></div>`;
}
function refreshPalette() { const el = $('#palette'); if (el) el.outerHTML = paletteCard(); }
function ecsLine() {
  const p = S.plot;
  if (!p.lat || !p.lon) return '<p class="muted">Use GPS (or type coordinates) and the ECS section and subsection are filled in from the DNR subsection map.</p>';
  if (!ECS) return '<p class="muted">Loading ECS boundaries…</p>';
  const r = ecsLookup(p.lat, p.lon, ECS);
  if (!r) return '<p class="muted">Coordinates not readable as decimal degrees.</p>';
  if (r.outside) return '<p><span class="badge warn">Outside Minnesota ECS map</span> Check the coordinates; choose the section by hand.</p>';
  const off = r.offMapKm ? ` <span class="badge warn">point is ${r.offMapKm.toFixed(1)} km off the mapped edge; nearest subsection used</span>` : '';
  const ltaNear = r.ltaEdgeKm < 0.5 ? ` <span class="badge warn">${r.ltaEdgeKm < 0.1 ? '<0.1' : r.ltaEdgeKm.toFixed(1)} km from an LTA boundary</span>` : '';
  const near = r.edgeKm < 2 ? ` <span class="badge warn">${r.edgeKm < 0.1 ? '<0.1' : r.edgeKm.toFixed(1)} km from a subsection boundary: confirm on the ground</span>` : '';
  const mismatch = p.section && p.section !== r.sec ? `<p><span class="badge bad">Section chosen is ${esc(p.section)}, but the point is in ${esc(r.sec)}</span> <button class="btn ghost" id="useEcs">Use ${esc(r.sec)}</button></p>` : '';
  return `<div class="kv" style="margin:6px 0"><span>Province</span><b>${esc(r.prov)}</b><span>Section</span><b>${esc(r.sec)} · ${esc(r.secName)} (${esc(r.secCode)})</b>
    <span>Subsection</span><b>${esc(r.sub)} (${esc(r.subCode)})${near}</b><span>LTA</span><b>${esc(r.lta || '—')}${r.ltaCode ? ` (${esc(r.ltaCode)})` : ''}${ltaNear}</b></div>${off ? `<p>${off}</p>` : ''}${mismatch}`;
}
function applyEcs(force) {                     // fill section/subsection from coordinates; never overrides a hand-picked section unless asked
  const r = ECS && ecsLookup(S.plot.lat, S.plot.lon, ECS);
  if (!r || r.outside) { S.plot.subsection = ''; S.plot.lta = ''; return; }
  S.plot.subsection = `${r.sub} (${r.subCode})`; S.plot.lta = r.lta ? `${r.lta} (${r.ltaCode})` : '';
  if (force || !S.plot.section || S.plot.sectionAuto) { S.plot.section = r.sec; S.plot.sectionAuto = true; }
}
const field = (path, label, attrs = '') => { const v = path.split('.').reduce((o, k) => o?.[k], S.plot); return `<label>${label}</label><input data-f="${path}" value="${esc(v)}" ${attrs}>`; };
const sel = (path, label, opts) => { const v = path.split('.').reduce((o, k) => o?.[k], S.plot); return `<label>${label}</label><select data-f="${path}"><option value=""></option>${opts.map(o => `<option ${o === v ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`; };
function siteTab() {
  const secs = D.sections.map(s => `<option value="${s.code}" ${S.plot.section === s.code ? 'selected' : ''}>${s.code} · ${esc(s.name)} (${s.prov})</option>`).join('');
  return `<section class="tab on"><div class="card"><h2>Plot</h2>
    ${field('id', 'Plot ID')}<div class="row"><div>${field('date', 'Date', 'type="date"')}</div><div>${field('observer', 'Observer')}</div></div>
    <label>Ecological section (selects which keys apply)</label><select data-f="section"><option value="">Choose section…</option>${secs}</select>
    ${field('plotSize', 'Plot size')}</div>
    <div class="card"><h2>Location</h2><div class="row3"><div>${field('lat', 'Latitude', 'inputmode="decimal"')}</div><div>${field('lon', 'Longitude', 'inputmode="decimal"')}</div><div>${field('acc', 'Accuracy (m)', 'inputmode="decimal"')}</div></div>
    <p><button class="btn ghost" id="gps">Use GPS</button> <span class="muted" id="gpsMsg"></span></p>
    <div class="row"><div>${field('county', 'County')}</div><div>${field('muni', 'City / Township')}</div></div>
    ${field('trs', 'TRS QQ', 'placeholder="e.g. T30N R20W SENE S12"')}
    <p><button class="btn ghost" id="placeLookup">Look up county, city/township &amp; TRS QQ</button> <span class="muted" id="placeMsg">${S.plot.placeFrom && S.plot.lat && S.plot.placeFrom !== `${(+S.plot.lat).toFixed(6)},${(+S.plot.lon).toFixed(6)}` ? 'Coordinates changed since the last lookup: look up again.' : ''}</span></p>
    <div id="ecsBox">${ecsLine()}</div></div>
    ${paletteCard()}
    <div class="card"><label>Notes</label><textarea data-f="notes">${esc(S.plot.notes)}</textarea></div></section>`;
}
function landTab() {
  const L = S.plot.land;
  const seg = (key, opts) => `<div class="seg" data-seg="${key}">${opts.map(([v, t]) => `<button data-v="${v}" class="${L[key] === v ? 'on' : ''}">${t}</button>`).join('')}</div>`;
  const cc = +(S.plot.layerCover?.C || 0), canopyHint = cc ? (cc >= 4 ? 'Your canopy layer cover (>25%) suggests WOODED.' : 'Your canopy layer cover (<25%) suggests OPEN, unless the ground layer is mostly shade-tolerant species.') : '';
  const L1 = groupLetter(L.upland, L.wooded);
  return `<section class="tab on"><div class="card"><h2>Step 2 · System group (DNR Key 1)</h2>
    <label>Wooded or open</label>${seg('wooded', [['wooded', 'Wooded (tree cover >25%)'], ['open', 'Open (tree cover <25%)'], ['', 'Not sure']])}
    <p class="muted">DNR: 25% tree cover is a rough starting point. The most important feature is whether the abundant ground-layer plants are sun-requiring or shade-tolerant, especially where the canopy was recently reduced by logging, wind or fire. ${canopyHint}</p>
    <label>Upland or wetland</label>${seg('upland', [['upland', 'Upland'], ['wetland', 'Wetland'], ['', 'Not sure']])}
    <p class="muted">DNR: upland soils are saturated only briefly in spring or after heavy rain and very rarely have standing water. Wetlands have persistently saturated soils, standing water through the growing season or for long periods, or annual flooding. If unsure, work through the likely choices on the System tab.</p>
    ${L1 ? `<p><span class="badge good">System group ${L1}</span> ${esc(systemPanel(S.plot.section, L1, D)?.title || '')}${S.plot.section ? '' : ' (choose the section on the Site tab)'}</p>` : '<p><span class="badge warn">Answer both</span> to choose the DNR system key.</p>'}</div>
    ${paletteCard()}
    <div class="card"><h2>Landscape & soils <span class="muted">texture, drainage, organic depth, pH and water depth pre-answer the DNR soil statements on the System tab (you can override them there)</span></h2>
    <p class="muted">Organic depth separates the systems the way the DNR does: Wet Forest has muck or shallow peat (&lt;16 in) over grey mineral soil; Forested and Open Rich Peatlands have peat often &gt;15 in with recognizable remains; Acid Peatlands have Sphagnum peat often &gt;36–40 in. Choose Muck or Peat under texture for the surface material. pH is optional.</p>
    ${sel('land.landform', 'Landform', ['Moraine / till plain', 'Outwash / sand plain', 'Lake plain', 'Floodplain / terrace', 'Stream valley / ravine', 'Bluff / steep slope', 'Bedrock outcrop / cliff', 'Talus', 'Lakeshore / beach', 'Peatland (basin)', 'Peatland (water track)', 'Depression / basin', 'Seepage slope', 'Dune / beach ridge'])}
    <div class="row"><div>${field('land.slope', 'Slope (%)', 'inputmode="decimal"')}</div><div>${sel('land.aspect', 'Aspect', ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW', 'Level'])}</div></div>
    ${sel('land.flooding', 'Flooding', ['None', 'Occasional', 'Annual / frequent', 'Seasonally saturated', 'Permanently saturated', 'Standing water'])}
    <div class="row"><div>${sel('land.texture', 'Soil texture', ['Sand', 'Loamy sand', 'Sandy loam', 'Loam', 'Silt loam', 'Clay loam', 'Clay', 'Muck', 'Peat', 'Bedrock / rock'])}</div><div>${sel('land.drainage', 'Drainage class', ['Excessively', 'Somewhat excessively', 'Well', 'Moderately well', 'Somewhat poorly', 'Poorly', 'Very poorly'])}</div></div>
    <div class="row3"><div>${field('land.organic', 'Organic depth (in)', 'inputmode="decimal"')}</div><div>${field('land.ph', 'pH', 'inputmode="decimal"')}</div><div>${field('land.water', 'Water depth (in)', 'inputmode="decimal"')}</div></div>
    <label>Notes</label><textarea data-f="land.notes">${esc(L.notes)}</textarea></div></section>`;
}
$('#main').addEventListener('input', e => {
  const f = e.target.dataset.f; if (!f) return;
  const ks = f.split('.'); let o = S.plot; ks.slice(0, -1).forEach(k => o = o[k]); o[ks.at(-1)] = e.target.value;
  if (f === 'section') S.plot.sectionAuto = false;
  if (f === 'section' || f === 'id') renderTabs();
  if (f === 'lat' || f === 'lon') { applyEcs(false); const b = $('#ecsBox'); if (b) b.innerHTML = ecsLine(); refreshPalette(); const sc = $('[data-f="section"]'); if (sc) sc.value = S.plot.section; renderTabs(); }
  save();
});
$('#main').addEventListener('click', async e => {
  const t = e.target;
  const segb = t.closest('[data-seg] button');
  if (segb) { S.plot.land[segb.parentElement.dataset.seg] = segb.dataset.v; const L1 = groupLetter(S.plot.land.upland, S.plot.land.wooded);
    if (S.plot.system && S.plot.system.letter !== L1) S.plot.system = null; save(); render(); return; }
  const tk = t.closest('[data-tick]'); if (tk) { const [id, v] = tk.dataset.tick.split('§§'); S.plot.sysTicks[id] = S.plot.sysTicks[id] === v ? '' : v; save(); render(); return; }
  const us = t.closest('[data-usesys]'); if (us) { const L1 = groupLetter(S.plot.land.upland, S.plot.land.wooded); S.plot.system = us.dataset.usesys ? { letter: L1, name: us.dataset.usesys } : null; S.viewClass = ''; save(); render(); return; }
  const tw = t.closest('[data-flip]'); if (tw) { const [kid, at, lead] = tw.dataset.flip.split('§'); (S.plot.keyChoices[kid] ||= {})[at] = lead; save(); render(); return; }
  if (t.id === 'placeLookup') { placeLookup(false); return; }
  if (t.id === 'useEcs') { applyEcs(true); save(); render(); renderTabs(); return; }
  if (t.id === 'gps') {
    $('#gpsMsg').textContent = 'Locating…';
    navigator.geolocation.getCurrentPosition(p => {
      S.plot.lat = p.coords.latitude.toFixed(6); S.plot.lon = p.coords.longitude.toFixed(6); S.plot.acc = Math.round(p.coords.accuracy); applyEcs(false); save(); render(); renderTabs(); placeLookup(true);
    }, err => { $('#gpsMsg').textContent = 'GPS failed: ' + err.message; }, { enableHighAccuracy: true, timeout: 20000 });
    return;
  }
  const add = t.closest('[data-add]'); if (add) { addSpecies(add.dataset.add, S.tab); return; }
  const lcov = t.closest('[data-lcov]'); if (lcov) { const [L, r] = lcov.dataset.lcov.split('§'); S.plot.layerCover ||= {}; S.plot.layerCover[L] = +S.plot.layerCover[L] === +r ? '' : r; save(); render(); return; }
  const lm = t.closest('[data-lm]'); if (lm) { S.plot.listMode = lm.dataset.lm; save(); render(); return; }
  const vc = t.closest('[data-viewclass]'); if (vc) { S.viewClass = vc.dataset.viewclass; save(); render(); return; }
  const cov = t.closest('[data-cov]'); if (cov) { const s = S.plot.species.find(x => x.id === cov.dataset.id); s.cover = +cov.dataset.cov; save(); render(); return; }
  const del = t.closest('[data-del]'); if (del) { S.plot.species = S.plot.species.filter(x => x.id !== del.dataset.del); save(); render(); return; }
  const ch = t.closest('[data-choose]'); if (ch) { const [kid, at, lead] = ch.dataset.choose.split('§'); (S.plot.keyChoices[kid] ||= {})[at] = lead; save(); render(); return; }
  const unch = t.closest('[data-unchoose]'); if (unch) { const [kid, at] = unch.dataset.unchoose.split('§'); if (S.plot.keyChoices[kid]) delete S.plot.keyChoices[kid][at]; save(); render(); return; }
  if (t.id === 'savePlot') { savePlot(); return; }
  if (t.id === 'copyExport') { const ta = $('#exportText'); navigator.clipboard.writeText(ta.value).then(() => { $('#copyMsg').textContent = 'Copied.'; }).catch(() => { ta.select(); $('#copyMsg').textContent = 'Text selected; copy it with your device.'; }); return; }
  if (t.id === 'exportCsv') { exportCsv(); return; }
  if (t.id === 'exportJson') { download(`npc-plots-${today()}.json`, JSON.stringify(S.saved, null, 1), 'application/json'); return; }
  const load = t.closest('[data-load]'); if (load) { if (await ask('Open saved plot?', 'This replaces the plot on screen. The plot on screen is not lost if it has been saved.', 'Open')) { S.plot = JSON.parse(JSON.stringify(S.saved[+load.dataset.load])); S.plot.layerCover ||= { C: '', S: '', H: '', G: '' }; S.plot.sysTicks ||= {}; S.plot.system ??= null; S.viewClass = ''; S.tab = 'site'; save(); render(); } return; }
  const rm = t.closest('[data-rm]'); if (rm) { if (await ask('Delete saved plot?', S.saved[+rm.dataset.rm].id || 'Unnamed plot', 'Delete')) { S.saved.splice(+rm.dataset.rm, 1); save(); render(); } return; }
});

// ---------------------------------------------------------------- species entry
let SP = null; const lastQuery = { layer: '', text: '' };
function buildSearch() {
  SP = D.species.map(s => ({ s, hay: (s.n + ' ' + s.c + ' ' + s.o).toLowerCase() }));
  for (const [old, cur] of Object.entries(D.aliases || {})) { const t = SP.find(x => x.s.n === cur); if (t) t.hay += ' ' + old.toLowerCase(); }
}
function matches(q) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean); if (!words.length) return [];
  const out = [];
  for (const x of SP) if (words.every(w => x.hay.includes(w))) {
    const score = (x.s.n.toLowerCase().startsWith(q.toLowerCase()) ? 0 : 1) + (x.s.c.toLowerCase().startsWith(q.toLowerCase()) ? 0 : 1) + (x.s.r === 'species' ? 0 : 0.5);
    out.push([score, x.s]);
  }
  return out.sort((a, b) => a[0] - b[0] || a[1].n.localeCompare(b[1].n)).slice(0, 15).map(x => x[1]);
}
// ---------- likely species for a layer: frequency in the likely classes here, weighted by how likely each class is ----------
// Before species are entered the class weights come from the section, the Landscape answers and the DNR distribution maps
// for the plot's LTA; once 3+ species are entered they come from the probability ranking itself.
const WOODY = new Set(['D', 'E', 'B', 'C']);
function keyName(key) {
  const D_ = D._byKey || (D._byKey = (() => { const m = new Map(); for (const x of D.species) if (!m.has(x.k) || x.r === 'species') m.set(x.k, x); return m; })());
  for (const k of key.split('|')) if (!k.startsWith('g:') && !k.startsWith('b:') && D_.has(k)) return D_.get(k);
  return null;
}
function likelySpecies(layer, n = 20) {
  const p = S.plot; if (!p.section) return [];
  let cls = paletteClasses().filter(c => D.profiles[c]); if (!cls.length) return [];
  const ctx = locCtx(); let w = {};
  // with a DNR system key in play, weigh classes the DNR way: system probability (or the chosen system) x class probability within it
  const cw = classWeights(p, sysState(p), cls);
  if (cw && Object.keys(cw).length) { w = cw; cls = Object.keys(cw); }
  else if (p.species.length >= 3) for (const r of rankPlot(p, cls, ctx)) w[r.code] = r.prob;
  else for (const c of cls) { const st = classStatus(c, ctx); w[c] = Math.exp(st ? PRIOR[st] : 0); }
  const z = Object.values(w).reduce((a, b) => a + b, 0) || 1;
  const score = new Map();
  const add = (key, f, c) => score.set(key, (score.get(key) || 0) + w[c] / z * f / 100);
  for (const c of cls) {
    const pr = D.profiles[c];
    if (layer === 'C' || layer === 'S') {
      for (const [k, L] of Object.entries(pr.t)) { const f = layer === 'C' ? L.C?.[0] : Math.max(L.S?.[0] || 0, L.U?.[0] || 0); if (f) add(k, f, c); }
    } else if (layer === 'H') {
      for (const [k, L] of Object.entries(pr.t)) { const f = Math.max(L.H?.[0] || 0, L.U?.[0] || 0); if (f) add(k, f, c); }
      for (const [k, [f]] of Object.entries(pr.g)) { const sp = keyName(k); if (sp && WOODY.has((sp.p || '').split(',')[0]) && !pr.t[k]) add(k, f, c); }
    } else {
      for (const [k, [f]] of Object.entries(pr.g)) { const sp = keyName(k); if (sp && !WOODY.has((sp.p || '').split(',')[0])) add(k, f, c); }
    }
  }
  const have = new Set(p.species.filter(s => s.layer === layer).map(s => binom(s.n)));
  const out = [];
  for (const [k, v] of [...score].sort((a, b) => b[1] - a[1])) {
    const sp = keyName(k); if (!sp || have.has(sp.k) || out.some(o => o.sp.n === sp.n)) continue;
    out.push({ sp, pct: Math.round(v * 100) }); if (out.length >= n) break;
  }
  return out;
}
function suggestionsHtml(layer) {
  const L = likelySpecies(layer);
  if (!S.plot.section) return '<p class="muted">Set the section on the Site tab to see likely species here.</p>';
  if (!L.length) return '';
  const basis = S.plot.species.length >= 3 ? 'the classes your plot ranks highest' : locCtx() ? 'the classes likely in this LTA' : `the classes in ${esc(S.plot.section)}`;
  return `<p class="muted" style="margin:8px 0 4px">Most likely in this layer, from ${basis} (tap to add; type above to search everything):</p>
    <div class="results">${L.map(({ sp, pct }) => `<div data-add="${esc(sp.n)}"><b>${esc(sp.c || sp.n)}</b> <i>${esc(sp.n)}</i> <span class="muted">· ~${pct}% of plots</span></div>`).join('')}</div>`;
}
function showMatches() {
  const q = $('#q').value; lastQuery.text = q; lastQuery.layer = S.tab;
  if (!q.trim()) { $('#matches').innerHTML = suggestionsHtml(S.tab); return; }
  const m = matches(q);
  $('#matches').innerHTML = m.length ? `<div class="results">${m.map(s => `<div data-add="${esc(s.n)}"><b>${esc(s.c || s.n)}</b> <i>${esc(s.n)}${s.ns && s.ns !== 'N' ? ' · non-native' : ''}</i></div>`).join('')}</div>` : (q ? '<p class="muted">No match in MNTaxa 2026.</p>' : '');
  italicizeSci($('#matches'));
}
$('#main').addEventListener('keyup', e => { if (e.target.id === 'q') showMatches(); });
$('#main').addEventListener('input', e => { if (e.target.id === 'q' && !e.target.value) showMatches(); });
function addSpecies(name, layer) {
  if (!S.plot.species.some(s => s.n === name && s.layer === layer))
    S.plot.species.push({ id: Math.random().toString(36).slice(2, 9), n: name, layer, cover: layer === 'G' ? 1 : 2 });
  lastQuery.text = ''; save(); render(); $('#q')?.focus();
}
function layerTab(layer) {
  const [, name, desc] = LAYERS.find(l => l[0] === layer);
  const list = S.plot.species.filter(s => s.layer === layer);
  const byName = D._byName || (D._byName = new Map(D.species.map(s => [s.n, s])));
  return `<section class="tab on"><div class="card"><h2>${name} <span class="muted">${desc}</span></h2>
    <label>Total cover of this layer (used for type and subtype cover statements)</label>
    <div class="cov">${COVER.map((c, i) => `<button data-lcov="${layer}§${i + 1}" class="${+(S.plot.layerCover?.[layer]) === i + 1 ? 'on' : ''}">${c}</button>`).join('')}</div>
    <label>Add species</label>
    <div class="search"><input id="q" placeholder="Type common or scientific name (old names work too)" autocomplete="off" autocapitalize="off"></div><div id="matches">${suggestionsHtml(layer)}</div></div>
    <div class="card">${list.length ? list.map(s => { const t = byName.get(s.n) || {}; return `<div class="sp"><div class="nm">${esc(t.c || s.n)}<i>${esc(s.n)}</i></div><button class="x" data-del="${s.id}" aria-label="Remove">×</button>
      <div class="cov">${COVER.map((c, i) => `<button data-cov="${i + 1}" data-id="${s.id}" class="${s.cover === i + 1 ? 'on' : ''}">${c}</button>`).join('')}</div></div>`; }).join('')
      : '<p class="muted">No species in this layer yet.</p>'}</div></section>`;
}

// ---------------------------------------------------------------- results
function candidates() {
  let c = S.plot.section ? candidatesFor(S.plot.section, D) : Object.keys(D.profiles);
  const { upland, wooded } = S.plot.land;
  if (upland || wooded) c = c.filter(code => { const g = GROUP(code); return (!upland || g.startsWith(upland)) && (!wooded || g.endsWith(wooded)); });
  return c;
}
// ---------------------------------------------------------------- step 3: DNR system key
function sysState(p = S.plot) {
  const letter = groupLetter(p.land.upland, p.land.wooded);
  const panel = p.section ? systemPanel(p.section, letter, D) : null;
  // system probability = DNR indicator plants + site statements (the key panel) + the guide's appendix table of system frequencies
  // your ✓/✗ answers override the ones pre-filled from the soil entries on the Key 1 tab
  const auto = autoTicks(p, panel), ticks = { ...auto.ticks };
  for (const [k, v] of Object.entries(p.sysTicks || {})) if (v) ticks[k] = v;
  // fit of the plot to each system's class tables (log-sum of the class scores), once there are 3 species
  const cands0 = p.section ? candidatesFor(p.section, D) : [];
  const clsEv = panel && p.species.length >= 3 ? panel.cols.map(col => { const cl = systemClasses(p.section, col, D).filter(c => cands0.includes(c) && D.profiles[c]); if (!cl.length) return null;
    const sc = rankPlot(p, cl).map(r => r.score), mx = Math.max(...sc); return mx + Math.log(sc.reduce((a, v) => a + Math.exp(v - mx), 0)); }) : null;
  const autoOnly = Object.fromEntries(Object.entries(auto.ticks).filter(([k]) => !(p.sysTicks || {})[k]));
  const sp = panel ? systemProbs(p, panel, D, ticks, undefined, null, { clsEv, autoTicks: autoOnly }) : null;
  const scored = sp ? sp.scored : [];
  // class-table support (share of the whole-section probability ranking held by each system's classes): shown for comparison only
  const rk = panel && p.species.length >= 3 ? rankPlot(p, candidatesFor(p.section, D)) : [];
  for (const x of scored) { const cl = systemClasses(p.section, x.col, D); x.support = rk.length ? rk.filter(r => cl.includes(r.code)).reduce((a, r) => a + r.prob, 0) : null; }
  const close = scored.length > 1 && scored[0].p < 0.6;
  const freqTop = scored.reduce((a, x) => (x.support || 0) > (a?.support || 0) ? x : a, null);
  const freqDisagree = freqTop && freqTop !== scored[0] && freqTop.support >= 0.6 ? freqTop : null;
  const noInd = scored.length && scored.every(x => x.indScore === 0 && !x.appHits.length);
  const chosen = panel && p.system && p.system.letter === letter ? scored.find(x => x.system === p.system.name) : null;
  return { letter, panel, auto, ticks, scored, appendix: sp?.appendix || null, chosen, close, noInd, freqDisagree, best: scored[0] || null, current: chosen || scored[0] || null };
}
// class weights when the systems are weighed first (DNR order): P(class) = P(system) x P(class | system).
// Once a system is chosen it gets all the weight. Before 3 species, P(class | system) comes from the distribution maps only.
function classWeights(p = S.plot, ss = sysState(p), cands = candidates()) {
  const ctx = locCtx(), out = {};
  if (!ss.panel) return null;
  for (const x of ss.scored) {
    const ps = ss.chosen ? (ss.chosen === x ? 1 : 0) : x.p; if (!ps) continue;
    const cl = systemClasses(p.section, x.col, D).filter(c => cands.includes(c) && D.profiles[c]); if (!cl.length) continue;
    let w = {};
    if (p.species.length >= 3) for (const r of rankPlot(p, cl, ctx)) w[r.code] = r.prob;
    else { for (const c of cl) { const st = ctx && classStatus(c, ctx); w[c] = Math.exp(st ? PRIOR[st] : 0); } const z = Object.values(w).reduce((a, b) => a + b, 0) || 1; for (const c in w) w[c] /= z; }
    for (const [c, v] of Object.entries(w)) out[c] = (out[c] || 0) + ps * v;
  }
  return out;
}
const pct = v => v < 0.01 ? '<1' : Math.round(v * 100);
function systemTab() {
  const p = S.plot;
  if (!p.section) return `<section class="tab on"><div class="card"><h2>Step 3 · Ecological system</h2><p>Choose the section on the Site tab first.</p></div></section>`;
  const st = sysState();
  if (!st.panel) return `<section class="tab on"><div class="card"><h2>Step 3 · Ecological system</h2><p>Answer <b>wooded/open</b> and <b>upland/wetland</b> on the Key 1 tab: they decide which DNR system key applies.</p>
    <p class="muted">DNR: if it is not clear, work through the most likely choices (try each answer on Key 1 and compare here).</p></div></section>`;
  const sec = p.section;
  const cols = st.scored.map(x => {
    const isChosen = st.chosen && st.chosen.system === x.system, isBest = st.best === x;
    const stmts = STMT_KINDS.flatMap(kind => (x.col[kind] || []).map((t, i) => ({ kind, t, id: stmtId(st.panel.id, kind, t) })));
    const sup = x.support, ap = st.appendix;
    return `<div class="card" style="${band(x.code)}${isChosen ? 'border-top:2px solid var(--accent);border-right:2px solid var(--accent);border-bottom:2px solid var(--accent);' : ''}">
      <h2>${chip(x.code)} ${esc(x.system)} <span class="pct" style="float:right">${pct(x.p)}%</span> ${isChosen ? '<span class="badge good">chosen</span>' : isBest && !st.chosen ? '<span class="badge">most probable</span>' : ''}</h2>
      <div class="bar"><span style="width:${Math.max(1, x.p * 100)}%"></span></div>
      <div class="kv" style="margin-top:8px"><span>DNR indicator plants</span><b>${x.nPresent} of ${x.ind.length} present${x.ind.length ? ` · score ${x.indScore.toFixed(1)}` : ''}</b>
        <span>Site statements</span><b>${x.fit} fit · ${x.not} don't fit</b>
        <span>${ap ? `Appendix ${esc(ap.id.split('-')[1])}` : 'Appendix'}</span><b>${!ap ? 'no appendix table for this key' : !x.appCovered ? `not in ${esc(ap.book)} Appendix ${esc(ap.id.split('-')[1])}` : x.pApp === null ? '–' : `${pct(x.pApp)}%${x.appHits.length ? ` <span class="muted" style="font-weight:400">· ${x.appHits.slice().sort((a, b) => b.f - a.f).slice(0, 6).map(h => `${esc(h.c)} ${h.f}%`).join(', ')}${x.appHits.length > 6 ? '…' : ''}</span>` : ''}`}</b>
        ${sup !== null ? `<span>Class tables</span><b>${pct(sup)}% of the class ranking</b>` : ''}</div>
      ${x.ind.length ? `<h3>Indicator plants <span class="muted">abundance counts as well as presence</span></h3><div>${x.ind.map(i => `<span class="badge ${i.present ? 'good' : ''}" style="margin:2px">${i.present ? '✓ ' : ''}${esc(i.c)}${i.l ? ` (${esc(i.l)})` : ''}${i.q ? ` ${esc(i.q)}` : ''}${i.present && i.cover ? ` · ${COVER[i.cover - 1]}` : ''}</span>`).join('')}</div>` : ''}
      ${stmts.length ? `<h3>Landform, soils & field characteristics <span class="muted">tap ✓ fits / ✗ doesn't fit</span></h3>
        ${stmts.map(m => { const own = p.sysTicks[m.id] || '', v = own || st.auto.ticks[m.id] || '', fromSoil = !own && st.auto.ticks[m.id]; return `<div class="sp" style="grid-template-columns:1fr auto"><div class="nm" style="font-size:14px"><span class="muted">${m.kind}:</span> ${esc(m.t)}${fromSoil ? ` <span class="badge">from your entry: ${esc(st.auto.why[m.id])}</span>` : ''}</div>
          <div class="seg"><button data-tick="${m.id}§§y" class="${v === 'y' ? 'on' : ''}">✓</button><button data-tick="${m.id}§§n" class="${v === 'n' ? 'on' : ''}">✗</button></div></div>`; }).join('')}` : ''}
      <p style="margin-top:10px">${isChosen ? `<button class="btn ghost" data-usesys="">Undo choice</button>` : `<button class="btn" data-usesys="${esc(x.system)}">Use ${esc(x.system)}</button>`}
        <span class="muted">→ ${esc(columnKey(sec, x.col, D) || (x.col.goto || ''))}</span></p></div>`;
  }).join('');
  return `<section class="tab on"><div class="card"><h2>Step 3 · Ecological system <span class="muted">DNR key ${esc(st.panel.id)}: ${esc(st.panel.title)} · ${esc(st.panel.book || '')} p. ${(st.panel.pages || []).join('–')}</span></h2>
    <p class="muted">DNR: compare the lists of indicator plants with the plants on the site, considering their abundance as well as presence; one list should best apply. Use the landform, soil and field characteristics to confirm. Disregard species in atypical microhabitats (e.g. wetland plants in a small pool in an upland forest).</p>
    <p class="muted">The percentages weigh four things: how well your plants fit the frequency tables of each system's classes (the strongest evidence in tests on DNR relevés), the panel's indicator plants and their cover, the statements you mark (each ✓ or ✗ counts strongly; ones pre-filled from your soil entries count less), and ${st.appendix ? `${esc(st.appendix.book)} Appendix ${esc(st.appendix.id.split('-')[1])} (p. ${st.appendix.pages[0]}–${st.appendix.pages.at(-1)}), the guide's table of how often each differentiating species occurs in each system` : 'no appendix (none covers this key)'}. Your list has ${new Set(p.species.map(x => x.n)).size} different species${p.listMode === 'complete' ? ' (complete relevé)' : ''}; mosses are not scored.</p>
    ${st.chosen ? `<p><span class="badge good">Chosen: ${esc(st.chosen.system)}</span> The Class tab runs this system's class key.</p>` : `<p><span class="badge warn">Not chosen yet</span> Most probable: <b>${esc(st.best.system)}</b> (${pct(st.best.p)}%). Confirm with the statements below and tap Use.</p>`}
    ${!st.chosen && st.noInd ? `<p><span class="badge warn">No indicator plants recorded</span> None of the panel's indicator species or appendix species are on your list. Let the site statements decide.</p>` : !st.chosen && st.close ? `<p><span class="badge warn">Close call</span> No system reaches 60%${st.scored[1].support > st.scored[0].support ? `, and the class tables favour <b>${esc(st.scored[1].system)}</b>` : ''}. DNR: try the likely choices and let the site statements decide.</p>` : ''}
    ${!st.chosen && !st.noInd && !st.close && st.freqDisagree ? `<p><span class="badge warn">Check</span> The system evidence points to <b>${esc(st.best.system)}</b>, but the class tables put ${pct(st.freqDisagree.support)}% on <b>${esc(st.freqDisagree.system)}</b>. Weigh the site statements for both.</p>` : ''}
    ${st.letter === 'B' || st.letter === 'D' ? '<p class="muted">DNR note: sparsely wooded Acid Peatlands and Forested Rich Peatlands can be keyed with either the wetland forest (B) or wetland open (D) keys.</p>' : ''}</div>${cols}</section>`;
}
// key species list with what was recorded (layer and abundance qualifiers as printed: U = understory, C = canopy)
// scientific name shown as MNTaxa 2026 when the key species maps to one taxon; otherwise as printed in the guide
let MNT_NAME = null;
const sciFor = sp => {
  if (!MNT_NAME) { MNT_NAME = new Map(); for (const x of D.species) if (!MNT_NAME.has(x.k) || x.r === 'species') MNT_NAME.set(x.k, x.n.split(' ').slice(0, 2).join(' ')); }
  const ks = Array.isArray(sp.k) ? sp.k : String(sp.k || '').split('|');
  return ks.length === 1 && MNT_NAME.has(ks[0]) ? MNT_NAME.get(ks[0]) : sp.s || '';
};
// italic Latin, roman ranks and connectors: "Rubus section Procumbentes", "Symphoricarpos spp.", "Rosa acicularis & R. blanda"
const ROMAN = new Set(['spp.', 'sp.', 'var.', 'subsp.', 'ssp.', 'f.', 'section', 'sections', 'sect.', 'and', 'or', '&', 'similar', 'species']);
const sciHtml = n => String(n).split(/(\s+|,)/).map(w => !w.trim() || w === ',' ? w : ROMAN.has(w) ? esc(w) : `<i>${esc(w)}</i>`).join('').replace(/<\/i>(\s+)<i>/g, '$1');
const spLabel = sp => `${esc(sp.c)}${sciFor(sp) ? ` (${sciHtml(sciFor(sp))})` : ''}${sp.l ? ` <span class="muted">(${sp.l === 'U' ? 'understory' : sp.l === 'C' ? 'canopy' : esc(sp.l)})</span>` : ''}${sp.q ? ` <span class="muted">${esc(sp.q)}</span>` : ''}`;
function coupletSpecies(st, idx) {
  const rows = st.leads.flatMap(l => (l.sp || []).map(sp => ({ sp, lead: l.id, rec: keySpeciesPresent(sp, idx) })));
  if (!rows.length) return '';
  const n = rows.filter(r => r.rec).length;
  // one points column per lead (a, a'), as the key prints them; the lead's result is shown under its letter
  const leads = st.leads.filter(l => (l.sp || []).length || st.leads.length === 2);
  const head = leads.map(l => `<th>${esc(l.id)}${l.res ? `<br><span class="muted" style="font-weight:400">→ ${esc(l.res.slice(0, 6))}</span>` : ''}</th>`).join('');
  const pts = v => `${v > 0 ? '+' : ''}${v}`;
  return `<details${n === 0 ? ' open' : ''}><summary>Key species at this couplet (${n} of ${rows.length} recorded)</summary><div style="overflow-x:auto"><table class="kt"><tr><th>Species</th>${head}</tr>${rows.map(r => `<tr class="${r.rec ? 'rec' : ''}"><td>${r.rec ? '✓ ' : ''}${spLabel(r.sp)}</td>${leads.map(l => `<td>${l.id === r.lead ? pts(r.sp.v) : ''}</td>`).join('')}</tr>`).join('')}</table></div></details>`;
}
function probKeySpecies(k, idx) {
  const rows = k.rows.map(r => ({ r, rec: keySpeciesPresent(r, idx) })).sort((a, b) => b.rec - a.rec);
  return `<details><summary>Key species (${rows.filter(x => x.rec).length} of ${rows.length} recorded)</summary><div style="overflow-x:auto"><table class="kt"><tr><th>Species</th>${k.classes.map(c => `<th>${esc(c)}</th>`).join('')}</tr>${rows.map(({ r, rec }) => `<tr class="${rec ? 'rec' : ''}"><td>${rec ? '✓ ' : ''}${spLabel(r)}</td>${k.classes.map(c => `<td>${typeof r.v[c] === 'number' ? r.v[c] : ''}</td>`).join('')}</tr>`).join('')}</table></div><p class="muted">Points as printed in the key; ✓ rows are on your list and count toward the totals above.</p></details>`;
}
// system colours: pastel versions of the guides' system tab colours (J. Husveth palette, Nov 27 2026)
const SYS_COLOR = { FD: '#F09B97', MH: '#B7D7A8', FF: '#89B8C2', WF: '#9AD1C8', WM: '#B3D9D2', FP: '#C9B8D9', AP: '#E5B8C8', OP: '#D8C2E0',
  MR: '#B5D8F2', UP: '#F7E39C', RO: '#D6D2CE', CT: '#C9C2BA', WP: '#E3E8A6', LK: '#C8DCE6', RV: '#D9CDB4' };
const sysColor = code => SYS_COLOR[String(code || '').slice(0, 2)] || null;
const chip = code => { const c = sysColor(code); return c ? `<span class="chip" style="--c:${c}">${esc(code)}</span>` : `<b>${esc(code)}</b>`; };
const band = code => { const c = sysColor(code); return c ? `border-left:8px solid ${c};` : ''; };
function resultsTab() {
  const p = S.plot;
  if (!p.section) return `<section class="tab on"><div class="card"><h2>Results</h2><p>Choose the ecological section on the Site tab first; it decides which keys and classes apply.</p></div></section>`;
  if (p.species.length < 3) return `<section class="tab on"><div class="card"><h2>Results</h2><p>Add at least a few species to score the plot.</p></div></section>`;
  const sec = D.sections.find(s => s.code === p.section);
  const pidx = plotIndex(p);
  const ss = sysState();
  if (!ss.panel) return `<section class="tab on"><div class="card"><h2>Step 4 · Class</h2><p>Follow the DNR order first: answer Key 1 (wooded/open, upland/wetland), then choose the system on the System tab.</p></div></section>`;
  const sysCol = ss.current.col, sysName = ss.current.system, confirmed = !!ss.chosen;
  const inSys = systemClasses(p.section, sysCol, D);
  const allC = candidates();
  const cands = allC.filter(c => inSys.includes(c));
  const ctx = locCtx();
  const ranked = rankPlot(p, cands.length ? cands : allC, ctx);
  // other systems' classes, weighed the DNR way (system probability x class probability within the system)
  const cw = classWeights(p, { ...ss, chosen: null }, allC) || {};
  const outside = Object.entries(cw).filter(([c]) => !inSys.includes(c)).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([code, prob]) => ({ code, prob }));
  const top = ranked[0];
  // DNR step 4: the chosen system's class key
  const sysKey = columnKey(p.section, sysCol, D);
  const keyIds = sysKey ? [sysKey] : [];
  const runs = keyIds.map(id => ({ id, key: D.classKeys[p.section][id], run: runClassKey(p, D.classKeys[p.section][id], 'a', p.keyChoices[id] || {}) }));
  // headline key: one whose result agrees with the top-ranked class, else the first key that finished
  const keyed = runs.find(r => r.run.result && top && r.run.result.startsWith(top.code)) || runs.find(r => r.run.result);
  const defaults = r => r.run.path.filter(st => st.auto && st.evidence === 0 && st.leads.length > 1).length;
  const sysLine = `<p class="muted" style="margin-top:6px">System: <b>${esc(sysName)}</b> ${confirmed ? '(chosen on the System tab)' : `<span class="badge warn">not confirmed</span> most probable at ${pct(ss.current.p)}%${ss.close ? ' (close call)' : ''}${ss.freqDisagree ? `; the class tables favour ${esc(ss.freqDisagree.system)}` : ''}; confirm it on the System tab`}${!sysKey && sysCol.goto ? ` · ${esc(sysCol.goto)}` : ''}</p>`;
  const keyList = sysLine + (runs.length > 1 ? `<p class="muted" style="margin-top:6px"><b>All DNR keys run:</b> ${runs.map(r => `${esc(r.id)} ${esc(r.key.title || '')} → <b>${esc(r.run.result || (r.run.stop === 'choose' ? 'needs your choice' : 'stopped'))}</b>${defaults(r) ? ` <span class="badge warn">${defaults(r)} couplet${defaults(r) > 1 ? 's' : ''} by default</span>` : ''}`).join(' · ')}</p>` : '');
  const agree = keyed && top && keyed.run.result.startsWith(top.code);
  const notesHtml = fieldNotes(p, ranked, runs.map(r => r.run.result?.slice(0, 5)).filter(Boolean)).map(nt => `<div class="step chosen" style="margin-top:10px"><b>Field note (${esc(nt.author)})</b><br>${esc(nt.text)}</div>`).join('');
  const fq = floristicQuality(p, D, sec.prov, { minFQI: S.settings.minFQI, flagBelow: S.settings.flagBelow });
  const name = c => esc(comm(c)?.name || '');
  // how dependable this key path is, from DNR relevés run through the printed keys
  const relLine = run => { const k = keyReliability(run); if (!k.couplets) return '';
    const why = [k.close ? `${k.close} close call${k.close > 1 ? 's' : ''}` : '', k.defaults ? `${k.defaults} couplet${k.defaults > 1 ? 's' : ''} with no key species` : ''].filter(Boolean).join(', ');
    return `<p class="muted" style="margin-top:6px">Key path: ${k.couplets} couplet${k.couplets > 1 ? 's' : ''}${why ? ` (${why})` : ''}. Paths like this reached the DNR's class in about <b>${Math.round(k.p * 100)}%</b> of DNR relevés.</p>`; };
  // headline
  let head = '';
  // key and ranking weighed together (the key read as odds: see keyPosterior)
  const both = keyed ? combineKeyRank(ranked, keyPosterior(p, keyed.key, p.keyChoices[keyed.id] || {}), undefined, keyClasses(keyed.key)) : [];
  const best = both[0], keyCls = keyed ? keyed.run.result.slice(0, 5) : null, pc = v => v < 0.01 ? '<1' : Math.round(v * 100);
  const bothLine = both.length ? `<p style="margin-top:6px"><b>Weighing both:</b> ${both.slice(0, 3).filter(x => x.prob >= 0.02).map(x => `${esc(x.code)} ${pc(x.prob)}%`).join(' · ')} <span class="muted">(in tests on DNR relevés this was right more often than the key or the ranking alone)</span></p>` : '';
  if (keyed && top && best) head = `<div class="card" style="${band(best.code)}"><h2>Summary</h2>
    <div class="verdict">${chip(agree ? keyed.run.result : best.code)} ${name(best.code)}</div>
    <p>${agree ? `<span class="badge good">Key and probabilities agree</span> The probability ranking puts ${esc(top.code)} first at ${Math.round(top.prob * 100)}%.`
      : `<span class="badge warn">Key and probabilities disagree</span> The key gives ${esc(keyed.run.result)}; the probability ranking puts ${esc(top.code)} first (${Math.round(top.prob * 100)}%). ${best.code === keyCls ? 'Weighed together, the key\'s class is the more likely.' : best.code === top.code ? 'Weighed together, the ranking\'s class is the more likely.' : `Weighed together, ${esc(best.code)} is the most likely.`} Check the fact sheets for both.`}</p>${bothLine}${relLine(keyed.run)}${keyList}${notesHtml}</div>`;
  else if (!sysKey && (sysCol.classes || []).length === 1) head = `<div class="card" style="${band(sysCol.classes[0])}"><h2>Summary</h2><div class="verdict">${chip(sysCol.classes[0])} ${name(sysCol.classes[0].slice(0, 5))}</div><p>The only class of this system in ${esc(p.section)}.</p>${keyList}${notesHtml}</div>`;
  else if (top) head = `<div class="card" style="${band(top.code)}"><h2>Summary</h2><div class="verdict">${chip(top.code)} ${name(top.code)}</div><p>Most probable class at ${Math.round(top.prob * 100)}%. ${runs.some(r => r.run.stop === 'choose') ? 'The key needs your answer below to finish.' : ''}</p>${keyList}${notesHtml}</div>`;
  // probability ranking
  const rank = `<div class="card"><h2>Probability ranking <span class="muted">${ranked.length} classes of the ${esc(sysName)} system in ${esc(p.section)}${ranked.some(r => r.prov) ? ', some provisional' : ''}</span></h2>
    ${ranked.slice(0, 8).map(r => `<div class="rank"><span class="code">${chip(r.code)}</span><span>${name(r.code)}${ctx && classStatus(r.code, ctx) ? ` <span class="badge ${{ D: 'good', Dn: 'good', R: 'good', P: '', Q: '', N: 'warn' }[classStatus(r.code, ctx)]}">${STATUS_TXT[classStatus(r.code, ctx)]}</span>` : ''}${r.rel ? ` <span class="badge">${r.ng ? `from ${r.rel} DNR relevés; not in the printed guide or its keys` : `frequencies from ${r.rel} DNR relevés`}</span>` : r.expert ? ' <span class="badge">field-based profile (J. Husveth); no DNR frequency table</span>' : r.prov ? ' <span class="badge warn">provisional: no DNR frequency table</span>' : ''}</span><span class="pct">${r.prob < 0.01 ? '<1' : Math.round(r.prob * 100)}%</span>
      <div class="bar"><span style="width:${Math.max(1, r.prob * 100)}%"></span></div>
      <div class="why">${r.hits.length ? 'Found: ' + feats(r.hits, 6) : ''}${r.misses.length ? `<br>Expected, not recorded: ${feats(r.misses, 5)}` : ''}</div></div>`).join('')}
    ${(() => { const m = minerotrophic(p, D); const peat = ranked.slice(0, 8).some(r => /^(AP|FP|OP)/.test(r.code));
      return peat ? `<p class="muted"><b>Minerotrophic indicators:</b> ${m.n} of ${m.total} species are not on the DNR bog-species list${m.n ? ` (${m.species.slice(0, 8).map(k => esc(keyName(k)?.c || k)).join(', ')}${m.n > 8 ? '…' : ''})` : ''}. Bogs (APn80, APn90) are marked down for more than ${1} and the poor conifer swamp (APn81) for more than 4.</p>` : ''; })()}
    ${(() => { if (!ranked.slice(0, 8).some(r => SAVANNA.includes(r.code) || PRAIRIE.includes(r.code))) return '';
      const { tc } = structureAdjust([], p);
      return `<p class="muted"><b>Tree cover (trees >2 m, canopy + subcanopy):</b> about ${Math.round(tc)}%${+(p.layerCover?.C || 0) || +(p.layerCover?.S || 0) ? ' from your layer totals' : ' from the species covers (enter layer totals on the Canopy and Subcanopy tabs for a better estimate)'}. DNR key: prairies have trees <10% cover, savannas >10%, so ${tc <= 7.5 ? 'savannas are marked down' : tc >= 12.5 ? 'prairies are marked down' : 'this is borderline; savannas are marked down by half'}. Oak grubs in the shrub layer don't count as trees.</p>`; })()}
    <div class="row" style="align-items:center"><label style="margin:0">Species list</label><div class="seg" data-listmode>${[['auto', 'Auto'], ['partial', 'Partial'], ['complete', 'Complete relevé']].map(([v, t]) => `<button data-lm="${v}" class="${(p.listMode || 'auto') === v ? 'on' : ''}">${t}</button>`).join('')}</div></div>
    <p class="muted">Missing species count ${Math.round(completeness(p, p.listMode || 'auto') * 100)}% as much as in a complete relevé (Auto scales with the number of species entered, full weight at 25).</p>
    ${outside.length ? `<details><summary>Classes outside this system that also score well (${outside.map(r => esc(r.code)).join(', ')})</summary>${outside.map(r => `<div class="pal">${chip(r.code)} ${name(r.code)} <span class="muted">· ${pct(r.prob)}% overall (its system's probability × its share within the system)</span></div>`).join('')}<p class="muted">If one of these fits better, revisit Key 1 or the System tab.</p></details>` : ''}
    <p class="muted">Classes marked provisional have no DNR frequency table; their profile is estimated from the fact-sheet description, indicator tables and the probability key. Cliffs, talus and shores are reached by the key only.${ctx ? ` Ranking includes the DNR distribution maps for ${esc(ctx.ltaName)}: classes possible here count about a fifth, classes not mapped here about a twentieth, before the plants are weighed.` : ''}</p></div>`;
  // keys
  const keys = runs.map(({ id, key, run }) => `<div class="card"><h2>DNR key ${esc(id)} <span class="muted">${esc(key.title || '')} · ${key.book} p. ${key.pages.join(', ')}</span></h2>
    ${run.path.map(st => `<div class="step chosen"><b>Couplet ${esc(st.at)}</b> · score ${st.sum}${st.scored.length ? ` (${st.scored.map(x => `${esc(x.c)} ${x.v > 0 ? '+' : ''}${x.v}`).join(', ')})` : ''}<br>
       ${st.chosen ? `→ ${esc(st.chosen)}: ${esc(st.leads.find(l => l.id === st.chosen)?.text || '')} ${p.keyChoices[id]?.[st.at] ? `<button class="btn ghost" style="padding:2px 8px;font-size:12px" data-unchoose="${id}§${st.at}">undo</button>` : ''}` : ''}
       ${st.chosen && st.auto && st.evidence > 0 && st.leads.length > 1 && Math.abs(st.sum - st.thr) <= 2 ? `<div><span class="badge warn">Close call (score ${st.sum}, threshold ${st.thr})</span> DNR: when the sum is near zero, follow the other path too and read the couplet text. ${st.leads.filter(l => l.id !== st.chosen).map(l => `<button class="btn ghost" style="padding:2px 8px;font-size:12px" data-flip="${id}§${st.at}§${l.id}">Try ${esc(l.id)}${l.res ? ' → ' + esc(l.res) : ''}</button>`).join(' ')}</div>` : ''}
       ${st.chosen && st.auto && st.autoWhy ? `<div><span class="badge good">Decided from your entries</span> This couplet is not scored by species; the app followed its wording using ${esc(st.autoWhy)}. Tap the other description if it fits better:</div>
         <div class="choice">${st.leads.filter(l => l.id !== st.chosen).map(l => `<button data-choose="${id}§${st.at}§${l.id}"><b>${esc(l.id)}.</b> ${esc(l.text || '')}${l.res ? ` <b>→ ${esc(l.res)}</b>` : ''}</button>`).join('')}</div>` : ''}
       ${st.chosen && st.auto && !st.autoWhy && st.evidence === 0 && st.leads.length > 1 ? `<div><span class="badge warn">No key species recorded at this couplet</span> The book's rule defaults to ${esc(st.chosen)}. Confirm by description:</div>
         <div class="choice">${st.leads.map(l => `<button data-choose="${id}§${st.at}§${l.id}"><b>${esc(l.id)}.</b> ${esc(l.text || '')}${l.res ? ` <b>→ ${esc(l.res)}</b>` : ''}</button>`).join('')}</div>` : ''}${coupletSpecies(st, pidx)}</div>`).join('')}
    ${run.stop === 'choose' ? `<p><b>This couplet is not scored; choose the description that fits:</b></p><div class="choice">${run.path.at(-1).leads.map(l => `<button data-choose="${id}§${run.path.at(-1).at}§${l.id}"><b>${esc(l.id)}.</b> ${esc(l.text || '')}${l.res ? ` <b>→ ${esc(l.res)}</b>` : ''}</button>`).join('')}</div>` : ''}
    ${run.result ? `<p class="verdict">→ ${chip(run.result)} ${name(run.result.slice(0, 5))} <span class="muted">p. ${run.page ?? ''}</span></p>` : ''}
    ${run.stop && run.stop !== 'choose' ? `<p class="muted">Key stopped (${esc(run.stop)} ${esc(run.target || '')}).</p>` : ''}</div>`).join('');
  // probability keys (wooded classes, LMF & EBF sections)
  const keyRes = runs.map(r => r.run.result?.slice(0, 5)).filter(Boolean);
  const pks = (D.probKeys[p.section] || []).filter(k => k.classes.length && k.classes.some(c => ranked.slice(0, 6).some(r => r.code === c) || keyRes.includes(c)));
  const pk = pks.map(k => { const r = runProbKey(p, k); const tot = r.ranked.reduce((a, x) => a + x[1], 0) || 1;
    return `<div class="card"><h2>DNR probability key ${esc(k.id)} <span class="muted">${k.book} p. ${k.page}</span></h2>
      ${r.ranked.map(([c, v]) => `<div class="rank"><span class="code">${chip(c)}</span><span>${name(c)}</span><span class="pct">${v} pts</span><div class="bar"><span style="width:${100 * v / tot}%"></span></div></div>`).join('')}
      <p class="muted">${r.used.length} of the key's ${k.rows.length} species recorded. Highest score is the most probable class (the DNR reports 70–80% accuracy).</p>${probKeySpecies(k, pidx)}</div>`; }).join('');
  // DNR fact-sheet indicator tables for similar classes (EBF and PPATP fact sheets): shown when both classes of a pair are in contention
  const contend = [...new Set([...ranked.slice(0, 3).map(r => r.code), ...keyRes, ...outside.slice(0, 2).map(r => r.code)])];
  const idxP = new Set(p.species.map(x => binom(x.n)));
  const has = k => k.split('|').some(x => idxP.has(x) || (x.startsWith('g:') && [...idxP].some(y => y.startsWith(x.slice(2) + ' '))));
  const pairs = (D.simInd || []).filter(t => contend.includes(t.a) && contend.includes(t.b)).slice(0, 3);
  const simCard = pairs.length ? `<div class="card"><h2>Similar classes: DNR indicator species</h2>${pairs.map(t => {
    const side = c => { const rows = t.rows.filter(r => r.for === c), hit = rows.filter(r => has(r.k)); if (!rows.length) return '';
      return `<div style="margin:6px 0">${chip(c)} ${name(c)} indicators: <b>${hit.length} of ${rows.length}</b> recorded${hit.length ? ` <span class="muted">(${hit.map(r => esc(r.c)).join(', ')})</span>` : ''}</div>`; };
    return `<div class="step"><b>${esc(t.a)} vs ${esc(t.b)}</b>${side(t.a)}${side(t.b)}<p class="muted">Fact sheet ${esc(t.pages.join(', '))}. </p></div>`; }).join('')}<p class="muted">The DNR lists these species on the fact sheets as the ones that separate each pair. Their frequencies are already in the class ranking, so this card is for checking, not extra weight.</p></div>` : '';
  // types and subtypes within a class (keyed class first, then the top of the probability ranking)
  const clsOpts = [...new Set([best?.code, keyed?.run.result?.slice(0, 5), ...ranked.slice(0, 3).map(r => r.code)].filter(c => c && D.types?.[c]))];   // the weighed result first
  const cls = clsOpts.includes(S.viewClass) ? S.viewClass : clsOpts[0] || (keyed?.run.result || top?.code || '').slice(0, 5);
  const typesCard = cls ? typeCard(cls, clsOpts, p) : '';
  // FQI
  const fqCard = `<div class="card"><h2>Floristic quality <span class="muted">${esc(sec.prov)} C values, all species, non-natives C = 0</span></h2>
    <div class="kv"><span>Species (N)</span><b>${fq.N}</b><span>Mean C</span><b>${fq.meanC === null ? '–' : fq.meanC.toFixed(2)}${fq.status === 'not-reported' ? ' <span class="badge warn">provisional</span>' : ''}</b>
    <span>FQI</span><b>${fq.status === 'not-reported' ? `not reported (fewer than ${S.settings.minFQI} species)` : fq.fqi.toFixed(1)}${fq.status === 'low-count' ? ' <span class="badge warn">low species count</span>' : ''}</b></div>
    ${fq.unassigned.length ? `<p class="muted">No C value in MNTaxa for: ${fq.unassigned.map(esc).join(', ')} (left out).</p>` : ''}</div>`;
  return `<section class="tab on">${head}${rank}${keys}${pk}${simCard}${typesCard}${fqCard}
    <div class="card"><button class="btn" id="savePlot">Save plot to list</button> <span class="muted">Engine ${ENGINE_VERSION} · data ${esc(D.version)}</span>${D.releveCredit ? `<p class="muted" style="margin-top:8px">${esc(D.releveCredit.source)} ${esc(D.releveCredit.notice)}</p>` : ''}</div></section>`;
}
function typeCard(cls, opts, p) {
  const T = D.types?.[cls]; const name = c => esc(comm(c)?.name || '');
  const desc = comm(cls)?.desc;
  const chips = opts.length > 1 ? `<div class="seg" style="margin-bottom:8px">${opts.map(c => `<button data-viewclass="${c}" class="${c === cls ? 'on' : ''}">${c}</button>`).join('')}</div>` : '';
  const head = `<div class="card"><h2>Types in ${esc(cls)} ${name(cls)}</h2>${chips}`;
  if (!T) return head + `${desc ? `<p class="desc">${esc(desc.text)}</p>` : ''}<p class="muted">No type descriptions available for this class.</p></div>`;
  const types = T.units.filter(u => u.lv === 'type');
  const unitRow = (r, u) => {
    const rg = u.range || {};
    const range = [rg.restricted_to?.length ? 'restricted to ' + rg.restricted_to.join(', ') : '', rg.documented?.length && rg.documented.join() !== (rg.restricted_to || []).join() ? 'documented: ' + rg.documented.join(', ') : '',
      rg.occasional?.length ? 'occasional: ' + rg.occasional.join(', ') : '', rg.likely?.length ? 'likely: ' + rg.likely.join(', ') : ''].filter(Boolean).join(' · ') || rg.note || '';
    const plus = r.ev.filter(e => e.v > 0), minus = r.ev.filter(e => e.v < 0);
    return `<div class="rank"><span class="code">${chip(u.code)}</span><span>${esc(u.name)}</span><span class="pct">${types.length > 1 || u.lv === 'subtype' ? (r.prob < 0.01 ? '<1' : Math.round(r.prob * 100)) + '%' : ''}</span>
      ${types.length > 1 || u.lv === 'subtype' ? `<div class="bar"><span style="width:${Math.max(1, r.prob * 100)}%"></span></div>` : ''}
      <div class="why">${plus.length ? '<span class="badge good">+</span> ' + plus.map(e => esc(e.t)).join('; ') : ''}${minus.length ? `${plus.length ? '<br>' : ''}<span class="badge bad">−</span> ` + minus.map(e => esc(e.t)).join('; ') : ''}
      <details><summary>Description${u.plots ? ` · ${u.plots} plots` : u.fo ? ' · field observations' : ''}${range ? ' · ' + esc(range) : ''}</summary><p class="desc">${esc(u.text || 'No description printed.')}</p>
      ${u.site.length ? `<p class="muted">Check on site: ${u.site.map(esc).join('; ')}</p>` : ''}</details></div></div>`;
  };
  const tctx = locCtx();
  const rankList = list => rankUnits(p, list, p.section, undefined, tctx, D.typeProfiles).map(r => unitRow(r, list.find(u => u.code === r.code))).join('');
  const rt = types.length ? rankUnits(p, types, p.section, undefined, tctx, D.typeProfiles) : [];
  const topType = rt[0] && types.find(u => u.code === rt[0].code);
  const subs = topType ? T.units.filter(u => u.lv === 'subtype' && u.parent === topType.code) : [];
  return head + `${T.intro ? `<p class="muted">${esc(T.intro)}</p>` : ''}
    ${types.length ? rt.map(r => unitRow(r, types.find(u => u.code === r.code))).join('') : ''}
    ${subs.length ? `<h3>Subtypes of ${esc(topType.code)}</h3>${rankList(subs)}` : ''}
    <p class="muted">Scored from the species frequencies of each type in DNR relevés, where a type has them, and from the DNR fact sheet type descriptions: documented range, named dominants, differentiating species and cover statements (enter layer cover on each layer tab). Landscape and soil statements are listed for you to check. ${desc ? `Class fact sheet: ${desc.book} p. ${desc.page}.` : ''}</p></div>`;
}
const LAYNAME = { C: 'canopy', S: 'subcanopy', H: 'shrub layer' };
function feats(list, n) {
  const seen = new Map();
  for (const f of list) { const nm = label(f.key); const lay = f.layers ? (f.layers.length === 1 ? LAYNAME[f.layers[0]] : 'understory') : null;
    if (!seen.has(nm)) seen.set(nm, new Set()); if (lay) seen.get(nm).add(lay); }
  return [...seen].slice(0, n).map(([nm, ls]) => esc(nm) + (ls.size ? ` <span class="muted">(${[...ls].join(', ')})</span>` : '')).join(', ');
}
const trim = (s, n) => !s ? '' : s.length > n ? s.slice(0, n) + '…' : s;
function label(key) {
  const k = key.split('|')[0]; if (k.startsWith('g:')) return k.slice(2).replace(/^./, c => c.toUpperCase()) + ' spp.';
  const t = D.species.find(s => s.k === k); return t ? (t.c || t.n) : k;
}

// ---------------------------------------------------------------- saved plots & export
function savePlot() {
  const sec = D.sections.find(s => s.code === S.plot.section);
  let cands = S.plot.section ? candidates() : [];
  const ss = S.plot.section ? sysState() : {};
  if (ss.current) { const inSys = systemClasses(S.plot.section, ss.current.col, D), c2 = cands.filter(c => inSys.includes(c)); if (c2.length) cands = c2; }
  const ranked = S.plot.section ? rankPlot(S.plot, cands, locCtx()) : [];
  const rec = JSON.parse(JSON.stringify(S.plot));
  if (ss.current) {
    rec.systemName = ss.current.system; rec.systemConfirmed = !!ss.chosen;
    const kid = columnKey(S.plot.section, ss.current.col, D), k = kid && D.classKeys[S.plot.section]?.[kid];
    if (k) { const run = runClassKey(S.plot, k, 'a', S.plot.keyChoices[kid] || {}); rec.keyResult = run.result || ''; }
  }
  rec.savedAt = new Date().toISOString();
  rec.result = ranked.slice(0, 3).map(r => ({ code: r.code, prob: +r.prob.toFixed(3) }));
  if (sec) rec.fqi = floristicQuality(S.plot, D, sec.prov, S.settings);
  const i = S.saved.findIndex(x => x.id && x.id === rec.id);
  if (i >= 0) S.saved[i] = rec; else S.saved.unshift(rec);
  save(true); S.tab = 'saved'; render();
}
function savedTab() {
  return `<section class="tab on"><div class="card"><h2>Saved plots (${S.saved.length})</h2>
    ${S.saved.length ? S.saved.map((p, i) => `<div class="saved"><div><b>${esc(p.id || 'Unnamed plot')}</b> · ${esc(p.date)} · ${esc(p.section)}<br><span class="muted">${p.species.length} species · ${(p.result || []).map(r => `${chip(r.code)} ${Math.round(r.prob * 100)}%`).join(' ')}</span></div>
      <div><button class="btn ghost" data-load="${i}">Open</button> <button class="x" data-rm="${i}" aria-label="Delete">×</button></div></div>`).join('') : '<p class="muted">Plots you save from the Results tab appear here.</p>'}
    <p><button class="btn ghost" id="exportCsv">Export CSV</button> <button class="btn ghost" id="exportJson">Export JSON (backup)</button></p><div id="exportBox"></div></div></section>`;
}
function exportCsv() {
  const rows = [['plot_id', 'date', 'observer', 'county', 'city_township', 'trs_qq', 'section', 'subsection', 'lta', 'lat', 'lon', 'layer', 'scientific_name', 'common_name', 'cover_rank', 'cover_class', 'system', 'system_confirmed', 'key_result', 'top_class', 'top_prob', 'mean_c', 'fqi']];
  const byName = new Map(D.species.map(s => [s.n, s]));
  for (const p of S.saved) for (const s of p.species) rows.push([p.id, p.date, p.observer, p.county || '', p.muni || '', p.trs || '', p.section, p.subsection || '', p.lta || '', p.lat, p.lon, s.layer, s.n, byName.get(s.n)?.c || '', s.cover, COVER[s.cover - 1], p.systemName || '', p.systemName ? (p.systemConfirmed ? 'yes' : 'no') : '', p.keyResult || '',
    p.result?.[0]?.code || '', p.result?.[0]?.prob ?? '', p.fqi?.meanC?.toFixed?.(2) ?? '', p.fqi?.fqi?.toFixed?.(1) ?? '']);
  download(`npc-plots-${today()}.csv`, rows.map(r => r.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n'), 'text/csv');
}
function download(name, text, type) {
  try { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); } catch {}
  // always also show the text, so it can be copied where file downloads are blocked
  const box = $('#exportBox'); if (!box) return;
  box.innerHTML = `<label for="exportText">${esc(name)}</label><textarea id="exportText" readonly style="min-height:160px">${esc(text)}</textarea>
    <p><button class="btn ghost" id="copyExport">Copy to clipboard</button> <span class="muted" id="copyMsg">If no file downloaded, copy this text into a file.</span></p>`;
}

// ---------------------------------------------------------------- hard reset
$('#resetBtn').addEventListener('click', async () => {
  if (!await ask('Reset this plot?', 'Every field and species on this plot will be cleared. Saved plots are not affected.', 'Reset')) return;
  S.plot = blankPlot(S.settings); S.viewClass = ''; S.tab = 'site'; save(true); render();
});

// first open: a clearly labelled example plot so the Results tab shows what the app does
function examplePlot(settings) {
  const p = blankPlot(settings);
  Object.assign(p, { id: 'EXAMPLE (press Reset plot to start your own)', section: 'MIM', county: 'Example', notes: 'Example plot: sugar maple-basswood stand. Not real field data.' });
  Object.assign(p.land, { upland: 'upland', wooded: 'wooded', landform: 'Moraine / till plain', drainage: 'Well', texture: 'Silt loam' });
  const add = (layer, list) => list.forEach(([n, cover]) => p.species.push({ id: Math.random().toString(36).slice(2, 9), n, layer, cover }));
  add('C', [['Acer saccharum', 5], ['Tilia americana', 3], ['Ulmus americana', 2]]);
  add('S', [['Ostrya virginiana', 3], ['Acer saccharum', 3]]);
  add('H', [['Acer saccharum', 2]]);
  add('G', [['Hydrophyllum virginianum', 3], ['Caulophyllum thalictroides', 2], ['Sanguinaria canadensis', 1], ['Arisaema triphyllum', 1],
    ['Carex pedunculata', 1], ['Dicentra cucullaria', 1], ['Allium tricoccum', 2], ['Osmorhiza claytonii', 1], ['Maianthemum racemosum', 1],
    ['Asarum canadense', 1], ['Erythronium albidum', 2], ['Galium aparine', 1], ['Anemone acutiloba', 1], ['Viola pubescens', 1]]);
  return p;
}

// ---------------------------------------------------------------- start
(async () => {
  const stored = await dbGet('state').catch(() => null);
  if (stored) S = { ...S, ...stored };
  if (!S.plot) { S.plot = examplePlot(S.settings); S.tab = 'results'; }
  S.plot.layerCover ||= { C: '', S: '', H: '', G: '' };                       // plots saved by v0.1
  S.plot.muni ??= ''; S.plot.trs ??= '';                                       // plots saved before v0.6
  S.plot.sysTicks ||= {}; S.plot.system ??= null;                              // plots saved before v0.13
  D = await fetch('data/npc-data.json').then(r => r.json());
  fetch('data/ecs.json').then(r => r.json()).then(e => { ECS = e; const b = $('#ecsBox'); if (b) b.innerHTML = ecsLine(); refreshPalette(); }).catch(() => {});
  fetch('data/dist.json').then(r => r.json()).then(d => { DIST = d; refreshPalette(); }).catch(() => {});
  buildSearch(); render();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
