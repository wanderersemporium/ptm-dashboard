/* PTM trade workflow — calculations only (no page code), so they can be tested alone. */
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
    return { v: 1, settings: (sb.u || 0) > (sa.u || 0) ? sb : sa, trades, gone };
  }

  return {
    num, days, addDays, cdf, option, solveVol, volAt, legValue, unitValue, unitAt, multOf, STRUCTURES, defaultStrikes, strikesOk, nearest,
    expiryProfit, limits, breakevens, riskPerUnit, capitalPerUnit, planProblems, rewardRisk, typicalMove,
    openQty, openedQty, avgPx, fees, profit, opened, closed, rMultiple, openRisk,
    exposures, correlation, ruleChecks, maxUnits, bootstrap, trackStats, merge,
  };
})();
