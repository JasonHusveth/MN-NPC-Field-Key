// NPC scoring engine — shared by the field app (browser) and the test harness (node).
// Three independent lines of evidence for a plot:
//   1. likelihood ranking against each class's species frequency table (all classes with tables)
//   2. the DNR scored class key, run lead by lead from the plot's species
//   3. the DNR probability key (wooded classes, LMF and EBF sections only)
// plus floristic quality (mean C, FQI) from MNTaxa 2026 C values.

export const ENGINE_VERSION = '0.20.0';

// ---------- species keys ----------
export function binom(name) {
  const w = String(name).replace(/×/g, 'x').trim().split(/\s+/);
  if (w.length > 2 && w[1] === 'x') return `${w[0]} x${w[2]}`.toLowerCase();
  return w.slice(0, 2).join(' ').toLowerCase();
}
const genusKey = k => 'g:' + k.split(' ')[0];

// Plot layers: C canopy >10 m, S subcanopy 2-10 m, H shrub layer <2 m, G ground (forbs, graminoids, ferns, low shrubs)
// plot.species: [{n: MNTaxa name, layer: 'C'|'S'|'H'|'G', cover: 1-5}]
export function plotIndex(plot) {
  const any = new Set(), byLayer = { C: new Set(), S: new Set(), H: new Set(), G: new Set() }, cover = new Map();
  for (const s of plot.species || []) {
    if (!s.n) continue;
    const k = binom(s.n);
    for (const key of [k, genusKey(k), 'b:' + String(s.n).toLowerCase()]) {
      any.add(key); (byLayer[s.layer] || byLayer.G).add(key);
      cover.set(key, Math.max(cover.get(key) || 0, s.cover || 0));
    }
  }
  // Short stands: the DNR tables and keys call trees over 5 m the canopy where no trees pass 10 m (peatlands, savannas,
  // jack pine woodland). If nothing was entered in the canopy layer, the subcanopy trees stand in for it.
  const shortCanopy = !byLayer.C.size && byLayer.S.size > 0;
  if (shortCanopy) for (const k of byLayer.S) byLayer.C.add(k);
  return { any, byLayer, cover, shortCanopy };
}
// cover qualifier printed in a key ('>25% cover') -> minimum cover rank (1 <5%, 2 5-10, 3 10-25, 4 25-50, 5 >50)
function minRank(q) {
  const m = String(q || '').match(/(\d+)\s*%/); if (!m) return 0;
  const v = +m[1]; return v >= 50 ? 5 : v >= 25 ? 4 : v >= 10 ? 3 : v >= 5 ? 2 : 1;
}
// does a key species count for this plot? honours (C)/(U) layer codes and cover qualifiers
export function keySpeciesPresent(s, idx) {
  const lay = String(s.l || '').toUpperCase();
  const sets = lay === 'C' ? [idx.byLayer.C] : lay === 'U' ? [idx.byLayer.S, idx.byLayer.H, idx.byLayer.G] : [idx.any];
  const k = s.k.find(k => sets.some(set => set.has(k)));
  if (!k) return false;
  const need = minRank(s.q);
  return !need || (idx.cover.get(k) || 0) >= need;
}
const hasAny = (set, featureKey) => featureKey.split('|').some(k => set.has(k));

// tree-table layer -> plot layers that count as evidence
const TREE_LAYERS = { C: ['C'], S: ['S'], H: ['H'], U: ['S', 'H'] };

// ---------- 1. likelihood ranking ----------
// Bernoulli naive Bayes over each class's listed features, with background-relative scoring so that
// classes with short species lists are not favoured. Unlisted plot species get a small probability.
export const PARAMS = { eps: 0.03, epsProv: 0.03, absWeight: 0.5, temperature: 4, minFeatures: 1, coverW: 0.8 };
// coverW: canopy trees are also scored on cover: each cover-rank step between the plot and the class's typical canopy
// cover costs coverW (log units), so which conifer DOMINATES (black spruce vs tamarack vs cedar) counts, not just presence.
// epsProv: penalty for a plot species a provisional profile (class without a DNR frequency table) does not list.
// test/provisional.mjs: at 0.03 provisional classes win 0.2% of plots simulated from other classes and 98% of their own;
// softer values (0.06-0.2) let them win 1-28% of other classes' plots, so they get the same treatment as the rest.

export function classFeatures(profile) {
  const f = [];
  for (const [key, [freq]] of Object.entries(profile.g)) f.push({ key, p: freq / 100, layers: null });
  for (const [key, lays] of Object.entries(profile.t)) {
    for (const [lay, [freq, cv]] of Object.entries(lays)) f.push({ key, p: freq / 100, layers: TREE_LAYERS[lay] || ['S', 'H'], canopyCover: lay === 'C' ? cv : null });
  }
  return f;
}

export function rankClasses(plot, data, candidates, params = PARAMS, priors = null) {
  const idx = plotIndex(plot);
  const canopy = new Map();                                    // canopy cover rank by species key
  for (const s of plot.species || []) if (s.n && s.layer === 'C' && s.cover) { const k = binom(s.n); canopy.set(k, Math.max(canopy.get(k) || 0, s.cover)); }
  if (idx.shortCanopy) {
    for (const s of plot.species || []) if (s.n && s.layer === 'S' && s.cover) { const k = binom(s.n); canopy.set(k, Math.max(canopy.get(k) || 0, s.cover)); }
  }
  const plotKeys = [...new Set((plot.species || []).filter(s => s.n).map(s => binom(s.n)))];
  const out = [];
  for (const code of candidates) {
    const prof = data.profiles[code]; if (!prof) continue;
    const feats = classFeatures(prof);
    let ll = 0; const explained = new Set(); const hits = [], misses = [];
    for (const f of feats) {
      const present = f.layers ? f.layers.some(L => hasAny(idx.byLayer[L], f.key)) || (hasAny(idx.any, f.key) && !Object.keys(prof.g).length)
                               : hasAny(idx.any, f.key);
      const p = Math.min(Math.max(f.p, 0.01), 0.99);
      if (present) {
        ll += Math.log(p); f.key.split('|').forEach(k => explained.add(k.replace(/^g:/, ''))); if (p >= 0.5) hits.push(f);
        if (f.canopyCover && params.coverW) { const r = Math.max(...f.key.split('|').map(k => canopy.get(k) || 0)); if (r) ll -= params.coverW * Math.abs(r - f.canopyCover); }
      }
      else { ll += params.absWeight * Math.log(1 - p); if (p >= 0.6) misses.push(f); }
    }
    for (const k of plotKeys) {
      const g = k.split(' ')[0];
      if (!explained.has(k) && !explained.has(g)) ll += Math.log(prof.prov ? params.epsProv : params.eps);
    }
    out.push({ code, ll, hits, misses, nFeat: feats.length, prov: !!prof.prov, expert: prof.expert || null, rel: prof.rel || 0, ng: !!prof.ng });
  }
  if (!out.length) return [];
  for (const o of out) { o.prior = priors?.[o.code] ?? 0; o.score = o.ll / params.temperature + o.prior; }
  const m = Math.max(...out.map(o => o.score));
  let z = 0; for (const o of out) { o.w = Math.exp(o.score - m); z += o.w; }
  for (const o of out) o.prob = o.w / z;
  return out.sort((a, b) => b.prob - a.prob);
}

// ---------- 2. scored class key ----------
// Evaluates couplets: sum of scores of the plot's species listed under lead x and x'; the lead whose rule
// holds is followed. Leads without a scored rule stop the run and ask the user to choose.
const OPS = { '>': (a, b) => a > b, '>=': (a, b) => a >= b, '<': (a, b) => a < b, '<=': (a, b) => a <= b, '=': (a, b) => a === b };
export function runClassKey(plot, key, startLead = 'a', choices = {}) {
  const idx = plotIndex(plot);
  const byId = {}; key.leads.forEach(L => { if (L.id) byId[L.id] = L; });
  const path = []; let guard = 0;
  // one-line keys ('Not documented' / single result) and keys whose first lead is not 'a'
  const results = key.leads.filter(L => L.res);
  if (!Object.keys(byId).length) return results.length === 1 ? { path, result: results[0].res, page: results[0].pg } : { path, stop: 'empty' };
  let cur = byId[startLead] ? startLead : key.leads.find(L => L.id && !L.id.endsWith("'"))?.id;
  while (cur && guard++ < 60) {
    const a = byId[cur], b = byId[cur + "'"];
    if (!a) return { path, stop: 'lead-missing', at: cur };
    const pair = [a, b].filter(Boolean);
    const scored = [];
    let sum = 0;
    for (const L of pair) for (const s of L.sp) {
      const present = keySpeciesPresent(s, idx);
      if (present && typeof s.v === 'number') { sum += s.v; scored.push({ lead: L.id, c: s.c, s: s.s, v: s.v }); }
    }
    let chosen = null, autoWhy = null;
    const thr = pair.map(L => L.val).find(v => typeof v === 'number') ?? 0;
    if (choices[cur]) chosen = byId[choices[cur]];
    else {
      const ruled = pair.filter(L => L.op && L.val !== null && L.val !== undefined);
      if (ruled.length) chosen = ruled.find(L => OPS[L.op](sum, L.val)) || null;
      else if (pair.length === 1) chosen = pair[0];
      else { const al = autoLead(plot, pair); if (al) { chosen = byId[al.id]; autoWhy = al.why; } }
    }
    path.push({ at: cur, sum, thr, autoWhy, scored, evidence: scored.length, auto: !choices[cur], leads: pair.map(L => ({ id: L.id, text: L.text, rt: L.rt, res: L.res, go: L.go, sp: L.sp || [] })), chosen: chosen && chosen.id });
    if (!chosen) return { path, stop: 'choose', at: cur };
    if (chosen.res) return { path, result: chosen.res, page: chosen.pg };
    if (chosen.go && /^[a-z]'?$/.test(chosen.go)) { cur = chosen.go.replace(/'$/, ''); continue; }
    return { path, stop: 'goto', target: chosen.go || chosen.rt };
  }
  return { path, stop: 'loop' };
}

// How often a key path like this one reached the DNR's class when DNR relevés were run through the printed keys
// (tuning relevés, Dec 2026; cross-validated). Per-couplet rates by how the couplet was decided; the path is their product.
export const KEY_REL = { auto: 0.92, default: 0.76, m0: 0.64, m2: 0.83, m5: 0.92, m10: 0.96, big: 0.995 };
export function keyReliability(run, R = KEY_REL) {
  let p = 1, close = 0, defaults = 0, couplets = 0;
  for (const s of run.path || []) {
    if (s.leads.length < 2 || !s.chosen) continue; couplets++;
    if (!s.auto) continue;                                     // the user chose this lead
    if (s.autoWhy) { p *= R.auto; continue; }
    if (s.evidence === 0) { p *= R.default; defaults++; continue; }
    const m = Math.abs(s.sum - s.thr); if (m <= 2) close++;
    p *= m === 0 ? R.m0 : m <= 2 ? R.m2 : m <= 5 ? R.m5 : m <= 10 ? R.m10 : R.big;
  }
  return { p, close, defaults, couplets };
}

const stepRel = (s, R = KEY_REL) => { if (s.autoWhy) return R.auto; if (s.evidence === 0) return R.default; const m = Math.abs(s.sum - s.thr); return m === 0 ? R.m0 : m <= 2 ? R.m2 : m <= 5 ? R.m5 : m <= 10 ? R.m10 : R.big; };
// The key read as odds, not a verdict: at each couplet the app decided, the other lead keeps the share of relevés that
// went wrong at couplets decided that way, and is followed to its own result. Couplets the user chose are fixed.
export function keyPosterior(plot, key, choices = {}, mass = 1, out = {}, depth = 0) {
  const run = runClassKey(plot, key, 'a', choices); const fixed = { ...choices }; let m = mass;
  for (const s of run.path) {
    if (s.at in choices) continue;
    if (s.leads.length < 2 || !s.chosen) continue;
    const rel = stepRel(s), other = s.leads.find(L => L.id !== s.chosen)?.id;
    if (other && depth < 6 && m * (1 - rel) > 0.004) keyPosterior(plot, key, { ...fixed, [s.at]: other }, m * (1 - rel), out, depth + 1);
    m *= rel; fixed[s.at] = s.chosen;
  }
  const k = run.result ? String(run.result).slice(0, 5) : '?'; out[k] = (out[k] || 0) + m;
  return out;
}

// Key and ranking weighed together: P(class) is proportional to (ranking probability)^a x (key odds + eps)^b.
// Tuned on DNR relevés (Dec 2026): right for 91% given the right system, against 87% for the key or the ranking alone.
export const FUSE_W = { a: 0.6, b: 0.6, eps: 0.01 };
// reach: the classes the key can end at. A class the key cannot reach (WFn74, described after the guide was printed)
// is not counted against by the key: it gets an even share.
export const keyClasses = key => new Set((key?.leads || []).filter(L => L.res).map(L => String(L.res).slice(0, 5)));
export function combineKeyRank(ranked, keyPost, W = FUSE_W, reach = null) {
  const pr = Object.fromEntries((ranked || []).map(r => [r.code, r.prob])); const kp = keyPost && Object.keys(keyPost).some(k => k !== '?') ? keyPost : null;
  const codes = [...new Set([...Object.keys(pr), ...(kp ? Object.keys(kp).filter(k => k !== '?') : [])])]; if (!codes.length) return [];
  const even = reach && reach.size ? 1 / Math.max(2, reach.size) : 0;
  const sc = codes.map(c => W.a * Math.log(Math.max(pr[c] || 0, 1e-4)) + (kp ? W.b * Math.log((reach && !reach.has(c) ? even : kp[c] || 0) + W.eps) : 0));
  const m = Math.max(...sc), e = sc.map(v => Math.exp(v - m)), z = e.reduce((x, y) => x + y, 0);
  return codes.map((c, i) => ({ code: c, prob: e[i] / z, pRank: pr[c] || 0, pKey: kp ? kp[c] || 0 : null })).sort((x, y) => y.prob - x.prob);
}

// ---------- 3. probability key ----------
export function runProbKey(plot, pk) {
  const idx = plotIndex(plot);
  const totals = Object.fromEntries(pk.classes.map(c => [c, 0]));
  const used = [];
  for (const r of pk.rows) {
    if (!keySpeciesPresent(r, idx)) continue;
    used.push(r.c);
    for (const [c, v] of Object.entries(r.v)) if (typeof v === 'number') totals[c] += v;
  }
  const regions = pk.regions.map(g => ({ name: g.name, go: g.go, n: g.sp.filter(s => s.k.some(k => idx.any.has(k))).length }));
  const ranked = Object.entries(totals).sort((a, b) => b[1] - a[1]);
  return { id: pk.id, totals, ranked, used, regions };
}

// ---------- floristic quality ----------
// All species count; non-natives (MNTaxa native_status != 'N') count as C = 0. Province picks the C column.
export function floristicQuality(plot, data, prov, opts = { minFQI: 10, flagBelow: 20 }) {
  const col = data.provC[prov] ?? 0;
  const seen = new Map();
  const byName = data._byName || (data._byName = new Map(data.species.map(s => [s.n, s])));
  for (const s of plot.species || []) {
    if (!s.n || seen.has(binom(s.n))) continue;
    const t = byName.get(s.n); if (!t) continue;
    let c = t.ns === 'N' ? t.cv[col] : 0;
    if (c === null || c === undefined) c = t.ns === 'N' ? null : 0;
    seen.set(binom(s.n), { n: s.n, c, native: t.ns === 'N' });
  }
  const vals = [...seen.values()].filter(v => v.c !== null);
  const N = vals.length;
  const meanC = N ? vals.reduce((a, v) => a + v.c, 0) / N : null;
  const fqi = N ? meanC * Math.sqrt(N) : null;
  const status = N < opts.minFQI ? 'not-reported' : N < opts.flagBelow ? 'low-count' : 'ok';
  return { N, meanC, fqi: status === 'not-reported' ? null : fqi, status,
           unassigned: [...seen.values()].filter(v => v.c === null).map(v => v.n) };
}

// ---------- 4. types and subtypes within a class ----------
// Scores sibling units (the types of a class, or the subtypes of a type) from the DNR fact sheet's
// "Native Plant Community Types in Class" text: documented range, named dominants, differentiating
// species, and cover statements. Weights are deliberately simple and are listed in TYPE_W so they
// can be calibrated against relevé data later.
export const TYPE_W = {
  prior: 0.35,            // x log(plots + 5): types described from more plots are more common
  rangeIn: 0, rangeOcc: -0.6, rangeLikely: -0.5, rangeOut: -1.6, restrictedOut: -3,
  domStrongHigh: 1.5, domStrongLow: 0.7, domStrongAbsent: -1.0, domUsual: 0.5, domAssoc: 0.3, domOcc: 0.1,
  diffPlus: 1.0, diffPlusWeak: 0.4, diffMinus: -1.0,
  coverYes: 1.2, coverNo: -1.2, dotHere: 0.6, dotNear: 0.3,
  temperature: 1.3,
};
const COVER_TXT = ['', '<5%', '5–10%', '10–25%', '25–50%', '>50%'];
const LB = [0, 0, 5, 10, 25, 50], UB = [0, 5, 10, 25, 50, 100];      // cover rank -> % bounds (index 1-5; 0 = absent)
function coverTest(rank, op, pct) {
  if (rank === null || rank === undefined) return 0;                  // unknown
  if (op === '>' || op === '>=') return rank && LB[rank] >= pct ? 1 : UB[rank] <= pct ? -1 : 0;
  if (op === 'range') { const [lo, hi] = pct; if (!rank) return lo > 0 ? -1 : 0; return LB[rank] >= lo && UB[rank] <= hi ? 1 : (UB[rank] <= lo || LB[rank] >= hi) ? -1 : 0; }
  if (op === '<' || op === '<=') return UB[rank] <= pct || !rank ? 1 : LB[rank] >= pct ? -1 : 0;
  return 0;
}
const UNIT_LAYERS = { C: ['C'], S: ['S'], H: ['H'], G: ['G'], U: ['S', 'H', 'G'] };
function presentIn(idx, keys, layer) {
  const ls = UNIT_LAYERS[layer] || null;
  for (const k of keys) {
    if (ls ? ls.some(L => idx.byLayer[L].has(k)) : idx.any.has(k)) return { k, cover: idx.coverBy(k, ls) };
  }
  return null;
}
const sectionIn = (sec, list) => (list || []).some(s => sec.split('/').includes(s));

// tp: species-frequency profiles of community types built from DNR relevés (data.typeProfiles). Where the types of a
// class have them, the fit of the plot to those tables is weighed with the fact-sheet scoring below (tuned on DNR
// relevés, Dec 2026: 85% of relevés assigned to the DNR's type, against 78% from the fact-sheet scoring alone).
export const TYPE_FUSE = { wRule: 1, T: 4, wPrior: 0, miss: 2, tau: 1.5 };
export function rankUnits(plot, units, section, W = TYPE_W, ctx = null, tp = null, comp = null) {
  const idx = plotIndex(plot);
  idx.coverBy = (k, ls) => {                                          // highest cover rank of key k in the given layers
    let c = 0;
    for (const s of plot.species || []) {
      if (!s.n || (ls && !ls.includes(s.layer))) continue;
      const b = binom(s.n);
      if (b === k || 'g:' + b.split(' ')[0] === k) c = Math.max(c, s.cover || 0);
    }
    return c;
  };
  const lc = plot.layerCover || {};
  const layerHasData = L => (UNIT_LAYERS[L] || [L]).some(x => idx.byLayer[x]?.size);
  const out = units.map(u => {
    const ev = [], seen = new Set(); let s = W.prior * Math.log((u.plots || 0) + 5);
    // range
    const r = u.range || {};
    if (section) {
      if (r.restricted_to?.length && !sectionIn(section, r.restricted_to)) { s += W.restrictedOut; ev.push({ v: W.restrictedOut, t: `restricted to ${r.restricted_to.join(', ')}` }); }
      else if (sectionIn(section, r.documented)) ev.push({ v: 0, t: `documented in ${section}` });
      else if (sectionIn(section, r.occasional)) { s += W.rangeOcc; ev.push({ v: W.rangeOcc, t: `occasional in ${section}` }); }
      else if (sectionIn(section, r.likely)) { s += W.rangeLikely; ev.push({ v: W.rangeLikely, t: `likely but undocumented in ${section}` }); }
      else if (r.documented?.length || r.occasional?.length) { s += W.rangeOut; ev.push({ v: W.rangeOut, t: `not documented in ${section} (${[...(r.documented || []), ...(r.occasional || [])].join(', ')})` }); }
    }
    // relevé dots of this type on the DNR distribution map, in this LTA (ctx: {lta, near, dist})
    const tl = ctx?.dist?.[u.parent]?.t?.[u.code];
    if (tl && ctx.lta) {
      if (tl.includes(ctx.lta)) { s += W.dotHere; ev.push({ v: W.dotHere, t: 'DNR relevés of this type in this LTA' }); }
      else if (ctx.near?.some(c => tl.includes(c))) { s += W.dotNear; ev.push({ v: W.dotNear, t: 'DNR relevés of this type in an adjacent LTA' }); }
    }
    // dominants
    for (const d of u.dom || []) for (const sp of d.sp) {
      if (!sp.k.length) continue;
      const hit = presentIn(idx, sp.k, d.l);
      if (d.st === 'strong') {
        if (hit) { const v = W.domStrongLow + (W.domStrongHigh - W.domStrongLow) * Math.min(1, Math.max(0, (hit.cover - 1) / 2)) + 0.3 * Math.max(0, hit.cover - 3);
          s += v; seen.add(sp.c); ev.push({ v, t: `${sp.c} dominant (${layerWord(d.l)}, cover ${COVER_TXT[hit.cover] || '?'})` }); }
        else if (layerHasData(d.l || 'C')) { s += W.domStrongAbsent; ev.push({ v: W.domStrongAbsent, t: `${sp.c} (usual dominant) not recorded` }); }
      } else if (hit) {
        const v = d.st === 'usual' ? W.domUsual : d.st === 'associate' ? W.domAssoc : W.domOcc;
        s += v; seen.add(sp.c); ev.push({ v, t: `${sp.c} (${layerWord(d.l)})` });
      }
    }
    // differentiating species
    for (const d of u.diff || []) {
      if (!d.k.length) continue;
      const hit = presentIn(idx, d.k, d.l);
      if (!hit) continue;
      if (d.dir === '+') {
        let v = d.ab && hit.cover < 3 ? W.diffPlusWeak : W.diffPlus; const again = seen.has(d.c); if (again) v *= 0.5;
        s += v; if (!again) ev.push({ v, t: `${d.c}${d.ab ? (hit.cover >= 3 ? ' abundant' : ' (present; text says abundant)') : ''}` }); seen.add(d.c); }
      else if (!d.ab || hit.cover >= 3) { s += W.diffMinus; ev.push({ v: W.diffMinus, t: `${d.c}${d.ab ? ' abundant' : ''} (fits other types better)` }); }
    }
    // cover statements
    for (const c of u.cov || []) {
      let rank = null;
      if (c.sp) { rank = c.sp.k.length ? (presentIn(idx, c.sp.k, c.l)?.cover ?? (layerHasData(c.l || 'C') ? 0 : null)) : null; }
      else rank = lc[c.l] ? +lc[c.l] : null;
      const t = coverTest(rank, c.op, c.pct); if (!t) continue;
      const v = t > 0 ? W.coverYes : W.coverNo; s += v; ev.push({ v, t: c.text });
    }
    // landscape and soil statements of the type, checked against the Key 1 entries (texture, landform, slope, aspect)
    for (const f of siteFit(plot, u.site || [])) { s += f.v; ev.push(f); }
    return { code: u.code, name: u.name, score: s, ev };
  });
  if (!out.length) return [];
  const m = Math.max(...out.map(o => o.score)); let z = 0;
  for (const o of out) { o.w = Math.exp((o.score - m) / W.temperature); z += o.w; }
  for (const o of out) o.prob = o.w / z;
  const have = tp ? out.filter(o => tp[o.code]) : [];
  if (have.length && (plot.species || []).length >= 3) {
    const F = TYPE_FUSE; comp ??= completeness(plot, plot.listMode || 'auto');
    const nb = Object.fromEntries(rankClasses(plot, { profiles: tp }, have.map(o => o.code), { ...PARAMS, absWeight: PARAMS.absWeight * comp }, null).map(x => [x.code, x.ll]));
    const low = Math.min(...Object.values(nb)) - F.miss;
    for (const o of out) { o.pRule = o.prob; o.rel = tp[o.code]?.rel || 0;
      o.fs = (F.wRule * Math.log(Math.max(o.prob, 1e-4)) + (o.code in nb ? nb[o.code] / F.T + F.wPrior * Math.log(o.rel + 1) : low / F.T)) / F.tau; }
    const m2 = Math.max(...out.map(o => o.fs)); let z2 = 0;
    for (const o of out) { o.w = Math.exp(o.fs - m2); z2 += o.w; }
    for (const o of out) o.prob = o.w / z2;
  }
  return out.sort((a, b) => b.prob - a.prob);
}
const layerWord = L => ({ C: 'canopy', S: 'subcanopy', H: 'shrub layer', G: 'ground layer', U: 'understory' }[L] || 'any layer');

// ---------- 5. DNR distribution maps: documented / possible LTAs ----------
// dist[class] = {D: [lta codes], P: [lta codes], t: {typeCode: [lta codes with relevé dots]}} read from the fact-sheet maps.
// Points near an LTA boundary take the best status among the LTAs within reach (map shading is generalized).
export const DIST_W = { D: 0, R: 0, P: -1.5, Q: -1.5, N: -3 };          // log-prior added to the class score: possible ~1/5, not mapped ~1/20 (from DNR relevés)
export function distStatus(cls, ltaCodes, dist) {
  const d = dist?.[cls]; if (!d || !ltaCodes?.length) return null;
  if (ltaCodes.some(c => d.D.includes(c))) return 'D';
  // classes described without relevés (e.g. WFs55) have maps that show only 'possible' LTAs: there that is the range
  if (!d.D.length && ltaCodes.some(c => d.P.includes(c))) return 'R';
  if (ltaCodes.some(c => d.P.includes(c))) return 'P';
  if (ltaCodes.some(c => d.Q?.includes(c))) return 'Q';      // DNR '?' : occurrence unknown / unconfirmed
  if (ltaCodes.every(c => d.U?.includes(c))) return null;     // map unreadable here: no prior
  return 'N';
}
export function distPriors(classes, ltaCodes, dist, W = DIST_W) {
  const out = {};
  for (const c of classes) { const st = distStatus(c, ltaCodes, dist); if (st) out[c] = W[st]; }
  return out;
}
// LTAs within km of the point (for boundary tolerance)
export function ltasNear(lat, lon, ecs, km = 1) {
  const y = +lat, x = +lon; if (!ecs || !isFinite(x) || !isFinite(y)) return [];
  const ky = 111.2, kx = 111.32 * Math.cos(y * Math.PI / 180), out = new Set();
  for (const f of ecs.features) {
    if (f.bbox && (x < f.bbox[0] - 0.03 || x > f.bbox[2] + 0.03 || y < f.bbox[1] - 0.02 || y > f.bbox[3] + 0.02)) continue;
    if (f.polys.some(poly => inRing(x, y, poly[0]) && !poly.slice(1).some(h => inRing(x, y, h))) || nearestKm(x, y, f.polys.flat(), kx, ky, 0.03) <= km) out.add(f.ltaCode);
  }
  return [...out];
}

// ---------- 6. minerotrophic indicators (DNR bog-species list) ----------
// Plot species not on the DNR "non-minerotrophic peatland species" list are minerotrophic indicators. The guides say they
// are absent from bogs (APn80, APn90; a few transient individuals allowed) and present but limited in the poor conifer
// swamp (APn81). Returns log-score adjustments for those classes; thresholds are in MINERO_W.
export const MINERO_W = { bogFree: 1, bogEach: -1.0, bogCap: -5, poorFree: 4, poorEach: -0.6, poorCap: -4 };
export function minerotrophic(plot, data) {
  const bog = new Set(data.bogList || []), seen = new Map();
  for (const s of plot.species || []) {
    if (!s.n) continue; const k = binom(s.n); if (bog.has(k)) continue;
    seen.set(k, Math.max(seen.get(k) || 0, s.cover || 0));
  }
  const all = new Set((plot.species || []).filter(s => s.n).map(s => binom(s.n)));
  return { n: seen.size, total: all.size, species: [...seen.keys()] };
}
export function mineroAdjust(classes, m, W = MINERO_W) {
  const out = {};
  for (const c of classes) {
    if (c === 'APn80' || c === 'APn90') out[c] = Math.max(W.bogCap, W.bogEach * Math.max(0, m.n - W.bogFree));
    else if (c === 'APn81') out[c] = Math.max(W.poorCap, W.poorEach * Math.max(0, m.n - W.poorFree));
  }
  return out;
}
// how much missing species should count: a short list is probably incomplete, so absences weigh less until ~25 species
export function completeness(plot, mode = 'auto') {
  if (mode === 'complete') return 1;
  const n = new Set((plot.species || []).filter(s => s.n).map(s => binom(s.n))).size;
  return mode === 'partial' ? Math.min(0.5, n / 25) : Math.min(1, n / 25);
}

// ---------- which keys apply ----------
// class keys in a section whose results include the class
export function keysForClass(section, code, data) {
  const out = [];
  for (const [id, k] of Object.entries(data.classKeys[section] || {}))
    if (k.leads.some(L => L.res && L.res.startsWith(code))) out.push(id);
  return out;
}
export function candidatesFor(section, data) {
  const s = data.sections.find(x => x.code === section);
  return s ? s.classes.filter(c => data.profiles[c]) : Object.keys(data.profiles);
}

// ---------- ECS subsection from a GPS point ----------
// ecs: {features:[{sec, sub, subCode, secCode, prov, polys:[[ring,...holes]]}]} in lon/lat (from scripts/build_ecs.py)
function inRing(x, y, r) {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i], [xj, yj] = r[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function segKm(x, y, [x1, y1], [x2, y2], kx, ky) {          // distance from point to segment, km (local equirectangular)
  const ax = (x1 - x) * kx, ay = (y1 - y) * ky, bx = (x2 - x) * kx, by = (y2 - y) * ky;
  const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
  const t = L ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L)) : 0;
  return Math.hypot(ax + t * dx, ay + t * dy);
}
function nearestKm(x, y, lines, kx, ky, box = 0.3) {
  let d = Infinity;
  for (const r of lines) for (let i = 1; i < r.length; i++) {
    const [x1, y1] = r[i - 1], [x2, y2] = r[i];
    if (Math.min(x1, x2) - box > x || Math.max(x1, x2) + box < x || Math.min(y1, y2) - box > y || Math.max(y1, y2) + box < y) continue;
    d = Math.min(d, segKm(x, y, r[i - 1], r[i], kx, ky));
  }
  return d;
}
export function ecsLookup(lat, lon, ecs) {
  const y = +lat, x = +lon;
  if (!ecs || !isFinite(x) || !isFinite(y) || !y || !x) return null;
  const ky = 111.2, kx = 111.32 * Math.cos(y * Math.PI / 180);
  const strip = f => { const { polys, bbox, ...rest } = f; return rest; };
  const L = ecs.lines || [], ltaLines = L.map(l => l.c), subLines = L.filter(l => l.l === 2).map(l => l.c);
  const edges = () => ({ edgeKm: nearestKm(x, y, subLines, kx, ky), ltaEdgeKm: nearestKm(x, y, ltaLines, kx, ky, 0.15) });
  const inBox = (f, pad = 0) => !f.bbox || (x >= f.bbox[0] - pad && x <= f.bbox[2] + pad && y >= f.bbox[1] - pad && y <= f.bbox[3] + pad);
  for (const f of ecs.features) {
    if (!inBox(f)) continue;
    for (const poly of f.polys) {
      if (!inRing(x, y, poly[0]) || poly.slice(1).some(h => inRing(x, y, h))) continue;
      return { ...strip(f), ...edges() };       // edgeKm: nearest subsection boundary; ltaEdgeKm: nearest LTA boundary
    }
  }
  // just outside the mapped area (shoreline, state line, simplified edge): take the nearest unit within 3 km
  let best = null;
  for (const f of ecs.features) { if (!inBox(f, 0.05)) continue; const d = nearestKm(x, y, f.polys.flat(), kx, ky, 0.05); if (d < 3 && (!best || d < best.d)) best = { f, d }; }
  return best ? { ...strip(best.f), ...edges(), offMapKm: best.d } : { outside: true };
}

// ---------- DNR keying order: system group (Key 1) -> system key panel -> class key ----------
// Key 1 picks the panel (A upland forest & woodland, B wetland forest, C upland open, D wetland open). In a panel each
// column is one ecological system: indicator plants (judged on presence AND abundance) plus landform, soil and field
// statements. The guide says to compare the lists and pick the system that best applies; the app scores both and
// leaves the final choice to the user.
export const SYS_W = { indBase: 0.6, indPerCover: 0.2, stmtFit: 1.5, stmtNot: -1.5 };
export function groupLetter(upland, wooded) {
  if (!upland || !wooded) return null;
  return upland === 'upland' ? (wooded === 'wooded' ? 'A' : 'C') : (wooded === 'wooded' ? 'B' : 'D');
}
export function systemPanel(section, letter, data) {
  return letter ? (data.systemKeys[section] || []).find(p => p.id.endsWith('-' + letter)) || null : null;
}
export const STMT_KINDS = ['landform', 'soil', 'field', 'other'];
// statements are identified by panel + text, so a statement printed under two systems is answered once and counts for both
export const stmtId = (panelId, kind, text) => `${panelId}|${kind}|${String(text).toLowerCase().replace(/[^a-z0-9>< ]+/g, ' ').replace(/\s+/g, ' ').trim()}`;
export function scoreSystems(plot, panel, ticks = {}, W = SYS_W) {
  if (!panel) return [];
  const idx = plotIndex(plot);
  return panel.cols.map(col => {
    const ind = col.ind.map(s => {
      const present = keySpeciesPresent(s, idx);
      const cover = present ? Math.max(...s.k.map(k => idx.cover.get(k) || 0)) : 0;
      return { c: s.c, s: s.s, l: s.l, q: s.q, present, cover };
    });
    const indW = ind.filter(x => x.present).reduce((a, x) => a + W.indBase + W.indPerCover * (x.cover || 1), 0);
    const indScore = col.ind.length ? 10 * indW / Math.max(3, col.ind.length) : 0;
    let fit = 0, not = 0;
    for (const kind of STMT_KINDS) (col[kind] || []).forEach((_, i) => {
      const t = ticks[stmtId(panel.id, kind, (col[kind] || [])[i])];
      if (t === 'y') fit++; else if (t === 'n') not++;
    });
    const score = indScore + W.stmtFit * fit + W.stmtNot * not;
    return { system: col.system, col, ind, nPresent: ind.filter(x => x.present).length, indScore, fit, not, score };
  }).sort((a, b) => b.score - a.score);
}
// the class key that belongs to a system column (some columns only name a fact sheet; find the key that reaches it)
export function columnKey(section, col, data) {
  const keys = data.classKeys[section] || {};
  if (col.classkey && keys[col.classkey]) return col.classkey;
  const want = (col.classes || []).map(c => c.slice(0, 5));
  return Object.keys(keys).find(id => keys[id].leads.some(L => L.res && want.includes(L.res.slice(0, 5)))) || null;
}
// classes a system can end in: its column's classes plus every result of its class key
export function systemClasses(section, col, data) {
  const kid = columnKey(section, col, data), out = new Set((col.classes || []).map(c => c.slice(0, 5)));
  if (kid) for (const L of data.classKeys[section][kid].leads) if (L.res) out.add(L.res.slice(0, 5));
  return [...out];
}

// ---------- supporting evidence for the system step: Appendices B-E ("Plants Useful for Differentiating ... Ecological Systems") ----------
// Each appendix row gives a species' frequency (%) and average cover class (1 = 6-25%, 2 = 26-50%, 3 = >50%) in each system of a
// province. A Bernoulli naive Bayes over those rows gives a system probability that does not depend on the short indicator lists of
// the key panels. Frequencies under 5% are not printed, so a blank counts as 2.5%.
// Weights tuned on DNR relevés (tuning set, Dec 2026): the fit of the plot to each system's class tables (clsW) is the
// strongest single line of evidence, the indicator lists come next, the appendix adds a little. Statements pre-answered
// from the soil entries (stmtAutoW) count less than the ones the user marks (stmtW).
export const APP_W = { floor: 0.025, ceil: 0.97, absWeight: 0.3, coverW: 0.35, temperature: 9, indW: 0.53, stmtW: 1.2, stmtAutoW: 0.4, clsW: 0.67 };
export const sysCode = col => {           // 'Forested Rich Peatland' column -> 'FP' (from the classes it names)
  const c = {}; for (const x of col.classes || []) { const k = x.slice(0, 2); c[k] = (c[k] || 0) + 1; }
  return Object.entries(c).sort((a, b) => b[1] - a[1])[0]?.[0] || null;
};
// appendix that fits a panel best (most of its systems covered); null when none covers 2+ of them
export function appendixFor(section, codes, data) {
  let best = null, bestN = 1;
  for (const p of data.sysProfiles || []) {
    if (!p.sections.includes(section)) continue;
    const n = codes.filter(c => p.systems.includes(c)).length;
    if (n > bestN) { best = p; bestN = n; }
  }
  return best;
}
const plotCover = r => !r ? 0 : r <= 2 ? 0 : r - 2;   // plot ranks 1-2 (<10%) -> 0, 3 (10-25) -> 1, 4 -> 2, 5 -> 3
export function appendixLik(plot, prof, codes, W = APP_W, comp = 1) {
  const idx = plotIndex(plot), sets = { C: [idx.byLayer.C], U: [idx.byLayer.S, idx.byLayer.H, idx.byLayer.G], A: [idx.any] };
  const ll = Object.fromEntries(codes.map(c => [c, 0])), hits = Object.fromEntries(codes.map(c => [c, []]));
  const aw = W.absWeight * comp;
  for (const r of prof.rows) {
    const ks = r.k.split('|'), present = (sets[r.l] || sets.A).some(set => ks.some(k => set.has(k)));
    const pc = present ? plotCover(Math.max(...ks.map(k => idx.cover.get(k) || 0))) : 0;
    for (const c of codes) {
      if (!prof.systems.includes(c)) continue;
      const p = Math.min(W.ceil, Math.max(W.floor, (r.f[c] || 0) / 100));
      if (present) {
        ll[c] += Math.log(p) - (pc ? W.coverW * Math.abs(pc - (r.cv?.[c] || 0)) : 0);
        if (r.f[c]) hits[c].push({ c: r.c, f: r.f[c], cv: r.cv?.[c] || 0 });
      } else ll[c] += aw * Math.log(1 - p);
    }
  }
  return { ll, hits };
}
const softmax = o => { const m = Math.max(...Object.values(o)); const e = Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Math.exp(v - m)])); const z = Object.values(e).reduce((a, b) => a + b, 0); return Object.fromEntries(Object.entries(e).map(([k, v]) => [k, v / z])); };
// system probabilities for a key panel: appendix likelihood + the panel's indicator plants + the statements ticked on site
// extra.clsEv: per panel column, log-sum of that system's class scores (null where the system has no class tables)
// extra.autoTicks: the subset of ticks that were pre-answered from the soil entries
export function systemProbs(plot, panel, data, ticks = {}, W = APP_W, comp = null, extra = {}) {
  if (!panel) return null;
  const scored = scoreSystems(plot, panel, ticks);
  const autoSc = extra.autoTicks && Object.keys(extra.autoTicks).length ? scoreSystems(plot, panel, extra.autoTicks) : null;
  const ev = extra.clsEv || null, evHave = ev ? ev.filter(v => v !== null && v !== undefined) : [];
  const evMean = evHave.length ? evHave.reduce((a, b) => a + b, 0) / evHave.length : 0;
  const codes = scored.map(x => sysCode(x.col));
  const prof = appendixFor(plot.section, codes, data);
  comp ??= completeness(plot, plot.listMode || 'auto');
  const app = prof && (plot.species || []).length ? appendixLik(plot, prof, codes, W, comp) : null;
  const covered = app ? codes.filter(c => prof.systems.includes(c)) : [];
  const meanLL = covered.length ? covered.reduce((a, c) => a + app.ll[c], 0) / covered.length : 0;
  const appLogit = {}, logit = {};
  scored.forEach((x, i) => {
    const c = codes[i];
    appLogit[x.system] = app ? (covered.includes(c) ? app.ll[c] : meanLL) / W.temperature : 0;
    const au = autoSc ? autoSc.find(y => y.col === x.col) : null, sa = au ? au.fit - au.not : 0, ci = panel.cols.indexOf(x.col);
    x.clsEv = evHave.length ? (ev[ci] ?? evMean) : null;
    logit[x.system] = appLogit[x.system] + W.indW * x.indScore + W.stmtW * (x.fit - x.not - sa) + W.stmtAutoW * sa + (x.clsEv === null ? 0 : W.clsW * x.clsEv);
  });
  const pApp = app ? softmax(appLogit) : null, p = softmax(logit);
  for (const [i, x] of scored.entries()) {
    x.code = codes[i]; x.p = p[x.system]; x.pApp = pApp ? pApp[x.system] : null;
    x.appCovered = covered.includes(codes[i]); x.appHits = app ? app.hits[codes[i]] || [] : [];
  }
  scored.sort((a, b) => b.p - a.p);
  return { scored, appendix: prof, covered };
}

// ---------- structure rule from the DNR keys: prairie vs savanna (e.g. MIM-C5) ----------
// Prairie: trees >2 m (bur oak, pin oak) rare or absent, cover <10%. Savanna: trees >2 m scattered, total cover >10%.
// Tree cover = the canopy and subcanopy layers: the layer totals when entered, else the sum of species covers (class midpoints).
export const STRUCT_W = { penalty: -2.3, low: 7.5, high: 12.5 };
const MID = [0, 2.5, 7.5, 17.5, 37.5, 75];
export const SAVANNA = ['UPn13', 'UPn24', 'UPs14', 'UPs24'], PRAIRIE = ['UPn12', 'UPn23', 'UPs13', 'UPs23'];
export function treeCover(plot) {
  const lc = plot.layerCover || {};
  if (+lc.C || +lc.S) return Math.min(100, MID[+lc.C || 0] + MID[+lc.S || 0]);
  return Math.min(100, (plot.species || []).filter(s => s.layer === 'C' || s.layer === 'S').reduce((a, s) => a + MID[+s.cover || 1], 0));
}
export function structureAdjust(codes, plot, W = STRUCT_W) {
  const tc = treeCover(plot), out = {};
  const f = tc <= W.low ? 1 : tc >= W.high ? -1 : 0;   // 1: clearly prairie-like, -1: clearly savanna-like, 0: borderline
  for (const c of codes) {
    if (SAVANNA.includes(c)) out[c] = f === 1 ? W.penalty : f === 0 ? W.penalty / 2 : 0;
    if (PRAIRIE.includes(c)) out[c] = f === -1 ? W.penalty : 0;
  }
  return { tc, adj: out };
}

// ---------- soil and site entries pre-answer the DNR system-key statements ----------
// Only statements whose wording can be checked against an entry are answered; anything uncertain is left for the user.
const DRAIN = ['excessively', 'somewhat excessively', 'well', 'moderately well', 'somewhat poorly', 'poorly', 'very poorly'];
const TEXT = ['Sand', 'Loamy sand', 'Sandy loam', 'Loam', 'Silt loam', 'Clay loam', 'Clay'];
function drainSet(t) {
  const re = /(somewhat excessively|excessively|moderately well|somewhat poorly|very poorly|poorly|well)[- ]?(?:drained)?/g, hits = [];
  for (const m of t.matchAll(re)) hits.push({ i: DRAIN.indexOf(m[1]), s: m.index, e: m.index + m[0].length });
  if (!hits.length) return null;
  const set = new Set();
  for (let k = 0; k < hits.length; k++) {
    const a = hits[k], b = hits[k + 1];
    if (b && /^\s*(soils?\s*)?to\s*$/.test(t.slice(a.e, b.s))) { for (let x = Math.min(a.i, b.i); x <= Math.max(a.i, b.i); x++) set.add(x); k++; }
    else set.add(a.i);
  }
  return set;
}
const SUB_TOKENS = [['sand', /\bsands?\b(?!stone)/], ['loamy sand', /loamy sands?/], ['sandy loam', /sandy loams?/], ['loam', /(?<!sandy |silt |clay )\bloams?\b/],
  ['silt loam', /silt loams?|\bsilty?\b/], ['clay', /\bclay(ey)?\b/], ['mud', /\bmud\b/], ['gravel', /gravel/], ['cobbles', /cobbles?/], ['boulders', /boulders?/], ['bedrock', /bedrock|talus/]];
const TEX_TOKENS = { Sand: ['sand', 'loamy sand'], 'Loamy sand': ['loamy sand', 'sand'], 'Sandy loam': ['sandy loam'], Loam: ['loam'], 'Silt loam': ['silt loam', 'mud'],
  'Clay loam': ['clay', 'loam', 'mud'], Clay: ['clay', 'mud'], 'Bedrock / rock': ['bedrock', 'boulders'] };
export function autoTicks(plot, panel) {
  const L = plot.land || {}, out = {}, why = {};
  if (!panel) return { ticks: out, why };
  const ph = parseFloat(L.ph), org = parseFloat(L.organic), water = parseFloat(L.water);
  const tex = L.texture || '', ti = TEXT.indexOf(tex), mineral = ti >= 0, muck = tex === 'Muck', peat = tex === 'Peat';
  const di = DRAIN.indexOf((L.drainage || '').toLowerCase());
  for (const col of panel.cols) for (const kind of STMT_KINDS) for (const raw of col[kind] || []) {
    const t = raw.toLowerCase(), id = stmtId(panel.id, kind, raw); let v = null, w = '';
    // pH (only when measured)
    let m;
    if (!isNaN(ph) && (m = t.match(/ph\s*([\d.]+)\s*[-–]\s*([\d.]+)/))) { v = ph >= +m[1] && ph <= +m[2] ? 'y' : 'n'; w = `pH ${ph}`; }
    else if (!isNaN(ph) && (m = t.match(/ph\s*([<>])\s*([\d.]+)/))) { v = (m[1] === '>' ? ph > +m[2] : ph < +m[2]) ? 'y' : 'n'; w = `pH ${ph}`; }
    // organic soil / peat deeper than N in (Forested Rich, Open Rich and Acid Peatlands)
    else if (/^(peat|organic soil)/.test(t) && (m = t.match(/>\s*(\d+)\s*in/))) {
      const n = +m[1];
      if (!isNaN(org)) { v = org >= n ? 'y' : org < n * 0.6 ? 'n' : null; w = `organic ${org} in`; }
      else if (mineral || muck) { v = 'n'; w = `texture ${tex}`; }
    }
    // muck or shallow peat over mineral soil (Wet Forest)
    else if (/over mineral soil|over rocky drift|mineral soil may be exposed/.test(t) && /muck|peat/.test(t)) {
      if (!isNaN(org)) { v = org <= 16 ? 'y' : (/deeper|60in/.test(t) ? null : org > 30 ? 'n' : null); w = `organic ${org} in`; }
      else if (muck) { v = 'y'; w = 'texture Muck'; }
    }
    // mineral or muck soil (Wet Meadow/Carr, Marsh) ; mineral soil, not muck (Wetland Prairie)
    else if (/^mineral soil, not muck/.test(t)) { if (mineral) { v = 'y'; w = `texture ${tex}`; } else if (muck || peat) { v = 'n'; w = `texture ${tex}`; } }
    else if (/^mineral or muck soil/.test(t)) { if (mineral || muck) { v = 'y'; w = `texture ${tex}`; } }
    // texture classes (upland systems)
    else if (ti >= 0 && /sandy loam or coarser|loamy or coarser|sandy loam or finer|loamy or finer|loamy to clayey/.test(t)) {
      if (/sandy loam or coarser/.test(t)) v = ti <= 2 ? 'y' : 'n';
      else if (/loamy or coarser/.test(t)) v = ti <= 5 ? 'y' : 'n';
      else v = ti >= 2 ? 'y' : 'n';
      w = `texture ${tex}`;
    }
    // substrate lists ("Mud, sand, gravel, cobbles, or boulders", "Bedrock.", "...loamy sands, or sand")
    if (v === null && tex && !/peat|muck/.test(t)) {
      const found = SUB_TOKENS.filter(([, re]) => re.test(t)).map(([k]) => k);
      if (found.length >= 2 || /^(bedrock|horizontal or sloping bedrock|vertical or nearly vertical bedrock)/.test(t)) {
        const mine = TEX_TOKENS[tex] || [];
        if (mine.length) { v = mine.some(k => found.includes(k)) ? 'y' : 'n'; w = `texture ${tex}`; }
      }
    }
    // drainage class statements
    if (v === null && di >= 0 && kind === 'soil' && /drained/.test(t)) {
      const set = drainSet(t);
      if (set && set.size) { const d = Math.min(...[...set].map(x => Math.abs(x - di))); v = d === 0 ? 'y' : d >= 2 ? 'n' : null; w = `${L.drainage} drained`; }
    }
    // standing water (Marsh)
    if (v === null && !isNaN(water) && /submerged under water|ponding surface water present throughout/.test(t)) { if (water >= 6) { v = 'y'; w = `water ${water} in`; } }
    if (v) { out[id] = v; why[id] = w; }
  }
  return { ticks: out, why };
}

// ---------- DNR couplets that are decided by structure or substrate, not by species scores ----------
// Each rule reads the couplet's own wording and answers it only when the entries are clear; otherwise the user chooses.
const genusCover = (plot, genera, layers = null) => Math.min(100, (plot.species || []).filter(s => s.n && genera.includes(s.n.split(' ')[0]) && (!layers || layers.includes(s.layer))).reduce((a, s) => a + MID[+s.cover || 1], 0));
export const shrubCover = plot => +plot.layerCover?.H ? MID[+plot.layerCover.H] : Math.min(100, (plot.species || []).filter(s => s.layer === 'H').reduce((a, s) => a + MID[+s.cover || 1], 0));
const BULRUSH = ['Schoenoplectus', 'Scirpus', 'Bolboschoenus', 'Eleocharis'];
const SUBSTRATE = { Sand: 'coarse', 'Loamy sand': 'coarse', 'Sandy loam': 'coarse', Loam: null, 'Silt loam': 'fine', 'Clay loam': 'fine', Clay: 'fine', Muck: 'fine', Peat: null, 'Bedrock / rock': 'rock' };
export function autoLead(plot, pair) {
  if (pair.length < 2) return null;
  const T = pair.map(L => (L.text || '').toLowerCase()), pick = (i, why) => ({ id: pair[i].id, why });
  // prairie vs savanna: trees >6 ft cover <10% vs >10%
  const iRare = T.findIndex(t => /trees? >\s*6\s*ft/.test(t) && /rare or absent/.test(t)), iTree = T.findIndex((t, i) => i !== iRare && /trees? >\s*6\s*ft/.test(t) && /present/.test(t));
  if (iRare >= 0 && iTree >= 0) { const tc = treeCover(plot), why = `tree cover (canopy + subcanopy) entered for the plot is about ${Math.round(tc)}%; the rule is about the stand, so check for scattered trees around the plot`;
    return tc <= STRUCT_W.low ? pick(iRare, why) : tc >= STRUCT_W.high ? pick(iTree, why) : null; }
  // marsh: cattails dominant vs bulrushes or spikerushes dominant
  const iCat = T.findIndex(t => /dominated by cattails/.test(t)), iBul = T.findIndex(t => /dominated by bulrushes or spikerushes/.test(t));
  if (iCat >= 0 && iBul >= 0) { const c = genusCover(plot, ['Typha']), b = genusCover(plot, BULRUSH), why = `cattail cover about ${Math.round(c)}%, bulrush/spikerush cover about ${Math.round(b)}%`;
    return c >= 10 && c >= 1.5 * b ? pick(iCat, why) : b >= 10 && b >= 1.5 * c ? pick(iBul, why) : null; }
  // rock outcrop: shrub and tree cover sparse vs shrub-dominated
  const iSparse = T.findIndex(t => /shrub and tree cover sparse or absent/.test(t)), iShrub = T.findIndex(t => /shrub-dominated/.test(t));
  if (iSparse >= 0 && iShrub >= 0) { const s = shrubCover(plot) + treeCover(plot), why = `shrub + tree cover about ${Math.round(s)}%`;
    return s <= 10 ? pick(iSparse, why) : s >= 25 ? pick(iShrub, why) : null; }
  // lakeshore / river shore substrate: sand-gravel-cobble vs silt-clay vs bedrock-boulders
  const kind = SUBSTRATE[plot.land?.texture || ''];
  if (kind && T.some(t => /substrate/.test(t))) {
    const i = T.findIndex(t => kind === 'coarse' ? /sand|gravel|cobble/.test(t) && !/silt or clay/.test(t) : kind === 'fine' ? /silt or clay/.test(t) : /bedrock|boulders/.test(t));
    if (i >= 0) return pick(i, `substrate entered as ${plot.land.texture}`);
  }
  return null;
}
// ranking counterparts of the marsh and rock-outcrop couplets (prairie/savanna is in structureAdjust)
export function structureAdjust2(codes, plot, W = STRUCT_W) {
  const out = {}, c = genusCover(plot, ['Typha']), b = genusCover(plot, BULRUSH), s = shrubCover(plot) + treeCover(plot);
  for (const code of codes) {
    if (code === 'MRn93' && c >= 10 && c >= 1.5 * b) out[code] = W.penalty;
    if (code === 'MRn83' && b >= 10 && b >= 1.5 * c) out[code] = W.penalty;
    if (code === 'ROn23' && (plot.species || []).length && s <= 10) out[code] = W.penalty;
    if (code === 'ROn12' && s >= 25) out[code] = W.penalty;
  }
  // alder swamps (FPn73, WFn74) are shrub wetlands dominated by speckled alder (DNR class descriptions); the other
  // forested wetland classes have a tree canopy. Checked on DNR relevés: alder >=25% cover in about 9 of 10 alder swamps and
  // tree canopy <25% in about 3 of 4, against canopy <25% in fewer than 1 in 5 of the forest classes.
  const alder = genusCover(plot, ['Alnus']), canopy = +plot.layerCover?.C ? MID[+plot.layerCover.C] : Math.min(100, (plot.species || []).filter(x => x.layer === 'C').reduce((a, x) => a + MID[+x.cover || 1], 0));
  if ((plot.species || []).length) for (const code of codes) {
    if (ALDER_SWAMP.includes(code)) { if (alder < 25) out[code] = (out[code] || 0) + W.penalty; else if (canopy >= 50) out[code] = (out[code] || 0) + W.penalty / 2; }
    else if (['WF', 'FP', 'FF'].includes(code.slice(0, 2)) && alder >= 25 && canopy < 25) out[code] = (out[code] || 0) + W.penalty / 2;
  }
  return out;
}
export const ALDER_SWAMP = ['FPn73', 'WFn74'];


// ---------- type descriptions' landscape and soil statements vs the plot's entries ----------
// Each concept (substrate, landform, slope, aspect) counts once per type: +1 when a statement fits, -1 when it contradicts.
const CUE = {
  sand: /\bsands?\b|sandy|aeolian|dunes?\b|wind-reworked|blowouts?/, gravel: /gravel/, outwash: /outwash/,
  rock: /bedrock|outcrops?\b|thin soils|rock fragments|dolomite|sandstone|limestone|cliffs?\b|talus|ledges?/,
  fine: /fine-textured|medium- to fine|loess|\btill\b|clay|silt/, organic: /\bpeat|\bmuck|organic soil/,
  steep: /\bsteep|bluffs?\b/, level: /\blevel\b|nearly level|flat\b|gentle/, south: /south|west-facing|southwest/, north: /north-facing|northeast|north slopes/,
  lake: /lake plain|lacustrine/, flood: /floodplain|alluvium|alluvial/,
};
export const SITE_W = { fit: 1.0, not: -1.0 };
export function siteFit(plot, cues, W = SITE_W) {
  const L = plot.land || {}, tex = L.texture || '', lf = L.landform || '', slope = parseFloat(L.slope), asp = L.aspect || '';
  const txt = cues.join(' ').toLowerCase(), has = k => CUE[k].test(txt), out = [];
  const add = (ok, what) => { if (ok === null) return; out.push({ v: ok ? W.fit : W.not, t: `${what} ${ok ? 'fits' : 'does not fit'} the description` }); };
  // substrate (texture)
  const sub = /^(Sand|Loamy sand)$/.test(tex) ? 'sand' : tex === 'Sandy loam' ? 'coarse' : /^(Loam|Silt loam|Clay loam|Clay)$/.test(tex) ? 'fine' : tex === 'Bedrock / rock' ? 'rock' : /^(Muck|Peat)$/.test(tex) ? 'organic' : '';
  if (sub) {
    let ok = null;
    if (sub === 'sand') ok = has('sand') ? true : has('rock') || has('fine') || has('organic') ? false : null;   // gravelly outwash alone stays neutral
    if (sub === 'coarse') ok = has('sand') || has('gravel') || has('outwash') ? true : has('fine') && !has('sand') ? false : null;
    if (sub === 'fine') ok = has('fine') ? true : (has('sand') || has('gravel')) && !has('fine') ? false : null;
    if (sub === 'rock') ok = has('rock') ? true : has('sand') || has('fine') ? false : null;
    if (sub === 'organic') ok = has('organic') ? true : has('sand') || has('rock') ? false : null;
    add(ok, `soil ${tex.toLowerCase()}`);
  }
  // landform
  const lfk = /Outwash|sand plain/.test(lf) ? 'outwash' : /Dune/.test(lf) ? 'dune' : /Bluff|steep/.test(lf) ? 'bluff' : /Bedrock|Talus/.test(lf) ? 'rock' : /Moraine|till/.test(lf) ? 'till' : /Lake plain/.test(lf) ? 'lake' : /Floodplain/.test(lf) ? 'flood' : '';
  if (lfk) {
    let ok = null;
    if (lfk === 'outwash') ok = has('outwash') || has('sand') ? true : has('rock') ? false : null;
    if (lfk === 'dune') ok = has('sand') ? true : has('rock') || has('fine') || has('gravel') ? false : null;
    if (lfk === 'bluff') ok = has('steep') || has('rock') ? true : has('level') && !has('steep') ? false : null;
    if (lfk === 'rock') ok = has('rock') ? true : has('sand') && !has('rock') ? false : null;
    if (lfk === 'till') ok = /till|moraine/.test(txt) ? true : null;
    if (lfk === 'lake') ok = has('lake') ? true : null;
    if (lfk === 'flood') ok = has('flood') ? true : null;
    add(ok, `landform ${lf.toLowerCase()}`);
  }
  // slope
  if (!isNaN(slope)) add(slope >= 20 ? (has('steep') ? true : has('level') ? false : null) : slope <= 3 ? (has('steep') && !has('level') ? false : has('level') ? true : null) : null, `${slope}% slope`);
  // aspect
  if (/^(S|SW|W)$/.test(asp)) add(has('south') ? true : has('north') ? false : null, `${asp} aspect`);
  else if (/^(N|NE|NW)$/.test(asp)) add(has('north') ? true : has('south') ? false : null, `${asp} aspect`);
  return out;
}
