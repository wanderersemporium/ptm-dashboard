/* Trade workflow — calculations only (no page code), so they can be tested alone. */
"use strict";

const TC = (() => {
  const num = (v) => typeof v === "number" && isFinite(v);
  const DAY = 86400000;
  const days = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);
  const addDays = (iso, n) => new Date(Date.parse(iso) + n * DAY).toISOString().slice(0, 10);

  /* ------------------------------ normal distribution ------------------------------ */

  // Marsaglia's series, accurate to ~1e-15 over the range options need.
  function cdf(x) {
    if (isNaN(x)) return NaN;                // the series below would never settle
    if (x > 8) return 1;
    if (x < -8) return 0;
    let s = x, t = 0, b = x, i = 1;
    const q = x * x;
    while (s !== t) { t = s; i += 2; b *= q / i; s += b; }
    return 0.5 + s * Math.exp(-0.5 * q - 0.91893853320467274178);
  }
  const pdf = (x) => Math.exp(-x * x / 2) / Math.sqrt(2 * Math.PI);

  /* ------------------------------ option pricing ------------------------------ */

  /** Black's model on the forward. Returns value per share and greeks with respect to the
   *  stock price (the forward moves one-for-one in percent with the stock). European:
   *  early exercise is ignored. */
  function option(kind, S, K, T, r, carry, v) {
    const call = kind === "call";
    if (!(S > 0) || !(K > 0) || !isFinite(S) || !isFinite(K)) return { px: NaN, delta: NaN, gamma: NaN, vega: NaN, theta: NaN };
    if (!(T > 0) || !(v > 0)) {
      const px = Math.max(0, call ? S - K : K - S);
      return { px, delta: px > 0 ? (call ? 1 : -1) : 0, gamma: 0, vega: 0, theta: 0 };
    }
    const F = S * Math.exp(carry * T), df = Math.exp(-r * T);
    const sd = v * Math.sqrt(T), d1 = Math.log(F / K) / sd + sd / 2, d2 = d1 - sd;
    const px = df * (call ? F * cdf(d1) - K * cdf(d2) : K * cdf(-d2) - F * cdf(-d1));
    const g = df * F / S;
    const delta = g * (call ? cdf(d1) : cdf(d1) - 1);
    const gamma = g * pdf(d1) / (S * sd);
    const vega = df * F * pdf(d1) * Math.sqrt(T) / 100;                     // per volatility point
    const dt = 1 / 365;                                                     // per calendar day
    const later = T > dt ? priceOnly(kind, S, K, T - dt, r, carry, v) : Math.max(0, call ? S - K : K - S);
    return { px, delta, gamma, vega, theta: later - px };
  }
  function priceOnly(kind, S, K, T, r, carry, v) {
    const F = S * Math.exp(carry * T), df = Math.exp(-r * T);
    const sd = v * Math.sqrt(T), d1 = Math.log(F / K) / sd + sd / 2;
    return kind === "call" ? df * (F * cdf(d1) - K * cdf(d1 - sd)) : df * (K * cdf(sd - d1) - F * cdf(-d1));
  }

  function lerp(xs, ys, x) {
    if (x <= xs[0]) return ys[0];
    for (let i = 1; i < xs.length; i++) {
      if (x <= xs[i]) return ys[i - 1] + (ys[i] - ys[i - 1]) * (x - xs[i - 1]) / (xs[i] - xs[i - 1]);
    }
    return ys[ys.length - 1];
  }

  /** Volatility and carry for a strike and expiry, from the stored surface.
   *  Between expiries, total variance is interpolated in time. */
  function volAt(vol, K, expiry, today) {
    if (!vol || !vol.exps || !vol.exps.length) return null;
    const m = K / vol.spot, T = days(today, expiry) / 365;
    if (!(T > 0)) return null;
    const at = vol.exps.map((e) => {
      const t = Math.max(1, days(today, e.d)) / 365;
      const v = lerp(e.m, e.v, m);
      return { t, v, w: v * v * t, c: Math.log(e.fr) / t };
    });
    const n = at.length;
    if (T <= at[0].t) return { v: at[0].v, carry: at[0].c };
    if (T >= at[n - 1].t) return { v: at[n - 1].v, carry: at[n - 1].c };
    const i = at.findIndex((a) => a.t >= T), a = at[i - 1], b = at[i];
    const f = (T - a.t) / (b.t - a.t);
    return { v: Math.sqrt(Math.max(1e-6, a.w + f * (b.w - a.w)) / T), carry: a.c + f * (b.c - a.c) };
  }

  /** Model value of one leg per share. Volatility stays fixed at the leg's strike. */
  function legValue(leg, S, date, mkt) {
    if (leg.k === "stock") return { px: S, delta: 1, gamma: 0, vega: 0, theta: 0 };
    const T = days(date, leg.expiry) / 365;
    if (T <= 0) return option(leg.k, S, leg.strike, 0, 0, 0, 0);
    const q = leg.iv ? { v: leg.iv, carry: (volAt(mkt.vol, leg.strike, leg.expiry, mkt.today) || { carry: mkt.rate }).carry }
      : volAt(mkt.vol, leg.strike, leg.expiry, mkt.today);
    if (!q) return null;
    return option(leg.k, S, leg.strike, T, mkt.rate, q.carry, q.v);
  }

  const multOf = (legs) => (legs.some((l) => l.k !== "stock") ? 100 : 1);

  /** Value of one unit (one share, or one contract of every leg) in dollars, with greeks. */
  function unitValue(legs, S, date, mkt) {
    const out = { px: 0, delta: 0, gamma: 0, vega: 0, theta: 0 };
    const m = multOf(legs);
    for (const l of legs) {
      const v = legValue(l, S, date, mkt);
      if (!v) return null;
      const w = l.side * m * (l.ratio || 1);
      for (const k in out) out[k] += w * v[k];
    }
    return out;
  }

  /** The volatility at which the model gives this price, or null if none does. */
  function solveVol(kind, S, K, T, r, carry, px) {
    let lo = 0.01, hi = 4;
    if (!(T > 0) || !(px > priceOnly(kind, S, K, T, r, carry, lo)) || !(px < priceOnly(kind, S, K, T, r, carry, hi))) return null;
    for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (priceOnly(kind, S, K, T, r, carry, m) < px) lo = m; else hi = m; }
    return (lo + hi) / 2;
  }

  /** Dollar value of one unit at given per-share leg prices. */
  const unitAt = (legs, px) => multOf(legs) * legs.reduce((a, l, i) => a + l.side * (l.ratio || 1) * px[i], 0);

  /* ------------------------------ structures ------------------------------ */

  const STRUCTURES = {
    shares: { name: "Buy shares", dir: "long", legs: () => [{ k: "stock", side: 1 }] },
    short: { name: "Short shares", dir: "short", legs: () => [{ k: "stock", side: -1 }] },
    call: { name: "Buy call", dir: "long", k: 1, legs: (p) => [leg("call", 1, p.k1, p.x)] },
    put: { name: "Buy put", dir: "short", k: 1, legs: (p) => [leg("put", 1, p.k1, p.x)] },
    callSpread: { name: "Call spread (buy near, sell far)", dir: "long", k: 2, legs: (p) => [leg("call", 1, p.k1, p.x), leg("call", -1, p.k2, p.x)] },
    putSpread: { name: "Put spread (buy near, sell far)", dir: "short", k: 2, legs: (p) => [leg("put", 1, p.k1, p.x), leg("put", -1, p.k2, p.x)] },
    shortPutSpread: { name: "Sell put spread", dir: "long", k: 2, legs: (p) => [leg("put", -1, p.k1, p.x), leg("put", 1, p.k2, p.x)] },
    shortCallSpread: { name: "Sell call spread", dir: "short", k: 2, legs: (p) => [leg("call", -1, p.k1, p.x), leg("call", 1, p.k2, p.x)] },
  };
  function leg(k, side, strike, expiry) { return { k, side, strike, expiry }; }

  const nearest = (xs, x) => xs.reduce((a, b) => (Math.abs(b - x) < Math.abs(a - x) ? b : a));

  /** Starting strikes: nearest listed to the entry, and the far leg at the target (for a
   *  bought spread) or at the stop (for a sold one). Always two different strikes. */
  function defaultStrikes(kind, strikes, plan) {
    if (!strikes || !strikes.length) return {};
    const s = STRUCTURES[kind];
    if (!s.k) return {};
    const k1 = nearest(strikes, plan.entry);
    if (s.k === 1) return { k1 };
    const sold = kind === "shortPutSpread" || kind === "shortCallSpread";
    let k2 = nearest(strikes, sold ? plan.stop : plan.target);
    const i = strikes.indexOf(k1), up = kind === "callSpread" || kind === "shortCallSpread";
    if (up ? k2 <= k1 : k2 >= k1) k2 = strikes[Math.max(0, Math.min(strikes.length - 1, i + (up ? 1 : -1)))];
    return k2 === k1 ? { k1 } : { k1, k2 };
  }

  function strikesOk(kind, p) {
    const s = STRUCTURES[kind];
    if (!s.k) return true;
    if (!num(p.k1) || !p.x) return false;
    if (s.k === 1) return true;
    if (!num(p.k2) || p.k2 === p.k1) return false;
    return kind === "callSpread" || kind === "shortCallSpread" ? p.k2 > p.k1 : p.k2 < p.k1;
  }

  /** Profit of one unit if held to the last expiry, at stock price S. */
  function expiryProfit(legs, entryPx, S) {
    const v = multOf(legs) * legs.reduce((a, l) => a + l.side * (l.ratio || 1) *
      (l.k === "stock" ? S : Math.max(0, l.k === "call" ? S - l.strike : l.strike - S)), 0);
    return v - unitAt(legs, entryPx);
  }

  /** Worst and best outcome of one unit at expiry. Infinity when not limited. */
  function limits(legs, entryPx) {
    const ks = [0, ...legs.filter((l) => l.k !== "stock").map((l) => l.strike)];
    const at = ks.map((k) => expiryProfit(legs, entryPx, k));
    const slope = legs.reduce((a, l) => a + (l.k === "put" ? 0 : l.side * (l.ratio || 1)), 0);
    const far = Math.max(...ks, 1) * 2;
    at.push(expiryProfit(legs, entryPx, far));
    return {
      loss: slope < -1e-9 ? Infinity : Math.max(0, -Math.min(...at)),
      gain: slope > 1e-9 ? Infinity : Math.max(0, Math.max(...at)),
    };
  }

  /** Stock prices where the unit breaks even at expiry. */
  function breakevens(legs, entryPx) {
    const opt = legs.filter((l) => l.k !== "stock").map((l) => l.strike);
    const top = 2 * Math.max(...opt, ...legs.map((l, i) => (l.k === "stock" ? entryPx[i] : 0)), 1);
    const ks = [...new Set([0, ...opt, top])].sort((a, b) => a - b), out = [];
    for (let i = 1; i < ks.length; i++) {
      const a = expiryProfit(legs, entryPx, ks[i - 1]), b = expiryProfit(legs, entryPx, ks[i]);
      if ((a < 0 && b > 0) || (a > 0 && b < 0)) out.push(ks[i - 1] + (ks[i] - ks[i - 1]) * a / (a - b));
      else if (a === 0 && b !== 0 && i > 1) out.push(ks[i - 1]);
    }
    return out;
  }

  /** The money at risk per unit: the planned loss at the stop for shares, and the most an
   *  option structure can lose (stops on options are not dependable). */
  function riskPerUnit(legs, entryPx, plan) {
    if (legs.every((l) => l.k === "stock")) {
      const r = -legs.reduce((a, l, i) => a + l.side * (plan.stop - entryPx[i]), 0);
      return r > 0 ? r : null;
    }
    const l = limits(legs, entryPx).loss;
    return num(l) && l > 0 ? l : null;
  }

  /** Cash tied up per unit: price paid, or the most that can be lost when cash is received. */
  function capitalPerUnit(legs, entryPx) {
    if (legs.every((l) => l.k === "stock")) return Math.abs(unitAt(legs, entryPx));
    const u = unitAt(legs, entryPx);
    return u > 0 ? u : limits(legs, entryPx).loss;
  }

  /* ------------------------------ plan checks ------------------------------ */

  function planProblems(dir, p, today) {
    const out = [];
    if (dir !== "long" && dir !== "short") out.push("Choose long or short.");
    if (!num(p.entry) || p.entry <= 0) out.push("Set an entry price.");
    if (!num(p.stop) || p.stop <= 0) out.push("Set a stop price.");
    if (!num(p.target) || p.target <= 0) out.push("Set a target price.");
    if (!out.length) {
      const s = dir === "long" ? 1 : -1;
      if ((p.entry - p.stop) * s <= 0) out.push(`For a ${dir}, the stop must be ${dir === "long" ? "below" : "above"} the entry.`);
      if ((p.target - p.entry) * s <= 0) out.push(`For a ${dir}, the target must be ${dir === "long" ? "above" : "below"} the entry.`);
    }
    if (!p.by) out.push("Set a date to be right by.");
    else if (p.by <= today) out.push("The date to be right by must be in the future.");
    return out;
  }
  const rewardRisk = (p) => (num(p.entry) && num(p.stop) && num(p.target) && p.entry !== p.stop
    ? Math.abs(p.target - p.entry) / Math.abs(p.entry - p.stop) : null);

  /** One standard deviation of the price by a date, in percent, from an annual volatility in percent. */
  const typicalMove = (volPct, nDays) => (num(volPct) && nDays > 0 ? volPct * Math.sqrt(nDays / 365) : null);

  /* ------------------------------ fills and profit ------------------------------ */

  const openQty = (t) => (t.fills || []).reduce((a, f) => a + (f.t === "open" ? f.qty : -f.qty), 0);
  const openedQty = (t) => (t.fills || []).reduce((a, f) => a + (f.t === "open" ? f.qty : 0), 0);

  function avgPx(t, kind) {
    const fs = (t.fills || []).filter((f) => f.t === kind);
    const q = fs.reduce((a, f) => a + f.qty, 0);
    return q > 0 ? t.legs.map((_, i) => fs.reduce((a, f) => a + f.qty * f.px[i], 0) / q) : null;
  }
  const fees = (t) => (t.fills || []).reduce((a, f) => a + (f.fee || 0), 0);

  /** Realized profit (average cost, after all fees) and the open profit at the given marks. */
  function profit(t, marks) {
    const a = avgPx(t, "open");
    if (!a) return { realized: 0, open: 0, total: 0 };
    const base = unitAt(t.legs, a);
    const realized = (t.fills || []).filter((f) => f.t === "close")
      .reduce((s, f) => s + f.qty * (unitAt(t.legs, f.px) - base), 0) - fees(t);
    const q = openQty(t);
    const open = q > 1e-9 && marks ? q * (unitAt(t.legs, marks) - base) : q > 1e-9 ? null : 0;
    return { realized, open, total: open === null ? null : realized + open };
  }

  const opened = (t) => (t.fills || []).filter((f) => f.t === "open").map((f) => f.date).sort()[0] || null;
  const closed = (t) => (openQty(t) <= 1e-9 && openedQty(t) > 0
    ? (t.fills || []).filter((f) => f.t === "close").map((f) => f.date).sort().pop() || null : null);
  const rMultiple = (t, p) => (num(t.risk0) && t.risk0 > 0 && num(p) ? p / t.risk0 : null);

  /** Money at risk on what is still open, measured from the entry: for shares, the loss if the
   *  working stop is hit (zero once the stop locks in a profit); for options, the most the open
   *  contracts can lose. */
  function openRisk(t) {
    const q = openQty(t);
    const a = avgPx(t, "open");
    if (!a || q <= 1e-9) return 0;
    if (t.legs.every((l) => l.k === "stock")) {
      const stop = num(t.stopNow) ? t.stopNow : t.time && t.time.stop;
      if (!num(stop)) return null;
      return Math.max(0, -q * t.legs.reduce((s, l, i) => s + l.side * (stop - a[i]), 0));
    }
    const l = limits(t.legs, a).loss;
    return num(l) ? q * l : null;
  }

  /* ------------------------------ portfolio ------------------------------ */

  /** positions: [{ticker, sector, delta$ (signed dollars of stock exposure), beta, risk, closes}] */
  function exposures(positions, account) {
    let long = 0, short = 0, beta$ = 0, heat = 0, betaKnown = true, riskKnown = true;
    const sector = Object.create(null);     // sector names are free text
    for (const p of positions) {
      if (p.usd >= 0) long += p.usd; else short -= p.usd;
      if (num(p.beta)) beta$ += p.usd * p.beta; else betaKnown = false;
      if (num(p.risk)) heat += p.risk; else riskKnown = false;
      const s = sector[p.sector || "Unknown"] || (sector[p.sector || "Unknown"] = { long: 0, short: 0 });
      if (p.usd >= 0) s.long += p.usd; else s.short -= p.usd;
    }
    const pct = (x) => (num(account) && account > 0 ? (x / account) * 100 : null);
    for (const k in sector) sector[k].grossPct = pct(sector[k].long + sector[k].short);
    return {
      count: positions.length, long, short, gross: long + short, net: long - short, beta: beta$, heat,
      grossPct: pct(long + short), netPct: pct(long - short), betaPct: pct(beta$), heatPct: pct(heat),
      longPct: pct(long), shortPct: pct(short), sector, betaKnown, riskKnown,
    };
  }

  /** The investment philosophy's rules for the book as a whole, described and never enforced. sev: 2 serious, 1 look at
   *  it, 0 a note. positions: [{ticker, dir, cap, usd, beta, sector, industry, profile}]; call: {v, d} or null. */
  function bookChecks(positions, call) {
    const ps = (Array.isArray(positions) ? positions : []).filter((p) => p && (p.dir === "long" || p.dir === "short") && p.ticker);
    if (!ps.length) return [];
    const L = ps.filter((p) => p.dir === "long"), M = ps.filter((p) => p.dir === "short"), out = [], add = (id, sev, text) => out.push({ id, sev, text });
    const B = (v) => "$" + (v >= 1e12 ? (v / 1e12).toFixed(1) + "T" : (v / 1e9).toFixed(v < 1e10 ? 1 : 0) + "B");
    if (ps.length === 1) add("sides", 0, `One ${ps[0].dir} so far. The investment philosophy always holds both sides.`);
    else if (!M.length) add("sides", 2, "No shorts in this book. The investment philosophy always holds both sides.");
    else if (!L.length) add("sides", 2, "No longs in this book. The investment philosophy always holds both sides.");
    for (const p of M) if (num(p.cap) && p.cap < SHORT_CAP) add("shortSize", 2, `${p.ticker} is a short in a ${B(p.cap)} company. Under $20B a short carries takeover risk.`);
    for (const p of L) if (num(p.cap) && (p.cap > LONG_CAP[1] || p.cap < LONG_CAP[0])) add("longSize", 0, `${p.ticker} is a long in a ${B(p.cap)} company, outside the $3B to $10B band longs are usually looked for in.`);
    if (M.some((p) => num(p.cap) && p.cap < LONG_CAP[1]) && L.some((p) => num(p.cap) && p.cap > LONG_CAP[1])) add("shape", 2, "Your shorts are the smaller companies and your longs the larger ones. The investment philosophy wants the reverse.");
    for (const a of L) for (const b of M) {
      if (a.industry && a.industry === b.industry) add("pair", 1, `Long ${a.ticker} and short ${b.ticker} are both in ${a.industry}. Is ${b.ticker} a bad stock in its own right, or a hedge?`);
      else if (a.sector && a.sector !== "Unknown" && a.sector === b.sector) add("sector", 0, `Long ${a.ticker} and short ${b.ticker} are both in ${a.sector} (a broad match, this dashboard’s own widening of the rule).`);
    }
    for (const p of M) if (p.profile === PROFILES.short[6][0]) add("hedge", 0, `${p.ticker} was still growing, only behind its group, when it was shorted: closer to a hedge than a short.`);
    const themes = ps.map((p) => (typeof p.theme === "string" ? p.theme.trim().toLowerCase() : ""));
    if (ps.length > 1 && themes[0] && themes.every((t) => t === themes[0])) add("theme", 1, `The whole book rests on one theme: ${ps[0].theme.trim()}.`);
    const net = ps.reduce((a, p) => a + (num(p.usd) ? p.usd : 0), 0), bk = ps.every((p) => num(p.beta) && num(p.usd)), bnet = bk ? ps.reduce((a, p) => a + p.usd * p.beta, 0) : null;
    const want = call && call.v === "long" ? 1 : call && call.v === "short" ? -1 : 0, name = want > 0 ? "Net long" : "Net short", m = (v) => "$" + Math.round(Math.abs(v)).toLocaleString("en-US");
    if (!call || !["long", "short", "neutral"].includes(call.v)) { if (ps.length > 1) add("call", 0, "No macro call is recorded, so the book cannot be set beside it."); }
    else if (want && net * want < 0) add("call", 2, `Your call is ${name} (${call.d}). The book is net ${net < 0 ? "short" : "long"} by ${m(net)}.`);
    else if (want && num(bnet) && bnet * want < 0) add("callBeta", 1, `In dollars the book agrees with your ${name} call, but allowing for beta it is net ${bnet < 0 ? "short" : "long"} by ${m(bnet)}.`);
    return out.sort((a, b) => b.sev - a.sev);
  }

  /** Weekdays after `a` up to and including `b` (market holidays are not known here, so they count). */
  function weekdays(a, b) {
    if (!isIso(a) || !isIso(b)) return null;
    const x = Date.parse(a), n = Math.round((Date.parse(b) - x) / 86400000);
    if (n <= 0) return 0;
    const w = new Date(x).getUTCDay(), weeks = Math.floor(n / 7);
    let c = weeks * 5;
    for (let i = 1; i <= n % 7; i++) { const d = (w + i) % 7; if (d !== 0 && d !== 6) c++; }
    return c;
  }
  const HORIZON = [20, 60];         // trading days: the one-to-three-month window ideas are worked in

  /** The share, the market and the sector from the entry close, each set to 100 there. Prices only, no dividends. */
  function race(days, own, market, sector, from, to) {
    if (!Array.isArray(days) || !Array.isArray(own) || !Array.isArray(market) || !isIso(from)) return null;
    let i0 = -1, i1 = -1;
    for (let i = 0; i < days.length; i++) { if (days[i] <= from && num(own[i])) i0 = i; if (days[i] <= to && num(own[i])) i1 = i; }
    if (i0 < 0 || i1 <= i0 || days[0] > from) return null;
    const line = (s) => {
      if (!Array.isArray(s) || !num(s[i0]) || s[i0] <= 0) return [];
      const out = [];
      for (let i = i0; i <= i1; i++) if (num(s[i])) out.push([days[i], s[i] / s[i0] * 100]);
      return out;
    };
    const o = line(own), m = line(market), s = line(sector), ch = (l) => (l.length > 1 ? l[l.length - 1][1] - 100 : null);
    return o.length > 1 ? { own: o, market: m, sector: s, ownPct: ch(o), marketPct: ch(m), sectorPct: ch(s) } : null;
  }
  /** Did it beat (a long) or lag (a short) both its sector and the market? */
  function raceVerdict(dir, own, market, sector) {
    if (![own, market, sector].every(num)) return null;
    const n = [market, sector].filter((x) => (dir === "short" ? own < x : own > x)).length;
    return n === 2 ? "both" : n === 1 ? "one" : "neither";
  }

  /** The ten things an idea needs, as ticks (true), crosses (false) and question marks (null). x: the idea's facts. */
  function ideaTicks(x) {
    const has = (s) => typeof s === "string" && s.trim().length > 0, short = x.dir === "short", all = (a) => (a.some((v) => v === false) ? false : a.every((v) => v === true) ? true : null);
    const cats = (Array.isArray(x.catalysts) ? x.catalysts.filter(isIso) : []).filter((d) => isIso(x.by) && d >= x.today && d <= x.by), last = cats.slice().sort().pop(), inside = cats.length > 0, S = x.kind && STRUCTURES[x.kind];
    const t3 = (v) => (v === true || v === false ? v : null);
    return [
      { id: "call", label: "Macro call recorded and recent", ok: num(x.call) && x.call <= 7 },
      { id: "read", label: "Both kinds of evidence read", ok: !!x.macroOk && !!x.microOk },
      { id: "why", label: "Why the market prices it this way", ok: has(x.edge) },
      { id: "market", label: short ? "The market marks it down" : "The market pays up for it", ok: x.pe === "for" ? true : x.pe === "against" ? false : null },
      { id: "cat", label: "A catalyst inside the dates", ok: inside },
      { id: "time", label: "Timing says now", ok: x.go === "now" },
      { id: "struct", label: "A structure that reaches the catalyst", ok: !S ? false : !S.k ? true : !isIso(x.x) ? false : !last ? null : x.x >= last },
      { id: "beat", label: short ? "Expected to lag sector and market" : "Expected to beat sector and market", ok: has(x.beat) },
      { id: "fit", label: short ? "Size, profile and head-checks" : "Size and growth profile", ok: x.dir ? all([t3(x.sizeOk), t3(x.fits), ...(short ? (Array.isArray(x.heads) && x.heads.length ? x.heads.map(t3) : [null]) : [])]) : null },
      { id: "conv", label: "Conviction rated", ok: num(x.conviction) },
    ];
  }

  function correlation(a, b, n = 126) {
    if (!a || !b) return null;
    const ra = [], rb = [];
    const len = Math.min(a.length, b.length);
    for (let i = Math.max(1, len - n); i < len; i++) {
      const x0 = a[a.length - len + i - 1], x1 = a[a.length - len + i], y0 = b[b.length - len + i - 1], y1 = b[b.length - len + i];
      if (num(x0) && num(x1) && num(y0) && num(y1) && x0 > 0 && y0 > 0) { ra.push(x1 / x0 - 1); rb.push(y1 / y0 - 1); }
    }
    if (ra.length < 60) return null;
    const ma = ra.reduce((s, x) => s + x, 0) / ra.length, mb = rb.reduce((s, x) => s + x, 0) / rb.length;
    let c = 0, va = 0, vb = 0;
    ra.forEach((x, i) => { c += (x - ma) * (rb[i] - mb); va += (x - ma) ** 2; vb += (rb[i] - mb) ** 2; });
    return va && vb ? c / Math.sqrt(va * vb) : null;
  }

  /** Rule checks for a portfolio. Each: {name, value, limit, ok}. Only rules that are set appear. */
  function ruleChecks(x, rules, extra = {}) {
    const out = [];
    const add = (name, v, lim, ok, unit) => out.push({ name, value: v, limit: lim, ok, unit });
    const has = (k) => num(rules[k]);
    if (has("riskPct") && num(extra.riskPct)) add("Risk on this trade", extra.riskPct, "at most " + rules.riskPct, extra.riskPct <= rules.riskPct + 1e-6, "%");
    if (has("posPct") && num(extra.posPct)) add("Position size", extra.posPct, "at most " + rules.posPct, extra.posPct <= rules.posPct + 1e-6, "%");
    if (has("minRR") && num(extra.rr)) add("Made per $1 risked", extra.rr, "at least " + rules.minRR, extra.rr >= rules.minRR - 1e-6, "");
    if (has("heatPct") && num(x.heatPct)) add("Total open risk", x.heatPct, "at most " + rules.heatPct, x.heatPct <= rules.heatPct + 1e-6, "%");
    if (has("grossPct") && num(x.grossPct)) add("Gross exposure", x.grossPct, "at most " + rules.grossPct, x.grossPct <= rules.grossPct + 1e-6, "%");
    if ((has("netMin") || has("netMax")) && num(x.netPct)) {
      const lim = has("netMin") && has("netMax") ? `${rules.netMin} to ${rules.netMax}` : has("netMin") ? "at least " + rules.netMin : "at most " + rules.netMax;
      add("Net exposure", x.netPct, lim, (!has("netMin") || x.netPct >= rules.netMin - 1e-6) && (!has("netMax") || x.netPct <= rules.netMax + 1e-6), "%");
    }
    if (has("sectorPct")) {
      for (const k of extra.sector ? [extra.sector] : Object.keys(x.sector)) {
        const v = x.sector[k] && x.sector[k].grossPct;
        if (num(v)) add(k + " exposure", v, "at most " + rules.sectorPct, v <= rules.sectorPct + 1e-6, "%");
      }
    }
    if (has("maxOpen")) add("Open positions", x.count, "at most " + rules.maxOpen, x.count <= rules.maxOpen, "");
    return out;
  }

  /** Largest whole number of units inside the risk budget and the position cap. */
  function maxUnits(account, rules, risk, capital) {
    if (!num(account) || !num(rules.riskPct) || !num(risk) || risk <= 0) return null;
    let q = Math.floor(account * rules.riskPct / 100 / risk + 1e-9);
    if (num(rules.posPct) && num(capital) && capital > 0) q = Math.min(q, Math.floor(account * rules.posPct / 100 / capital + 1e-9));
    return q;
  }

  /* ------------------------------ track record ------------------------------ */

  // small seeded generator, so the same trades always give the same range
  function rng(seed) {
    return () => {
      seed = (seed + 0x6D2B79F5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /** 95% range for the average result, by resampling the trades themselves. */
  function bootstrap(xs, n = 4000) {
    if (xs.length < 10) return null;
    const r = rng(12345), means = [];
    for (let i = 0; i < n; i++) {
      let s = 0;
      for (let j = 0; j < xs.length; j++) s += xs[Math.floor(r() * xs.length)];
      means.push(s / xs.length);
    }
    means.sort((a, b) => a - b);
    return { lo: means[Math.floor(n * 0.025)], hi: means[Math.ceil(n * 0.975) - 1] };
  }

  /** trades: [{r, usd, opened, closed}] finished trades in closing order. r may be null. */
  function trackStats(trades) {
    const n = trades.length;
    if (!n) return { n: 0 };
    const usd = trades.map((t) => t.usd), rs = trades.map((t) => t.r).filter(num);
    const win = usd.filter((x) => x > 0), loss = usd.filter((x) => x < 0);
    const sum = (a) => a.reduce((s, x) => s + x, 0), mean = (a) => (a.length ? sum(a) / a.length : null);
    const rw = rs.filter((x) => x > 0), rl = rs.filter((x) => x < 0);
    let eq = 0, peak = 0, dd = 0, run = 0, worst = 0;
    for (const t of trades) {
      if (num(t.r)) { eq += t.r; peak = Math.max(peak, eq); dd = Math.max(dd, peak - eq); }
      run = t.usd < 0 ? run + 1 : 0;
      worst = Math.max(worst, run);
    }
    const m = mean(rs);
    const sd = rs.length > 1 ? Math.sqrt(rs.reduce((s, x) => s + (x - m) ** 2, 0) / (rs.length - 1)) : null;
    const first = trades.map((t) => t.opened).sort()[0], last = trades.map((t) => t.closed).sort().pop();
    return {
      n, nR: rs.length, winRate: (win.length / n) * 100, usd: sum(usd), meanR: m, sdR: sd,
      avgWinR: mean(rw), avgLossR: mean(rl), payoff: rw.length && rl.length ? mean(rw) / -mean(rl) : null,
      profitFactor: loss.length ? sum(win) / -sum(loss) : null,
      maxDrawdownR: dd, losingRun: worst, totalR: sum(rs), range: bootstrap(rs),
      months: days(first, last) / 30.44, first, last,
      avgDays: mean(trades.map((t) => days(t.opened, t.closed))),
    };
  }

  /* ------------------------------ market data, checked at the door ------------------------------ */

  // Data arrives from a download or from this browser's saved lookups, which an older version
  // of the page may have written. Everything downstream may then assume well-formed values.
  const isIso = (x) => typeof x === "string" && /^\d{4}-\d\d-\d\d$/.test(x) && !isNaN(Date.parse(x));
  const arr = (x) => (Array.isArray(x) ? x : []);
  const obj = (x) => (x && typeof x === "object" && !Array.isArray(x) ? x : {});
  const nn = (x) => (num(x) ? x : null);
  const pos = (x) => (num(x) && x > 0 ? x : null);
  const str = (x) => (typeof x === "string" ? x : null);
  const pairs = (x, ok = num) => arr(x).filter((q) => Array.isArray(q) && isIso(q[0]) && ok(q[1])).map((q) => [q[0], q[1]]);
  const STATS = ["prevClose", "rv20", "rv60", "rvRank", "atr", "atrPct", "sma20", "sma50", "sma200", "rsi", "hi20", "lo20", "hi55", "lo55", "hi252", "lo252", "ret1m", "ret3m", "ret6m", "ret12m", "rel3m", "rel6m", "beta", "corr", "dollarVol", "divYield"];

  function cleanFund(f) {
    if (!f || typeof f !== "object" || Array.isArray(f)) return null;
    if (f.equity === false) return { equity: false };
    const out = { equity: true, fetchedAt: str(f.fetchedAt), name: str(f.name), cur: str(f.cur), sector: str(f.sector), industry: str(f.industry), mcap: pos(f.mcap), exDiv: isIso(f.exDiv) ? f.exDiv : null };
    const e = obj(f.eps), est = (x) => ({ avg: nn(obj(x).avg), low: nn(obj(x).low), high: nn(obj(x).high), n: nn(obj(x).n) || 0 });
    out.eps = null;
    if (num(e.eps0) && num(obj(e.fy1).avg)) {
      const trend = {}, revisions = {};
      for (const k of ["fy1", "fy2"]) {
        const t = obj(e.trend)[k], r = obj(e.revisions)[k];
        if (Array.isArray(t) && t.length === 5 && t.every(num)) trend[k] = t;
        if (Array.isArray(r) && r.length === 2 && r.every((x) => num(x) && x >= 0)) revisions[k] = r;
      }
      out.eps = { eps0: e.eps0, fye: isIso(e.fye) ? e.fye : null, src: str(e.src), cur: str(e.cur), ltg: nn(e.ltg), fy1: est(e.fy1), fy2: est(e.fy2), trend, revisions,
        hist: arr(e.hist).map(obj).filter((h) => num(h.v)).map((h) => ({ end: isIso(h.end) ? h.end : null, v: h.v })),
        soFar: num(obj(e.soFar).v) ? { n: nn(e.soFar.n) || 0, v: e.soFar.v } : null, quarters: pairs(e.quarters) };
    }
    const stmt = (rows) => arr(rows).filter((r) => Array.isArray(r) && isIso(r[0]) && pos(r[1])).map((r) => [r[0], r[1], nn(r[2])]);
    out.annual = stmt(f.annual);
    out.quarterly = stmt(f.quarterly);
    out.revEst = {};
    for (const k of ["fy1", "fy2"]) { const x = obj(obj(f.revEst)[k]); if (pos(x.avg)) out.revEst[k] = { avg: x.avg, low: nn(x.low), high: nn(x.high) }; }
    const s = obj(f.short), d = obj(f.div), t = obj(f.target), w = obj(f.weekly);
    out.short = pos(s.shares) && pos(s.adv30) ? { shares: s.shares, prior: pos(s.prior), asOf: isIso(s.asOf) ? s.asOf : null, pctFloat: pos(s.pctFloat), adv30: s.adv30, days: s.shares / s.adv30 } : null;
    out.div = { rate: pos(d.rate), payout: nn(d.payout), recent: pairs(d.recent, pos), known: Array.isArray(d.recent) };   // known: the dividend history was really loaded
    out.target = pos(t.mean) ? { low: pos(t.low), mean: t.mean, median: pos(t.median), high: pos(t.high), n: nn(t.n) || 0 } : null;
    out.weekly = isIso(w.start) && Array.isArray(w.v) && w.v.length > 60 && Array.from(w.v).every(pos) ? { start: w.start, v: w.v } : null;
    out.guidance = cleanGuidance(f.guidance);
    const trio = (x) => ({ avg: nn(obj(x).avg), low: nn(obj(x).low), high: nn(obj(x).high) });
    out.qEst = arr(f.qEst).map(obj).filter((q) => isIso(q.end)).slice(0, 2).map((q) => ({ end: q.end, eps: trio(q.eps), rev: trio(q.rev) }));
    return out;
  }

  const GUIDE_ACTIONS = ["raised", "lowered", "reaffirmed", "narrowed", "initiated", "updated"];
  const SEC_PAGE = /^https:\/\/www\.sec\.gov\/Archives\/edgar\/data\/\d{1,10}\/[\w\-]{1,40}\/[\w.\-]{0,80}$/;
  /** Whether a guidance item's named period and its end date can be the same period. A fiscal year named Y ends in
   *  calendar Y, or early in Y+1 (52/53-week years, years named by their start); a quarter of fiscal Y can also end in
   *  Y-1. A name with no year says nothing and passes. Only ever hides an item, never changes one. */
  function periodAgrees(period, horizon, end) {
    // a four-digit year anywhere, or two digits only when written as a year ("FY27", "fiscal '27"), never "12 months"
    const m = String(period || "").toUpperCase().match(/(?:^|[^0-9])(?:(?:FY|CY|FISCAL\s*)?((?:19|20)\d{2})|(?:FY|CY|FISCAL\s*'?|')(\d{2}))(?![0-9])/);
    if (!m || !isIso(end)) return true;
    const y = m[1] ? +m[1] : 2000 + +m[2], e = +end.slice(0, 4), mo = +end.slice(5, 7);
    return e === y || (e === y + 1 && mo <= 3) || (horizon === "quarter" && e === y - 1);
  }
  /** What the company itself forecast in its latest earnings release, or null. Only links to SEC's own site are kept. */
  function cleanGuidance(g) {
    g = obj(g);
    if (g.status !== "found" && g.status !== "none_found") return null;
    const rel = obj(g.release), one = (x) => {
      x = obj(x);
      if (!["eps", "revenue"].includes(x.metric) || !["year", "quarter"].includes(x.horizon) || !["range", "point", "floor", "ceiling"].includes(x.form) || !["per_share", "millions", "pct_growth"].includes(x.unit)) return null;
      let lo = nn(x.low), hi = nn(x.high);
      if (x.form === "point") lo = hi = lo ?? hi;
      if (x.form === "floor") hi = null;
      if (x.form === "ceiling") lo = null;
      if ((lo === null && hi === null) || (x.form === "range" && (lo === null || hi === null || lo > hi)) || !isIso(x.periodEnd)) return null;
      if (!periodAgrees(str(x.period), x.horizon, x.periodEnd)) return null;      // a year that its own end date contradicts is not shown
      if (x.unit !== "pct_growth" && x.metric === "revenue" && [lo, hi].some((v) => v !== null && v <= 0)) return null;
      const before = (v) => (GUIDE_ACTIONS.slice(0, 4).includes(x.action) ? nn(v) : null);
      return { metric: x.metric, basis: x.basis === "adjusted" || x.basis === "gaap" ? x.basis : null, horizon: x.horizon, period: (str(x.period) || "").slice(0, 24), periodEnd: x.periodEnd, form: x.form, unit: x.unit, low: lo, high: hi,
        cur: (str(x.currency) || "USD").slice(0, 3), action: GUIDE_ACTIONS.includes(x.action) ? x.action : null, prevLow: before(x.prevLow), prevHigh: before(x.prevHigh), sentence: (str(x.sentence) || "").replace(/\s+/g, " ").trim().slice(0, 240) };
    };
    const items = arr(g.items).map(one).filter(Boolean).slice(0, 12);
    if (g.status === "found" && !items.length) return null;
    return { status: g.status, filed: isIso(rel.filed) ? rel.filed : null, url: SEC_PAGE.test(str(rel.url) || "") ? rel.url : null, items: g.status === "found" ? items : [] };
  }

  /** One ticker's market block with every field present and well-formed, or null without a price. */
  function cleanMarket(m) {
    m = obj(m);
    if (!pos(m.price)) return null;
    const out = { price: m.price, lite: m.lite === true, asOf: isIso(m.asOf) ? m.asOf : "", exDiv: isIso(m.exDiv) ? m.exDiv : null, closes: Array.from(arr(m.closes), pos) };
    for (const k of STATS) out[k] = nn(m[k]);
    const e = m.earnings, v = obj(m.vol);
    out.earnings = e && typeof e === "object" && !Array.isArray(e) ? { fetchedAt: str(e.fetchedAt), next: isIso(e.next) ? e.next : null, nextWhen: ["before", "after", "during"].includes(e.nextWhen) ? e.nextWhen : null,
      past: arr(e.past).map(obj).filter((p) => isIso(p.d) && num(p.move)).map((p) => ({ d: p.d, when: str(p.when), surprise: nn(p.surprise), move: p.move })) } : null;
    const exps = arr(v.exps).map(obj).filter((x) => isIso(x.d) && pos(x.fr) && Array.isArray(x.m) && Array.isArray(x.v) && x.m.length >= 2 && x.m.length === x.v.length && x.m.every(pos) && x.v.every(pos))
      .map((x) => ({ d: x.d, fr: x.fr, m: x.m, v: x.v, k: arr(x.k).filter(pos) }));
    out.vol = pos(v.spot) && exps.length ? { fetchedAt: str(v.fetchedAt), spot: v.spot, exps } : null;
    out.fund = cleanFund(m.fund);
    return out;
  }

  function cleanPeers(g) {
    g = obj(g);
    const rows = arr(g.rows).filter((r) => Array.isArray(r) && typeof r[0] === "string" && r[0])
      .map((r) => [r[0], str(r[1]) || r[0], nn(r[2]), pos(r[3]), str(r[4]) || "USD", nn(r[5]), nn(r[6]), nn(r[7]), ...(num(r[8]) ? [r[8]] : [])]);
    return rows.length ? { kind: g.kind === "sector" ? "sector" : "industry", label: str(g.label) || "its group", minCap: pos(g.minCap) || 3e9, fetchedAt: str(g.fetchedAt), rows } : null;
  }

  /* ------------------------------ the whole market ------------------------------ */

  const CAP_CLASSES = [[1e9, "micro"], [3e9, "small"], [10e9, "mid"], [40e9, "large"], [Infinity, "mega"]];
  const capClass = (cap) => (num(cap) && cap > 0 ? CAP_CLASSES.find((x) => cap < x[0])[1] : null);
  const MIN_GROUP = 5, MAX_LEFT_OUT = 400;

  /** The market file, checked. Raw rows are [sym, name, industry index, cap in $B, price, currency, eps0, eps1, eps2, analysts, refreshed]. */
  function cleanUniverse(u) {
    u = obj(u);
    const inds = arr(u.industries).map((x) => (Array.isArray(x) && str(x[0]) ? [x[0], str(x[1]) || ""] : null));
    const rows = [], by = new Map();
    for (const r of arr(u.rows)) {
      if (!Array.isArray(r) || !str(r[0]) || by.has(r[0]) || !pos(r[4])) continue;
      const i = Number.isInteger(r[2]) && inds[r[2]] ? r[2] : -1;
      const row = { sym: r[0], name: str(r[1]) || r[0], industry: i >= 0 ? inds[i][0] : null, sector: i >= 0 ? inds[i][1] : null, cap: pos(r[3]) ? r[3] * 1e9 : null,
        price: r[4], cur: str(r[5]) || "USD", e0: nn(r[6]), e1: nn(r[7]), e2: nn(r[8]), n: nn(r[9]) || 0, at: str(r[10]) };
      by.set(row.sym, row);
      rows.push(row);
    }
    if (!rows.length) return null;
    rows.sort((a, b) => (b.cap || 0) - (a.cap || 0));
    // when many companies have no industry, the groups that could be formed would be arbitrary leftovers
    const untagged = rows.filter((r) => !r.industry).length > 0.1 * rows.length;
    return { fetchedAt: str(u.fetchedAt), minCap: pos(u.minCap) || 3e9, rows, by, groups: new Map(), untagged };
  }

  /** A company's comparison group from the market file: its industry, or its sector when the industry is too small. */
  function universeGroup(u, industry, sector, set) {
    if (!u || u.untagged || (!industry && !sector)) return null;
    const out = set && Array.isArray(set.ex) ? set.ex.filter((x) => typeof x === "string").slice(0, MAX_LEFT_OUT).sort() : [], use = set && set.med ? "median" : "mean";
    const key = industry + "|" + sector + "|" + use + "|" + out.join(",");
    if (u.groups.has(key)) return u.groups.get(key);
    // a group is only as good as its coverage: if under 60% of an industry has estimates yet, decline, so the page can fall back
    const whole = industry ? u.rows.filter((r) => r.industry === industry) : [];
    let rows = whole.filter((r) => num(r.e1)), kind = "industry", label = industry;
    if (whole.length >= MIN_GROUP && rows.length < 0.6 * whole.length) { u.groups.set(key, null); return null; }
    if (rows.length < MIN_GROUP && sector) { rows = u.rows.filter((r) => r.sector === sector && num(r.e1)); kind = "sector"; label = sector; }
    const g = rows.length >= 3 ? cleanPeers({ kind, label, minCap: u.minCap, fetchedAt: u.fetchedAt, rows: rows.map((r) => [r.sym, r.name, r.cap / 1e9, r.price, r.cur, r.e0, r.e1, r.e2, r.n]) }) : null;
    if (g) { g.out = out.filter((x) => g.rows.some((r) => r[0] === x)); g.use = use; }
    u.groups.set(key, g);
    return g;
  }

  /** A basic market block for a company that is in the market file but not in your list's detailed data. */
  function liteMarket(r, asOf) {
    return cleanMarket({ price: r.price, asOf, lite: true, fund: { equity: true, name: r.name, cur: "USD", sector: r.sector, industry: r.industry, mcap: r.cap,
      eps: num(r.e0) && num(r.e1) ? { eps0: r.e0, cur: r.cur, fy1: { avg: r.e1, n: r.n }, fy2: { avg: r.e2 } } : null } });
  }

  /** Best matches for what was typed: exact symbol, then symbols starting with it (largest companies first), then names. */
  function searchTickers(q, u, dir, limit = 8) {
    q = String(q || "").trim().toUpperCase().replace(/\s+/g, " ");
    if (!q) return [];
    const alt = q.replace(/[. ]/g, "-");            // share classes are written BRK-B here, however they are typed
    const starts = (sym) => sym.startsWith(q) || sym.startsWith(alt);
    const out = [], seen = new Set();
    const push = (sym, name, tag) => { if (!seen.has(sym) && out.length < limit) { seen.add(sym); out.push({ sym, name, tag }); } };
    const tagU = (r) => [r.industry, capClass(r.cap) ? capClass(r.cap) + " cap" : ""].filter(Boolean).join(" · ");
    const tagD = (d) => (d[2] === "E" ? "fund (ETF)" : "");
    const rows = u ? u.rows : [], list = Array.isArray(dir) ? dir : [];
    const word = (name) => { const n = name.toUpperCase(); return n.startsWith(q) || n.includes(" " + q); };
    for (const k of [q, alt]) if (u && u.by.has(k)) push(k, u.by.get(k).name, tagU(u.by.get(k)));
    const exact = list.find((d) => d[0] === q || d[0] === alt);
    if (exact) push(exact[0], exact[1], tagD(exact));
    for (const r of rows) if (starts(r.sym)) push(r.sym, r.name, tagU(r));
    for (const d of list) { if (out.length >= limit) break; if (starts(d[0])) push(d[0], d[1], tagD(d)); }
    if (q.length >= 2) {
      for (const r of rows) { if (out.length >= limit) break; if (word(r.name)) push(r.sym, r.name, tagU(r)); }
      for (const d of list) { if (out.length >= limit) break; if (word(d[1])) push(d[0], d[1], tagD(d)); }
    }
    return out;
  }

  /* ------------------------------ long and short setups ------------------------------ */

  const FLAT = 2;            // percentage points treated as "the same"
  const FLAT_PE = 0.03;      // a P/E within 3% of the group's is in line with it
  const CAP_GROWTH = 100;    // one company's growth counts for at most this much in an average
  const CAP_PE = 100;
  const LONG_CAP = [3e9, 10e9], SHORT_CAP = 20e9;
  // Two lines of this dashboard's own, each shown wherever it is used:
  const LOW_GROWTH = 5;        // growth under this is barely above inflation: ahead of a weak group is not the same as growing
  const PEG_MIN_GROWTH = 10;   // under this a PEG mostly measures how small the growth figure is, so it is not carried into a price
  const DAYS_TO_COVER = [15, 20, 30];

  const growth = (now, before) => (num(now) && num(before) && before !== 0 ? ((now - before) / Math.abs(before)) * 100 : null);
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const rel = (a, b) => (!num(a) || !num(b) ? null : a > b + FLAT ? 1 : a < b - FLAT ? -1 : 0);

  function ratios(price, e0, e1, e2, usd = true) {
    const g1 = growth(e1, e0), g2 = growth(e2, e1);
    const pe = (e) => (usd && num(price) && num(e) && e > 0 ? price / e : null);
    const pe1 = pe(e1), pe2 = pe(e2);
    const peg = (p, g) => (num(p) && num(g) && g !== 0 ? p / g : null);
    return { price, e0, e1, e2, g1, g2, pe1, pe2, peg1: peg(pe1, g1), peg2: peg(pe2, g2) };
  }

  /** One stock's own numbers, from its fundamentals block. A loss turning into a profit (or the
   *  reverse) makes percentage growth meaningless, so it is held to 100% either way. */
  function ownNumbers(eps, price, usd = true) {
    if (!eps || !num(eps.eps0) || !eps.fy1 || !num(eps.fy1.avg)) return null;
    const o = ratios(price, eps.eps0, eps.fy1.avg, eps.fy2 ? eps.fy2.avg : null, usd);
    o.flip1 = o.e0 * o.e1 < 0;
    o.flip2 = num(o.e2) && o.e1 * o.e2 < 0;
    if (o.flip1) { o.g1 = clamp(o.g1, -CAP_GROWTH, CAP_GROWTH); o.peg1 = null; }
    if (o.flip2) { o.g2 = clamp(o.g2, -CAP_GROWTH, CAP_GROWTH); o.peg2 = null; }
    o.small = Math.abs(o.e0) < 0.25 || Math.abs(o.e1) < 0.25 || Math.abs(o.g1) > 150 || Math.abs(o.g2 || 0) > 150;   // tiny bases make huge percentages
    return o;
  }

  /** Averages across a peer group: plain means, with single outliers limited. */
  function peerStats(group) {
    if (!group || !Array.isArray(group.rows)) return null;
    const left = new Set(Array.isArray(group.out) ? group.out : []), median = group.use === "median";
    const rows = group.rows.filter((r) => !left.has(r[0])).map(([sym, name, cap, price, cur, e0, e1, e2]) => ({ sym, name, cap, ...ratios(price, e0, e1, e2, cur === "USD") }));
    const stat = (key, lo, hi) => {
      const v = rows.map((r) => r[key]).filter(num);
      if (v.length < 3) return { mean: null, median: null, n: v.length, capped: 0 };
      const s = v.slice().sort((a, b) => a - b), h = s.length >> 1;
      const plain = v.reduce((a, x) => a + clamp(x, lo, hi), 0) / v.length, mid = s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
      // "mean" is the yardstick everything is compared with: the plain average, or the median when that was chosen for this group
      return { mean: median ? mid : plain, plain, median: mid, n: v.length, capped: v.filter((x) => x < lo || x > hi).length };
    };
    const pegs = (key) => { for (const r of rows) if (num(r[key]) && r[key] <= 0) r[key] = null; return stat(key, 0, 10); };
    return { rows, kind: group.kind, label: group.label, minCap: group.minCap, fetchedAt: group.fetchedAt, use: median ? "median" : "mean", word: median ? "median" : "average", left: left.size,
      g1: stat("g1", -CAP_GROWTH, CAP_GROWTH), g2: stat("g2", -CAP_GROWTH, CAP_GROWTH),
      pe1: stat("pe1", 0, CAP_PE), pe2: stat("pe2", 0, CAP_PE), peg1: pegs("peg1"), peg2: pegs("peg2") };
  }

  /** Price = PEG × growth % × EPS, for next year. At a PEG of 1 this is the price if the market
   *  pays one times next year's growth. No answer without positive growth and positive earnings. */
  /** Whether this year's PEG rests on enough growth to be carried into a what-if price. */
  const pegUsable = (o) => !!o && num(o.peg1) && o.peg1 > 0 && num(o.g1) && o.g1 >= PEG_MIN_GROWTH && !o.flip1 && !o.small;
  /** A long profile that fits on paper but only against a weak group, or on little growth of its own. */
  const weakGrowth = (o, s) => !!o && !!s && [o.g1, o.g2].every(num) && (o.g1 < LOW_GROWTH || o.g2 < LOW_GROWTH || (num(s.g1) && s.g1 <= 0) || (num(s.g2) && s.g2 <= 0));
  function pegPrice(o, peg = 1) {
    // growth that only rebounds from a fall this year is a recovery, not a rate the market pays a multiple of
    if (!o || !num(peg) || peg <= 0 || !num(o.g2) || !num(o.e2) || o.g2 <= 0 || o.e2 <= 0 || o.flip2 || (num(o.g1) && o.g1 < 0)) return null;
    return peg * o.g2 * o.e2;
  }

  /** Company guidance beside what analysts expect, each item in its own unit. year: 1 for the fiscal
   *  year in progress, 2 for the next, 0 otherwise. street is null when the two cannot fairly be set
   *  side by side, and `why` says which reason applies:
   *    past      the period has already been reported          year     a year the estimates here do not cover
   *    quarter   a quarter the estimates here do not cover     growth   no growth rate to compare for a quarter's EPS
   *    gaap      as-reported EPS against adjusted estimates    basis    the release does not say which basis, and it is far from analysts
   *    organic   organic or currency-neutral revenue           variant  another adjusted version of a figure already compared
   *    currency  a different currency                          base     last year's figure is not in yet
   *    estimate  no analyst figure                                                                       */
  function guidanceRows(f) {
    const g = f && f.guidance, e = f && f.eps;
    if (!g || g.status !== "found") return [];
    const fye = e ? e.fye : null;
    const last = (f.annual || []).filter((r) => fye && Math.abs(days(r[0], fye)) < 45).pop(), rev0 = last ? last[1] : null;
    const grow = (est, base) => ({ avg: growth(est.avg, base), low: growth(est.low, base), high: growth(est.high, base) });
    // an EPS figure with no basis named is the as-reported one whenever the same release also gives an adjusted figure for that period
    const twin = (it) => it.metric === "eps" && !it.basis && g.items.some((x) => x !== it && x.metric === "eps" && x.horizon === it.horizon && x.periodEnd === it.periodEnd && x.unit === it.unit && x.basis === "adjusted");
    const rows = g.items.map((it) => {
      const mid = num(it.low) && num(it.high) ? (it.low + it.high) / 2 : num(it.low) ? it.low : it.high, basis = twin(it) ? "gaap" : it.basis;
      let n = 0, street = null, why = null;
      if (it.horizon === "year") {
        // the year must end on the company's own year end, a whole number of years on, and must have begun by about the time of the release
        const d = fye ? days(fye, it.periodEnd) : null, k = d === null ? 0 : Math.round(d / 365.25);
        if (d !== null && Math.abs(d - k * 365.25) <= 35 && !(g.filed && days(g.filed, it.periodEnd) > 365 + 100)) n = k;
        if (d !== null && k <= 0 && Math.abs(d - k * 365.25) <= 35) why = "past";
      }
      if (why) { /* already reported */ }
      else if (it.horizon === "quarter") {
        // analysts' own figures for that quarter; growth guidance is measured from the same quarter a year earlier
        const q = (f.qEst || []).find((x) => Math.abs(days(x.end, it.periodEnd)) <= 20), m = (v) => (num(v) ? v / 1e6 : null);
        const ago = (f.quarterly || []).find((x) => Math.abs(days(x[0], it.periodEnd) - 365) <= 20);
        if (!q) why = e && fye && days(it.periodEnd, fye) > 300 ? "past" : "quarter";
        else if (it.metric === "eps") { if (basis === "gaap") why = "gaap"; else if (!e) why = "estimate"; else if (it.cur !== (e.cur || "USD")) why = "currency"; else if (it.unit === "per_share") street = { ...q.eps }; else why = "growth"; }
        else if (basis === "adjusted") why = "organic";
        else if (it.cur !== (f.cur || "USD")) why = "currency";
        else if (it.unit === "millions") street = { avg: m(q.rev.avg), low: m(q.rev.low), high: m(q.rev.high) };
        else if (it.unit === "pct_growth") { if (ago) street = grow(q.rev, ago[1]); else why = "base"; }
      } else if (n !== 1 && n !== 2) why = "year";
      else if (it.metric === "eps") {
        if (basis === "gaap") why = "gaap";
        else if (!e || !e.fy1) why = "estimate";
        else if (it.cur !== (e.cur || "USD")) why = "currency";
        else { const est = n === 1 ? e.fy1 : e.fy2, base = n === 1 ? e.eps0 : e.fy1.avg; street = it.unit === "per_share" ? { avg: est.avg, low: est.low, high: est.high } : it.unit === "pct_growth" ? grow(est, base) : null; }
      } else if (basis === "adjusted") why = "organic";
      else if (it.cur !== (f.cur || "USD")) why = "currency";
      else {
        const est = f.revEst ? f.revEst["fy" + n] : null, base = n === 1 ? rev0 : f.revEst && f.revEst.fy1 ? f.revEst.fy1.avg : null, m = (v) => (num(v) ? v / 1e6 : null);
        if (est && it.unit === "pct_growth" && !num(base)) why = "base";
        else if (est) street = it.unit === "millions" ? { avg: m(est.avg), low: m(est.low), high: m(est.high) } : it.unit === "pct_growth" ? grow(est, base) : null;
      }
      if (street && !num(street.avg)) street = null;
      if (street && !(num(street.low) && num(street.high) && street.low <= street.avg && street.avg <= street.high)) street = { avg: street.avg, low: null, high: null };
      let gap = !street ? null : it.unit === "pct_growth" ? mid - street.avg : street.avg > 0 ? (mid / street.avg - 1) * 100 : null;
      // with no basis named, only a figure close to the analysts' is taken to be on their basis
      if (street && it.metric === "eps" && !basis && num(gap) && Math.abs(gap) > 15) { street = null; gap = null; why = "basis"; }
      return { ...it, basis, year: n, mid, street, gap, why: street ? null : why || "estimate" };
    });
    // several adjusted versions of the same figure (comparable, currency-neutral, ...): only the one nearest the analysts' is set beside them
    const kin = new Map();
    for (const r of rows) if (r.street && r.metric === "eps") { const k = [r.horizon, r.periodEnd, r.unit].join("|"), o = kin.get(k); if (!o || Math.abs(r.gap) < Math.abs(o.gap)) kin.set(k, r); }
    for (const r of rows) if (r.street && r.metric === "eps" && kin.get([r.horizon, r.periodEnd, r.unit].join("|")) !== r) { r.street = null; r.gap = null; r.why = "variant"; }
    const rank = (r) => (r.metric === "eps" ? 0 : 4) + (r.horizon === "year" ? 0 : 2) + (r.horizon === "year" && r.year !== 1 ? 1 : 0) + (r.street ? 0 : 0.5) + (r.why === "past" ? 8 : 0);
    // of several figures of the same kind, the one nearest the analysts' is the one they are tracking
    const near = (r) => (num(r.gap) ? Math.abs(r.gap) : 1e9);
    return rows.map((r, i) => [rank(r), near(r), i, r]).sort((x, y) => x[0] - y[0] || x[1] - y[1] || x[2] - y[2]).map((x) => x[3]);
  }

  /** Whether the guidance on file is too old to lean on: its release is more than about four months
   *  old, or every period it covers has ended. A newer release has then not been read. */
  function guidanceStale(f, todayIso) {
    const g = f && f.guidance;
    if (!g || !isIso(todayIso)) return false;
    if (g.filed && days(g.filed, todayIso) > 135) return true;
    return g.items.length > 0 && g.items.every((it) => days(it.periodEnd, todayIso) > 45);
  }

  /** Which way the guidance moved, if it says so plainly: the year's EPS figure leads, and no other
   *  figure in the release may have moved the other way. */
  function guidanceLean(rows) {
    const head = rows && rows[0];
    if (!head || head.metric !== "eps" || head.horizon !== "year" || head.why === "past") return 0;
    const dir = head.action === "raised" ? 1 : head.action === "lowered" ? -1 : 0;
    return dir && !rows.some((r) => r.action === (dir > 0 ? "lowered" : "raised")) ? dir : 0;
  }

  /** What a company's own EPS forecast for the year in progress does to the price if today's PEG
   *  holds: price = PEG × growth to the forecast × the forecast. Null unless everything is positive. */
  function guidancePrice(row, o) {
    // a floor or a ceiling is not a forecast of where earnings land, and a PEG built on little growth is not carried forward
    if (!row || !o || row.metric !== "eps" || row.year !== 1 || row.basis === "gaap" || !row.street || row.form === "floor" || row.form === "ceiling" || !num(o.e0) || o.e0 <= 0 || !pegUsable(o)) return null;
    const eps = row.unit === "per_share" ? row.mid : row.unit === "pct_growth" ? o.e0 * (1 + row.mid / 100) : null, g = growth(eps, o.e0);
    return num(eps) && eps > 0 && num(g) && g > 0 ? { eps, g, peg: o.peg1, price: o.peg1 * g * eps } : null;
  }

  /** What is known about dividends falling due by a date. "none" only when the company's dividend
   *  history was loaded and is empty: a figure that is missing is never read as "pays nothing". */
  function dividendState(m, by, todayIso) {
    const f = m && m.fund, d = f && f.div;
    if (!m) return { state: "unknown", date: null, why: "no data for this ticker here" };
    if (f && f.equity === false) return { state: "unknown", date: null, why: "a fund: its payments are not loaded" };
    if (m.lite || !d || !d.known) return { state: "unknown", date: null, why: "dividend data not loaded" };
    const last = d.recent.length ? d.recent[d.recent.length - 1] : null;
    if (!num(d.rate) && !(last && days(last[0], todayIso) <= 400)) return { state: "none", date: null, why: "pays none" };
    const ex = isIso(m.exDiv) && m.exDiv >= todayIso ? m.exDiv : null;
    if (!ex) return { state: "unknown", date: null, why: "pays one; next date not known" };
    return ex > by ? { state: "after", date: ex, why: `next due ${ex}, after the trade` } : { state: "due", date: ex, why: `due ${ex}` };
  }

  /** The price that keeps this year's P/E on next year's earnings. */
  const holdPrice = (o) => (o && num(o.pe1) && num(o.e2) && o.e2 > 0 ? o.pe1 * o.e2 : null);

  /** How much of the fiscal year in progress has gone. With little of it left, next year's numbers
   *  carry more of the weight; past its end the year is finished and waiting for its report. */
  function yearProgress(fye, todayIso) {
    if (!isIso(fye) || !isIso(todayIso)) return null;
    const d = days(fye, todayIso);
    return d < 0 || d > 800 ? null : { frac: Math.min(1, d / 365.25), months: Math.min(12, Math.floor(d / 30.4375)), ended: d >= 365 };
  }

  const PROFILES = {
    long: {
      1: ["Speeding up, ahead of its group", "fits"], 2: ["Steady, ahead of its group", "fits"], 3: ["Slowing, still ahead of its group", "fits"],
      4: ["No faster than its group", "no"], 5: ["Catching up to its group", "no"], 6: ["Growing, but behind its group", "no"], 7: ["Shrinking, then still behind", "no"],
      8: ["Turnaround", "risky"], 9: ["Turnaround from a loss", "risky"], 10: ["Losing money", "no"], 11: ["Growth ends next year", "no"], 12: ["Shrinking both years", "no"], 13: ["Falls behind its group next year", "no"],
    },
    short: {
      1: ["Shrinking faster each year", "fits"], 2: ["Shrinking, but by less", "fits"], 3: ["Flat, then shrinking", "fits"], 4: ["Growing, then flat or shrinking", "fits"],
      5: ["Shrinking, then recovering", "risky"], 6: ["Growing, but behind its group", "no"], 7: ["As good as its group", "no"],
      8: ["Loss, then recovering", "risky"], 9: ["Loss, shrinking by less", "risky"], 10: ["Loss, getting worse", "risky"], 11: ["Loss, already improving", "no"], 12: ["Ahead now, behind next year", "no"], 13: ["Behind now, level or ahead next year", "no"],
    },
  };

  /** Which of the long growth profiles this is (1 best). o: own numbers, s: group averages. */
  function longProfile(o, s) {
    const { e1, g1, g2 } = o, r1 = rel(g1, s.g1), r2 = rel(g2, s.g2);
    if (r1 === null || r2 === null) return null;
    if (e1 <= 0) return g2 > 0 && r2 >= 0 ? 9 : 10;
    if (g1 > 0 && g2 > 0) {
      if (r1 > 0 && r2 > 0) return g2 > g1 + FLAT ? 1 : g2 >= g1 - FLAT ? 2 : 3;
      if (r1 < 0) return r2 >= 0 ? 5 : 6;
      return r2 > 0 ? 5 : r2 === 0 ? 4 : 13;
    }
    if (g1 <= 0 && g2 > 0) return r2 >= 0 ? 8 : 7;
    return g1 > 0 ? 11 : 12;
  }

  /** Which of the short growth profiles this is. Not the mirror image of the long list. */
  function shortProfile(o, s) {
    const { e1, g1, g2 } = o, r1 = rel(g1, s.g1), r2 = rel(g2, s.g2);
    if (r1 === null || r2 === null) return null;
    if (e1 <= 0) return g1 >= 0 ? 11 : g2 > 0 ? 8 : g2 > g1 ? 9 : 10;
    if (r1 >= 0) return r2 >= 0 ? 7 : 12;
    if (r2 >= 0) return 13;
    if (g1 < -FLAT) return g2 < g1 - FLAT ? 1 : g2 < -FLAT ? 2 : 5;
    if (g1 <= FLAT) return g2 < -FLAT ? 3 : 6;
    return g2 <= FLAT ? 4 : 6;
  }

  /* ------------------------------ one industry, screened ------------------------------ */

  // The order a group is worked through. Long: what the market pays most for first (P/E against the
  // group, this year then next), then whether growth explains it, then size. Short: size first, then
  // a discount in both years, then growth that is behind the group and turning down.
  const LONG_STEPS = [["pe1", "P/E above the group this year"], ["pe2", "and next year"], ["eg", "ahead of the group in both years"], ["size", "no bigger than about $10B"]];
  const SHORT_STEPS = [["size", "$20B or more"], ["pe", "P/E below the group in both years"], ["eg", "growth behind the group, and falling or flat"]];

  /** A whole comparison group as the screen shows it: every company's six figures beside the group's
   *  averages, where it ranks, how far it gets through the long and the short filters, and how many
   *  companies survive each step. opts.exclude: symbols left out of the averages (a figure that skews
   *  them); opts.median: compare with the median instead of the plain average. */
  /** Whether the group's P/E falls next year, on the companies that have one in both years: with any
   *  others in, it can rise or fall only because the list of companies changed. */
  function peFalls(rows, ex) {
    const both = rows.filter((r) => !ex.has(r.sym) && r.o && num(r.o.pe1) && num(r.o.pe2));
    if (both.length < 3) return null;
    const m = (k) => both.reduce((a, r) => a + clamp(r.o[k], 0, CAP_PE), 0) / both.length;
    return m("pe2") < m("pe1");
  }
  function screenGroup(group, opts = {}) {
    if (!group || !Array.isArray(group.rows) || !group.rows.length) return null;
    const ex = new Set(Array.isArray(opts.exclude) ? opts.exclude : Array.isArray(group.out) ? group.out : []), med = opts.median !== undefined ? !!opts.median : group.use === "median";
    const stats = peerStats({ ...group, out: [...ex], use: med ? "median" : "mean" });
    const pick = (k) => { const v = stats && stats[k] ? stats[k].mean : null; return num(v) ? v : null; };
    const avg = { g1: pick("g1"), g2: pick("g2"), pe1: pick("pe1"), pe2: pick("pe2"), peg1: pick("peg1"), peg2: pick("peg2") };
    const above = (v, a) => num(v) && num(a) && v > a * (1 + FLAT_PE), below = (v, a) => num(v) && num(a) && v < a * (1 - FLAT_PE);
    const held = (v) => (num(v) ? clamp(v, -CAP_GROWTH, CAP_GROWTH) : v);        // compared on the same footing as it is averaged
    const rows = group.rows.map(([sym, name, capB, price, cur, e0, e1, e2, analysts]) => {
      const cap = num(capB) && capB > 0 ? capB * 1e9 : null, usd = cur === "USD";
      let o = num(e0) && num(e1) ? ownNumbers({ eps0: e0, fy1: { avg: e1 }, fy2: { avg: num(e2) ? e2 : null } }, price, usd) : null;
      if (!o && num(e1)) {      // no last-year figure: it still feeds the group's P/E and next-year averages, so it must be seen, ranked and removable
        o = { ...ratios(price, null, e1, num(e2) ? e2 : null, usd), partial: true, flip1: false, flip2: num(e2) && e1 * e2 < 0, small: Math.abs(e1) < 0.25 };
        if (o.flip2) { o.g2 = clamp(o.g2, -CAP_GROWTH, CAP_GROWTH); o.peg2 = null; }
      }
      const r = { sym, name, cap, size: capClass(cap), price, cur, analysts: num(analysts) ? analysts : null, out: ex.has(sym), o, lp: null, sp: null, long: 0, short: 0, checks: {} };
      if (!o) return r;
      const ready = num(o.g1) && num(o.g2) && num(avg.g1) && num(avg.g2);
      r.lp = ready ? longProfile(o, avg) : null;
      r.sp = ready ? shortProfile(o, avg) : null;
      const c = r.checks, L = [above(o.pe1, avg.pe1), above(o.pe2, avg.pe2), rel(held(o.g1), avg.g1) > 0 && rel(held(o.g2), avg.g2) > 0, num(cap) && cap <= LONG_CAP[1]];
      // what cannot be measured (no price in dollars, no last-year figure, no size) is not the same as failing
      const can = { long_pe1: [o.pe1, avg.pe1], long_pe2: [o.pe2, avg.pe2], long_eg: [o.g1, o.g2, avg.g1, avg.g2], long_size: [cap], short_size: [cap], short_pe: [o.pe1, o.pe2, avg.pe1, avg.pe2], short_eg: [o.g1, o.g2, avg.g1, avg.g2] };
      r.unknown = Object.fromEntries(Object.entries(can).map(([k, v]) => [k, !v.every(num)]));
      r.weak = weakGrowth(o, avg);
      r.odd = !!(o.small || o.flip1 || o.flip2);
      const S = [num(cap) && cap >= SHORT_CAP, below(o.pe1, avg.pe1) && below(o.pe2, avg.pe2), !!r.sp && PROFILES.short[r.sp][1] === "fits"];
      LONG_STEPS.forEach(([id], i) => { c["long_" + id] = L[i]; });
      SHORT_STEPS.forEach(([id], i) => { c["short_" + id] = S[i]; });
      while (r.long < L.length && L[r.long]) r.long++;
      while (r.short < S.length && S[r.short]) r.short++;
      // what a survivor is then looked at for; none of these removes a name
      c.peg = num(o.peg1) && num(o.peg2) ? o.peg1 > 1 && o.peg2 > 1 : null;             // above 1 in both years confirms the P/E message
      c.faster = num(o.g1) && num(o.g2) ? o.g2 > o.g1 + FLAT : null;                    // growth speeding up
      c.peFalls = num(o.pe1) && num(o.pe2) ? o.pe2 < o.pe1 : null;                      // its own P/E falls as earnings grow (rises as they fall)
      c.grows = num(o.g1) && num(o.g2) ? o.g1 > 0 && o.g2 > 0 : null;
      return r;
    });
    const rank = (key) => { const v = rows.filter((r) => r.o && num(r.o[key])).sort((a, b) => b.o[key] - a.o[key]); v.forEach((r, i) => { (r.rank = r.rank || {})[key] = i + 1; }); return v.length; };
    const ranked = { pe1: rank("pe1"), g1: rank("g1"), g2: rank("g2") };
    rows.filter((r) => num(r.cap)).sort((a, b) => b.cap - a.cap).forEach((r, i) => { (r.rank = r.rank || {}).cap = i + 1; });
    const withEst = rows.filter((r) => r.o).length;
    const funnel = (steps, key) => [{ id: "all", label: "companies with estimates", n: withEst }, ...steps.map(([id, label], i) => ({ id, label, n: rows.filter((r) => r[key] > i).length }))];
    return { label: group.label, kind: group.kind, minCap: group.minCap, fetchedAt: group.fetchedAt, n: rows.length, withEst, excluded: rows.filter((r) => r.out).length, median: med, avg, stats, ranked, rows,
      // the group's own direction: growth speeding up is a tailwind; a P/E that falls next year means its earnings are rising
      backdrop: { growthRising: num(avg.g1) && num(avg.g2) ? avg.g1 > 0 && avg.g2 > avg.g1 + FLAT : null, recovering: num(avg.g1) && num(avg.g2) ? avg.g1 <= 0 && avg.g2 > 0 : null, peFalling: peFalls(rows, ex), shrinking: num(avg.g1) && num(avg.g2) ? avg.g1 < 0 && avg.g2 < 0 : null },
      funnel: { long: funnel(LONG_STEPS, "long"), short: funnel(SHORT_STEPS, "short") } };
  }

  /** How far a fallen stock is down its slide: too late once it has been half or more below its
   *  three-year high (a later bounce is the turnaround phase), too early while it still holds
   *  above its 200-day average, otherwise in the window. */
  function slide(weekly, price, sma200) {
    if (!Array.isArray(weekly) || weekly.length < 60 || !num(price)) return null;
    const w = weekly.slice(-156), peak = Math.max(...w, price), at = w.lastIndexOf(peak);
    const after = at >= 0 ? [...w.slice(at), price] : [price], low = Math.min(...after), lowAt = at >= 0 ? at + after.indexOf(low) : w.length - 1;
    const drop = (price / peak - 1) * 100, worst = (low / peak - 1) * 100, off = weekly.length - w.length;
    return { peak, drop, worst, low, at: at + off, lowAt: Math.min(lowAt, w.length - 1) + off, stage: worst <= -50 ? "late" : num(sma200) && price >= sma200 ? "early" : "window" };
  }

  /** For, against or context for each part of a setup. s holds plain averages. */
  function setupMarks(dir, o, s, x) {
    const L = dir === "long", m = {}, tri = (v, yes, no) => (v === yes ? "for" : v === no ? "against" : "context");
    const p = L ? longProfile(o, s) : shortProfile(o, s);
    // profiles 11 to 13 are this dashboard's names for combinations outside the ten usual ones: context, not a verdict.
    // A long that only beats a weak group, or grows very little itself, is context too.
    m.profile = p === null || p > 10 ? "context" : L && PROFILES.long[p][1] === "fits" && weakGrowth(o, s) ? "context" : { fits: "for", risky: "context", no: "against" }[PROFILES[dir][p][1]];
    const egMark = (g, sg) => { const r = rel(g, sg), k = tri(r, L ? 1 : -1, L ? -1 : 1); return L && k === "for" && !(g > 0) ? "context" : k; };   // shrinking less than the group is not growth
    m.eg1 = egMark(o.g1, s.g1);
    m.eg2 = egMark(o.g2, s.g2);
    // when earnings shrink in both years, "by less" is neither a long's speeding up nor against a short
    const both = num(o.g1) && num(o.g2) && o.g1 < 0 && o.g2 < 0, r12 = rel(o.g2, o.g1);
    m.seq = both ? (!L && r12 < 0 ? "for" : "context") : tri(r12, L ? 1 : -1, L ? -1 : 1);
    m.tail = !num(s.g1) || !num(s.g2) ? "context" : L ? (s.g2 <= 0 ? "against" : s.g1 <= 0 ? "context" : tri(rel(s.g2, s.g1), 1, -1)) : s.g2 > 0 ? "for" : "context";
    const pes = [o.pe1, o.pe2, s.pe1, s.pe2].every(num);
    const hi = 1 + FLAT_PE, lo = 1 - FLAT_PE;
    const above = pes && o.pe1 > s.pe1 * hi && o.pe2 > s.pe2 * hi, below = pes && o.pe1 < s.pe1 * lo && o.pe2 < s.pe2 * lo;
    m.pe = !pes ? "context" : L ? (above && o.pe2 < o.pe1 ? "for" : below ? "against" : "context") : below && o.pe2 > o.pe1 ? "for" : above ? "against" : "context";
    m.peg = L ? (num(o.peg1) && num(o.peg2) && o.peg1 > 1 && o.peg2 > 1 ? "for" : "context") : num(o.peg1) && o.peg1 > 0 && num(o.g2) && o.g2 < 0 ? "for" : "context";
    m.est = !num(x.estChange) ? "context" : tri(x.estChange > 1 ? 1 : x.estChange < -1 ? -1 : 0, L ? 1 : -1, L ? -1 : 1);
    m.cap = !num(x.cap) ? "context" : L ? (x.cap >= LONG_CAP[0] && x.cap <= LONG_CAP[1] ? "for" : "against") : x.cap >= SHORT_CAP ? "for" : "against";
    m.slide = L || !x.slide ? "context" : x.slide.stage === "window" ? "for" : "against";
    // a head-check for a short, never a source of ideas: for a long it is only context
    m.cover = L || !num(x.days) ? "context" : x.days >= DAYS_TO_COVER[0] ? "against" : "context";
    m.div = "context";
    return { profile: p, marks: m };
  }

  /* ------------------------------ the macro checklist's private records ------------------------------ */

  // c: how often (W, M, Q); reads: what the owner can record. Nothing here is computed or scored.
  const SURVEY_READS = { rising: "Rising, above 50", peak: "Declining from a peak", below: "Below 50", trough: "Turning up from a trough" };
  const CHECKS = {
    fed: { c: "W", reads: { pre: "Pre-emptive", re: "Reactive" } },
    real: { c: "W", reads: { cheap: "Cheap money", dear: "Expensive money" } },
    curve: { c: "W", reads: { normal: "Normal", toinv: "Flat, toward inversion", tosteep: "Flat, toward steepening", inverted: "Inverted" } },
    credit: { c: "W", reads: { calm: "Calm", widening: "Widening", blowout: "Blowing out", easing: "Coming back in" } },
    vix: { c: "W", reads: { low: "Low", rising: "Rising", high: "High", falling: "Falling" } },
    m2: { c: "M", reads: { fits: "Consistent", odds: "At odds" } },
    ismM: { c: "M", reads: SURVEY_READS }, ismS: { c: "M", reads: SURVEY_READS },
    both: { c: "M", reads: { mfg: "Manufacturing leading", svc: "Services leading", same: "Moving together" } },
    cons: { c: "M", reads: { strong: "Strong long lean", long: "Long lean", short: "Short lean", context: "Needs context" } },
    house: { c: "Q", reads: {} },
  };
  const VIEW = { gdp: ["upfast", "upslow", "down"], earn: ["up", "down"], mkt: ["up", "down"], vol: ["up", "down"], liq: ["more", "less"], loop: [1, 2, 3, 4] };
  const SURVEYS = { ismM: ["pmi", "no", "inv", "prod", "emp", "sd", "ci", "prices", "backlog", "exp", "imp"], ismS: ["pmi", "ba", "no", "emp", "sd", "backlog"], umich: ["ics", "ice", "icc"] };
  const SURVEY_MAX = 150, SURVEY_MONTHS = 1500;
  const CHECK_FIELDS = ["read", "note"], VIEW_FIELDS = [...Object.keys(VIEW), "undo"];
  /** When a field of a record was last set or cleared. A record without per-field stamps was
   *  saved whole, so everything in it, and everything missing from it, dates from then. */
  const fieldStamp = (r, f) => (!r ? 0 : r.s && typeof r.s === "object" ? (num(r.s[f]) ? r.s[f] : r[f] !== undefined ? 1 : 0) : r.u || 0);
  /** Two copies of one record, field by field: what was set or cleared last wins, so two open windows never undo each other. */
  function mergeRec(a, b, fields) {
    if (!a || !b) return a || b;
    const hi = (b.u || 0) > (a.u || 0) ? b : a, out = { ...hi }, s = {};
    for (const f of fields) {
      const x = fieldStamp(a, f), y = fieldStamp(b, f), src = y > x ? b : x > y ? a : hi;
      delete out[f];
      if (src[f] !== undefined) out[f] = src[f];
      if (Math.max(x, y)) s[f] = Math.max(x, y);
    }
    delete out.s;
    return Object.keys(s).length ? { ...out, s } : out;
  }
  const mergeAll = (a, b, fields) => { const out = { ...(a || {}) }; for (const [k, v] of Object.entries(b || {})) out[k] = Object.hasOwn(out, k) ? mergeRec(out[k], v, fields) : v; return out; };

  /* ------------------------------ journal merge ------------------------------ */

  /** Combine two copies of the journal. For each trade the most recently changed copy wins,
   *  and a deletion wins over older edits. */
  function merge(a, b) {
    const gone = { ...(a.gone || {}) };
    for (const [id, t] of Object.entries(b.gone || {})) gone[id] = Math.max(gone[id] || 0, t);
    const by = new Map();
    for (const t of [...(a.trades || []), ...(b.trades || [])]) {
      const o = by.get(t.id);
      if (!o || (t.u || 0) > (o.u || 0)) by.set(t.id, t);
    }
    const trades = [...by.values()].filter((t) => !(gone[t.id] >= (t.u || 0)));
    trades.sort((x, y) => (x.created < y.created ? -1 : x.created > y.created ? 1 : x.id < y.id ? -1 : 1));
    const sa = a.settings || {}, sb = b.settings || {};
    // your list of tickers: the most recent add or remove of each one wins
    const watch = { ...(a.watch || {}) };
    for (const [k, w] of Object.entries(b.watch || {})) if (!watch[k] || (w.u || 0) > (watch[k].u || 0)) watch[k] = w;
    // how each group's averages are worked out (companies left out, median): the latest choice per group wins
    const groups = { ...(a.groups || {}) };
    for (const [k, g] of Object.entries(b.groups || {})) if (!groups[k] || (g.u || 0) > (groups[k].u || 0)) groups[k] = g;
    // your macro calls are a log: every entry from either copy is kept, and a withdrawal sticks
    const calls = new Map();
    for (const c of [...(a.calls || []), ...(b.calls || [])]) { const o = calls.get(c.u); if (!o || (c.x && !o.x)) calls.set(c.u, c); }
    // the checklist: the latest record of each row, of the view, and of each survey month wins
    const surveys = {};
    for (const k of Object.keys(SURVEYS)) { const m = mergeAll((a.surveys || {})[k], (b.surveys || {})[k], SURVEYS[k]); if (Object.keys(m).length) surveys[k] = m; }
    return { v: 1, settings: (sb.u || 0) > (sa.u || 0) ? sb : sa, trades, gone, watch, groups, calls: [...calls.values()].sort((x, y) => x.u - y.u).slice(-400),
      checks: mergeAll(a.checks, b.checks, CHECK_FIELDS), view: mergeRec(a.view, b.view, VIEW_FIELDS) || { u: 0 }, surveys };
  }

  return {
    num, days, addDays, cdf, option, solveVol, volAt, legValue, unitValue, unitAt, multOf, STRUCTURES, defaultStrikes, strikesOk, nearest,
    expiryProfit, limits, breakevens, riskPerUnit, capitalPerUnit, planProblems, rewardRisk, typicalMove,
    openQty, openedQty, avgPx, fees, profit, opened, closed, rMultiple, openRisk,
    cleanMarket, cleanFund, cleanPeers, cleanGuidance, periodAgrees, guidanceRows, guidancePrice, guidanceStale, guidanceLean, isIso, capClass, cleanUniverse, universeGroup, liteMarket, searchTickers,
    FLAT, FLAT_PE, CAP_GROWTH, CAP_PE, LONG_CAP, SHORT_CAP, DAYS_TO_COVER, PROFILES, growth, rel, ratios, ownNumbers, dividendState, pegPrice, pegUsable, weakGrowth, LOW_GROWTH, PEG_MIN_GROWTH, holdPrice, yearProgress, peerStats, MAX_LEFT_OUT, longProfile, shortProfile, slide, setupMarks, screenGroup, LONG_STEPS, SHORT_STEPS,
    CHECKS, CHECK_FIELDS, VIEW, VIEW_FIELDS, SURVEYS, fieldStamp, mergeRec, SURVEY_MAX, SURVEY_MONTHS,
    weekdays, HORIZON, race, raceVerdict, ideaTicks, exposures, bookChecks, correlation, ruleChecks, maxUnits, bootstrap, trackStats, merge,
  };
})();
