/* The macro checklist's arithmetic. Pure functions over the series in data.json's `macro` block and the owner's
   private entries; every reading takes a date, so the history lever sees only what was public by then. */
"use strict";

const MC = (() => {
  const num = (v) => typeof v === "number" && isFinite(v);
  const DAY = 86400000;
  const isIso = (d) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d));
  const addDays = (iso, n) => new Date(Date.parse(iso) + n * DAY).toISOString().slice(0, 10);
  const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);
  const mKey = (m) => +m.slice(0, 4) * 12 + +m.slice(5, 7) - 1;
  const mIso = (k) => `${String(Math.floor(k / 12)).padStart(4, "0")}-${String((k % 12) + 1).padStart(2, "0")}`;

  // Days from the first day of the period until the figure is normally public, set to the latest usual day so that
  // replay never sees a figure early (checked against ALFRED's release dates, 2002 to 2026). LATE holds the
  // exceptions, mostly government shutdowns. Survey lags: first business day, third business day, end of month.
  const LAG = { gs10: 34, cpi: 53, pce: 67, m2: 58, umcsent: 32, gdp: 123, tdsp: 260, mortgages: 165, hhdebt: 260, standin: 33, spx: 31, ismM: 36, ismS: 39, umich: 32 };
  const LATE = { cpi: { "2013-09": 59 }, gdp: { "2013-07": 129, "2018-10": 150, "2025-07": 175, "2025-10": 142 }, umcsent: { "2005-01": 34, "2006-01": 33 },
    pce: { "2013-09": 68, "2018-12": 90, "2019-01": 87, "2025-09": 95, "2025-10": 113, "2025-11": 82, "2025-12": 81, "2026-01": 71 } };
  /** The day a month's figure became public. */
  const publicOn = (key, m) => addDays(m + "-01", (LATE[key] && LATE[key][m]) || LAG[key] || 0);

  /* ------------------------------ reading the shipped series ------------------------------ */

  const okMonths = (s) => !!s && typeof s.m0 === "string" && /^\d{4}-\d{2}$/.test(s.m0) && Array.isArray(s.v) && s.v.length > 0 && s.v.length < 5000;
  const okWeeks = (s) => !!s && isIso(s.w0) && Array.isArray(s.v) && s.v.length > 0 && s.v.length < 10000;

  /** A monthly or quarterly series as [[month, value]], gaps left out, cut to what was public on `asOf`. */
  function months(s, asOf, key) {
    if (!okMonths(s)) return [];
    const k0 = mKey(s.m0), step = s.step === 3 ? 3 : 1, out = [];
    s.v.forEach((v, i) => {
      const m = mIso(k0 + i * step);
      if (num(v) && (!asOf || publicOn(key, m) <= asOf)) out.push([m, v]);
    });
    return out;
  }
  /** A weekly series as [[date, value]] up to `asOf`; the newest daily observation is added at the end when it is later. */
  function weeks(s, asOf) {
    if (!okWeeks(s)) return [];
    const out = [];
    // a Friday without trading carries the day its value is really from
    const late = s.late && typeof s.late === "object" ? s.late : {};
    for (let i = 0; i < s.v.length; i++) { const d = addDays(s.w0, i * 7); if (asOf && d > asOf) break; if (num(s.v[i])) out.push([isIso(late[i]) ? late[i] : d, s.v[i]]); }
    const l = s.last;
    if (Array.isArray(l) && isIso(l[0]) && num(l[1]) && (!asOf || l[0] <= asOf) && (!out.length || l[0] > out[out.length - 1][0])) out.push([l[0], l[1]]);
    return out;
  }
  /** The last point on or before a date. */
  function at(pts, d) {
    let lo = 0, hi = pts.length - 1, k = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (pts[m][0] <= d) { k = m; lo = m + 1; } else hi = m - 1; }
    return k < 0 ? null : pts[k];
  }
  const last = (pts) => (pts.length ? pts[pts.length - 1] : null);
  /** The series with one later point added at its end. */
  const withLast = (pts, p) => (p && (!pts.length || p[0] > pts[pts.length - 1][0]) ? [...pts, p] : pts);
  /** The same calendar day some years earlier; 29 February becomes the 28th. */
  const yearsBack = (iso, n) => { const y = String(+iso.slice(0, 4) - n).padStart(4, "0"), r = iso.slice(4); return y + (r === "-02-29" ? "-02-28" : r); };

  /* ------------------------------ simple statistics ------------------------------ */

  /** Share of the other values that are below x: the usual spreadsheet convention, 0 to 100. */
  function pctRank(values, x) {
    const v = values.filter(num);
    if (v.length < 2 || !num(x)) return null;
    return v.filter((q) => q < x).length / (v.length - 1) * 100;
  }
  /** Interpolated percentile, ends included. */
  function percentile(values, p) {
    const v = values.filter(num).sort((a, b) => a - b);
    if (!v.length) return null;
    const i = (v.length - 1) * p / 100, f = Math.floor(i);
    return f + 1 < v.length ? v[f] + (v[f + 1] - v[f]) * (i - f) : v[f];
  }
  /** Percentage change on the month `back` months earlier, matched by calendar month; a missing partner gives no value. */
  function change(pts, back) {
    const by = new Map(pts);
    return pts.map(([m, v]) => { const p = by.get(mIso(mKey(m) - back)); return num(p) && p !== 0 ? [m, (v / p - 1) * 100] : null; }).filter(Boolean);
  }
  /** Change in points on the month before, matched by calendar month. */
  function step(pts) {
    const by = new Map(pts);
    return pts.map(([m, v]) => { const p = by.get(mIso(mKey(m) - 1)); return num(p) ? [m, v - p] : null; }).filter(Boolean);
  }

  /* ------------------------------ the price of money ------------------------------ */

  /** The curve on the last Friday on or before `asOf` (or today's own column when it is later). */
  function curveAt(c, asOf) {
    if (!c || !isIso(c.w0) || !Array.isArray(c.mats) || !Array.isArray(c.y)) return null;
    const n = c.mats.length, good = (y) => Array.isArray(y) && y.length === n && y.filter(num).length >= 6;
    if (Array.isArray(c.now) && isIso(c.now[0]) && good(c.now[1]) && (!asOf || c.now[0] <= asOf)) return { d: c.now[0], f: c.now[0], y: c.now[1] };
    let i = asOf ? Math.floor(daysBetween(c.w0, asOf) / 7) : c.y.length - 1;
    for (i = Math.min(i, c.y.length - 1); i >= 0; i--) if (good(c.y[i])) { const f = addDays(c.w0, i * 7); return { d: c.late && isIso(c.late[i]) ? c.late[i] : f, f, y: c.y[i] }; }
    return null;
  }
  const yieldAt = (c, p, m) => { const i = c.mats.indexOf(m); return p && i >= 0 && num(p.y[i]) ? p.y[i] : null; };
  /** Change per maturity between two dates, in basis points. */
  const moves = (a, b) => (a && b ? a.y.map((v, i) => (num(v) && num(b.y[i]) ? Math.round((v - b.y[i]) * 100) : null)) : []);
  /** Maturities from Fed funds to 7 years that yield more than the 10-year. */
  function aboveTen(c, p) {
    const ten = yieldAt(c, p, "10Y");
    return num(ten) ? c.mats.filter((m, i) => !["10Y", "20Y"].includes(m) && num(p.y[i]) && p.y[i] > ten) : [];
  }
  /** 10-year minus 2-year and its sign. The shape itself is the owner's to judge. */
  function shape(c, p) {
    const ten = yieldAt(c, p, "10Y"), two = yieldAt(c, p, "2Y");
    if (!num(ten) || !num(two)) return null;
    const s = Math.round((ten - two) * 100) / 100;
    return { spread: s, sign: s > 0 ? "positive" : s < 0 ? "negative" : "at zero" };
  }
  /** 10-year yield minus the past year's CPI, by month. A month whose year-ago CPI was never published has no value. */
  function realYield(gs10, cpi) {
    const inf = new Map(change(cpi, 12));
    return gs10.map(([m, v]) => (num(inf.get(m)) ? [m, v - inf.get(m)] : null)).filter(Boolean);
  }
  /** The plain price of all listed earnings: total market value over total expected earnings, dollar reporters only. */
  function marketPE(rows) {
    let cap = 0, earn = 0, n = 0;
    for (const r of rows || []) {
      if (!r || !num(r.cap) || !num(r.price) || !num(r.e1) || r.price <= 0 || r.cap <= 0 || (r.cur && r.cur !== "USD")) continue;
      const pe = r.price / r.e1;
      if (r.e1 > 0 && pe < 2) continue;            // a figure in another unit, not a bargain
      cap += r.cap; earn += r.cap / r.price * r.e1; n++;
    }
    return n >= 300 && earn > 0 ? { pe: cap / earn, n } : null;
  }

  /* ------------------------------ money supply ------------------------------ */

  const MODERN = "1970-02";
  /** Month-on-month and year-on-year growth with where the latest print sits in its own history. */
  function money(pts) {
    const mom = change(pts, 1), yoy = change(pts, 12);
    if (mom.length < 60) return null;
    const read = (s) => {
      const l = last(s);
      if (!l) return null;
      const all = s.map((p) => p[1]), modern = s.filter((p) => p[0] >= MODERN).map((p) => p[1]);
      return { m: l[0], v: l[1], rank: pctRank(all, l[1]), p95: percentile(modern, 95), p98: percentile(modern, 98), p99: percentile(modern, 99) };
    };
    const a = read(mom), b = read(yoy);
    return { mom, yoy, m: a, y: b, high: !!(a && num(a.p95) && a.v >= a.p95) || !!(b && num(b.p95) && b.v >= b.p95),
      abnormal: mom.filter((p) => p[0] >= MODERN && num(a.p98) && p[1] >= a.p98) };
  }

  /* ------------------------------ surveys ------------------------------ */

  const PARTS_M = [["no", "New orders"], ["inv", "Inventories"], ["prod", "Production"], ["emp", "Employment"], ["sd", "Supplier deliveries"]];
  const EXTRA_M = [["ci", "Customer inventories"], ["prices", "Prices"], ["backlog", "Backlog"], ["exp", "New export orders"], ["imp", "Imports"]];
  const PARTS_S = [["ba", "Business activity"], ["no", "New orders"], ["emp", "Employment"], ["sd", "Supplier deliveries"], ["backlog", "Backlog of orders"]];
  const isMonth = (m) => typeof m === "string" && /^(19|20)\d\d-(0[1-9]|1[0-2])$/.test(m);

  /** One field of a private survey store as [[month, value]], cut to what had been released by a date. */
  function survey(store, field, asOf, kind = "ismS") {
    return Object.keys(store || {}).filter((m) => isMonth(m) && num(store[m][field]) && (!asOf || publicOn(kind, m) <= asOf)).sort().map((m) => [m, store[m][field]]);
  }
  /** Highest and lowest reading of the past `n` months with how long ago each was. This dashboard's own aid. */
  function extremes(pts, n = 24) {
    const l = last(pts);
    if (!l) return null;
    const k = mKey(l[0]), w = pts.filter((p) => k - mKey(p[0]) < n);
    if (w.length < Math.min(12, n)) return null;
    const pick = (f) => w.reduce((a, p) => (f(p[1], a[1]) ? p : a));
    const hi = pick((a, b) => a >= b), lo = pick((a, b) => a <= b), ago = (p) => k - mKey(p[0]);
    return { hi: { m: hi[0], v: hi[1], ago: ago(hi) }, lo: { m: lo[0], v: lo[1], ago: ago(lo) } };
  }
  /** The plain facts about a survey's latest print: which side of 50, and which way it moved. */
  function headline(pts) {
    const l = last(pts), p = pts.length > 1 ? pts[pts.length - 2] : null;
    if (!l) return null;
    const ch = p && mKey(l[0]) - mKey(p[0]) === 1 ? l[1] - p[1] : null;
    return { m: l[0], v: l[1], above: l[1] > 50, ch, dir: ch === null ? null : ch > 0 ? "up" : ch < 0 ? "down" : "flat" };
  }
  const NEAR_60 = 58;          // this dashboard's own line for a reading "near 60"
  /** Two releases in a row. One low or high print is never a turn: a low becomes a potential trough only when the next
   *  month is higher on the headline and on the leading components; a high becomes a potential peak only when the fall
   *  continues. turn says whether that has happened; parts whether the components agree (null: not entered). */
  function twoRelease(pts, ...parts) {
    if (pts.length < 3) return null;
    const [a, b, c] = pts.slice(-3);
    if (mKey(b[0]) - mKey(a[0]) !== 1 || mKey(c[0]) - mKey(b[0]) !== 1) return null;
    const moved = (s, m) => { const v = new Map(step(s)).get(m); return num(v) && v !== 0 ? v > 0 : null; };
    const agree = (want) => { const r = parts.map((s) => moved(s, c[0])); return !r.length || r.some((x) => x === null) ? null : r.every((x) => x === want); };
    if (b[1] < 50 && b[1] <= a[1] && c[1] > b[1]) { const p = agree(true); return { kind: "trough", stage: 2, turn: p === true, at: b, then: c, parts: p }; }
    if (c[1] < 50 && c[1] <= b[1]) return { kind: "trough", stage: 1, turn: false, at: c, parts: null };
    if (a[1] >= NEAR_60 && b[1] < a[1] && c[1] < b[1]) { const p = agree(false); return { kind: "peak", stage: 3, turn: p === true, at: a, then: c, parts: p }; }
    if (b[1] >= NEAR_60 && c[1] < b[1]) return { kind: "peak", stage: 2, turn: false, at: b, then: c, parts: null };
    if (c[1] >= NEAR_60) return { kind: "peak", stage: 1, turn: false, at: c, parts: null };
    return null;
  }

  /* ------------------------------ the consumer ------------------------------ */

  const ZONES = [{ lo: 95, hi: 110, id: "peak", label: "95 to 110" }, { lo: 70, hi: 95, id: "benign", label: "70 to 95" }, { lo: 55, hi: 70, id: "trough", label: "55 to 70" }];
  const zone = (v) => { if (!num(v)) return null; const z = ZONES.find((q) => v >= q.lo && v <= q.hi); return z ? z.id : v > 110 ? "above" : "below"; };
  /** How many months in a row, up to the latest, the series has been on this side of a level. */
  function run(pts, level) {
    const l = last(pts);
    if (!l) return null;
    const side = l[1] < level;
    let n = 0, k = mKey(l[0]) + 1;
    for (let i = pts.length - 1; i >= 0 && (pts[i][1] < level) === side && k - mKey(pts[i][0]) === 1; i--) { n++; k = mKey(pts[i][0]); }
    return { side: side ? "below" : "above", level, months: n, since: mIso(k) };
  }
  /** The move off the most recent peak, drawn only when that peak really was in a peak zone (95 or more). */
  function offPeak(pts, n = 36) {
    const l = last(pts);
    if (!l) return null;
    const k = mKey(l[0]), w = pts.filter((p) => k - mKey(p[0]) < n);
    if (w.length < 12) return null;
    const pk = w.reduce((a, p) => (p[1] >= a[1] ? p : a));
    return { atPeak: pk[1] >= 95, peak: pk, months: k - mKey(pk[0]), points: l[1] - pk[1], pts: pts.filter((p) => p[0] >= pk[0]) };
  }

  /* ------------------------------ the routine ------------------------------ */

  /** Whether a check is due again: looked at within its interval or not. */
  function due(check, cadence, today) {
    if (!check || !isIso(check.d)) return { due: true, days: null };
    const n = daysBetween(check.d, today), quarter = (d) => Math.floor(mKey(d) / 3);
    // weekly: the past seven days. Monthly and quarterly: this calendar month or quarter, as releases follow the calendar
    return { due: cadence === "M" ? mKey(check.d) < mKey(today) : cadence === "Q" ? quarter(check.d) < quarter(today) : n > 7, days: n };
  }
  /** The private view saved with a call: which toggles are complete, and the situation they describe. */
  function situation(v) {
    const g = v && ["upfast", "upslow", "down"].includes(v.gdp) ? (v.gdp === "down" ? 0 : 1) : null, m = v && ["up", "down"].includes(v.mkt) ? (v.mkt === "up" ? 1 : 0) : null;
    return g === null || m === null ? null : `${m}-${g}`;
  }

  return { num, isIso, isMonth, addDays, daysBetween, mKey, mIso, LAG, LATE, publicOn, months, weeks, at, last, withLast, yearsBack, pctRank, percentile, change, step,
    curveAt, yieldAt, moves, aboveTen, shape, realYield, marketPE, MODERN, money,
    PARTS_M, EXTRA_M, PARTS_S, survey, extremes, headline, NEAR_60, twoRelease, ZONES, zone, run, offPeak, due, situation };
})();
