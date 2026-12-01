/* The macro checklist: one row per check, in order, each with a miniature, its reading, the owner's own read, and the
   full picture when opened. Draws only: numbers come from data.json's `macro` block through macro_calc.js, and
   everything the owner records is private, kept with the trade journal by trade.js. Nothing here sets the call.
   What is typed survives every redraw: the form, the note and the read buttons of a row are made once and only their
   contents are updated; pictures are redrawn beside them. */
"use strict";

const MACRO = (() => {
  const { num } = MC;
  const { frame, pathOf, legendRow, spread } = TW.ui;
  const A = "var(--series-1)", B = "var(--series-2)", C3 = "var(--series-3)", MUTED = "var(--muted)", INK = "var(--ink)", INK2 = "var(--ink-2)", UP = "var(--div-pos)", DOWN = "var(--div-neg)", BASE = "var(--baseline)";
  const T = (d) => Date.parse(d.length === 7 ? d + "-01" : d);
  const sgn = (v, d = 2, suf = "") => (num(v) ? (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v).toFixed(d) + suf : "—");
  const pc = (v, d = 2) => (num(v) ? (v < 0 ? "−" : "") + Math.abs(v).toFixed(d) + "%" : "—");
  const mon = (m) => (m ? new Date(m.slice(0, 7) + "-15T12:00:00Z").toLocaleString("en-US", { month: "short", year: "numeric", timeZone: "UTC" }) : "—");
  const day = (d) => (d ? new Date(d + "T12:00:00Z").toLocaleString("en-US", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "—");
  const quarter = (m) => `Q${Math.floor((+m.slice(5, 7) - 1) / 3) + 1} ${m.slice(0, 4)}`;
  const many = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
  const txt = (svg, s, x, y, o) => { const t = TW.ui.txt(svg, s, x, y, o); t.style.stroke = "var(--surface)"; t.style.strokeWidth = "3.5px"; t.style.paintOrder = "stroke"; t.style.strokeLinejoin = "round"; return t; };
  const line = (svg, x1, y1, x2, y2, o = {}) => { const l = svgEl("line", { x1, y1, x2, y2, "stroke-width": o.w || 1, ...(o.dash ? { "stroke-dasharray": o.dash } : {}) }); l.style.stroke = o.c || "var(--grid)"; svg.append(l); return l; };
  const rect = (svg, x, y, w, h, c, o = {}) => { const r = svgEl("rect", { x, y, width: Math.max(0, w), height: Math.max(0, h), rx: o.r ?? 2 }); r.style.fill = c; if (o.op) r.style.fillOpacity = o.op; if (o.stroke) { r.style.stroke = o.stroke; } svg.append(r); return r; };
  const dot = (svg, x, y, r, c, o = {}) => { const q = svgEl("circle", { cx: x, cy: y, r }); q.style.fill = o.hollow ? "var(--surface)" : c; q.style.stroke = o.hollow ? c : "var(--surface)"; q.setAttribute("stroke-width", 2); svg.append(q); return q; };
  const path = (svg, pts, c, w = 2, dash) => { const p = svgEl("path", { d: pathOf(pts), fill: "none", "stroke-width": w, "stroke-linejoin": "round", "stroke-linecap": "round", ...(dash ? { "stroke-dasharray": dash } : {}) }); p.style.stroke = c; svg.append(p); return p; };
  const tip = (node, title, rows) => { node.addEventListener("pointermove", (e) => tooltip.show(ttRows(title, rows.map(([label, value, color]) => ({ label, value, color: color || MUTED }))), e.clientX, e.clientY)); node.addEventListener("pointerleave", () => tooltip.hide()); };
  const art = (host, H, aria, draw) => { const w = el("div", "chart-wrap"); w.setAttribute("role", "img"); w.setAttribute("aria-label", aria); host.append(w); responsiveMount(w, (W) => { const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H }); draw(svg, W); return svg; }); };
  const btn = (label, fn, pressed) => { const b = el("button", "ghost-btn", label); b.type = "button"; if (pressed !== undefined) b.setAttribute("aria-pressed", String(pressed)); b.addEventListener("click", fn); return b; };
  const part = (host, title, tag) => { const h = el("h4", "mc-part", title); if (tag) h.append(el("span", "mc-tag", tag)); host.append(h); return h; };
  const cap = (host, text) => host.append(el("p", "meta mc-cap", text));
  const OWN = "this dashboard’s own";

  /* ================================ drawing ================================ */

  /** A dated picture: lines or bars, zone bands, dashed levels, thick segments, marked points. */
  function plot(host, o) {
    const H = o.h || 190;
    let S = o.series.map((s) => ({ ...s, pts: s.pts.map((p) => [T(p[0]), p[1], p[0]]) })).filter((s) => s.pts.length);
    const t1 = o.t1 ? T(o.t1) : Math.max(...S.map((s) => s.pts[s.pts.length - 1][0])), t0 = o.t0 ? T(o.t0) : Math.min(...S.map((s) => s.pts[0][0]));
    S = S.map((s) => ({ ...s, pts: s.pts.filter((p) => p[0] >= t0 && p[0] <= t1) })).filter((s) => s.pts.length);
    if (!S.length) { host.append(el("p", "meta", o.empty || "Nothing was published by this date.")); return; }
    const vals = S.flatMap((s) => s.pts.map((p) => p[1])).concat((o.levels || []).filter((l) => l.keep).map((l) => l.v), o.include || []);
    let lo = Math.min(...vals), hi = Math.max(...vals);
    if (S.some((s) => s.bars)) { lo = Math.min(lo, 0); hi = Math.max(hi, 0); }
    const pad = (hi - lo || Math.abs(hi) || 1) * 0.08; lo -= pad; hi += pad;
    const fmtV = o.fmt || ((v) => fmt.num(v, 2));
    const rightText = [...(o.levels || []).map((l) => l.label), ...S.map((q) => q.endLabel)].filter(Boolean), need = rightText.length ? Math.max(...rightText.map((t) => t.length)) * 6.6 + 16 : 14;
    frame(host, H, o.aria, (svg, W) => {
      const L = 46, R = Math.max(14, Math.min(W * 0.4, need)), Tp = 12, Bt = 22, x = (t) => L + (t - t0) / Math.max(1, t1 - t0) * (W - L - R), y = (v) => Tp + (1 - (v - lo) / (hi - lo)) * (H - Tp - Bt), inY = (v) => Math.max(Tp, Math.min(H - Bt, y(v)));
      for (const z of o.bands || []) {
        if (z.lo >= hi || z.hi <= lo) continue;
        rect(svg, L, inY(z.hi), W - L - R, inY(z.lo) - inY(z.hi), z.c || MUTED, { op: z.op || ".12", r: 0 });
        if (z.label && inY(z.lo) - inY(z.hi) > 12 && z.label.length * 6 + 12 < W - L - R) txt(svg, z.label, L + 6, (inY(z.lo) + inY(z.hi)) / 2 + 4, { size: 10.5, fill: INK2 });
      }
      for (const g of niceTicks(lo + pad, hi - pad, 4)) { line(svg, L, y(g), W - R, y(g)); txt(svg, fmtV(g), L - 6, y(g) + 3.5, { a: "end" }); }
      const y0 = new Date(t0).getUTCFullYear(), y1 = new Date(t1).getUTCFullYear(), st = Math.max(1, Math.ceil((y1 - y0) / Math.max(2, Math.floor((W - L - R) / 70))));
      let any = false;
      for (let q = y0 + 1; q <= y1; q += st) { const px = x(Date.UTC(q, 0, 1)); if (px > L + 16 && px < W - R - 16) { line(svg, px, H - Bt, px, H - Bt + 4, { c: BASE }); txt(svg, String(q), px, H - 6, { a: "middle" }); any = true; } }
      if (!any) { txt(svg, S[0].pts[0][2].slice(0, 7), L, H - 6); txt(svg, S[0].pts[S[0].pts.length - 1][2].slice(0, 7), W - R, H - 6, { a: "end" }); }
      if (num(o.shadeBelow)) {      // the area under a level, for lines that cross it
        for (const s of S.slice(0, 1)) { const d = [], yb = y(o.shadeBelow); s.pts.forEach((p) => { const v = Math.min(p[1], o.shadeBelow); d.push([x(p[0]), y(v)]); }); const a = svgEl("path", { d: pathOf(d) + `L${d[d.length - 1][0]},${yb}L${d[0][0]},${yb}Z`, stroke: "none" }); a.style.fill = C3; a.style.fillOpacity = ".28"; svg.append(a); }
      }
      const labels = [];
      for (const l of o.levels || []) { if (l.v < lo || l.v > hi) continue; line(svg, L, y(l.v), W - R, y(l.v), { c: l.bold ? INK2 : MUTED, w: l.bold ? 1.75 : 1.1, dash: l.own || !l.bold ? "5 4" : "" }); if (l.label) labels.push({ y: y(l.v) + 4, t: l.label, c: INK2 }); }
      for (const s of S) {
        if (s.bars) { const w = Math.max(1, Math.min(14, (W - L - R) / Math.max(1, s.pts.length) * 0.72)); for (const p of s.pts) rect(svg, x(p[0]) - w / 2, Math.min(y(p[1]), y(0)), w, Math.max(0.7, Math.abs(y(p[1]) - y(0))), s.color || (p[1] >= 0 ? UP : DOWN), { r: 1, op: s.op }); line(svg, L, y(0), W - R, y(0), { c: BASE }); }
        else path(svg, s.pts.map((p) => [x(p[0]), y(p[1])]), s.color, s.w || 2, s.dash);
        const e = s.pts[s.pts.length - 1];
        if (!s.bars && s.end !== false) dot(svg, x(e[0]), y(e[1]), 4, s.color);
        if (s.endLabel) labels.push({ y: y(e[1]) + 4, t: s.endLabel, c: INK, w: 700 });
      }
      for (const g of o.segs || []) { const p = g.pts.map((q) => [T(q[0]), q[1]]).filter((q) => q[0] >= t0); if (p.length < 2) continue; path(svg, p.map((q) => [x(q[0]), y(q[1])]), g.color || C3, 5); if (g.label) { const e = p[p.length - 1]; txt(svg, g.label, Math.max(L + g.label.length * 6.6, Math.min(W - R, x(e[0]))), Math.max(Tp + 10, Math.min(...p.map((q) => y(q[1]))) - 10), { a: "end", size: 11.5, w: 700, fill: INK }); } }
      for (const p of o.points || []) { const t = T(p.d); if (t < t0 || t > t1) continue; dot(svg, x(t), y(p.v), 5, p.c || INK, { hollow: p.hollow }); if (p.label) txt(svg, p.label, x(t), y(p.v) + (p.below ? 17 : -9), { a: x(t) > W - R - 60 ? "end" : x(t) < L + 60 ? "start" : "middle", size: 11, w: 650, fill: INK }); }
      spread(labels, 14, Tp + 6, H - Bt);
      for (const l of labels) txt(svg, l.t, W - R + 8, l.y, { size: 11, fill: l.c, w: l.w });
      const main = S[0].pts;
      return { n: main.length, at: (rx) => { const want = t0 + (rx - L) / (W - L - R) * (t1 - t0); let k = 0; for (let i = 1; i < main.length; i++) if (Math.abs(main[i][0] - want) < Math.abs(main[k][0] - want)) k = i; return k; },
        show(i, cx, cy) {
          const p = main[i]; if (!p) return;
          const r = svg.getBoundingClientRect(); this.cross.setAttribute("x1", x(p[0])); this.cross.setAttribute("x2", x(p[0])); this.cross.setAttribute("visibility", "visible");
          const rows = S.map((s) => { let q = null; for (const z of s.pts) if (z[0] <= p[0] + 86400000) q = z; else break; return q && { label: s.label, color: s.color || A, value: (s.fmt || o.tipFmt || fmtV)(q[1]) }; }).filter(Boolean);
          tooltip.show(ttRows(p[2].length !== 7 ? p[2] : o.quarterly ? quarter(p[2]) : mon(p[2]), rows), cx ?? r.left + x(p[0]), cy ?? r.top + H / 2);
        } };
    });
    if (S.length > 1 && o.legend !== false) legendRow(host, S.map((s) => [s.label, s.color || A, s.dash]));
  }
  const RANGE = new Map();
  /** A picture with a choice of how far back it starts. The choice is remembered while the page is open. */
  function ranged(host, key, years, draw, asOf) {
    const box = el("div"), row = el("div", "mc-range");
    row.setAttribute("role", "group"); row.setAttribute("aria-label", "How far back");
    const go = (y) => { RANGE.set(key, y); for (const b of row.children) b.setAttribute("aria-pressed", String(+b.dataset.y === y)); box.replaceChildren(); draw(box, y ? MC.yearsBack(asOf, y) : undefined); };
    for (const y of years) { const b = btn(y ? `${y} years` : "All", () => go(y), false); b.dataset.y = y; row.append(b); }
    host.append(row, box);
    go(RANGE.has(key) ? RANGE.get(key) : years[0]);
  }
  function mini(kind, d) {
    const W = 76, H = 26, svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H, "aria-hidden": "true" });
    const v = (d.v || []).filter(num);
    if (kind === "line" && v.length > 1) {
      const lo = Math.min(...v, ...(num(d.level) ? [d.level] : [])), hi = Math.max(...v, ...(num(d.level) ? [d.level] : [])), y = (q) => 3 + (1 - (q - lo) / (hi - lo || 1)) * (H - 6);
      if (num(d.level)) line(svg, 0, y(d.level), W, y(d.level), { c: MUTED, dash: "3 3" });
      path(svg, v.map((q, i) => [2 + i / (v.length - 1) * (W - 8), y(q)]), A, 1.75); dot(svg, W - 6, y(v[v.length - 1]), 3, A);
    } else if (kind === "bars" && v.length) {
      const lo = Math.min(0, ...v), hi = Math.max(0, ...v), y = (q) => 2 + (1 - (q - lo) / (hi - lo || 1)) * (H - 4), s = W / v.length;
      v.forEach((q, i) => rect(svg, i * s + s * 0.15, Math.min(y(q), y(0)), s * 0.7, Math.max(1.2, Math.abs(y(q) - y(0))), q >= 0 ? UP : DOWN, { r: 1 }));
    } else if (kind === "curve" && v.length > 2) {
      const lo = Math.min(...v), hi = Math.max(...v);
      path(svg, v.map((q, i) => [3 + i / (v.length - 1) * (W - 6), 3 + (1 - (q - lo) / (hi - lo || 1)) * (H - 6)]), A, 2);
    } else txt(svg, "—", W / 2, 17, { a: "middle" });
    return svg;
  }
  /** Blocks joined by operators, so a figure shows how it was made. */
  function equation(host, parts) {
    const w = el("div", "sw-eq mc-eq");
    for (const p of parts) { if (typeof p === "string") { w.append(el("span", "op", p)); continue; } const b = el("span", "blk" + (p.main ? " main" : "")); b.append(el("strong", null, p.v), el("span", null, p.k)); w.append(b); }
    host.append(w);
  }
  function tiles(host, list) {
    const g = el("div", "mc-tiles");
    for (const t of list) { const c = el("div", "mc-tile"); c.append(el("div", "tile-label", t.k), el("div", "mc-tile-v", t.v)); if (t.pts && t.pts.length > 1) c.append(mini("line", { v: t.pts })); if (t.sub) c.append(el("div", "meta", t.sub)); g.append(c); }
    host.append(g);
  }
  /** Where a value sits in its own history: a track from lowest to highest with today's marker. */
  function track(host, o) {
    art(host, 56, o.aria, (svg, W) => {
      const L = 6, R = 6, y = 26, x = (v) => L + (o.hi > o.lo ? (v - o.lo) / (o.hi - o.lo) : 0.5) * (W - L - R);
      rect(svg, L, y - 4, W - L - R, 8, MUTED, { op: ".25", r: 4 });
      txt(svg, o.fmt(o.lo), L, y + 22); txt(svg, o.fmt(o.hi), W - R, y + 22, { a: "end" });
      const px = x(o.v), t = `${o.fmt(o.v)}${num(o.rank) ? `, above ${Math.round(o.rank)}% of ${o.of}` : ""}`, w = t.length * 3.3;
      dot(svg, px, y, 6, A);
      txt(svg, t, Math.max(L + w, Math.min(W - R - w, px)), 13, { a: "middle", size: 11.5, w: 650, fill: INK });
    });
  }

  /* ================================ the rows ================================ */

  const CADENCE = { W: ["Weekly", OWN + " schedule, except that the overall read is a weekly job"], M: ["Monthly", "on each release"], Q: ["Quarterly", "once a quarter"] };
  const surveyPts = (kind, f, x) => MC.survey(TW.survey(kind), f, x.hist ? x.d : null, kind);
  const gdpPts = (x) => MC.months(x.m.gdp, x.hist ? x.d : null, "gdp");
  const spxPts = (x) => MC.months(x.m.spx, x.hist ? x.d : null, "spx");
  const back = (pts, d) => MC.at(pts, d);
  const since = (d, weeksAgo) => MC.addDays(d, -7 * weeksAgo);

  /* ---- Fed ---- */
  function fedInfo(x) {
    const f = x.m.fed;
    if (!f) return null;
    const asOf = x.hist ? x.d : null, dff = MC.weeks(f.dff, asOf), assets = MC.weeks(f.assets, asOf), mv = (Array.isArray(f.moves) ? f.moves : []).filter((p) => Array.isArray(p) && num(p[1]) && (!asOf || p[0] <= asOf)), hiNow = MC.last(mv), l = MC.last(dff);
    if (!l) return null;
    const range = !x.hist && Array.isArray(f.range) && f.range.length === 2 && f.range.every(num) ? f.range : hiNow ? [hiNow[1] - 0.25, hiNow[1]] : null, prev = mv.length > 1 ? mv[mv.length - 2] : null;
    const a = MC.last(assets), a13 = a ? MC.at(assets, since(a[0], 13)) : null;
    return { dff, l, range, move: prev ? { d: hiNow[0], ch: hiNow[1] - prev[1] } : null, assets, a, aCh: a && a13 ? a[1] - a13[1] : null };
  }
  const infl = (x, key) => MC.change(MC.months(x.m[key], x.hist ? x.d : null, key), 12);
  function drawFed(host, x) {
    const f = fedInfo(x);
    if (!f) { cap(host, "The Fed’s figures were not downloaded."); return; }
    const m2 = MC.money(MC.months(x.m.m2, x.hist ? x.d : null, "m2")), cpi = infl(x, "cpi"), pce = infl(x, "pce"), g = MC.last(gdpPts(x));
    const meet = !x.hist && x.data.trade && Array.isArray(x.data.trade.calendar) ? x.data.trade.calendar.find((c) => c && /^Fed rate/.test(c.name || "") && c.d >= x.d) : null;
    const proj = !x.hist && Array.isArray(x.m.fedGdp) ? x.m.fedGdp.filter((p) => Array.isArray(p) && +p[0] >= +x.d.slice(0, 4) && num(p[1])).slice(0, 2) : [];
    const tn = (v) => `$${(v / 1e6).toFixed(2)}T`;
    tiles(host, [
      { k: "Fed funds rate", v: f.range ? `${f.range[0].toFixed(2)} to ${f.range[1].toFixed(2)}%` : pc(f.l[1]), sub: f.move ? `last change ${sgn(f.move.ch, 2, " points")}, effective ${day(f.move.d)}` : `effective rate, ${day(f.l[0])}`, pts: f.dff.slice(-156).map((p) => p[1]) },
      ...(m2 ? [{ k: "M2 growth", v: `${sgn(m2.m.v, 2, "%")} in the month`, sub: `${sgn(m2.y.v, 1, "%")} on the year, ${mon(m2.m.m)}`, pts: m2.yoy.slice(-60).map((p) => p[1]) }] : []),
      ...(MC.last(cpi) ? [{ k: "Inflation, beside the 2% target", v: `CPI ${pc(MC.last(cpi)[1], 1)}`, sub: `${mon(MC.last(cpi)[0])}${MC.last(pce) ? `; PCE ${pc(MC.last(pce)[1], 1)}, ${mon(MC.last(pce)[0])}` : ""}`, pts: cpi.slice(-60).map((p) => p[1]) }] : []),
      ...(proj.length ? [{ k: "The Fed’s own growth forecast", v: proj.map((p) => `${p[0]}: ${pc(p[1], 1)}`).join(" · "), sub: g ? `last reported quarter, ${quarter(g[0])}: ${sgn(g[1], 1, "%")} (annual rate)` : "" }] : []),
      ...(meet ? [{ k: "Next Fed meeting", v: day(meet.d), sub: `in ${many(MC.daysBetween(x.d, meet.d), "day")}` }] : []),
      ...(f.a ? [{ k: "Fed balance sheet", v: tn(f.a[1]), sub: num(f.aCh) ? `${f.aCh >= 0 ? "adding" : "shrinking"}: ${f.aCh >= 0 ? "+" : "−"}$${Math.abs(f.aCh / 1000).toFixed(0)}B in 13 weeks` : "", pts: f.assets.slice(-156).map((p) => p[1]) }] : []),
    ]);
    part(host, "Fed funds rate");
    ranged(host, "dff", [20, 5, 0], (h, t0) => plot(h, { aria: "Effective federal funds rate", h: 150, t0, series: [{ label: "Fed funds (effective)", color: A, pts: f.dff, endLabel: pc(f.l[1]) }], fmt: (v) => pc(v, 1) }), x.d);
    part(host, "Inflation against the target", "the marks are " + OWN);
    ranged(host, "infl", [10, 30], (h, t0) => plot(h, { aria: "CPI and PCE inflation over the past year against 2%", h: 150, t0, series: [{ label: "CPI, year on year", color: A, pts: cpi }, { label: "PCE, year on year", color: B, pts: pce }], levels: [{ v: 2, label: "2% target", bold: true, keep: true }], fmt: (v) => pc(v, 1) }), x.d);
    cap(host, "Pre-emptive: acting on the first signs of stress. Reactive: answering after the fact. Whichever way you lean, the Fed’s response can undo it.");
  }

  /* ---- real 10-year ---- */
  function realInfo(x) {
    const asOf = x.hist ? x.d : null, gs = MC.months(x.m.gs10, asOf, "gs10"), cpi = MC.months(x.m.cpi, asOf, "cpi"), inf = MC.change(cpi, 12), pts = MC.realYield(gs, cpi), c = MC.curveAt(x.m.curve, asOf), ten = c ? MC.yieldAt(x.m.curve, c, "10Y") : null, li = MC.last(inf);
    if (!pts.length || !li) return null;
    const now = num(ten) ? ten - li[1] : null, newest = MC.last(cpi), ref = MC.last(pts), vAgo = (n) => { const p = pts.find((q) => q[0] === MC.mIso(MC.mKey(ref[0]) - n)); return p ? ref[1] - p[1] : null; };
    return { pts, ten, tenD: c ? c.d : null, inf: li, now, gap: newest && newest[0] !== li[0] ? newest[0] : null, v: num(now) ? now : ref[1], ref, ch3: vAgo(3), ch12: vAgo(12), rank: MC.pctRank(pts.map((p) => p[1]).concat(num(now) ? [now] : []), num(now) ? now : ref[1]) };
  }
  function drawReal(host, x) {
    const r = realInfo(x);
    if (!r) { cap(host, "Not enough data by this date."); return; }
    if (num(r.now)) equation(host, [{ v: pc(r.ten), k: `10-year yield, ${day(r.tenD)}` }, "−", { v: pc(r.inf[1], 1), k: `CPI over the year to ${mon(r.inf[0])}` }, "=", { v: pc(r.now, 1), k: "real 10-year", main: true }]);
    if (r.gap) cap(host, `${mon(r.gap)} CPI is out, but the figure for a year earlier was never published, so the last full comparison is ${mon(r.inf[0])}.`);
    const v = r.pts.map((p) => p[1]);
    track(host, { aria: "Where the real yield sits in its own history", lo: Math.min(...v, r.v), hi: Math.max(...v, r.v), v: r.v, rank: r.rank, of: `months since ${r.pts[0][0].slice(0, 4)}`, fmt: (q) => pc(q, 1) });
    cap(host, `Over 3 months ${sgn(r.ch3, 1, " points")}, over 12 months ${sgn(r.ch12, 1, " points")} (monthly averages to ${mon(r.ref[0])}). No level is called high or low: it is read against its own history and by direction. Headline CPI, seasonally adjusted; the percent rank is ${OWN}.`);
    const px = spxPts(x), vix = MC.weeks(x.m.vix, x.hist ? x.d : null), pe = x.hist ? null : MC.marketPE((TW.universe() || {}).rows);
    ranged(host, "real", [20, 10, 0], (h, t0) => {
      part(h, "Real 10-year yield");
      plot(h, { aria: "10-year Treasury yield minus CPI inflation", h: 150, t0, t1: x.d, series: [{ label: "10-year minus CPI", color: A, pts: r.pts, endLabel: pc(r.ref[1], 1) }], levels: [{ v: 0, label: "zero" }], fmt: (q) => pc(q, 1) });
      part(h, "S&P 500");
      plot(h, { aria: "S&P 500, month ends", h: 130, t0, t1: x.d, series: [{ label: "S&P 500", color: B, pts: px, endLabel: px.length ? fmt.num(MC.last(px)[1], 0) : "" }], fmt: (q) => fmt.num(q, 0) });
      part(h, "VIX");
      plot(h, { aria: "VIX, weekly", h: 120, t0, t1: x.d, series: [{ label: "VIX", color: C3, pts: vix, endLabel: vix.length ? MC.last(vix)[1].toFixed(1) : "", w: 1.5 }], fmt: (q) => q.toFixed(0) });
    }, x.d);
    if (pe) equation(host, [{ v: `${pe.pe.toFixed(1)}×`, k: `price of all ${fmt.num(pe.n, 0)} US-listed companies over $3B, against this year’s expected earnings (${OWN} measure, not the index’s own P/E)`, main: true }]);
    cap(host, "Low or falling real rates mean cheap money: more borrowing and liquidity, a higher market and multiple, calmer volatility. High or rising means the reverse.");
  }

  /* ---- curve ---- */
  function curveInfo(x) {
    const c = x.m.curve, p = c ? MC.curveAt(c, x.hist ? x.d : null) : null;
    if (!p) return null;
    const t = MC.weeks(x.m.t102, x.hist ? x.d : null), l = MC.last(t), w13 = l ? MC.at(t, since(l[0], 13)) : null;
    return { c, p, t, l, w13, s: MC.shape(c, p), above: MC.aboveTen(c, p) };
  }
  function drawCurve(host, x) {
    const k = curveInfo(x);
    if (!k) { cap(host, "The curve was not downloaded, or this date is before it starts (August 2001)."); return; }
    // the two dates being compared; null = the latest, and 13 weeks earlier. They belong to this picture and this date.
    const CV = { a: null, b: null }, maxD = k.p.d, minD = k.c.w0, body = el("div"), ctl = el("div", "mc-ctl"), quick = [];
    const inside = (d, hi) => (d < minD ? minD : d >= hi ? null : d);
    const dates = () => { const a = MC.curveAt(k.c, CV.a || maxD), want = CV.b && CV.b < a.f ? CV.b : MC.addDays(a.f, -91); return { a, b: want >= minD ? MC.curveAt(k.c, want) : null }; };
    const dateBox = (label, set) => {
      const f = el("label", "mc-date"), i = document.createElement("input");
      i.type = "date"; i.min = minD; i.max = maxD;
      // a year being typed passes through 0002, 0020 and so on: those are not dates anyone means
      i.addEventListener("change", () => { if (MC.isIso(i.value) && i.value >= "1900") { set(i.value); redraw(); } });
      f.append(el("span", "meta", label), i);
      ctl.append(f);
      return i;
    };
    const inA = dateBox("Curve on", (v) => { CV.a = inside(v, maxD); }), inB = dateBox("against", (v) => { CV.b = inside(v, maxD) || maxD; });
    const stepBy = (n) => { const { a, b } = dates(); if (n < 0 && (a.d <= minD || (b && b.d <= minD))) return; CV.a = inside(MC.addDays(a.f, 7 * n), maxD); if (b) CV.b = inside(MC.addDays(b.f, 7 * n), maxD); redraw(); };
    ctl.append(btn("◀ one week", () => stepBy(-1)), btn("one week ▶", () => stepBy(1)));
    for (const [label, w] of [["1 week", 1], ["1 month", 4], ["3 months", 13], ["6 months", 26], ["1 year", 52]]) { const q = btn("vs " + label, () => { CV.b = inside(MC.addDays(dates().a.f, -7 * w), maxD); redraw(); }, false); q.weeks = w; quick.push(q); ctl.append(q); }
    const redraw = () => {
      body.replaceChildren();
      const { a, b } = dates();
      for (const [i, v] of [[inA, a.d], [inB, b ? b.d : ""]]) if (document.activeElement !== i) i.value = v;
      for (const q of quick) q.setAttribute("aria-pressed", String(!!b && b.d === (MC.curveAt(k.c, MC.addDays(a.f, -7 * q.weeks)) || {}).d));
      const mats = k.c.mats, above = MC.aboveTen(k.c, a), mv = MC.moves(a, b), H = 210;
      part(body, "Shape");
      frame(body, H, `Treasury curve on ${a.d}${b ? " against " + b.d : ""}`, (svg, W) => {
        const L = 46, R = 16, all = a.y.concat(b ? b.y : []).filter(num), p = (Math.max(...all) - Math.min(...all) || 1) * 0.12, lo = Math.min(...all) - p, hi = Math.max(...all) + p, px = (i) => L + (i + 0.5) / mats.length * (W - L - R), py = (v) => 12 + (1 - (v - lo) / (hi - lo)) * (H - 36);
        for (const g of niceTicks(lo, hi, 4)) { line(svg, L, py(g), W - R, py(g)); txt(svg, pc(g, 1), L - 6, py(g) + 3.5, { a: "end" }); }
        mats.forEach((m, i) => txt(svg, m, px(i), H - 6, { a: "middle", size: 11, fill: INK2 }));
        if (b) path(svg, b.y.map((v, i) => (num(v) ? [px(i), py(v)] : null)), MUTED, 1.5, "5 4");
        path(svg, a.y.map((v, i) => (num(v) ? [px(i), py(v)] : null)), A, 2.75);
        a.y.forEach((v, i) => { if (!num(v)) return; dot(svg, px(i), py(v), 4, A); if (above.includes(mats[i])) { const c = svgEl("circle", { cx: px(i), cy: py(v), r: 9, fill: "none", "stroke-width": 2 }); c.style.stroke = C3; svg.append(c); } });
        return { n: mats.length, at: (rx) => Math.max(0, Math.min(mats.length - 1, Math.floor((rx - L) / (W - L - R) * mats.length))), show(i, cx, cy) { const r = svg.getBoundingClientRect(); this.cross.setAttribute("x1", px(i)); this.cross.setAttribute("x2", px(i)); this.cross.setAttribute("visibility", "visible"); tooltip.show(ttRows(mats[i] === "FF" ? "Fed funds" : mats[i], [{ label: a.d, color: A, value: pc(a.y[i]) }, ...(b && num(b.y[i]) ? [{ label: b.d, color: MUTED, value: pc(b.y[i]) }] : [])]), cx ?? r.left + px(i), cy ?? r.top + 60); } };
      });
      legendRow(body, [[day(a.d), A], ...(b ? [[day(b.d), MUTED, true]] : []), ...(above.length ? [["yields more than the 10-year", C3]] : [])]);
      const s = MC.shape(k.c, a);
      cap(body, `${above.length ? "Above the 10-year: " + above.map((m) => (m === "FF" ? "Fed funds" : m)).join(", ") + "." : "Nothing up to 7 years yields more than the 10-year."}${s ? ` 10-year minus 2-year is ${s.sign} (${sgn(s.spread)}).` : ""}`);
      if (b && mv.some(num)) {
        part(body, "Which end moved");
        art(body, 150, "Change per maturity between the two dates, in basis points", (svg, W) => {
          const L = 46, R = 16, v = mv.map((q) => (num(q) ? q : 0)), lo = Math.min(0, ...v), hi = Math.max(0, ...v), sp = hi - lo || 1, py = (q) => 18 + (1 - (q - lo) / sp) * 92, w = Math.min(34, (W - L - R) / mats.length * 0.6), px = (i) => L + (i + 0.5) / mats.length * (W - L - R);
          line(svg, L, py(0), W - R, py(0), { c: BASE, w: 1.5 });
          mv.forEach((q, i) => { if (num(q)) { rect(svg, px(i) - w / 2, Math.min(py(q), py(0)), w, Math.max(1, Math.abs(py(q) - py(0))), q >= 0 ? UP : DOWN); txt(svg, (q > 0 ? "+" : q < 0 ? "−" : "") + Math.abs(q), px(i), q >= 0 ? py(q) - 4 : py(q) + 12, { a: "middle", size: 11, w: 650, fill: INK }); } txt(svg, mats[i], px(i), 144, { a: "middle", size: 11, fill: INK2 }); });
        });
        const at = (m) => mv[mats.indexOf(m)], short = ["FF", "1M", "3M", "6M", "1Y"].map(at).filter(num), long = ["10Y", "20Y"].map(at).filter(num), avg = (q) => q.reduce((p, z) => p + z, 0) / q.length;
        cap(body, `Basis points from ${day(b.d)} to ${day(a.d)}. Up to 1 year: ${sgn(avg(short), 0, "")}; 10 and 20 years: ${sgn(avg(long), 0, "")} (averages).`);
      }
    };
    host.append(ctl, body);
    redraw();
    part(host, "10-year minus 2-year, and which way it is travelling");
    if (k.l && x.m.t102) {
      const low = MC.withLast(MC.weeks({ w0: x.m.t102.w0, v: x.m.t102.low, late: x.m.t102.late }, x.hist ? x.d : null), k.l);
      ranged(host, "t102", [10, 25, 0], (box, t0) => {
        const inner = () => {
          const n = RANGE.get("t102span") || 13, from = MC.at(k.t, since(k.l[0], n)), ch = from ? k.l[1] - from[1] : null;
          const way = !num(ch) ? "" : ch < 0 ? "toward inversion" : ch > 0 ? "toward steepening" : "unchanged";
          box.replaceChildren();
          const row = el("div", "mc-range");
          row.setAttribute("role", "group"); row.setAttribute("aria-label", "Window for the direction of travel");
          for (const w of [4, 13, 52]) row.append(btn(`over ${w} weeks`, () => { RANGE.set("t102span", w); inner(); }, n === w));
          box.append(row);
          plot(box, { aria: "10-year minus 2-year Treasury yield, lowest close of each week", h: 190, t0, series: [{ label: "10-year minus 2-year (lowest close of each week, then the latest)", color: A, pts: low, endLabel: sgn(k.l[1]), w: 1.6 }], levels: [{ v: 0, label: "zero", bold: true, keep: true }], shadeBelow: 0,
            segs: from ? [{ pts: k.t.filter((p) => p[0] >= from[0]), color: ch < 0 ? C3 : B, label: way }] : [], fmt: (v) => v.toFixed(1), tipFmt: (v) => sgn(v) + " points" });
          cap(box, `${sgn(k.l[1])} on ${day(k.l[0])}${from ? `, ${sgn(ch)} over ${n} weeks: ${way}` : ""}. The thick line is the last ${n} weeks (the window is ${OWN}).${x.d >= "2020-06-30" ? " It did not invert in February to April 2020. In August 2019 it dipped to −0.04 and came back, and accounts differ on whether that counts." : ""}`);
        };
        inner();
      }, x.d);
    }
    part(host, "The 10-year and 2-year yields themselves");
    const yl = (m) => { const i = k.c.mats.indexOf(m); return MC.weeks({ w0: k.c.w0, v: k.c.y.map((r) => r[i]), late: k.c.late }, x.hist ? x.d : null); };
    ranged(host, "tenyr", [10, 25], (h, t0) => plot(h, { aria: "10-year and 2-year Treasury yields", h: 150, t0, series: [{ label: "10-year (discount rate and risk-free rate)", color: A, pts: yl("10Y") }, { label: "2-year", color: B, pts: yl("2Y"), w: 1.5 }], fmt: (v) => pc(v, 1), right: 16 }), x.d);
    cap(host, "Flat is a transition. Toward inversion: an expansion turning to slowdown. Toward steepening: a contraction turning to expansion. The Fed watches the same curve; a flattening one does not by itself mean equities must fall.");
  }

  /* ---- credit ---- */
  function creditInfo(x) {
    const c = x.m.credit, asOf = x.hist ? x.d : null;
    if (!c) return null;
    const g = {};
    for (const k of ["aa", "bbb", "ccc"]) { const s = MC.weeks(c[k], asOf).map((p) => [p[0], Math.round(p[1] * 100)]), yl = MC.weeks(c[k + "Y"], asOf), l = MC.last(s); if (s.length < 14) return null; const ch = (p, n) => { const e = MC.last(p), q = e ? MC.at(p, since(e[0], n)) : null; return q ? e[1] - q[1] : null; }; g[k] = { s, l, ch4: ch(s, 4), ch13: ch(s, 13), yl: MC.last(yl), y13: ch(yl, 13) }; }
    return g;
  }
  function drawCredit(host, x) {
    const g = creditInfo(x), NAMES = { aa: "AA", bbb: "BBB", ccc: "CCC and lower" }, bp = (v) => fmt.num(v, 0) + " bp";
    if (g) {
      const grid = el("div", "mc-three");
      for (const k of ["aa", "bbb", "ccc"]) {
        const c = el("div"), q = g[k], from = MC.at(q.s, since(q.l[0], 13));
        part(c, `${NAMES[k]}: ${bp(q.l[1])}`);
        plot(c, { aria: `${NAMES[k]} option-adjusted spread`, h: 150, right: 10, series: [{ label: NAMES[k] + " spread", color: A, pts: q.s, w: 1.75 }], segs: from ? [{ pts: q.s.filter((p) => p[0] >= from[0]), color: q.ch13 > 0 ? C3 : B }] : [], fmt: (v) => fmt.num(v, 0) });
        cap(c, `${sgn(q.ch4, 0)} bp in 4 weeks, ${sgn(q.ch13, 0)} in 13. Yield ${q.yl ? pc(q.yl[1]) : "—"}, ${num(q.y13) ? (q.y13 > 0.005 ? "▲" : q.y13 < -0.005 ? "▼" : "•") + " " + sgn(q.y13) + " points in 13 weeks" : ""}.`);
        grid.append(c);
      }
      host.append(grid);
      part(host, "What the next grade down pays on top", "on its own three-year range");
      for (const [hi, lo, label] of [["bbb", "aa", "BBB minus AA"], ["ccc", "bbb", "CCC minus BBB"]]) {
        const m = new Map(g[lo].s), d = g[hi].s.filter((p) => m.has(p[0])).map((p) => p[1] - m.get(p[0])), v = d[d.length - 1];
        host.append(el("div", "tile-label", label));
        track(host, { aria: label, lo: Math.min(...d), hi: Math.max(...d), v, rank: MC.pctRank(d, v), of: "weeks shown", fmt: bp });
      }
      cap(host, `Option-adjusted spreads to ${day(g.aa.l[0])}: close to, but not the same as, the spread over the 10-year. The thick stretch is the last 13 weeks (${OWN} window). Big moves up come with stress and liquidity drying up. Equities are tied to corporate yields, not spreads: rising yields have tended to go with selling; the two can differ.`);
    } else if (!x.m.credit) cap(host, "Spreads by rating (AA, BBB, CCC) are licensed and appear only on the private copy. The long-run pair below is the stand-in.");
    const mo = x.m.moodys, asOf = x.hist ? x.d : null;
    if (mo) {
      part(host, "Long history: Moody’s Aaa and Baa over the 10-year", g ? "a different series, shown for its history; never joined to the ones above" : "stand-in");
      ranged(host, "moodys", [20, 0], (h, t0) => plot(h, { aria: "Moody's Aaa and Baa spreads over the 10-year Treasury", h: 150, t0, series: [{ label: "Baa", color: C3, pts: MC.weeks(mo.baa, asOf).map((p) => [p[0], Math.round(p[1] * 100)]), w: 1.5 }, { label: "Aaa", color: A, pts: MC.weeks(mo.aaa, asOf).map((p) => [p[0], Math.round(p[1] * 100)]), w: 1.5 }], fmt: (v) => fmt.num(v, 0), tipFmt: bp, right: 16 }), x.d);
    }
  }

  /* ---- VIX ---- */
  const vixPts = (x) => MC.weeks(x.m.vix, x.hist ? x.d : null);
  function drawVix(host, x) {
    const v = vixPts(x);
    ranged(host, "vix", [5, 15, 0], (h, t0) => plot(h, { aria: "VIX, weekly", h: 180, t0, series: [{ label: "VIX", color: A, pts: v, endLabel: v.length ? MC.last(v)[1].toFixed(1) : "", w: 1.6 }], levels: [{ v: 20, label: "20" }], fmt: (q) => q.toFixed(0), tipFmt: (q) => q.toFixed(1) }), x.d);
    cap(host, (x.d >= "2021-01-01" ? "The dashed line describes 2011 to 2020, when the VIX was mostly below 20; it is not a threshold. " : "The dashed line at 20 is for reference, not a threshold. ") + "Watched alongside rates and credit. The reading words here are " + OWN + ".");
  }

  /* ---- M2 ---- */
  const m2Info = (x) => MC.money(MC.months(x.m.m2, x.hist ? x.d : null, "m2"));
  function drawM2(host, x) {
    const r = m2Info(x);
    if (!r) { cap(host, "Not enough data by this date."); return; }
    part(host, `Month on month: ${sgn(r.m.v, 2, "%")} in ${mon(r.m.m)}`);
    ranged(host, "m2", [10, 30, 0], (h, t0) => plot(h, { aria: "M2 month-on-month growth", h: 170, t0, series: [{ label: "M2, month on month", bars: true, pts: r.mom, fmt: (v) => sgn(v, 2, "%") }], levels: [{ v: r.m.p95, label: "95th: look", bold: true, keep: true }, { v: r.m.p98, label: "98th", keep: true }, { v: r.m.p99, label: "99th", keep: true }], fmt: (v) => v.toFixed(1) + "%" }), x.d);
    part(host, "Where it sits among every month since 1959");
    const hist = r.mom.map((p) => p[1]), lo = Math.min(...hist), hi = Math.max(...hist), n = 44, bins = Array(n).fill(0);
    hist.forEach((v) => { bins[Math.min(n - 1, Math.floor((v - lo) / (hi - lo || 1) * n))]++; });
    art(host, 120, `Distribution of monthly M2 growth; the latest is above ${Math.round(r.m.rank)}% of months`, (svg, W) => {
      const L = 8, R = 8, w = (W - L - R) / n, top = Math.max(...bins), px = (v) => L + (v - lo) / (hi - lo || 1) * (W - L - R);
      bins.forEach((b, i) => { const q = rect(svg, L + i * w + 0.5, 92 - b / top * 62, w - 1, b / top * 62, MUTED, { op: ".45", r: 1 }); tip(q, `${(lo + i / n * (hi - lo)).toFixed(2)}% to ${(lo + (i + 1) / n * (hi - lo)).toFixed(2)}%`, [["months", String(b)]]); });
      line(svg, px(r.m.p95), 24, px(r.m.p95), 92, { c: C3, w: 1.5, dash: "4 3" });
      line(svg, px(r.m.v), 20, px(r.m.v), 92, { c: A, w: 3 });
      txt(svg, pc(lo, 1), L, 108); txt(svg, pc(hi, 1), W - R, 108, { a: "end" });
      const t = `${mon(r.m.m)}: higher than ${Math.round(r.m.rank)}% of months`, half = t.length * 3.3;
      txt(svg, t, Math.max(L + half, Math.min(W - R - half, px(r.m.v))), 14, { a: "middle", size: 11.5, w: 700, fill: INK });
    });
    cap(host, `Percent rank counts the share of other months below it, since 1959. The percentile lines use the months after ${mon("1970-01")}, interpolated. Both conventions are ${OWN}. M2 confirms or questions the rows above; it is not a forecast.`);
    part(host, `Year on year: ${sgn(r.y.v, 1, "%")}`);
    ranged(host, "m2y", [20, 0], (h, t0) => plot(h, { aria: "M2 year-on-year growth", h: 140, t0, series: [{ label: "M2, year on year", color: A, pts: r.yoy, endLabel: sgn(r.y.v, 1, "%") }], levels: [{ v: r.y.p95, label: "95th" }, { v: 0, label: "zero" }], fmt: (v) => pc(v, 0), tipFmt: (v) => pc(v, 1) }), x.d);
    part(host, "Months at or above the 98th percentile");
    const list = el("div", "mc-chips");
    for (const p of r.abnormal.slice(-24).reverse()) list.append(el("span", "mc-chip", `${mon(p[0])} ${sgn(p[1], 1, "%")}`));
    host.append(list);
    if (r.high) { const q = el("ol", "mc-q"); for (const s of ["Does it fit what the other indicators say?", "If not, what might the Fed be seeing?", "Is the Fed pre-emptive or reactive?", "If reactive, is it enough, or too little too late?"]) q.append(el("li", null, s)); part(host, "The print is at or above the 95th percentile: four questions"); host.append(q); }
  }

  /* ---- business surveys ---- */
  const SURVEY = { ismM: { name: "manufacturing", parts: MC.PARTS_M, lead: ["no", "prod"], key: "pmi" }, ismS: { name: "services", parts: MC.PARTS_S, lead: ["ba", "no"], key: "pmi" } };
  const LEANS = { rising: "net long", peak: "rotate to neutral, not short", below: "growth expected to contract; ask what the Fed will do; no lean is known", trough: "neutral to long" };
  function surveyData(kind, x) {
    const own = surveyPts(kind, "pmi", x);
    if (own.length >= 2) return { src: "own", get: (f) => surveyPts(kind, f, x), pmi: own };
    const st = x.m.standin;
    if (kind === "ismM" && st && st.pmi) return { src: "standin", get: (f) => MC.months(st[f], x.hist ? x.d : null, "standin"), pmi: MC.months(st.pmi, x.hist ? x.d : null, "standin"), own };
    return { src: "none", get: () => [], pmi: own };
  }
  function overlayGrowth(host, x, label, pts, t0, levels) {
    const yoy = MC.change(spxPts(x), 12).filter((p) => p[0] < x.d.slice(0, 7));      // the month in progress is not a month yet
    part(host, `${label} beside growth and the market`);
    const two = el("div", "mc-two");
    const a = el("div"), b = el("div");
    plot(a, { aria: "Real GDP growth by quarter, annual rate", h: 130, t0, t1: x.d, right: 12, quarterly: true, series: [{ label: "Real GDP, quarter on quarter, annual rate", bars: true, pts: gdpPts(x), fmt: (v) => sgn(v, 1, "%") }], fmt: (v) => v.toFixed(0) + "%" });
    plot(b, { aria: "S&P 500 change over the past year", h: 130, t0, t1: x.d, right: 12, series: [{ label: "S&P 500, change on a year earlier", bars: true, pts: yoy, fmt: (v) => sgn(v, 1, "%") }], fmt: (v) => v.toFixed(0) + "%" });
    cap(a, "Real GDP growth (annual rate)"); cap(b, "S&P 500 change on a year earlier");
    two.append(a, b); host.append(two);
  }
  function drawSurvey(kind) {
    return (host, x) => {
      const def = SURVEY[kind], s = surveyData(kind, x), own = s.src === "own";
      if (!s.pmi.length) cap(host, kind === "ismS" ? "No figures entered yet. This survey is licensed for private viewing, and no free survey tracks it closely enough to stand in." : "No figures yet.");
      else {
        if (!own && s.src === "standin") host.append(el("p", "mc-note", "Stand-in: the New York and Philadelphia Fed factory surveys in the survey’s own shape. Month to month the two often differ. Enter the real figures below to replace it here, privately."));
        const e = MC.extremes(s.pmi), l = MC.last(s.pmi), p = s.pmi.length > 1 ? s.pmi[s.pmi.length - 2] : null;
        part(host, "Headline");
        ranged(host, kind, [10, 3, 0], (h, t0) => {
          const zones = own ? [{ lo: 40, hi: 45, c: B, label: "troughs formed here", op: ".16" }, ...(kind === "ismM" ? [...(x.d >= "2009-12-31" ? [{ lo: 32.5, hi: 35, c: MUTED, label: "2008–09", op: ".14" }] : [])] : [{ lo: 55, hi: 60, c: A, label: "", op: ".08" }])] : [];
          plot(h, { aria: `${def.name} survey headline`, h: 200, t0, right: 110, series: [{ label: "Headline", color: A, pts: s.pmi, endLabel: l[1].toFixed(1) }], bands: zones, levels: [{ v: 50, label: "50", bold: true, keep: true }, ...(own ? [{ v: 60, label: "60, peaks", keep: true }] : [])], points: [...(p ? [{ d: p[0], v: p[1], hollow: true, c: A }] : []), ...(e ? [{ d: e.hi.m, v: e.hi.v, c: INK }, { d: e.lo.m, v: e.lo.v, c: INK, below: true }] : [])], fmt: (v) => v.toFixed(0), tipFmt: (v) => v.toFixed(1) });
        }, x.d);
        const h1 = MC.headline(s.pmi);
        cap(host, `${h1.v.toFixed(1)} in ${mon(h1.m)}${num(h1.ch) ? `, ${sgn(h1.ch, 1, " points")} in the month` : ""}.${e ? ` Past two years: high ${e.hi.v.toFixed(1)} (${many(e.hi.ago, "month")} ago), low ${e.lo.v.toFixed(1)} (${many(e.lo.ago, "month")} ago); that window is ${OWN}.` : ""}${!own ? "" : kind === "ismM" ? " Against growth it has been right on direction about four times in five." : " Right on direction about 60 to 80% of the time."} Never read alone.`);
        const tr = own ? MC.twoRelease(s.pmi, ...def.lead.map((f) => s.get(f))) : null;
        if (tr) {
          const low = tr.kind === "trough", labels = low ? ["below 50", "next month higher"] : [`near 60 (${MC.NEAR_60} or more)`, "next month lower", "lower again"], row = el("div", "mc-steps");
          labels.forEach((t, i) => row.append(el("span", "mc-step" + (i < tr.stage ? " on" : ""), t)));
          part(host, tr.turn ? (low ? "Potential trough" : "Potential peak") : "Two releases: not a turn", kind === "ismM" ? "used for manufacturing as " + OWN + " extension" : undefined);
          host.append(row);
          const names = kind === "ismM" ? "new orders and production" : "business activity and new orders";
          cap(host, (tr.turn ? `The headline and ${names} agree. Even so it is only a potential turn, not a certainty.`
            : tr.stage < labels.length ? (low ? "One print below 50 is not a turn: it would take a higher month next, on the headline and the components." : "A reading near 60 is not a peak until it moves lower and keeps going.")
            : tr.parts === null ? `The headline has done its part, but ${names} are not entered for both months, so there is nothing to confirm it.` : `The headline has done its part, but ${names} do not both agree.`) + (low ? "" : ` ${MC.NEAR_60} as “near 60” is ${OWN} line.`));
        }
        part(host, "Components, in order of importance");
        const lag = new Set(["emp", "sd"]), tracks = def.parts.filter(([f]) => { const q = MC.last(s.get(f)); return q && q[0] === l[0]; });      // only what was entered for the headline's own month
        if (tracks.length) art(host, 18 + tracks.length * 30, "Survey components from 30 to 70 around the 50 line", (svg, W) => {
          const L = Math.min(150, W * 0.36), R = 44, px = (v) => L + (Math.max(30, Math.min(70, v)) - 30) / 40 * (W - L - R);
          line(svg, px(50), 4, px(50), 14 + tracks.length * 30, { c: INK2, w: 1.5 });
          tracks.forEach(([f, label], i) => { const pts = s.get(f), q = MC.last(pts), z = pts.find((v) => v[0] === MC.mIso(MC.mKey(q[0]) - 1)) || null, y = 22 + i * 30, dim = lag.has(f) ? ".55" : "1"; txt(svg, label, L - 10, y + 4, { a: "end", size: 11.5, fill: lag.has(f) ? MUTED : INK }); line(svg, L, y, W - R, y, { w: 4 }); if (z) { line(svg, px(z[1]), y, px(q[1]), y, { c: MUTED, w: 2 }); dot(svg, px(z[1]), y, 4, MUTED, { hollow: true }); } const d = dot(svg, px(q[1]), y, 6, f === "sd" ? MUTED : A); d.style.fillOpacity = dim; txt(svg, q[1].toFixed(1), W - R + 8, y + 4, { size: 11.5, w: 650, fill: INK }); });
        });
        cap(host, "Solid is the latest month, hollow the one before. Employment and supplier deliveries lag. Supplier deliveries has no good or bad color: the published index rises when deliveries slow.");
        if (kind === "ismM") {
          const key = ["no", "inv", "prod"].map((f) => MC.last(s.get(f))).filter((q) => q && q[0] === l[0]);
          if (key.length === 3 && own) { const row = el("div", "mc-steps"); ["New orders", "Inventories", "Production"].forEach((n, i) => row.append(el("span", "mc-step" + (key[i][1] < 50 ? " warn" : ""), `${n} ${key[i][1] < 50 ? "under 50" : "50 or more"}`))); part(host, "The key three", "three lights: " + OWN); host.append(row); }
          const orders = s.get("no");
          if (orders.length > 12) { part(host, "New orders lead the headline"); ranged(host, "orders", [5, 10], (h, t0) => plot(h, { aria: "New orders beside the headline", h: 150, t0, series: [{ label: "New orders", color: B, pts: orders, w: 1.6 }, { label: "Headline", color: A, pts: s.pmi }], levels: [{ v: 50, label: "50", bold: true }], fmt: (v) => v.toFixed(0), tipFmt: (v) => v.toFixed(1) }), x.d); }
        } else if (own) {
          const b = MC.step(s.get("backlog")), lb = MC.last(b) && MC.last(b)[0] === l[0] ? MC.last(b) : null;
          if (lb) { part(host, "Backlog of orders"); cap(host, `${sgn(lb[1], 1, " points")} in ${mon(lb[0])}: a rising backlog confirms earlier strength in activity and orders. No level is set for it.`); }
          const under = ["ba", "no"].filter((f) => MC.last(s.get(f)) && MC.last(s.get(f))[0] === l[0] && MC.last(s.get(f))[1] < 50);
          if (under.length && l[1] > 50) host.append(el("p", "mc-note", `${under.map((f) => (f === "ba" ? "Business activity" : "New orders")).join(" and ")} below 50 while the headline is still above it.`));
        }
        heat(host, kind, s, x);
        overlayGrowth(host, x, "The survey", s.pmi, MC.yearsBack(x.d, 10));
      }
    };
  }
  function heat(host, kind, s) {
    const rows = [["pmi", "Headline"], ...SURVEY[kind].parts, ...(kind === "ismM" && s.src === "own" ? MC.EXTRA_M : [])].map(([f, label]) => ({ f, label, pts: new Map(s.get(f === "pmi" ? "pmi" : f)) })).filter((r) => r.pts.size);
    const pmi = s.pmi, lm = MC.last(pmi);
    if (!rows.length || !lm) return;
    const N = 18, k = MC.mKey(lm[0]), cols = Array.from({ length: N }, (_, i) => MC.mIso(k - N + 1 + i));
    part(host, "Heat map, 18 months", "layout and the blue side are " + OWN);
    const wrap = el("div", "mc-heat-wrap"), t = el("table", "mc-heat"), hr = el("tr");
    hr.append(el("th", null, "")); cols.forEach((m, i) => hr.append(el("th", null, i % 3 === 0 || i === N - 1 ? m.slice(2) : ""))); t.append(hr);
    const neutral = new Set(["sd", "prices"]);
    for (const r of rows) {
      const tr = el("tr"); tr.append(el("th", null, r.label));
      for (const m of cols) { const v = r.pts.get(m), td = el("td", null, num(v) ? v.toFixed(0) : ""); if (num(v)) { const d = Math.min(1, Math.abs(v - 50) / 15), base = neutral.has(r.f) ? "var(--muted)" : v < 50 ? (v < 43 ? "var(--critical)" : "var(--series-3)") : "var(--series-1)"; td.style.background = `color-mix(in srgb, ${base} ${Math.round(10 + d * 50)}%, transparent)`; tip(td, `${r.label}, ${mon(m)}`, [["reading", v.toFixed(1)]]); } tr.append(td); }
      t.append(tr);
    }
    wrap.append(t); host.append(wrap);
    cap(host, "Where have we come from? Where are we? Where could we be going, and what does it mean for the Fed?");
  }
  const LABELS = { ismM: { pmi: "Headline PMI", ...Object.fromEntries(MC.PARTS_M), ...Object.fromEntries(MC.EXTRA_M) }, ismS: { pmi: "Headline", ...Object.fromEntries(MC.PARTS_S) }, umich: { ics: "Sentiment (aggregate)", ice: "Expectations", icc: "Current conditions" } };
  function entry(kind) {
    const d = el("details", "mc-entry"), form = el("form", "mc-form"), month = document.createElement("input"), inputs = {}, now = () => TW.today().slice(0, 7);
    let dirty = false;
    d.append(el("summary", null, "Enter figures (private: saved with your trades, never published)"));
    month.type = "month"; month.value = MC.mIso(MC.mKey(TW.today()) - 1); month.required = true; month.setAttribute("aria-label", "Month");
    const ml = el("label", "mc-field"); ml.append(el("span", null, "Month"), month); form.append(ml);
    for (const f of TC.SURVEYS[kind]) { const l = el("label", "mc-field"), i = document.createElement("input"); i.type = "number"; i.step = "0.1"; i.min = "0"; i.max = String(TC.SURVEY_MAX); i.inputMode = "decimal"; i.addEventListener("input", () => { dirty = true; }); inputs[f] = i; l.append(el("span", null, LABELS[kind][f]), i); form.append(l); }
    const fill = () => { dirty = false; const r = TW.survey(kind)[month.value] || {}; for (const f of Object.keys(inputs)) inputs[f].value = num(r[f]) ? r[f] : ""; };
    month.addEventListener("change", () => { if (MC.isMonth(month.value)) fill(); });
    const msg = el("p", "meta"); msg.setAttribute("role", "status");
    const saveB = el("button", "ghost-btn", "Save this month"); saveB.type = "submit";
    form.append(saveB, btn("Remove this month", () => { if (MC.isMonth(month.value) && TW.survey(kind)[month.value]) { TW.setSurvey(kind, [[month.value, {}]]); fill(); msg.textContent = `${mon(month.value)} removed.`; } }));
    form.addEventListener("submit", (ev) => {
      ev.preventDefault();
      const vals = {};
      for (const [f, i] of Object.entries(inputs)) if (i.value !== "") vals[f] = +i.value;
      if (!MC.isMonth(month.value)) { msg.textContent = "Choose a month first."; return; }
      if (month.value > now()) { msg.textContent = "That month has not happened yet."; return; }
      if (!Object.keys(vals).length) { msg.textContent = "Type at least one figure."; return; }
      dirty = false;
      msg.textContent = TW.setSurvey(kind, [[month.value, vals]]) ? `Saved ${mon(month.value)}.` : "Nothing saved.";
    });
    const box = document.createElement("textarea"); box.rows = 3; box.placeholder = `Or paste rows from a spreadsheet: month, then ${TC.SURVEYS[kind].map((f) => LABELS[kind][f].toLowerCase()).join(", ")}`; box.setAttribute("aria-label", "Paste rows");
    d.append(form, msg, box, btn("Load pasted rows", () => {
      const rows = parseRows(box.value, TC.SURVEYS[kind], now()), n = rows.good.length ? TW.setSurvey(kind, rows.good, true) : 0;
      msg.textContent = `${many(n, "month")} loaded${rows.bad ? `, ${many(rows.bad, "line")} not understood (left in the box)` : ""}.`;
      box.value = rows.left.join("\n");
      fill();
    }));
    if (kind !== "umich") cap(d, "Your downloaded backup will contain these licensed figures: keep it private.");
    fill();
    return { node: d, sync: () => { if (!dirty && !form.contains(document.activeElement)) fill(); } };
  }
  /** Rows of "month, figures…" from a spreadsheet, in the stated order. A blank cell is left blank. A line that cannot be
   *  read exactly, or a month that has not happened, is left out and handed back: nothing is guessed. */
  function parseRows(text, fields, latest = "2099-12") {
    const good = [], left = [];
    const MN = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
    const monthNo = (w) => (w.length < 3 ? 0 : (w === "sept" ? 9 : MN.findIndex((n) => n === w || n.slice(0, 3) === w) + 1));
    for (const raw of String(text || "").split(/\r?\n/)) {
      if (!raw.trim()) continue;
      const sep = raw.includes("\t") ? "\t" : raw.includes(";") ? ";" : ",", cells = raw.split(sep), head = cells[0].trim().toLowerCase(), a = head.match(/^(\d{4})-(\d{1,2})(?:-\d{1,2})?$/), b = head.match(/^([a-z]+)[\s.'’-]+(\d{4})$/), c = head.match(/^(\d{1,2})\/(?:\d{1,2}\/)?(\d{4})$/);
      const y = a ? +a[1] : b ? +b[2] : c ? +c[2] : 0, m = a ? +a[2] : b ? monthNo(b[1]) : c ? +c[1] : 0, key = `${y}-${String(m).padStart(2, "0")}`, vals = {};
      let ok = y >= 1940 && m >= 1 && m <= 12 && key <= latest && cells.length - 1 <= fields.length;
      cells.slice(1).forEach((t, i) => {
        const v = sep === "," ? t.trim() : t.trim().replace(/^(\d+),(\d+)$/, "$1.$2");        // a decimal comma is clear when commas do not separate the cells
        if (!v) return;
        if (!/^\d+(\.\d+)?$/.test(v) || +v > TC.SURVEY_MAX) ok = false; else vals[fields[i]] = +v;
      });
      if (ok && Object.keys(vals).length) good.push([key, vals]); else left.push(raw);
    }
    return { good, bad: left.length, left };
  }
  function drawBoth(host, x) {
    const a = surveyPts("ismM", "pmi", x), b = surveyPts("ismS", "pmi", x);
    if (a.length < 2 || b.length < 2) { cap(host, "Needs at least two months of both surveys, entered in the two rows above."); return; }
    const ea = MC.extremes(a), eb = MC.extremes(b);
    plot(host, { aria: "Manufacturing and services headlines", h: 190, series: [{ label: "Manufacturing", color: A, pts: a }, { label: "Services", color: B, pts: b }], levels: [{ v: 50, label: "50", bold: true, keep: true }], points: [ea, eb].flatMap((e, i) => (e ? [{ d: e.hi.m, v: e.hi.v, c: i ? B : A }, { d: e.lo.m, v: e.lo.v, c: i ? B : A, hollow: true }] : [])), fmt: (v) => v.toFixed(0), tipFmt: (v) => v.toFixed(1) });
    part(host, "Monthly change, last six months");
    const rows = [["Mfg headline", "ismM", "pmi"], ["Mfg new orders", "ismM", "no"], ["Mfg production", "ismM", "prod"], ["Svc headline", "ismS", "pmi"], ["Svc activity", "ismS", "ba"]], end = Math.max(MC.mKey(MC.last(a)[0]), MC.mKey(MC.last(b)[0])), cols = Array.from({ length: 6 }, (_, i) => MC.mIso(end - 5 + i));
    art(host, 24 + rows.length * 34, "Monthly change in points for five lines", (svg, W) => {
      const L = Math.min(150, W * 0.36), w = (W - L - 8) / 6, data = rows.map(([, k, f]) => new Map(MC.step(surveyPts(k, f, x)))), top = Math.max(1, ...data.flatMap((d) => cols.map((m) => Math.abs(d.get(m) || 0))));
      rows.forEach(([label], i) => { const y = 18 + i * 34; txt(svg, label, L - 8, y + 4, { a: "end", size: 11.5, fill: INK2 }); line(svg, L, y, W - 8, y, { c: BASE }); cols.forEach((m, j) => { const v = data[i].get(m); if (!num(v)) return; const h = Math.abs(v) / top * 13; rect(svg, L + j * w + w * 0.25, v >= 0 ? y - h : y, w * 0.5, Math.max(1, h), v >= 0 ? UP : DOWN); txt(svg, sgn(v, 1), L + j * w + w / 2, v >= 0 ? y + 11 : y - 3, { a: "middle", size: 10 }); }); });
      cols.forEach((m, j) => txt(svg, m.slice(2), L + j * w + w / 2, 22 + rows.length * 34, { a: "middle", size: 10.5 }));
    });
    cap(host, "Which turned first, which is weaker, and how large the rebounds are say what kind of slowdown it is. Solid dots are the two-year highs, hollow the lows.");
  }

  /* ---- consumer ---- */
  const ZBANDS = [{ lo: 95, hi: 110, c: A, label: "95–110: strong long lean", op: ".1" }, { lo: 70, hi: 95, c: B, label: "70–95: maintain or lean long", op: ".1" }, { lo: 55, hi: 70, c: C3, label: "55–70: lean short", op: ".12" }, { lo: 0, hi: 55, c: MUTED, label: "outside the zones", op: ".16" }, { lo: 110, hi: 200, c: MUTED, label: "outside the zones", op: ".16" }];
  const ZNAME = { peak: "in the 95–110 zone", benign: "in the 70–95 zone", trough: "in the 55–70 zone", below: "below 55, outside the zones", above: "above 110, outside the zones" };
  function consInfo(x) {
    const ice = surveyPts("umich", "ice", x), icc = surveyPts("umich", "icc", x), typed = surveyPts("umich", "ics", x), pub = MC.months(x.m.umcsent, x.hist ? x.d : null, "umcsent"), map = new Map(pub.concat(typed)), agg = [...map.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
    return agg.length ? { ice, icc, agg, l: MC.last(agg) } : null;
  }
  function drawCons(host, x) {
    const c = consInfo(x);
    if (!c) { cap(host, "No figures by this date."); return; }
    const zoneChart = (h, label, pts, t0, extra) => plot(h, { aria: label, h: 210, t0, right: 100, series: [{ label, color: A, pts, endLabel: MC.last(pts)[1].toFixed(1) }], bands: ZBANDS, include: [52, 96], ...extra, fmt: (v) => v.toFixed(0), tipFmt: (v) => v.toFixed(1) });
    part(host, "Expectations first");
    if (c.ice.length >= 2) {
      ranged(host, "ice", [10, 0], (h, t0) => zoneChart(h, "Expectations index", c.ice, t0), x.d);
      const st = MC.step(c.ice); if (st.length) { part(host, "Monthly change in expectations"); plot(host, { aria: "Monthly change in expectations", h: 110, right: 12, series: [{ label: "Monthly change", bars: true, pts: st.slice(-60), fmt: (v) => sgn(v, 1) }], fmt: (v) => v.toFixed(0) }); }
    } else cap(host, "The expectations index is not free to download by program. It is on the university’s page each month: enter it below and it is drawn here, privately.");
    part(host, "Sentiment, the aggregate");
    const off = MC.offPeak(c.agg);
    ranged(host, "ics", [15, 0], (h, t0) => zoneChart(h, "Consumer sentiment (aggregate)", c.agg, t0, { levels: [{ v: 80, label: "80, guide 2" }, { v: 70, label: "70, guide 2", bold: !!(off && off.atPeak) }], segs: off && off.atPeak && off.months > 0 ? [{ pts: off.pts, color: C3, label: `${sgn(off.points, 0)} points in ${many(off.months, "month")}` }] : [] }), x.d);
    const run = MC.run(c.agg, 70), h1 = MC.headline(c.agg);
    cap(host, `${h1.v.toFixed(1)} in ${mon(h1.m)}${num(h1.ch) ? `, ${sgn(h1.ch, 1)} in the month` : ""}: ${ZNAME[MC.zone(h1.v)]}.${off && !off.atPeak ? ` Not at a peak in the past three years; ${run.side} 70 since ${mon(run.since)}.` : ""} Two separate guides: the shaded zones are the leaning guide. The dashed lines are the growth guide: several readings above 80 went with growth of about 2% or more and very good years for the market; 70 to 80 with positive returns; below 70 with very weak ones (parts of that guide are lost). Peaks and troughs cut both ways, and the Fed watches this too.`);
    part(host, "Time at extremes", "the count is " + OWN);
    const past = [["2007–09: about two years from peak to trough", 24, "2009-12-31"], ["2009–12: about three and a half years to regain 80", 42, "2012-12-31"]].filter((q) => x.d > q[2]);
    art(host, 46 + past.length * 30, "Months by zone over the last ten years, with two past episodes for scale", (svg, W) => {
      const pts = c.agg.slice(-120), w = (W - 12) / 120, col = { peak: A, benign: B, trough: C3, below: "var(--critical)", above: A };
      pts.forEach((p, i) => { const r = rect(svg, 6 + (120 - pts.length + i) * w, 18, Math.max(1, w - 0.6), 18, col[MC.zone(p[1])], { r: 0, op: ".75" }); tip(r, mon(p[0]), [["sentiment", p[1].toFixed(1)]]); });
      txt(svg, `${many(run.months, "month")} in a row ${run.side} 70`, W - 6, 12, { a: "end", size: 11.5, w: 700, fill: INK });
      past.forEach(([t, n], i) => { rect(svg, 6, 46 + i * 30, n * w, 8, MUTED, { op: ".35" }); txt(svg, t, 6, 66 + i * 30, { size: 10.5 }); });
    });
    if (c.ice.length >= 13 && c.icc.length >= 2) {
      part(host, "Which part is driving it");
      const ch = (p, n) => { const l = MC.last(p), q = p.find((z) => z[0] === MC.mIso(MC.mKey(l[0]) - n)); return q ? l[1] - q[1] : null; };
      equation(host, [{ v: sgn(ch(c.ice, 1), 1), k: "expectations, 1 month" }, "·", { v: sgn(ch(c.icc, 1), 1), k: "current conditions, 1 month" }, "·", { v: sgn(ch(c.ice, 12), 1), k: "expectations, 12 months" }, "·", { v: sgn(ch(c.icc, 12), 1), k: "current conditions, 12 months" }]);
      plot(host, { aria: "All three consumer series", h: 160, series: [{ label: "Expectations", color: A, pts: c.ice }, { label: "Current conditions", color: B, pts: c.icc }, { label: "Aggregate", color: MUTED, pts: c.agg.filter((p) => p[0] >= c.ice[0][0]) }], fmt: (v) => v.toFixed(0), tipFmt: (v) => v.toFixed(1), right: 14 });
    }
    overlayGrowth(host, x, "Sentiment", c.agg, MC.yearsBack(x.d, 20));
    cap(host, "Ask each month why consumers behave this way, and what it means for the cycle, real rates, money supply and the Fed. It is never read in absolute terms.");
  }

  /* ---- households ---- */
  function houseInfo(x) {
    const asOf = x.hist ? x.d : null, g = (k) => MC.months(x.m[k], asOf, k), r = realInfo(x);
    return [["Household debt to GDP", g("hhdebt"), (v) => pc(v, 1)], ["Debt payments, share of income", g("tdsp"), (v) => pc(v, 1)], ["Home mortgages owed", g("mortgages").map((p) => [p[0], p[1] / 1e6]), (v) => `$${v.toFixed(1)}T`], ["Real 10-year yield", r ? r.pts : [], (v) => pc(v, 1)]].filter((q) => q[1].length > 8);
  }
  function drawHouse(host, x) {
    cap(host, "Context to note each quarter, not a signal.");
    const grid = el("div", "mc-two");
    for (const [label, pts, f] of houseInfo(x)) {
      const c = el("div"), v = pts.slice(-Math.min(pts.length, pts[1] && MC.mKey(pts[1][0]) - MC.mKey(pts[0][0]) === 3 ? 80 : 240)), l = MC.last(v), q = v.map((p) => p[1]);
      const byQ = label !== "Real 10-year yield";
      part(c, `${label}: ${f(l[1])}`, byQ ? quarter(l[0]) : mon(l[0]));
      plot(c, { aria: label, h: 110, quarterly: byQ, series: [{ label, color: A, pts: v }], fmt: f });
      track(c, { aria: label + " within its range", lo: Math.min(...q), hi: Math.max(...q), v: l[1], rank: MC.pctRank(q, l[1]), of: "the period", fmt: f });
      grid.append(c);
    }
    host.append(grid);
  }

  /* ---- the list, in order ---- */
  const ROWS = [
    { id: "fed", stage: 1, name: "Fed watch", lens: "", draw: drawFed, read: (x) => { const f = fedInfo(x); return f ? { t: f.range ? `${f.range[0].toFixed(2)}–${f.range[1].toFixed(2)}%${f.move ? `, last change ${sgn(f.move.ch)}, effective ${day(f.move.d)}` : ""}` : pc(f.l[1]), mini: ["line", { v: f.dff.slice(-260).map((p) => p[1]) }] } : null; } },
    { id: "real", stage: 1, name: "Real 10-year yield", lens: "GL", draw: drawReal, read: (x) => { const r = realInfo(x); return r ? { t: `${pc(r.v, 1)}; ${sgn(r.ch12, 1)} over a year`, mini: ["line", { v: r.pts.slice(-120).map((p) => p[1]), level: 0 }] } : null; } },
    { id: "curve", stage: 1, name: "Yield curve", lens: "GL", draw: drawCurve, read: (x) => { const k = curveInfo(x); if (!k || !k.s) return null; const ch = k.w13 ? k.l[1] - k.w13[1] : null; return { t: `10s−2s ${sgn(k.s.spread)}, ${num(ch) ? (ch < 0 ? "flattening" : ch > 0 ? "steepening" : "unchanged") + " over 13 weeks" : ""}${k.above.length ? `; ${k.above.length} short maturities above the 10-year` : ""}`, mini: ["curve", { v: k.p.y }] }; } },
    { id: "credit", stage: 1, name: "Corporate credit", lens: "GL", draw: drawCredit, read: (x) => { const g = creditInfo(x); if (g) return { t: `AA ${fmt.num(g.aa.l[1], 0)} · BBB ${fmt.num(g.bbb.l[1], 0)} · CCC ${fmt.num(g.ccc.l[1], 0)} bp; CCC ${sgn(g.ccc.ch13, 0)} in 13 weeks`, mini: ["line", { v: g.ccc.s.map((p) => p[1]) }] }; const b = x.m.moodys ? MC.weeks(x.m.moodys.baa, x.hist ? x.d : null) : [], l = MC.last(b); return l ? { t: `Baa ${fmt.num(l[1] * 100, 0)} bp over the 10-year (stand-in)`, mini: ["line", { v: b.slice(-156).map((p) => p[1]) }] } : null; } },
    { id: "vix", stage: 1, name: "VIX, alongside", lens: "L", draw: drawVix, read: (x) => { const v = vixPts(x), l = MC.last(v), p = l ? MC.at(v, since(l[0], 4)) : null; return l ? { t: `${l[1].toFixed(1)} on ${day(l[0])}${p ? `, ${sgn(l[1] - p[1], 1)} in 4 weeks` : ""}`, mini: ["line", { v: v.slice(-104).map((q) => q[1]) }] } : null; } },
    { id: "m2", stage: 1, name: "M2: confirm or question", lens: "L", draw: drawM2, read: (x) => { const r = m2Info(x); return r ? { t: `${sgn(r.m.v, 2, "%")} in ${mon(r.m.m)}, higher than ${Math.round(r.m.rank)}% of months`, mini: ["bars", { v: r.mom.slice(-18).map((p) => p[1]) }] } : null; } },
    ...["ismM", "ismS"].map((k) => ({ id: k, stage: 2, name: k === "ismM" ? "ISM manufacturing" : "ISM services", lens: "G", draw: drawSurvey(k), captions: LEANS, read: (x) => { const s = surveyData(k, x), h = MC.headline(s.pmi); return h ? { t: `${h.v.toFixed(1)} in ${mon(h.m)}${num(h.ch) ? `, ${sgn(h.ch, 1)}` : ""}${s.src === "standin" ? " (stand-in)" : ""}`, mini: ["line", { v: s.pmi.slice(-36).map((p) => p[1]), level: 50 }] } : { t: "no figures entered yet", mini: ["line", {}] }; } })),
    { id: "both", stage: 2, name: "Services beside manufacturing", lens: "G", draw: drawBoth, read: (x) => { const a = MC.last(surveyPts("ismM", "pmi", x)), b = MC.last(surveyPts("ismS", "pmi", x)); return a && b ? { t: `manufacturing ${a[1].toFixed(1)} (${mon(a[0])}), services ${b[1].toFixed(1)} (${mon(b[0])})`, mini: ["bars", { v: [a[1] - 50, b[1] - 50] }] } : { t: "needs both surveys entered", mini: ["line", {}] }; } },
    { id: "cons", stage: 2, name: "Consumer sentiment", lens: "G", draw: drawCons, read: (x) => { const c = consInfo(x); return c ? { t: `${c.l[1].toFixed(1)} in ${mon(c.l[0])}, ${ZNAME[MC.zone(c.l[1])]}${c.ice.length ? `; expectations ${MC.last(c.ice)[1].toFixed(1)}` : ""}`, mini: ["line", { v: c.agg.slice(-60).map((p) => p[1]), level: 70 }] } : null; } },
    { id: "house", stage: 2, name: "Household capacity", lens: "", draw: drawHouse, read: (x) => { const h = houseInfo(x); return h.length ? { t: h.slice(0, 2).map(([n, p, f]) => `${n.charAt(0).toLowerCase() + n.slice(1)} ${f(MC.last(p)[1])}`).join("; "), mini: ["line", { v: h[0][1].map((p) => p[1]) }] } : null; } },
  ];
  // which way a recorded read points in a lens: an arrow on the board, never added up
  const ARROW = { real: { cheap: 1, dear: -1 }, curve: { normal: 1, toinv: -1, tosteep: 1, inverted: -1 }, credit: { calm: 1, widening: -1, blowout: -1, easing: 1 }, vix: { low: 1, falling: 1, rising: -1, high: -1 }, m2: {}, ismM: { rising: 1, peak: 0, below: -1, trough: 1 }, ismS: { rising: 1, peak: 0, below: -1, trough: 1 }, both: {}, cons: { strong: 1, long: 1, short: -1, context: 0 } };

  /* ================================ the page ================================ */

  let X = null, HIST = null;
  const view = new Map();       // row id -> its nodes, made once
  const ageText = (n) => (n === 0 ? "today" : n === 1 ? "yesterday" : `${n} days ago`);
  const ENTRY = { ismM: "ismM", ismS: "ismS", cons: "umich" };
  const DATA_ROWS = new Set(["ismM", "ismS", "both", "cons"]);
  function ctx(data, histDate) {
    const d = histDate || TW.today();
    return data && data.macro && typeof data.macro === "object" && !Array.isArray(data.macro) ? { m: data.macro, d, hist: !!histDate, data } : null;
  }
  function readOf(row, x) { try { return row.read(x); } catch (e) { return null; } }
  function rowNode(row) {
    const det = el("details", "card mc-row"), sum = el("summary"), tick = el("span", "mc-tick"), name = el("span", "mc-name", row.name), cad = el("span", "mc-cad", CADENCE[TC.CHECKS[row.id].c][0][0]), pic = el("span", "mc-mini"), say = el("span", "mc-say"), own = el("span", "mc-own"), body = el("div", "mc-body"), pics = el("div", "mc-pics");
    det.dataset.row = row.id;
    cad.title = `${CADENCE[TC.CHECKS[row.id].c][0]}: ${CADENCE[TC.CHECKS[row.id].c][1]}`;
    sum.append(tick, name, cad, pic, say, own);
    det.append(sum, body);
    const n = { det, tick, pic, say, own, body, pics, row, stale: true, replay: el("p", "meta", "Replaying the past: read it cold. Reads and ticks are never back-dated, so nothing is recorded here.") };
    n.reads = readPart(n);
    n.form = ENTRY[row.id] ? entry(ENTRY[row.id]) : null;
    body.append(n.reads.node, n.replay, pics, ...(n.form ? [n.form.node] : []));
    det.addEventListener("toggle", () => { if (det.open) draw(n); });
    return n;
  }
  /** The pictures, redrawn only when something they show has changed and the row is open. */
  function draw(n) {
    if (!n.stale) return;
    n.stale = false;
    n.pics.replaceChildren();
    if (!X) return;
    try { n.row.draw(n.pics, X); } catch (e) { n.pics.append(el("p", "mc-note", "This picture could not be drawn from the data on hand.")); console.error(n.row.id, e); }
  }
  /** Read buttons and note, made once: a click can never land on a button that was rebuilt under the pointer. */
  function readPart(n) {
    const id = n.row.id, spec = TC.CHECKS[id], node = el("div", "mc-reads"), row = el("div", "tw-choice"), says = el("p", "meta"), note = document.createElement("input"), buttons = [];
    row.setAttribute("role", "group"); row.setAttribute("aria-label", "Your read: " + n.row.name);
    for (const [k, label] of Object.entries(spec.reads)) { const b = btn(label, () => { if (TW.settled()) TW.setCheck(id, { read: k }); }, false); buttons.push([k, b]); row.append(b); }
    const clear = btn("Clear read", () => { if (TW.settled()) TW.setCheck(id, { read: null }); });
    row.append(btn(buttons.length ? "Looked, no change" : "Looked at it", () => { if (TW.settled()) TW.setCheck(id); }), clear);
    note.type = "text"; note.maxLength = 400;
    note.placeholder = id === "fed" ? "What is the Fed saying it will do?" : id === "cons" ? "Why are consumers behaving this way?" : id.startsWith("ism") ? "Where from, where now, where next? Any industry worth a look (a clue, not an idea)" : "A line for yourself (optional)";
    note.setAttribute("aria-label", "Your note: " + n.row.name);
    let dirty = false;
    note.addEventListener("input", () => { dirty = true; });
    note.addEventListener("change", () => { if (!dirty) return; dirty = false; TW.setCheck(id, { note: note.value }); });
    node.append(el("div", "tile-label", "Your read (private; a tick means looked at, never passed)"), row, says, note);
    return { node, sync() {
      const c = TW.looked(id), read = c ? c.read : undefined, lean = n.row.captions && read ? n.row.captions[read] : "";
      for (const [k, b] of buttons) b.setAttribute("aria-pressed", String(read === k));
      clear.hidden = !read;
      says.hidden = !lean;
      says.textContent = lean ? `The investment philosophy’s lean for this state: ${lean}. One input among several, for your judgment.` : "";
      if (!dirty) note.value = (c && c.note) || "";
    } };
  }
  function summary(n) {
    const c = TW.looked(n.row.id), spec = TC.CHECKS[n.row.id], due = MC.due(c, spec.c, TW.today()), r = X ? readOf(n.row, X) : null;
    n.tick.textContent = HIST ? "" : due.due ? "○" : "✓";
    n.tick.className = "mc-tick" + (due.due ? "" : " on");
    n.tick.title = HIST ? "" : due.days === null ? "Not looked at yet" : `Looked at ${ageText(due.days)}${due.due ? ": due again" : ""}`;
    n.pic.replaceChildren(r ? mini(...r.mini) : mini("line", {}));
    n.say.textContent = r ? r.t : "no data";
    n.own.replaceChildren();
    if (!HIST) { if (c && c.read) n.own.append(el("span", "mc-read", spec.reads[c.read])); n.own.append(el("span", "meta", due.days === null ? "not looked at yet" : `${ageText(due.days)}${due.due ? " · due" : ""}`)); }
    n.reads.node.hidden = !!HIST;
    n.replay.hidden = !HIST;
    if (n.form) n.form.node.hidden = !!HIST;
    n.reads.sync();
    if (n.form) n.form.sync();
  }
  function progress() {
    const host = document.querySelector("#mc-progress");
    if (!host) return;
    host.replaceChildren();
    if (!X || HIST) return;
    for (const [c, label] of [["W", "Past 7 days"], ["M", "This month"], ["Q", "This quarter"]]) {
      const ids = ROWS.filter((r) => TC.CHECKS[r.id].c === c), done = ids.filter((r) => !MC.due(TW.looked(r.id), c, X.d).due).length, g = el("span", "mc-prog");
      g.append(el("span", "meta", label));
      ids.forEach((r, i) => { const s = el("span", "mc-pip" + (i < done ? " on" : "")); g.append(s); });
      g.append(el("span", "meta", `${done} of ${ids.length}`));
      host.append(g);
    }
    host.append(el("span", "meta", "A count of rows looked at, on " + OWN + " schedule."));
  }
  const heading = (host, title, badge) => { const r = el("div", "card-title-row"); r.append(el("h3", null, title)); if (badge) r.append(el("span", "src-badge", badge)); host.append(r); };
  function board() {
    const host = document.querySelector("#mc-board");
    if (!host) return;
    host.replaceChildren();
    heading(host, "Everything together, in order");
    if (!X) { cap(host, "The checklist’s data has not been downloaded yet. It arrives with the next update."); return; }
    const t = el("table", "mc-board"), hr = el("tr");
    for (const h of ["", "Check", "Reading", "Your read", "Growth", "Liquidity"]) hr.append(el("th", null, h));
    t.append(hr);
    const arrow = (v) => { const s = el("span", "mc-arrow " + (v > 0 ? "up" : v < 0 ? "down" : ""), v > 0 ? "▲" : v < 0 ? "▼" : v === 0 ? "•" : ""); if (num(v)) s.title = v > 0 ? "points to more" : v < 0 ? "points to less" : "points neither way"; return s; };
    for (const n of view.values()) {
      const r = readOf(n.row, X), c = HIST ? null : TW.looked(n.row.id), tr = el("tr"), v = c && c.read && ARROW[n.row.id] ? ARROW[n.row.id][c.read] : undefined, jump = btn(n.row.name, () => { n.det.open = true; n.det.scrollIntoView({ block: "start" }); n.det.querySelector("summary").focus({ preventScroll: true }); });
      jump.className = "mc-jump";
      const cells = [el("td"), el("td"), el("td", null, r ? r.t : "no data"), el("td", null, c && c.read ? TC.CHECKS[n.row.id].reads[c.read] : "—"), el("td", "c"), el("td", "c")];
      cells[0].append(r ? mini(...r.mini) : mini("line", {})); cells[1].append(jump);
      if (n.row.lens.includes("G")) cells[4].append(arrow(v)); if (n.row.lens.includes("L")) cells[5].append(arrow(v));
      tr.append(...cells); t.append(tr);
    }
    const w = el("div", "table-scroll"); w.append(t); host.append(w);
    cap(host, `Growth drives earnings; liquidity drives prices. Never one indicator alone, and there are no totals: combining them is a judgment. Which column a row sits in, and the way an arrow points, are ${OWN}.`);
  }
  /** What you expect: the toggles and the note are made once, only the drawing beside them is redrawn. */
  let OUT = null;
  function outputs() {
    const host = document.querySelector("#mc-view");
    if (!host) return;
    if (!OUT || !host.contains(OUT.left)) {
      host.replaceChildren();
      heading(host, "What you expect", "PRIVATE · SAVED WITH YOUR TRADES");
      const wrap = el("div", "mc-outputs"), left = el("div"), right = el("div", "mc-side"), buttons = [];
      const flip = (key, k, b) => { buttons.push([key, k, b]); return b; };
      const toggle = (key, label, opts) => { const r = el("div", "mc-out"), g = el("div", "tw-choice"); g.setAttribute("role", "group"); g.setAttribute("aria-label", label); for (const [k, t] of opts) g.append(flip(key, k, btn(t, () => { if (TW.settled()) TW.setView({ [key]: TW.view()[key] === k ? null : k }); }, false))); r.append(el("span", "tile-label", label), g); left.append(r); };
      toggle("gdp", "Growth (real GDP)", [["upfast", "Positive, speeding up"], ["upslow", "Positive, slowing"], ["down", "Negative"]]);
      toggle("earn", "Company earnings", [["up", "Up"], ["down", "Down"]]);
      toggle("mkt", "Stock market", [["up", "Up"], ["down", "Down"]]);
      toggle("vol", "Volatility", [["up", "Up"], ["down", "Down"]]);
      toggle("liq", "Liquidity", [["more", "More"], ["less", "Less"]]);
      const f = el("div", "mc-out"), undo = document.createElement("input"), fedSay = el("span", "meta");
      undo.type = "text"; undo.maxLength = 400; undo.setAttribute("aria-label", "What could the Fed do that would undo this view?");
      let dirty = false;
      undo.addEventListener("input", () => { dirty = true; });
      undo.addEventListener("change", () => { if (!dirty) return; dirty = false; TW.setView({ undo: undo.value }); });
      f.append(el("span", "tile-label", "What could the Fed do that would undo this view?"), undo, fedSay);
      left.append(f);
      const title = el("div", "tile-label"), grid = el("div"), lw = el("div", "mc-loop");
      lw.setAttribute("role", "group"); lw.setAttribute("aria-label", "Where in the money loop");
      [[1, "Money cheap"], [2, "Liquidity and growth rising"], [3, "Money dearer"], [4, "Growth slowing"]].forEach(([k, t], j) => { lw.append(flip("loop", k, btn(t, () => { if (TW.settled()) TW.setView({ loop: TW.view().loop === k ? null : k }); }, false))); if (j < 3) lw.append(el("span", "op", "→")); });
      lw.append(el("span", "op", "↺"));
      right.append(title, grid, el("p", "meta", "First digit the market, second the sign of growth: slowing but still positive is a 1."), el("div", "tile-label", "Where in the loop? You place the marker"), lw, el("p", "meta", "Cheap money lifts borrowing, earnings and multiples; then money gets dearer, growth slows, multiples and earnings come down. The ring is the investment philosophy’s; the marker is yours."));
      wrap.append(left, right);
      host.append(wrap);
      OUT = { left, buttons, undo, fedSay, title, grid, code: undefined, clean: () => !dirty };
    }
    const v = TW.view(), fed = TW.looked("fed"), code = MC.situation(v);
    host.classList.toggle("history-dim", !!HIST);
    for (const [key, k, b] of OUT.buttons) { b.setAttribute("aria-pressed", String(v[key] === k)); b.disabled = !!HIST; }
    OUT.undo.disabled = !!HIST;
    if (OUT.clean()) OUT.undo.value = v.undo || "";
    OUT.fedSay.textContent = fed && fed.read ? `You read the Fed as ${TC.CHECKS.fed.reads[fed.read].toLowerCase()}.` : "You have not recorded a read of the Fed yet.";
    OUT.title.textContent = "The situation you are describing" + (code ? `: ${code}` : "");
    if (OUT.code === code) return;
    OUT.code = code;
    OUT.grid.replaceChildren();
    art(OUT.grid, 150, code ? `Situation ${code}` : "Situation grid, not set yet", (svg, W) => {
      const s = Math.min(130, (W - 84) / 2), h = 58, x0 = 78, y0 = 22;
      txt(svg, "Growth positive", x0 + s / 2, 14, { a: "middle", size: 10.5 }); txt(svg, "Growth negative", x0 + s * 1.5 + 6, 14, { a: "middle", size: 10.5 });
      [["1-1", 0, 0, "the usual state"], ["1-0", 1, 0, "not covered by the investment philosophy as recorded here"], ["0-1", 0, 1, "market falls, growth slows"], ["0-0", 1, 1, "both fall"]].forEach(([c, cx, cy, t]) => {
        const X0 = x0 + cx * (s + 6), Y0 = y0 + cy * (h + 6), on = c === code, r = rect(svg, X0, Y0, s, h, on ? A : MUTED, { op: on ? ".9" : c === "1-0" ? ".08" : ".18", r: 8 });
        if (c === "1-0") { r.setAttribute("stroke-dasharray", "4 4"); r.style.stroke = MUTED; }
        const n = txt(svg, c, X0 + s / 2, Y0 + 26, { a: "middle", size: 16, w: 700, fill: on ? "#fff" : INK }); if (on) n.style.stroke = "none";
        tip(r, c, [[t, ""]]);
      });
      txt(svg, "Market up", x0 - 8, y0 + h / 2 + 4, { a: "end", size: 10.5 }); txt(svg, "Market down", x0 - 8, y0 + h * 1.5 + 10, { a: "end", size: 10.5 });
    });
  }
  /** Draw everything for a date. histDate null = today. Rows are kept: only what they show is brought up to date. */
  function render(data, histDate) {
    X = ctx(data, histDate);
    HIST = histDate || null;
    for (const s of [1, 2]) {
      const host = document.querySelector("#mc-stage" + s);
      if (!host) continue;
      const rows = ROWS.filter((r) => r.stage === s);
      if (!rows.every((r) => view.has(r.id) && host.contains(view.get(r.id).det))) { host.replaceChildren(); for (const row of rows) { if (!view.has(row.id)) view.set(row.id, rowNode(row)); host.append(view.get(row.id).det); } }
      for (const row of rows) { const n = view.get(row.id); n.det.hidden = !X; n.stale = true; summary(n); if (n.det.open) draw(n); }
      let none = host.querySelector(".mc-none");
      if (!X && !none) { none = el("div", "card mc-none", "The checklist’s data has not been downloaded yet. It arrives with the next update."); host.append(none); }
      if (X && none) none.remove();
    }
    progress(); board(); outputs();
    const w = document.querySelector("#mc-stale"), old = X ? MC.daysBetween(String(X.m.fetchedAt || "").slice(0, 10) || X.d, TW.today()) : 0;
    if (w) { w.replaceChildren(); if (X && !HIST && old > 2) w.append(el("p", "mc-note", `The checklist’s figures were last downloaded ${old} days ago.`)); }
  }
  let later = null;
  /** Something the owner recorded changed. With data=true the pictures that use entered figures change too. */
  function changed(data) {
    for (const n of view.values()) { summary(n); if (data && DATA_ROWS.has(n.row.id)) { n.stale = true; if (n.det.open) draw(n); } }
    outputs();
    // the board holds buttons: it is redrawn once the click that caused this has landed
    clearTimeout(later);
    later = setTimeout(() => { progress(); board(); }, 220);
  }
  /** The rows as evidence in the trade workflow: your own read of each, opening to the same picture. */
  function evidence(data) {
    const x = ctx(data, null);
    if (!x) return [];
    return ROWS.map((row) => { const r = readOf(row, x), c = TW.looked(row.id), due = MC.due(c, TC.CHECKS[row.id].c, x.d); return { id: "mc-" + row.id, name: row.name, value: `${c && c.read ? "You read: " + TC.CHECKS[row.id].reads[c.read] + (due.due ? " (due again)" : "") : "not read yet"}${r ? " · " + r.t : ""}`, lean: 0, mini: r ? mini(...r.mini) : mini("line", {}), foot: "Context for your macro call: no row sets it.", draw: (h) => row.draw(h, x) }; });
  }
  return { render, changed, evidence, parseRows, ROWS, rowsDone: () => ROWS.filter((r) => !MC.due(TW.looked(r.id), TC.CHECKS[r.id].c, TW.today()).due).length };
})();
if (typeof CURRENT !== "undefined" && CURRENT) MACRO.render(CURRENT, CURRENT_HIST !== null && CURRENT.history ? CURRENT.history.rows[CURRENT_HIST].d : null);
