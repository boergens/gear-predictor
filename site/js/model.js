// The recommendation model. Pure functions, no DOM, no network.
//
// Idea in one paragraph: every gear item has a warmth number, so an outfit has
// a warmth total per body zone. A logged outing says "at these conditions I
// wore this much on my hands and they felt a bit cold", which gives an estimate
// of the warmth that zone really needed. For each activity and zone we fit
//
//   needed warmth = a + b·coldness + c·wind + d·sun + e·rain + f·acclimation + g·effort
//
// by Bayesian linear regression. The prior is a generic guideline (defaults.js),
// so with no history the app still answers, and each entry pulls the line
// towards what this person actually needs. On top of the line, outings in
// conditions close to today's correct the answer locally (a kernel-weighted
// average of their leftover errors), so the closest matches count most. The
// recommended outfit is then the combination of owned gear whose warmth is
// nearest to the predicted need in each zone.

import { ZONES, SLOTS, SLOT_BY_ID, PROFILES, RUNS_BIAS } from './defaults.js';

export const FEATURE_NAMES = ['base', 'cold', 'wind', 'sun', 'wet', 'acclim', 'effort'];

const NOISE_SD = 0.7; // how far one logged outing can be off, in warmth points
const KERNEL_F = 5; // "similar conditions" = within about this many °F-equivalents
const SHRINK = 1; // local correction counts fully only with several similar outings
const TYPICAL_WIND = 6;

// A general "I was a bit cold" is mostly fixed on the core, so when a zone has
// no rating of its own it takes only part of the overall rating.
const INHERIT_GAIN = { upper: 0.8, legs: 0.35, hands: 0.25, head: 0.2, feet: 0.1 };
const EXPLICIT_GAIN = 1;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const sq = (v) => v * v;
const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);

// ---------- conditions ----------

export function sunOf(weather) {
  if (!weather) return 0.5;
  if (weather.isDay === 0) return 0;
  if (weather.cloud == null) return 0.5;
  return clamp(1 - weather.cloud / 100, 0, 1);
}

// The conditions of a logged entry, in the form the model uses.
export function condOf(entry) {
  const w = entry.weather || {};
  return {
    tempF: w.tempF,
    windMph: w.windMph ?? null,
    sun: sunOf(w),
    wet: w.wet ?? 0,
    acclimF: entry.acclimF ?? null,
    effort: entry.effort ?? 0,
  };
}

export function features(cond) {
  const acc = cond.acclimF == null ? 0 : clamp(cond.acclimF - cond.tempF, -30, 30) / 10;
  return [
    1,
    (65 - cond.tempF) / 10,
    (cond.windMph ?? TYPICAL_WIND) / 10,
    cond.sun ?? 0.5,
    cond.wet ?? 0,
    acc,
    cond.effort ?? 0,
  ];
}

export function priorFor(profile, zoneId, biasF = 0) {
  const [bare, s] = profile.zones[zoneId];
  return {
    mean: [(s * (bare + biasF - 65)) / 10, s, s * profile.wind, -0.5 * s, 0.6 * s, 0.15 * s, -0.4 * s],
    sd: [0.8, 0.35 * s, 0.6 * s * profile.wind + 0.05, 0.3 * s, 0.3 * s, 0.1 * s, 0.25 * s],
  };
}

// ---------- linear algebra (7×7, so nothing clever) ----------

function invert(M) {
  const n = M.length;
  const A = M.map((row, i) => [...row, ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]];
    const d = A[c][c];
    for (let j = 0; j < 2 * n; j++) A[c][j] /= d;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = A[r][c];
      if (f === 0) continue;
      for (let j = 0; j < 2 * n; j++) A[r][j] -= f * A[c][j];
    }
  }
  return A.map((row) => row.slice(n));
}

// ---------- observations ----------

export function zoneWarmth(gearIds, gearById, zoneId) {
  let sum = 0;
  for (const id of gearIds || []) {
    const g = gearById.get(id);
    if (g && SLOT_BY_ID[g.slot]?.zone === zoneId) sum += g.warmth || 0;
  }
  return sum;
}

// How one zone felt in one entry: its own rating if given, else the overall one.
export function zoneComfort(entry, zoneId) {
  const own = entry.comfort?.zones?.[zoneId];
  if (own != null) return { c: own, explicit: true, rated: true };
  const overall = entry.comfort?.overall;
  if (overall != null) return { c: overall, explicit: false, rated: true };
  return { c: 0, explicit: false, rated: false };
}

function observation(entry, zoneId, gearById) {
  const worn = zoneWarmth(entry.gear, gearById, zoneId);
  const { c, explicit, rated } = zoneComfort(entry, zoneId);
  const gain = explicit ? EXPLICIT_GAIN : INHERIT_GAIN[zoneId];
  return {
    id: entry.id,
    x: features(condOf(entry)),
    y: worn - gain * c,
    // Nothing worn and not cold: all we know is that the need was at most this.
    bound: worn === 0 && c >= 0,
    // An unrated entry still says "this is what I chose", but weakly.
    weight: rated ? 1 : 0.3,
  };
}

export function fitZone(obs, prior) {
  const n = prior.mean.length;
  const run = (active) => {
    const A = Array.from({ length: n }, () => new Array(n).fill(0));
    const b = new Array(n).fill(0);
    for (let i = 0; i < n; i++) {
      A[i][i] = 1 / sq(prior.sd[i]);
      b[i] = prior.mean[i] / sq(prior.sd[i]);
    }
    for (const o of active) {
      const w = o.weight / sq(NOISE_SD);
      for (let i = 0; i < n; i++) {
        b[i] += w * o.x[i] * o.y;
        for (let j = 0; j < n; j++) A[i][j] += w * o.x[i] * o.x[j];
      }
    }
    const cov = invert(A);
    return { theta: cov.map((row) => dot(row, b)), cov };
  };
  // "At most" observations only count when the fit would otherwise recommend
  // more than they allow; once one counts it stays in, so this always settles.
  const used = obs.filter((o) => !o.bound);
  const waiting = obs.filter((o) => o.bound);
  let fit = run(used);
  for (let round = 0; round < 6 && waiting.length; round++) {
    const violated = waiting.filter((o) => dot(fit.theta, o.x) > o.y + 1e-9);
    if (!violated.length) break;
    for (const o of violated) {
      used.push(o);
      waiting.splice(waiting.indexOf(o), 1);
    }
    fit = run(used);
  }
  return { ...fit, used };
}

export function predictZone(fit, xq, slope) {
  const lin = dot(fit.theta, xq);
  const h = (KERNEL_F / 10) * slope;
  let num = 0;
  let den = 0;
  for (const o of fit.used) {
    const p = dot(fit.theta, o.x);
    const k = o.weight * Math.exp(-sq((p - lin) / h) / 2);
    num += k * (o.y - p);
    den += k;
  }
  const delta = num / (den + SHRINK);
  let variance = 0;
  for (let i = 0; i < xq.length; i++) for (let j = 0; j < xq.length; j++) variance += xq[i] * fit.cov[i][j] * xq[j];
  return { need: lin + delta, lin, delta, neff: den, sd: Math.sqrt(Math.max(0, variance)) };
}

// ---------- picking gear ----------

const comboKey = (items) => items.map((g) => g.id).sort().join('+');

// Best combination of gear for one zone: at most one item per slot, with a
// total warmth as close to `need` as possible. Smaller terms settle the close
// calls the way a person would: several light layers rather than one heavy
// one, sleeves before a jacket, combinations you have actually worn, and a
// rain jacket only when it rains.
export function chooseZone(zoneId, need, ctx) {
  const target = Math.max(0, need);
  const slots = SLOTS.filter((s) => s.zone === zoneId);
  const rank = Object.fromEntries(slots.map((s, i) => [s.id, i]));
  const options = slots.map((slot) => {
    const items = ctx.gear.filter((g) => g.slot === slot.id);
    return slot.always && items.length ? items : [null, ...items];
  });
  const scored = [];
  const walk = (i, picked) => {
    if (i < options.length) {
      for (const item of options[i]) walk(i + 1, item ? [...picked, item] : picked);
      return;
    }
    const blocked = new Set(picked.flatMap((g) => g.excludes || []));
    if (picked.some((g) => blocked.has(g.slot))) return;
    const covered = new Set([...picked.map((g) => g.slot), ...blocked]);
    const main = picked.find((g) => SLOT_BY_ID[g.slot].always);
    let sum = 0;
    let sumSq = 0;
    let score = 0;
    for (const g of picked) {
      const w = g.warmth || 0;
      const slot = SLOT_BY_ID[g.slot];
      sum += w;
      sumSq += w * w;
      if (w > 0) score += 0.03;
      score += 0.002 * rank[g.slot];
      if (slot.over && !g.standalone) {
        if (!covered.has(slot.over)) score += slot.overCost;
        // a heavy jacket belongs over a real layer, not over a summer top
        if (main) score += 0.4 * Math.max(0, w - (main.warmth || 0) - 1.5);
      }
      // the top (or bottoms) should carry about a third of the zone's warmth
      if (slot.always) score += 0.08 * Math.abs(w - target / 3);
      if (g.rain) score += ctx.wet >= 0.5 ? -0.3 : 0.4;
    }
    score += Math.abs(sum - target);
    if (sum > 0) score += (0.06 * sumSq) / sum;
    score -= Math.min(0.24, 0.08 * (ctx.combos?.get(comboKey(picked)) || 0));
    scored.push({ items: picked, sum, score });
  };
  walk(0, []);
  if (!scored.length) return { items: [], sum: 0, alt: null };
  scored.sort((a, b) => a.score - b.score);
  const best = scored[0];
  // A near-tie with a different warmth is worth showing as "or …".
  const other = scored.find((s) => s.sum !== best.sum && s.score - best.score < 0.15);
  return { items: best.items, sum: best.sum, alt: other ? { items: other.items, sum: other.sum } : null };
}

// ---------- matches ----------

export function similarity(a, b) {
  let d2 = sq((a.tempF - b.tempF) / 6);
  d2 += sq(((a.windMph ?? TYPICAL_WIND) - (b.windMph ?? TYPICAL_WIND)) / 9);
  d2 += sq(((a.sun ?? 0.5) - (b.sun ?? 0.5)) / 0.8);
  d2 += sq(((a.wet ?? 0) - (b.wet ?? 0)) / 0.6);
  d2 += sq(((a.effort ?? 0) - (b.effort ?? 0)) / 2);
  if (a.acclimF != null && b.acclimF != null) d2 += sq((a.acclimF - b.acclimF) / 15);
  return Math.exp(-d2 / 2);
}

const usableEntry = (e) => Number.isFinite(e?.weather?.tempF);

export function similarEntries(entries, activityId, cond, limit = 4) {
  return entries
    .filter((e) => e.activity === activityId && usableEntry(e))
    .map((entry) => ({ entry, sim: similarity(cond, condOf(entry)) }))
    .filter((m) => m.sim >= 0.02)
    .sort((a, b) => b.sim - a.sim)
    .slice(0, limit);
}

// ---------- the whole thing ----------

// Fit once per activity, then ask for as many conditions as you like.
export function buildModel(state, activityId) {
  const activity = state.activities.find((a) => a.id === activityId);
  const profile = PROFILES[activity?.profile] || PROFILES.mtb;
  const bias = RUNS_BIAS[state.settings?.runs] ?? 0;
  const gearById = new Map(state.gear.map((g) => [g.id, g]));
  const entries = state.entries.filter((e) => e.activity === activityId && usableEntry(e));
  // hidden gear, and imported gear nobody has checked yet, is never recommended
  const gear = state.gear.filter((g) => !g.hidden && !g.review && (g.acts == null || g.acts.includes(activityId)));
  const zones = {};
  for (const z of ZONES) {
    const prior = priorFor(profile, z.id, bias);
    const fit = fitZone(entries.map((e) => observation(e, z.id, gearById)), prior);
    const combos = new Map();
    for (const e of entries) {
      const items = (e.gear || []).map((id) => gearById.get(id)).filter((g) => g && SLOT_BY_ID[g.slot]?.zone === z.id);
      const key = comboKey(items);
      combos.set(key, (combos.get(key) || 0) + 1);
    }
    zones[z.id] = { prior, fit, combos };
  }
  return { activityId, profile, entries, gear, zones };
}

export function recommendWith(model, cond) {
  const xq = features(cond);
  const zones = {};
  const outfit = [];
  for (const z of ZONES) {
    const { prior, fit, combos } = model.zones[z.id];
    const pred = predictZone(fit, xq, prior.mean[1]);
    const pick = chooseZone(z.id, pred.need, { gear: model.gear, wet: cond.wet ?? 0, combos });
    zones[z.id] = { ...pred, ...pick };
    outfit.push(...pick.items.map((g) => g.id));
  }

  // "Dress as if it were X°": the upper-body line, turned back into degrees.
  const th = model.zones.upper.fit.theta;
  const perPoint = 10 / Math.max(th[1], 0.3);
  const parts = ['wind', 'sun', 'wet', 'acclim', 'effort'].map((key) => {
    const i = FEATURE_NAMES.indexOf(key);
    return { key, deltaF: -th[i] * xq[i] * perPoint };
  });
  const feelsF = cond.tempF + parts.reduce((s, p) => s + p.deltaF, 0);

  const matches = similarEntries(model.entries, model.activityId, cond, 4);
  const similarCount = model.entries.filter((e) => similarity(cond, condOf(e)) >= 0.35).length;
  let confidence = 'none';
  if (model.entries.length) confidence = similarCount >= 3 ? 'high' : similarCount >= 1 ? 'medium' : 'low';

  const minimal = ZONES.every((z) => zones[z.id].sum < 0.5);
  return { zones, outfit, feels: { tempF: feelsF, parts }, matches, similarCount, historyCount: model.entries.length, confidence, minimal };
}

export function recommend(state, activityId, cond) {
  return recommendWith(buildModel(state, activityId), cond);
}

// What the model would pick across a range of temperatures, other things typical.
export function cheatSheet(state, activityId, base = {}, temps = [70, 65, 60, 55, 50, 45, 40, 35, 30]) {
  const model = buildModel(state, activityId);
  return temps.map((tempF) => {
    const cond = { windMph: TYPICAL_WIND, sun: 0.5, wet: 0, effort: 0, acclimF: null, ...base, tempF };
    return { tempF, rec: recommendWith(model, cond) };
  });
}
