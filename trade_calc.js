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
    out.div = { rate: pos(d.rate), payout: nn(d.payout), recent: pairs(d.recent, pos) };
    out.target = pos(t.mean) ? { low: pos(t.low), mean: t.mean, median: pos(t.median), high: pos(t.high), n: nn(t.n) || 0 } : null;
    out.weekly = isIso(w.start) && Array.isArray(w.v) && w.v.length > 60 && Array.from(w.v).every(pos) ? { start: w.start, v: w.v } : null;
    return out;
  }

  /** One ticker's market block with every field present and well-formed, or null without a price. */
  function cleanMarket(m) {
    m = obj(m);
    if (!pos(m.price)) return null;
    const out = { price: m.price, asOf: isIso(m.asOf) ? m.asOf : "", exDiv: isIso(m.exDiv) ? m.exDiv : null, closes: Array.from(arr(m.closes), pos) };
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
      .map((r) => [r[0], str(r[1]) || r[0], nn(r[2]), pos(r[3]), str(r[4]) || "USD", nn(r[5]), nn(r[6]), nn(r[7])]);
    return rows.length ? { kind: g.kind === "sector" ? "sector" : "industry", label: str(g.label) || "its group", minCap: pos(g.minCap) || 3e9, fetchedAt: str(g.fetchedAt), rows } : null;
  }

  /* ------------------------------ long and short setups ------------------------------ */

  const FLAT = 2;            // percentage points treated as "the same"
  const FLAT_PE = 0.03;      // a P/E within 3% of the group's is in line with it
  const CAP_GROWTH = 100;    // one company's growth counts for at most this much in an average
  const CAP_PE = 100;
  const LONG_CAP = [3e9, 10e9], SHORT_CAP = 20e9;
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

  /** Averages across a peer group: plain means, as taught, with single outliers limited. */
  function peerStats(group) {
    if (!group || !Array.isArray(group.rows)) return null;
    const rows = group.rows.map(([sym, name, cap, price, cur, e0, e1, e2]) => ({ sym, name, cap, ...ratios(price, e0, e1, e2, cur === "USD") }));
    const stat = (key, lo, hi) => {
      const v = rows.map((r) => r[key]).filter(num);
      if (v.length < 3) return { mean: null, median: null, n: v.length, capped: 0 };
      const s = v.slice().sort((a, b) => a - b), h = s.length >> 1;
      return { mean: v.reduce((a, x) => a + clamp(x, lo, hi), 0) / v.length, median: s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2, n: v.length, capped: v.filter((x) => x < lo || x > hi).length };
    };
    const pegs = (key) => { for (const r of rows) if (num(r[key]) && r[key] <= 0) r[key] = null; return stat(key, 0, 10); };
    return { rows, kind: group.kind, label: group.label, minCap: group.minCap, fetchedAt: group.fetchedAt,
      g1: stat("g1", -CAP_GROWTH, CAP_GROWTH), g2: stat("g2", -CAP_GROWTH, CAP_GROWTH),
      pe1: stat("pe1", 0, CAP_PE), pe2: stat("pe2", 0, CAP_PE), peg1: pegs("peg1"), peg2: pegs("peg2") };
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
    m.profile = p === null ? "context" : { fits: "for", risky: "context", no: "against" }[PROFILES[dir][p][1]];
    m.eg1 = tri(rel(o.g1, s.g1), L ? 1 : -1, L ? -1 : 1);
    m.eg2 = tri(rel(o.g2, s.g2), L ? 1 : -1, L ? -1 : 1);
    m.seq = tri(rel(o.g2, o.g1), L ? 1 : -1, L ? -1 : 1);
    m.tail = !num(s.g1) || !num(s.g2) ? "context" : L ? (s.g2 <= 0 ? "against" : tri(rel(s.g2, s.g1), 1, -1)) : s.g2 > 0 ? "for" : "context";
    const pes = [o.pe1, o.pe2, s.pe1, s.pe2].every(num);
    const hi = 1 + FLAT_PE, lo = 1 - FLAT_PE;
    const above = pes && o.pe1 > s.pe1 * hi && o.pe2 > s.pe2 * hi, below = pes && o.pe1 < s.pe1 * lo && o.pe2 < s.pe2 * lo;
    m.pe = !pes ? "context" : L ? (above && o.pe2 < o.pe1 ? "for" : below ? "against" : "context") : below && o.pe2 > o.pe1 ? "for" : above ? "against" : "context";
    m.peg = L ? (num(o.peg1) && num(o.peg2) && o.peg1 > 1 && o.peg2 > 1 ? "for" : "context") : num(o.peg1) && o.peg1 > 0 && num(o.g2) && o.g2 < 0 ? "for" : "context";
    m.est = !num(x.estChange) ? "context" : tri(x.estChange > 1 ? 1 : x.estChange < -1 ? -1 : 0, L ? 1 : -1, L ? -1 : 1);
    m.cap = !num(x.cap) ? "context" : L ? (x.cap >= LONG_CAP[0] && x.cap <= LONG_CAP[1] ? "for" : "against") : x.cap >= SHORT_CAP ? "for" : "against";
    m.slide = L || !x.slide ? "context" : x.slide.stage === "window" ? "for" : "against";
    m.cover = L || !num(x.days) ? "context" : x.days >= DAYS_TO_COVER[0] ? "against" : "context";
    m.div = "context";
    return { profile: p, marks: m };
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
    cleanMarket, cleanFund, cleanPeers, isIso,
    FLAT, CAP_GROWTH, CAP_PE, LONG_CAP, SHORT_CAP, DAYS_TO_COVER, PROFILES, growth, rel, ratios, ownNumbers, peerStats, longProfile, shortProfile, slide, setupMarks,
    exposures, correlation, ruleChecks, maxUnits, bootstrap, trackStats, merge,
  };
})();
