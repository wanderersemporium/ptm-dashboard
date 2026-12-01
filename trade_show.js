/* Trade workflow — "show your work": every piece of macro and micro evidence as a
   row with a miniature, opening to a picture of how its number was reached. Draws only;
   the numbers come from data.json and trade_calc.js. */
"use strict";

const TWShow = (ui) => {
  const { num } = TC;
  const { frame, pathOf, spread, legendRow, usd, sgnUsd, signed, pct } = ui;
  // a halo in the card color keeps numbers readable where lines cross them
  const txt = (svg, s, x, y, o) => { const t = ui.txt(svg, s, x, y, o); t.style.stroke = "var(--surface)"; t.style.strokeWidth = "3.5px"; t.style.paintOrder = "stroke"; t.style.strokeLinejoin = "round"; return t; };
  const onFill = (t) => { t.style.fill = "#fff"; t.style.stroke = "none"; return t; };
  const STOCK = "var(--series-1)", GROUP = "var(--series-2)", MUTED = "var(--muted)", INK = "var(--ink)", INK2 = "var(--ink-2)";
  const UP = "var(--div-pos)", DOWN = "var(--div-neg)", GUIDE = "var(--series-3)";
  const MARKS = { for: "✓", against: "✗", context: "•" };
  const x1 = (v) => (num(v) ? v.toFixed(1) + "×" : "—");
  const g0 = (v) => (num(v) ? signed(v, Math.abs(v) < 10 ? 1 : 0) : "—");
  const epsUsd = (v) => (num(v) ? (v < 0 ? "−$" : "$") + Math.abs(v).toFixed(2) : "—");
  const bigUsd = (v) => (!num(v) ? "—" : Math.abs(v) >= 1e12 ? "$" + (v / 1e12).toFixed(2) + "T" : Math.abs(v) >= 1e9 ? "$" + (v / 1e9).toFixed(Math.abs(v) >= 1e11 || v % 1e9 === 0 ? 0 : Math.abs(v) >= 1e10 ? 1 : 2) + "B" : "$" + (v / 1e6).toFixed(0) + "M");
  const big3Usd = (v) => (!num(v) ? "—" : Math.abs(v) >= 1e12 ? "$" + (v / 1e12).toFixed(3) + "T" : Math.abs(v) >= 1e9 ? "$" + (v / 1e9).toFixed(Math.abs(v) >= 1e11 ? 1 : Math.abs(v) >= 1e10 ? 2 : 3) + "B" : "$" + (v / 1e6).toFixed(1) + "M");
  // company accounts are not always in dollars
  const big = bigUsd, eps$ = epsUsd;
  const inCur = (cur, f) => (v) => (!cur || cur === "USD" ? f(v) : f(v).replace("$", "") + " " + cur);
  const mon = (iso) => (iso ? new Date(iso + "T12:00:00Z").toLocaleString("en-US", { month: "short", year: "2-digit", timeZone: "UTC" }).replace(" ", " ’") : "");
  const shift = (iso, years) => (iso ? String(+iso.slice(0, 4) + years) + iso.slice(4) : null);

  /* ================================ small pieces ================================ */

  const line = (svg, x1_, y1, x2, y2, o = {}) => { const l = svgEl("line", { x1: x1_, y1, x2, y2, "stroke-width": o.w || 1, ...(o.dash ? { "stroke-dasharray": o.dash } : {}) }); l.style.stroke = o.c || "var(--grid)"; svg.append(l); return l; };
  const rect = (svg, x, y, w, h, fill, o = {}) => { const r = svgEl("rect", { x, y, width: Math.max(0, w), height: Math.max(0, h), rx: o.r ?? 3 }); r.style.fill = fill; if (o.op) r.style.fillOpacity = o.op; if (o.stroke) { r.style.stroke = o.stroke; r.setAttribute("stroke-width", o.sw || 1.5); if (o.dash) r.setAttribute("stroke-dasharray", o.dash); } svg.append(r); return r; };
  const dot = (svg, x, y, r, fill, o = {}) => { const c = svgEl("circle", { cx: x, cy: y, r }); c.style.fill = fill; if (o.op) c.style.fillOpacity = o.op; if (o.ring) { c.style.stroke = "var(--surface)"; c.setAttribute("stroke-width", 2); } svg.append(c); return c; };
  const path = (svg, pts, c, w = 2, o = {}) => { const p = svgEl("path", { d: pathOf(pts), fill: "none", "stroke-width": w, "stroke-linejoin": "round", "stroke-linecap": "round", ...(o.dash ? { "stroke-dasharray": o.dash } : {}) }); p.style.stroke = c; svg.append(p); return p; };
  const still = { n: 0, at: () => 0, show() {} };
  /** A drawing without a crosshair (its numbers are already on it). */
  function art(host, H, aria, draw) {
    const w = el("div", "chart-wrap");
    w.setAttribute("role", "img");
    w.setAttribute("aria-label", aria);
    host.append(w);
    responsiveMount(w, (W) => { const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H }); draw(svg, W); return svg; });
  }
  const tip = (node, title, rows) => {
    const f = (e) => tooltip.show(ttRows(title, rows.map(([label, value, color]) => ({ label, value, color: color || MUTED }))), e.clientX, e.clientY);
    node.addEventListener("pointermove", f);
    node.addEventListener("pointerleave", () => tooltip.hide());
  };
  /** Equation strip: blocks joined by operators. parts: "÷" | {v, k, tone}. */
  function equation(parts, cls = "") {
    const w = el("div", "sw-eq " + cls);
    for (const p of parts) {
      if (typeof p === "string") { w.append(el("span", "op", p)); continue; }
      const b = el("span", "blk" + (p.tone ? " " + p.tone : ""));
      b.append(el("strong", null, p.v), el("span", null, p.k));
      w.append(b);
    }
    return w;
  }
  const result = (mark, dir) => ({ v: MARKS[mark] || "•", k: !dir ? "no direction yet" : mark === "context" ? "context" : `${mark} a ${dir}`, tone: mark });
  const part = (title) => el("div", "sw-part", title);

  /** A track with colored zones and one or more markers. zones: [{to, tone, label}] ascending. */
  function scale(host, o) {
    const labels = o.zones.some((z) => z.label), H = labels ? 84 : 70;
    art(host, H, o.aria, (svg, W) => {
      const L = 8, R = 8, T = 34, h = 16;
      const f = o.log ? Math.log : (v) => v, a = f(o.min), b = f(o.max);
      const x = (v) => L + (f(TC.num(v) ? Math.max(o.min, Math.min(o.max, v)) : o.min) - a) / (b - a) * (W - L - R);
      let from = o.min;
      o.zones.forEach((z, i) => {
        const xa = x(from), xb = x(z.to), c = { good: "var(--good)", bad: "var(--critical)", warn: "var(--warning)", mid: MUTED }[z.tone] || MUTED;
        rect(svg, xa + (i ? 1 : 0), T, xb - xa - (i ? 1 : 0), h, c, { op: z.tone === "mid" || !z.tone ? ".16" : ".3", r: 2 });
        if (z.label && xb - xa > z.label.length * 5.4 + 6) txt(svg, z.label, (xa + xb) / 2, T + h + 14, { a: "middle", size: 10.5, fill: INK2 });
        if (z.tick !== false && i < o.zones.length - 1) txt(svg, z.tickLabel ?? o.fmt(z.to), xb, T + h + (labels ? 28 : 14), { a: "middle", size: 10 });
        from = z.to;
      });
      const ms = o.marks.filter((m) => num(m.v)).map((m) => ({ ...m, x: x(m.v) }));
      for (const m of ms) {
        const c = m.color || INK;
        if (m.main) { const p = svgEl("path", { d: `M${m.x - 6},${T - 9}L${m.x + 6},${T - 9}L${m.x},${T - 1}Z` }); p.style.fill = c; svg.append(p); line(svg, m.x, T, m.x, T + h, { c, w: 2 }); }
        else line(svg, m.x, T - 4, m.x, T + h + 4, { c, w: 2, dash: "3 2" });
      }
      const lab = ms.map((m) => ({ m, w: m.label.length * 6.4 })).sort((p, q) => p.m.x - q.m.x);
      let edge = -1e9;
      for (const l of lab) { let cx = Math.max(L + l.w / 2, Math.min(W - R - l.w / 2, l.m.x)); if (cx - l.w / 2 < edge + 8) cx = edge + 8 + l.w / 2; l.cx = cx; edge = cx + l.w / 2; }
      let over = edge - (W - R);
      for (let i = lab.length - 1; i >= 0 && over > 0; i--) { lab[i].cx -= over; over = i ? lab[i - 1].cx + lab[i - 1].w / 2 + 8 - (lab[i].cx - lab[i].w / 2) : 0; }
      for (const l of lab) txt(svg, l.m.label, l.cx, T - 14, { a: "middle", size: 11.5, w: l.m.main ? 700 : 500, fill: l.m.main ? INK : INK2 });
    });
  }

  /** Vertical bars. bars: [{label, v, kind, low, high, done, sub, color}] */
  function bars(host, o) {
    const H = o.h || 230, B = o.bars;
    frame(host, H, o.aria, (svg, W) => {
      const L = 8, R = 8, T = o.arrows ? 46 : 24, Bt = 34;
      const all = B.flatMap((b) => [b.v, b.low, b.high, b.guide && b.guide.low, b.guide && b.guide.high]).filter(num);
      let lo = Math.min(0, ...all), hi = Math.max(0, ...all);
      const padv = (hi - lo || 1) * 0.1; hi += hi > 0 ? padv : 0; lo -= lo < 0 ? padv * 1.4 : 0;
      if (hi === lo) hi = lo + 1;
      const slot = (W - L - R) / B.length, bw = Math.min(64, slot * 0.58), y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - Bt), cx = (i) => L + slot * (i + 0.5);
      line(svg, L, y(0), W - R, y(0), { c: "var(--baseline)", w: 1.5 });
      B.forEach((b, i) => {
        if (!num(b.v)) { txt(svg, "n/a", cx(i), y(0) - 6, { a: "middle" }); txt(svg, b.label, cx(i), H - 18, { a: "middle", size: 11, fill: INK2 }); return; }
        const c = b.color || STOCK, x = cx(i) - bw / 2, top = Math.min(y(b.v), y(0)), h = Math.abs(y(b.v) - y(0));
        if (b.kind === "est") {
          rect(svg, x, top, bw, h, c, { op: ".28", stroke: c });
          if (num(b.done) && b.done * b.v > 0) { const t2 = Math.min(y(b.done), y(0)); rect(svg, x, t2, bw, Math.abs(y(b.done) - y(0)), c, { op: ".85" }); }
        } else if (b.kind === "ext") rect(svg, x, top, bw, h, "transparent", { stroke: c, dash: "4 3" });
        else rect(svg, x, top, bw, h, c, { op: b.dim ? ".4" : "1" });
        if (num(b.low) && num(b.high) && b.high > b.low) { const m = cx(i) + bw * 0.32; line(svg, m, y(b.low), m, y(b.high), { c: INK, w: 1.5 }); for (const e of [b.low, b.high]) line(svg, m - 5, y(e), m + 5, y(e), { c: INK, w: 1.5 }); }
        if (b.guide) {       // what the company itself forecast: a bracket on the left of the bar
          const m = cx(i) - bw / 2 - 7, a = num(b.guide.low) ? b.guide.low : b.guide.high, z = num(b.guide.high) ? b.guide.high : b.guide.low, open = !num(b.guide.low) || !num(b.guide.high);
          line(svg, m, y(a), m, y(z), { c: GUIDE, w: 3 });
          for (const e of [a, z]) line(svg, m - 4, y(e), m + 6, y(e), { c: GUIDE, w: 2.5 });
          if (open) {          // "at least" points up from its level, "at most" points down
            const s = num(b.guide.low) ? -1 : 1, y0 = y(a), hd = svgEl("path", { d: `M${m - 5},${y0 + s * 12}L${m + 1},${y0 + s * 22}L${m + 7},${y0 + s * 12}Z` });
            line(svg, m + 1, y0, m + 1, y0 + s * 13, { c: GUIDE, w: 3 }); hd.style.fill = GUIDE; svg.append(hd);
          } else if (a === z) dot(svg, m + 1, y(a), 4, GUIDE, { ring: true });
        }
        txt(svg, o.fmt(b.v), num(b.high) && b.high > b.low ? cx(i) - 6 : cx(i), b.v >= 0 ? Math.min(top, num(b.high) ? Math.max(top - 2, y(b.high) + 4) : top) - 5 : top + h + 13, { a: "middle", size: 12, w: 650, fill: INK });
        txt(svg, b.label, cx(i), H - 18, { a: "middle", size: 11, fill: INK2 });
        if (b.sub && slot > b.sub.length * 5) txt(svg, b.sub, cx(i), H - 5, { a: "middle", size: 10 });
      });
      for (const a of o.arrows || []) {
        const i = a.to, g = a.g;
        if (!num(g) || i < 1) continue;
        const xa = cx(i - 1), xb = cx(i), c = g >= 0 ? UP : DOWN, ya = 22, t = g0(g), w = Math.max(44, t.length * 7.4 + 12);
        path(svg, [[xa, ya + 12], [xa, ya], [xb - 6, ya]], a.hl ? c : "var(--baseline)", a.hl ? 2 : 1.25);
        const hd = svgEl("path", { d: `M${xb - 7},${ya - 4}L${xb},${ya}L${xb - 7},${ya + 4}Z` }); hd.style.fill = a.hl ? c : "var(--baseline)"; svg.append(hd);
        const px = (xa + xb) / 2;
        rect(svg, px - w / 2, ya - 11, w, 22, a.hl ? c : "var(--surface)", { r: 11, stroke: a.hl ? c : "var(--baseline)", sw: 1 });
        const lab = txt(svg, t, px, ya + 4.5, { a: "middle", size: 12.5, w: 700 }); if (a.hl) onFill(lab); else lab.style.fill = INK;
      }
      const api = { n: B.length, at: (rx) => Math.max(0, Math.min(B.length - 1, Math.floor((rx - L) / slot))), show(i, cxp, cyp) {
        const b = B[i], r = svg.getBoundingClientRect();
        if (!b || !num(b.v)) return;
        tooltip.show(ttRows(b.full || b.label, [{ label: b.what || "Value", color: b.color || STOCK, value: o.fmt(b.v) }, ...(num(b.done) ? [{ label: "Reported so far", color: STOCK, value: o.fmt(b.done) }] : []), ...(num(b.low) ? [{ label: "Analyst range", color: INK, value: `${o.fmt(b.low)} to ${o.fmt(b.high)}` }] : []), ...(b.guide ? [{ label: "Company guidance", color: GUIDE, value: b.guide.text }] : [])]), cxp ?? r.left + cx(i), cyp ?? r.top + H / 2);
      } };
      return api;
    });
  }

  /** Line chart on real dates. series: [{label, color, pts: [[iso, v]], w, dash}] */
  function lines(host, o) {
    const H = o.h || 240, S = o.series.filter((s) => s.pts.length > 1);
    if (!S.length) { host.append(el("div", "meta", "no data")); return; }
    const t = (d) => Date.parse(d), all = S.flatMap((s) => s.pts.map((p) => p[1])), extra = (o.levels || []).map((l) => l.v).filter(num);
    const t0 = Math.min(...S.map((s) => t(s.pts[0][0]))), t1 = Math.max(...S.map((s) => t(s.pts[s.pts.length - 1][0])));
    let lo = Math.min(...all, ...extra), hi = Math.max(...all, ...extra);
    const pad = (hi - lo || Math.abs(hi) || 1) * 0.08; lo -= pad; hi += pad;
    if (num(o.floor)) lo = Math.max(lo, o.floor);
    frame(host, H, o.aria, (svg, W) => {
      const L = 46, R = o.right || 64, T = 14, B = 22;
      const x = (d) => L + (t(d) - t0) / Math.max(1, t1 - t0) * (W - L - R), y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
      for (const z of o.bands || []) rect(svg, L, y(Math.min(hi, z.hi)), W - L - R, y(Math.max(lo, z.lo)) - y(Math.min(hi, z.hi)), z.c, { op: z.op || ".1", r: 0 });
      for (const g of niceTicks(lo + pad, hi - pad, 4)) { line(svg, L, y(g), W - R, y(g)); txt(svg, o.fmt(g), L - 6, y(g) + 3.5, { a: "end" }); }
      txt(svg, mon(new Date(t0).toISOString().slice(0, 10)), L, H - 6); txt(svg, mon(new Date(t1).toISOString().slice(0, 10)), W - R, H - 6, { a: "end" });
      const labels = [];
      for (const l of o.levels || []) { line(svg, L, y(l.v), W - R, y(l.v), { c: l.c || MUTED, w: 1.25, dash: "5 4" }); labels.push({ y: y(l.v) + 4, t: l.label, c: INK2 }); }
      for (const s of S) {
        if (s.area) { const pts = s.pts.map((p) => [x(p[0]), y(p[1])]); const base = y(s.areaFrom ?? lo); const a = svgEl("path", { d: pathOf(pts) + `L${pts[pts.length - 1][0]},${base}L${pts[0][0]},${base}Z`, stroke: "none" }); a.style.fill = s.color; a.style.fillOpacity = ".14"; svg.append(a); }
        path(svg, s.pts.map((p) => [x(p[0]), y(p[1])]), s.color, s.w || 2, { dash: s.dash });
        const e = s.pts[s.pts.length - 1];
        if (s.end !== false) { dot(svg, x(e[0]), y(e[1]), 4, s.color, { ring: true }); if (s.endLabel) labels.push({ y: y(e[1]) + 4, t: s.endLabel, c: INK, w: 700 }); }
      }
      spread(labels, 14, T + 6, H - B);
      for (const l of labels) txt(svg, l.t, W - R + 8, l.y, { size: 11.5, fill: l.c, w: l.w });
      for (const s of o.spans || []) {       // thick overlays with a change label
        path(svg, s.pts.map((p) => [x(p[0]), y(p[1])]), s.color, 5);
        const a = s.pts[0], b = s.pts[s.pts.length - 1], mx = (x(a[0]) + x(b[0])) / 2, my = Math.min(...s.pts.map((p) => y(p[1])));
        const w = s.label.length * 7 + 12, cxp = Math.max(L + w / 2, Math.min(W - R - w / 2, mx)), cyp = Math.max(T + 10, my - 18);
        rect(svg, cxp - w / 2, cyp - 11, w, 21, s.color, { r: 10 }); onFill(txt(svg, s.label, cxp, cyp + 4, { a: "middle", size: 12, w: 700 }));
      }
      for (const p of o.points || []) { dot(svg, x(p.d), y(p.v), 5, p.c || INK, { ring: true }); if (p.label) txt(svg, p.label, Math.max(L + 2, Math.min(W - R - 2, x(p.d))), y(p.v) + (p.below ? 17 : -10), { a: x(p.d) < L + 60 ? "start" : x(p.d) > W - R - 60 ? "end" : "middle", size: 11.5, w: 650, fill: INK }); }
      const main = S[0].pts;
      return { n: main.length, at: (rx) => { const want = t0 + (rx - L) / (W - L - R) * (t1 - t0); let k = 0; for (let i = 1; i < main.length; i++) if (Math.abs(t(main[i][0]) - want) < Math.abs(t(main[k][0]) - want)) k = i; return k; },
        show(i, cxp, cyp) {
          const d = main[i][0], r = svg.getBoundingClientRect();
          this.cross.setAttribute("x1", x(d)); this.cross.setAttribute("x2", x(d)); this.cross.setAttribute("visibility", "visible");
          const rows = S.map((s) => { let p = null; for (const q of s.pts) if (q[0] <= d) p = q; else break; return p && { label: s.label, color: s.color, value: (o.tipFmt || o.fmt)(p[1]) }; }).filter(Boolean);
          tooltip.show(ttRows(d, rows), cxp ?? r.left + x(d), cyp ?? r.top + H / 2);
        } };
    });
    if (S.length > 1 && o.legend !== false) legendRow(host, S.map((s) => [s.label, s.color, s.dash]));
  }

  /** Each company in the group as a dot, with the average, the median and this stock. */
  function dots(host, o) {
    const v = o.rows.map((r) => ({ r, v: r[o.key] })).filter((p) => num(p.v));
    const lo = o.lo, hi = o.hi, H = 132;
    art(host, H, o.aria, (svg, W) => {
      const L = 16, R = 16, mid = 62, x = (q) => L + (Math.max(lo, Math.min(hi, q)) - lo) / (hi - lo) * (W - L - R);
      line(svg, L, mid + 34, W - R, mid + 34, { c: "var(--baseline)" });
      for (const g of niceTicks(lo, hi, 6)) { line(svg, x(g), mid + 31, x(g), mid + 37, { c: "var(--baseline)" }); txt(svg, o.fmt(g), x(g), mid + 50, { a: "middle" }); }
      if (lo < 0 && hi > 0) line(svg, x(0), mid - 24, x(0), mid + 34, { c: "var(--baseline)" });
      const lanes = [];
      for (const p of v.slice().sort((a, b) => a.v - b.v)) {
        if (p.r.sym === o.sym) continue;
        const px = x(p.v); let k = 0; while (lanes[k] !== undefined && px - lanes[k] < 9) k++;
        lanes[k] = px; const n = k % 7, off = (n % 2 ? -1 : 1) * Math.ceil(n / 2) * 9;
        const c = dot(svg, px, mid + off, 4.2, MUTED, { op: ".55" });
        tip(c, p.r.name || p.r.sym, [[p.r.sym, o.fmt(p.v)]]);
      }
      if (num(o.mean)) { line(svg, x(o.mean), mid - 32, x(o.mean), mid + 34, { c: GROUP, w: 3 }); }
      if (num(o.median)) line(svg, x(o.median), mid - 22, x(o.median), mid + 34, { c: GROUP, w: 1.5, dash: "3 3" });
      const labs = [];
      if (num(o.mean)) labs.push({ x: x(o.mean), t: `${o.word || "average"} ${(o.lab || o.fmt)(o.mean)}`, c: INK2 });
      if (num(o.own)) { dot(svg, x(o.own), mid, 8, STOCK, { ring: true }); labs.push({ x: x(o.own), t: `${o.sym} ${(o.lab || o.fmt)(o.own)}`, c: INK, w: 700 }); }
      labs.sort((a, b) => a.x - b.x);
      let edge = 0;
      for (const l of labs) { const w = l.t.length * 7.6; l.cx = Math.max(edge + w / 2 + (edge ? 10 : 0), Math.min(W - w / 2, l.x)); edge = l.cx + w / 2; }
      let over = edge - W;
      for (let i = labs.length - 1; i >= 0 && over > 0; i--) { labs[i].cx -= over; over = i ? labs[i - 1].cx + labs[i - 1].t.length * 3.8 + 10 - (labs[i].cx - labs[i].t.length * 3.8) : 0; }
      for (const l of labs) { const h = l.t.length * 4; txt(svg, l.t, Math.max(h, Math.min(W - h, l.cx)), 18, { a: "middle", size: 12, w: l.w || 600, fill: l.c }); }
    });
    legendRow(host, [[`${o.sym}`, STOCK], [`${o.word === "median" ? "Median" : "Average"} of ${o.n}${o.left ? `, ${o.left} left out` : ""}`, GROUP], ...(num(o.median) ? [["Median", GROUP, true]] : []), ["Each company (point at one)", MUTED]]);
  }

  /* ================================ minis ================================ */

  function mini(kind, d) {
    const W = 72, H = 24, svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H, "aria-hidden": "true" });
    if (kind === "bars") {
      const v = d.v.map((q) => (num(q) ? q : 0)), lo = Math.min(0, ...v), hi = Math.max(0, ...v), y = (q) => 2 + (1 - (q - lo) / (hi - lo || 1)) * (H - 4), s = W / v.length;
      v.forEach((q, i) => rect(svg, i * s + s * 0.18, Math.min(y(q), y(0)), s * 0.64, Math.max(1.5, Math.abs(y(q) - y(0))), (d.c && d.c[i]) || (q >= 0 ? UP : DOWN), { r: 1.5, op: d.est && d.est[i] ? ".45" : "1" }));
      line(svg, 0, y(0), W, y(0), { c: "var(--baseline)" });
    } else if (kind === "line") {
      const v = d.v.filter(num), lo = Math.min(...v), hi = Math.max(...v);
      if (v.length > 1) { path(svg, v.map((q, i) => [2 + i / (v.length - 1) * (W - 6), 3 + (1 - (q - lo) / (hi - lo || 1)) * (H - 6)]), d.c || (v[v.length - 1] >= v[0] ? UP : DOWN), 1.75); }
    } else if (kind === "pos") {
      rect(svg, 0, 10, W, 5, MUTED, { op: ".25", r: 2.5 });
      if (d.zone) rect(svg, d.zone[0] * W, 10, (d.zone[1] - d.zone[0]) * W, 5, "var(--good)", { op: ".55", r: 2.5 });
      if (num(d.p)) dot(svg, 4 + Math.max(0, Math.min(1, d.p)) * (W - 8), 12.5, 4.5, d.c || STOCK, { ring: true });
      if (num(d.q)) line(svg, 4 + Math.max(0, Math.min(1, d.q)) * (W - 8), 5, 4 + Math.max(0, Math.min(1, d.q)) * (W - 8), 20, { c: GROUP, w: 2.5 });
    } else if (kind === "quad") {
      for (const [a, b] of [[0, 0], [1, 0], [0, 1], [1, 1]]) rect(svg, 22 + a * 14, b * 12, 13, 11, MUTED, { op: ".22", r: 2 });
      dot(svg, 22 + 14 * (1 + d.x) - 0.5, 12 - d.y * 7, 4, STOCK, { ring: true });
    }
    return svg;
  }

  /* ================================ macro pictures ================================ */

  const RULES = {
    yield_curve: { lv: [0, 0.5], up: 1, fmt: (v) => v.toFixed(2) }, real_rates: { lv: [1, 2], up: -1, fmt: (v) => v.toFixed(1) + "%" }, m2: { lv: [0, 5], up: 1, fmt: (v) => v.toFixed(0) + "%" },
    credit_spreads: { lv: [3.5, 5], up: -1, fmt: (v) => v.toFixed(1), days: 91, key: "threeMonthChange", th: [0.75, 1], bad: 1 }, vix: { lv: [20, 25], up: -1, fmt: (v) => v.toFixed(0), use: "tenDayAvg", useLabel: "10-day average" },
    ism_manufacturing: { lv: [50], up: 1, fmt: (v) => v.toFixed(0), prev: true }, ism_services: { lv: [50], up: 1, fmt: (v) => v.toFixed(0), prev: true },
    consumer_expectations: { days: 184, key: "sixMonthChange", th: [-4, 4], fmt: (v) => v.toFixed(0) }, building_permits: { days: 184, key: "sixMonthPct", th: [-3, 3], unit: "%", fmt: (v) => v.toFixed(0) + "k" },
    nfib: { lv: [95, 100], up: 1, fmt: (v) => v.toFixed(0) }, caixin_pmi: { lv: [49.5, 50.5], up: 1, fmt: (v) => v.toFixed(1) }, esi: { lv: [95, 100], up: 1, fmt: (v) => v.toFixed(0) },
  };
  const zip = (sp, years) => { const s = years ? windowSpark(sp, years) : sp; return s && s.dates ? s.dates.map((d, i) => [d, s.values[i]]).filter((p) => num(p[1])) : []; };

  /** One of the Tide Score's inputs: its own history against the lines that score it. */
  function drawIndicator(host, ind) {
    const r = RULES[ind.id] || {}, pts = zip(ind.spark, 5), use = r.use && num(ind.extra[r.use]) ? ind.extra[r.use] : ind.value;
    const tone = (s) => (s === 1 ? "for" : s === -1 ? "against" : "context");
    if (r.lv) {
      const [a, b] = r.lv.length > 1 ? r.lv : [r.lv[0], r.lv[0]], good = "var(--good)", bad = "var(--critical)";
      const bands = r.up > 0 ? [{ lo: b, hi: 1e9, c: good }, { lo: -1e9, hi: a, c: bad }] : [{ lo: -1e9, hi: a, c: good }, { lo: b, hi: 1e9, c: bad }];
      const spans = [];
      if (r.key && pts.length) { const cut = shiftDate(pts[pts.length - 1][0], -r.days), seg = pts.filter((p) => p[0] >= cut); if (seg.length > 1 && num(ind.extra[r.key])) spans.push({ pts: seg, color: STOCK, label: `${signed(ind.extra[r.key], 2, "")} in 3 months` }); }
      if (pts.length > 1) lines(host, { aria: ind.name, series: [{ label: ind.name, color: STOCK, pts, endLabel: ind.display }], bands, levels: r.lv.map((v) => ({ v, label: r.fmt(v) })), spans, fmt: r.fmt });
      else { const lo = Math.min(a, use, ind.extra.previous ?? use), hi = Math.max(b, use, ind.extra.previous ?? use), pad = (hi - lo || 4) * 0.35; scale(host, { aria: ind.name, min: lo - pad, max: hi + pad, fmt: r.fmt, zones: r.up > 0 ? [{ to: a, tone: "bad", label: "bearish" }, ...(a !== b ? [{ to: b, tone: "mid", label: "neutral" }] : []), { to: hi + pad, tone: "good", label: r.prev ? "growing (bullish if also rising)" : "bullish" }] : [{ to: a, tone: "good", label: "bullish" }, { to: b, tone: "mid", label: "neutral" }, { to: hi + pad, tone: "bad", label: "bearish" }], marks: [{ v: use, label: ind.display, main: true }, ...(num(ind.extra.previous) ? [{ v: ind.extra.previous, label: `before ${ind.extra.previous}` }] : [])] }); }
      const p = [{ v: r.use ? r.fmt(use) : ind.display, k: r.useLabel || "now" }];
      if (r.prev && num(ind.extra.previous)) p.push("vs", { v: String(ind.extra.previous), k: "month before" });
      if (r.key && num(ind.extra[r.key])) p.push("and", { v: signed(ind.extra[r.key], 2, ""), k: `3 months (bearish at +${r.th[1].toFixed(2)})` });
      host.append(equation([...p, "→", { v: ind.signalLabel, k: "signal", tone: tone(ind.signal) }]));
    } else if (r.key) {
      const cut = pts.length ? shiftDate(pts[pts.length - 1][0], -r.days) : "", seg = pts.filter((p) => p[0] >= cut), v = ind.extra[r.key];
      if (pts.length > 1) lines(host, { aria: ind.name, series: [{ label: ind.name, color: STOCK, pts, endLabel: ind.display }], spans: seg.length > 1 && num(v) ? [{ pts: seg, color: v >= 0 ? UP : DOWN, label: `${signed(v, 1, r.unit || "")} in 6 months` }] : [], fmt: r.fmt });
      const m = Math.max(Math.abs(v || 0), Math.abs(r.th[1])) * 1.5;
      scale(host, { aria: "Six-month change", min: -m, max: m, fmt: (q) => signed(q, 0, r.unit || ""), zones: [{ to: r.th[0], tone: "bad", label: "bearish" }, { to: r.th[1], tone: "mid", label: "neutral" }, { to: m, tone: "good", label: "bullish" }], marks: [{ v, label: signed(v, 1, r.unit || ""), main: true }] });
    } else host.append(el("div", "meta", ind.display));
  }

  function drawTide(host, data, again) {
    const t = data.tide, used = data.indicators.filter((i) => i.signal !== null && i.effectiveWeight > 0), tot = used.reduce((a, i) => a + i.effectiveWeight, 0);
    const rows = used.map((i) => ({ i, p: 100 * i.signal * i.effectiveWeight / tot })).sort((a, b) => b.p - a.p);
    const up = rows.filter((r) => r.p > 0).reduce((a, r) => a + r.p, 0), dn = rows.filter((r) => r.p < 0).reduce((a, r) => a + r.p, 0);
    gauge(host, t.score);
    host.append(equation([{ v: signed(up, 1, ""), k: "bullish points", tone: "for" }, "+", { v: signed(dn, 1, ""), k: "bearish points", tone: "against" }, "=", { v: signed(t.score, 1, ""), k: t.bias, tone: "main" }]));
    const list = el("div", "sw-contrib"), max = Math.max(...rows.map((r) => Math.abs(r.p)), 1);
    for (const r of rows) {
      const b = el("button", "row");
      b.type = "button";
      b.title = "Show this input";
      const track = el("span", "trk"), f = el("span", "fill " + (r.p > 0 ? "up" : r.p < 0 ? "dn" : "zero"));
      f.style.width = Math.abs(r.p) / max * 50 + "%";
      track.append(f);
      b.append(el("span", "nm", r.i.name), el("span", "vl", r.i.display), track, el("span", "pt", signed(r.p, 1, "")), el("span", "chev", "›"));
      b.addEventListener("click", () => again(r.i));
      list.append(b);
    }
    host.append(list);
    const off = data.indicators.filter((i) => !used.includes(i));
    if (off.length) host.append(el("div", "meta", "Not counted: " + off.map((i) => i.name).join(", ")));
  }

  function drawConfirm(host, data) {
    const co = data.coincident, pm = zip(co.permitsSpark), st = zip(co.housingStarts && co.housingStarts.spark);
    if (pm.length < 13 || st.length < 4) { host.append(el("div", "meta", "no data")); return; }
    const a = pm.slice(-13, -6), b = st.slice(-4), chg = (p) => (p[p.length - 1][1] / p[0][1] - 1) * 100;
    const since = pm[Math.max(0, pm.length - 30)][0];
    lines(host, { aria: "Building permits lead, housing starts follow", h: 260, right: 86, fmt: (v) => fmt.num(v, 0) + "k",
      series: [{ label: "Building permits (leads)", color: STOCK, pts: pm.filter((p) => p[0] >= since), endLabel: "permits" }, { label: "Housing starts (follows)", color: GROUP, pts: st.filter((p) => p[0] >= since), endLabel: "starts" }],
      spans: [{ pts: a, color: STOCK, label: signed(chg(a), 1) }, { pts: b, color: GROUP, label: signed(chg(b), 1) }] });
    const pu = chg(a) > 0, su = chg(b) > 0;
    host.append(equation([{ v: (pu ? "▲ " : "▼ ") + signed(chg(a), 1), k: "permits, 6 to 12 months ago" }, "then", { v: (su ? "▲ " : "▼ ") + signed(chg(b), 1), k: "starts, last 3 months" }, "=", { v: co.verdict, k: pu === su ? "they agree" : "they disagree", tone: { confirming: "for", contracting: "against", exhausting: "against" }[co.verdict] || "context" }]));
  }

  function drawSpx(host, data) {
    const tr = data.trade, s = data.spx;
    let pts, ma = [];
    if (tr && tr.spx && tr.spx.closes && tr.days) {
      const c = tr.spx.closes, d = tr.days, n = c.length, from = Math.max(0, n - 127);
      pts = d.slice(from).map((q, i) => [q, c[from + i]]).filter((p) => num(p[1]));
      for (let i = Math.max(from, 199); i < n; i++) ma.push([d[i], c.slice(i - 199, i + 1).reduce((p, q) => p + q, 0) / 200]);
    } else { pts = zip(s.spark).slice(-27); ma = zip(s.sparkMa).slice(-27); }
    const a = pts[0], b = pts[pts.length - 1], ret = (b[1] / a[1] - 1) * 100, c = ret >= 0 ? UP : DOWN, m = ma.length ? ma[ma.length - 1][1] : s.ma200;
    lines(host, { aria: "S&P 500 over six months", h: 280, right: 92, fmt: (v) => fmt.num(v, 0), tipFmt: (v) => fmt.num(v, 0),
      series: [{ label: "S&P 500", color: c, pts, area: true, areaFrom: a[1], endLabel: fmt.num(b[1], 0), w: 2.5 }, ...(ma.length > 1 ? [{ label: "200-day average", color: MUTED, pts: ma, dash: "5 4", w: 1.75, endLabel: "200-day" }] : [])],
      levels: [{ v: a[1], label: "start" }], points: [{ d: a[0], v: a[1], label: fmt.num(a[1], 0), c: INK }], legend: false });
    const above = b[1] > m;
    host.append(equation([{ v: signed(ret, 1), k: "6 months", tone: ret >= 0 ? "for" : "against" }, "and", { v: (above ? "▲ " : "▼ ") + signed((b[1] / m - 1) * 100, 1), k: "against 200-day average", tone: above ? "for" : "against" }, "=", { v: s.signalLabel, k: ret > 0 === above ? "they agree" : "they disagree", tone: s.signal === 1 ? "for" : s.signal === -1 ? "against" : "context" }]));
    if (s.asOf !== b[0]) host.append(el("div", "meta", `Scored on the ${s.asOf} close; chart runs to ${b[0]}.`));
  }

  function drawQuad(host, data) {
    const sc = data.tide.score, sg = data.spx ? data.spx.signal : 0, H = 300;
    art(host, H, "Market trend against fundamentals", (svg, W) => {
      const L = Math.max(86, Math.min(120, W * 0.14)), R = 14, T = 26, B = 40, w = W - L - R, h = H - T - B, x = (v) => L + (v + 100) / 200 * w, y = (v) => T + (1 - v) / 2 * h;
      const cells = [[-100, -15, 1, "Bearish divergence", "bad"], [15, 100, 1, "Both up", "good"], [-100, -15, -1, "Both down", "bad"], [15, 100, -1, "Bullish divergence", "warn"]];
      for (const [a, b, s, name, tone] of cells) {
        const c = { good: "var(--good)", bad: "var(--critical)", warn: "var(--warning)" }[tone], top = s > 0 ? y(1) : y(-1 / 3);
        rect(svg, x(a), top, x(b) - x(a), h / 3, c, { op: ".16" });
        txt(svg, name, (x(a) + x(b)) / 2, top + h / 6 + 4, { a: "middle", size: 12, fill: INK2, w: 600 });
      }
      rect(svg, x(-15), y(1), x(15) - x(-15), h, MUTED, { op: ".1" }); rect(svg, L, y(1 / 3), w, h / 3, MUTED, { op: ".1" });
      for (const [v, t] of [[2 / 3, "Market up"], [0, "Mixed"], [-2 / 3, "Market down"]]) txt(svg, t, L - 8, y(v) + 4, { a: "end", size: 11.5, fill: INK2 });
      for (const v of [-100, -15, 15, 100]) txt(svg, signed(v, 0, ""), x(v), H - 22, { a: v === -100 ? "start" : v === 100 ? "end" : "middle", size: 10.5 });
      txt(svg, "Tide Score", L + w / 2, H - 6, { a: "middle", size: 11.5, fill: INK2 });
      const px = x(sc), py = y(sg * 2 / 3);
      line(svg, px, py, px, T + h, { c: STOCK, dash: "3 3" }); line(svg, L, py, px, py, { c: STOCK, dash: "3 3" });
      dot(svg, px, py, 9, STOCK, { ring: true });
      txt(svg, "now", px, py - 14, { a: "middle", size: 12, w: 700, fill: INK });
    });
  }

  function drawStress(host, data) {
    const s = data.stress;
    if (s.scale && s.q) {
      const vz = (s.volRank / 100 - s.scale.volMean) / s.scale.volSd / 2, gz = -(s.gap - s.scale.gapMean) / s.scale.gapSd / 2, mix = vz + gz, q = s.q;
      host.append(part("Two ingredients"));
      scale(host, { aria: "Volatility rank", min: 0, max: 100, fmt: (v) => String(v), zones: [{ to: 50, tone: "good", label: "calmer than usual", tickLabel: "50" }, { to: 80, tone: "warn", label: "choppier", tickLabel: "80" }, { to: 100, tone: "bad", label: "wild" }], marks: [{ v: s.volRank, label: `volatility: higher than ${s.volRank}% of 5 years`, main: true }] });
      scale(host, { aria: "S&P 500 against its 200-day average", min: -25, max: 15, fmt: (v) => signed(v, 0), zones: [{ to: -5, tone: "bad", label: "far below" }, { to: 3.7, tone: "warn", label: "below normal", tickLabel: "normal +3.7%" }, { to: 15, tone: "good", label: "above normal" }], marks: [{ v: s.gap, label: `S&P 500: ${signed(s.gap, 1)} against its 200-day average`, main: true }] });
      const lo = q[0], hi = q[100], H = 112;
      host.append(part("Added together, ranked against 1979 to 2025"));
      art(host, H, "Both added together", (svg, W) => {
        const L = 10, R = 10, T = 44, x = (v) => L + (Math.max(lo, Math.min(hi, v)) - lo) / (hi - lo) * (W - L - R);
        for (let i = 0; i < 100; i++) rect(svg, x(q[i]), T, Math.max(0.6, x(q[i + 1]) - x(q[i])), 20, "var(--series-3)", { op: String(0.12 + i / 100 * 0.75), r: 0 });
        for (const p of [0, 25, 50, 75, 95, 100]) { line(svg, x(q[p]), T + 20, x(q[p]), T + 26, { c: "var(--baseline)" }); txt(svg, String(p), x(q[p]), T + 38, { a: p === 0 ? "start" : p === 100 ? "end" : "middle", size: 10.5, fill: p === 95 ? INK : MUTED, w: p === 95 ? 700 : 400 }); }
        line(svg, x(q[95]), T - 6, x(q[95]), T + 20, { c: INK, w: 2 });
        const z = x(0), a = x(vz), b = x(mix);
        rect(svg, Math.min(z, a), T - 14, Math.abs(a - z), 7, STOCK, { r: 2 }); rect(svg, Math.min(a, b), T - 22, Math.abs(b - a), 7, GROUP, { r: 2 });
        const p = svgEl("path", { d: `M${b - 7},${T - 6}L${b + 7},${T - 6}L${b},${T + 3}Z` }); p.style.fill = INK; svg.append(p);
        txt(svg, `${Math.floor(s.pct)} of 100`, Math.max(40, Math.min(W - 40, b)), 14, { a: "middle", size: 14, w: 700, fill: INK });
      });
      legendRow(host, [["volatility’s part", STOCK], ["200-day average’s part", GROUP]]);
    }
    const h = data.history && data.history.rows ? data.history.rows.filter((r) => r.st).slice(-156).map((r) => [r.d, r.st[0]]) : [];
    if (h.length > 10) { host.append(part("Last three years")); lines(host, { aria: "Market stress, last three years", h: 180, right: 46, series: [{ label: "Market stress", color: "var(--series-3)", pts: h, endLabel: String(Math.floor(h[h.length - 1][1])) }], levels: [{ v: 95, label: "95", c: INK }], bands: [{ lo: 95, hi: 101, c: "var(--critical)", op: ".14" }], fmt: (v) => fmt.num(v, 0) }); }
  }

  function macroRows(data) {
    if (!data || !data.tide) return [];
    const t = data.tide, co = data.coincident || {}, s = data.spx, st = data.stress, out = [];
    const trd = data.trade && data.trade.spx && data.trade.spx.closes;
    const cr = ui.callRun ? ui.callRun() : null;
    out.push({ id: "call", name: "Your macro call", value: cr ? `${ui.CALLS[cr.v]}, reviewed ${cr.days === 0 ? "today" : cr.days + (cr.days === 1 ? " day ago" : " days ago")}${cr.days > 7 ? " (due)" : ""}` : "not recorded yet", lean: 0, mini: mini("pos", cr ? { p: { short: 0.12, neutral: 0.5, long: 0.88 }[cr.v] } : {}), foot: "Whichever way it leans, both longs and shorts are still looked for.",
      draw: (h) => { scale(h, { aria: "Your macro call", min: -1, max: 1, fmt: () => "", zones: [{ to: -0.34, tone: "mid", label: "net short", tick: false }, { to: 0.34, tone: "mid", label: "neutral", tick: false }, { to: 1, tone: "mid", label: "net long" }], marks: cr ? [{ v: { short: -0.67, neutral: 0, long: 0.67 }[cr.v], label: ui.CALLS[cr.v], main: true }] : [] }); h.append(el("p", "meta", cr ? `Since ${cr.since}${cr.note ? ": " + cr.note : ""}.` : "Record it in Research, stage 3.")); } });
    try { if (typeof MACRO !== "undefined") out.push(...MACRO.evidence(data)); } catch (e) { /* the checklist is not on the page */ }
    if (num(t.score)) out.push({ id: "tide", name: "Tide Score", value: `${signed(t.score, 1, "")} · ${t.bias.toLowerCase()}`, lean: 0, mini: mini("bars", { v: data.indicators.filter((i) => i.signal !== null && i.effectiveWeight > 0).map((i) => i.signal * i.effectiveWeight).sort((a, b) => b - a) }), foot: "This dashboard’s own tally, shown for reference: no level of it predicted returns in the backtest, so it is never counted for or against. The bias is your own call.",
      draw: (h, ctx) => drawTide(h, data, (i) => ctx.open({ id: "ind", name: i.name, value: i.display, lean: i.signal, sub: true, draw: (q) => drawIndicator(q, i), foot: `As of ${i.asOf || "—"}` })) });
    if (co.verdict && co.permitsSpark && co.housingStarts) out.push({ id: "confirm", name: "Confirmation", value: co.verdict, lean: 0, foot: "This dashboard’s own comparison: context only.", mini: mini("line", { v: (co.housingStarts.spark.values || []).slice(-18), c: GROUP }), draw: (h) => drawConfirm(h, data) });
    if (s) out.push({ id: "spx", name: "S&P 500 trend", value: `${signed(s.sixMonthReturnPct, 1)} in 6 months · ${s.signalLabel.toLowerCase()}`, lean: 0, foot: "This dashboard’s own trend rule: context only.", mini: mini("line", { v: trd ? trd.slice(-127) : zip(s.spark).slice(-27).map((p) => p[1]) }), draw: (h) => drawSpx(h, data) });
    if (t.divergence && t.divergence.type && num(t.score) && s) out.push({ id: "quad", name: "Market vs fundamentals", value: t.divergence.type === "none" ? "no strong signal" : t.divergence.type.replace(/_/g, " "), lean: 0, mini: mini("quad", { x: Math.max(-1, Math.min(1, t.score / 60)), y: s.signal || 0 }), draw: (h) => drawQuad(h, data) });
    if (st && num(st.pct)) out.push({ id: "stress", name: "Market stress", value: `${Math.floor(st.pct)} of 100`, lean: 0, mini: mini("pos", { p: st.pct / 100, q: 0.95, c: "var(--series-3)" }), foot: "Context only: it is not part of the Tide Score.", draw: (h) => drawStress(h, data) });
    return out;
  }

  /* ================================ micro pictures ================================ */

  function epsBars(e, o) {
    const rep = e.hist.slice(-3), B = rep.map((h) => ({ label: mon(h.end), full: "Year to " + mon(h.end), v: h.v, kind: "rep", what: "Reported EPS", sub: "reported" }));
    const at = e.fye || (rep.length ? rep[rep.length - 1].end : null);
    B.push({ label: mon(shift(at, 1)), full: "Year to " + mon(shift(at, 1)), v: e.fy1.avg, low: e.fy1.low, high: e.fy1.high, done: e.soFar ? e.soFar.v : null, kind: "est", what: "Analyst average", sub: "this year" });
    if (num(e.fy2.avg)) B.push({ label: mon(shift(at, 2)), full: "Year to " + mon(shift(at, 2)), v: e.fy2.avg, low: e.fy2.low, high: e.fy2.high, kind: "est", what: "Analyst average", sub: "next year" });
    const g3 = num(e.ltg) ? e.ltg * 100 : o.g2;
    if (num(e.fy2.avg) && num(g3) && e.fy2.avg > 0 && Math.abs(g3) <= 60) B.push({ label: mon(shift(at, 3)), full: "Year to " + mon(shift(at, 3)), v: e.fy2.avg * (1 + g3 / 100), kind: "ext", what: num(e.ltg) ? "At analysts’ long-term growth" : "If next year’s growth repeats", sub: "extended" });
    return B;
  }
  function drawEps(host, c, which) {
    const { e, o, s } = c, B = epsBars(e, o), n = Math.min(3, e.hist.length), arrows = [], eps$ = inCur(e.cur, epsUsd);
    // the base is the analysts' own figure, which can differ from the summed quarters by a cent or two
    for (let i = 1; i < B.length; i++) arrows.push({ to: i, g: i === n ? o.g1 : i === n + 1 ? o.g2 : TC.growth(B[i].v, B[i - 1].v), hl: (which === 1 && i === n) || (which === 2 && i === n + 1) || (which === 0 && (i === n || i === n + 1)) });
    let guided = false;
    for (const r of c.guideOld ? [] : c.guide || []) {
      const b = r.metric === "eps" && r.unit === "per_share" && r.street && (r.year === 1 || r.year === 2) ? B[n + r.year - 1] : null;
      if (b && b.kind === "est" && !b.guide) { b.guide = { low: r.low, high: r.high, text: guideText(r) }; guided = true; }
    }
    host.append(part(`${c.tk} earnings per share, by fiscal year`));
    bars(host, { bars: B, arrows, fmt: eps$, h: 270, aria: `${c.tk} earnings per share: last three years, this year, and analyst estimates ahead` });
    legendRow(host, [[e.src === "adjusted" ? "Reported (adjusted)" : "Reported (GAAP)", STOCK], ["Analyst average, with lowest to highest", "color-mix(in srgb, var(--series-1) 45%, transparent)"], ...(guided ? [["The company’s own guidance", GUIDE]] : []), ["Extended, not a forecast", STOCK, true]]);
    if (which && s) {
      const key = "g" + which, st = s[key], own = o[key];
      host.append(part(which === 1 ? "This year’s growth against its group" : "Next year’s growth against its group"));
      const v = s.rows.map((r) => r[key]).filter(num).sort((a, b) => a - b), lo = Math.max(-100, Math.min(v[Math.floor(v.length * 0.05)] ?? -20, own, 0) - 8), hi = Math.min(160, Math.max(v[Math.ceil(v.length * 0.95) - 1] ?? 40, own, st.mean) + 8);
      dots(host, { rows: s.rows, key, sym: c.tk, own, mean: st.mean, median: s.use === "median" ? null : st.median, n: st.n, word: s.word, left: s.left, lo, hi, fmt: (q) => signed(q, 0), lab: g0, aria: `Growth of each company in ${s.label}` });
      host.append(equation([{ v: g0(own), k: c.tk }, own > st.mean + TC.FLAT ? ">" : own < st.mean - TC.FLAT ? "<" : "≈", { v: g0(st.mean), k: s.label }, "→", result(c.marks ? c.marks["eg" + which] : "context", c.dir)]));
    }
    if (which !== 2 && e.quarters && e.quarters.length > 4) {
      host.append(part("Quarter by quarter (a one-off stands out)"));
      bars(host, { bars: e.quarters.map(([d, v], i) => ({ label: i % 2 === e.quarters.length % 2 ? "" : mon(d), full: "Reported " + d, v, what: "EPS", dim: i < e.quarters.length - 4 })), fmt: (v) => (Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(2)), h: 150, aria: "Quarterly earnings per share" });
    }
  }

  /** Two years side by side, the stock against its group. */
  function pairBars(host, o, s, c, guide) {
    const H = 250, vals = [[o.g1, s.g1.mean], [o.g2, s.g2.mean]];
    art(host, H, "Earnings growth against its group, this year and next", (svg, W) => {
      const all = vals.flat().filter(num), L = 44, R = 10, T = 22, B = 30; let lo = Math.min(0, ...all), hi = Math.max(0, ...all, guide ? 30 : 0); const pd = (hi - lo || 1) * 0.12; hi += pd; if (lo < 0) lo -= pd;
      const y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B), slot = (W - L - R) / 2, bw = Math.min(70, slot * 0.26);
      for (const g of niceTicks(lo, hi, 4)) { line(svg, L, y(g), W - R, y(g)); txt(svg, signed(g, 0), L - 6, y(g) + 3.5, { a: "end" }); }
      line(svg, L, y(0), W - R, y(0), { c: "var(--baseline)", w: 1.5 });
      const tops = [[], []];
      vals.forEach((p, i) => p.forEach((v, k) => {
        if (!num(v)) return;
        const cx = L + slot * (i + 0.5) + (k ? 1 : -1) * (bw / 2 + 3), col = k ? GROUP : STOCK;
        rect(svg, cx - bw / 2, Math.min(y(v), y(0)), bw, Math.max(2, Math.abs(y(v) - y(0))), col);
        tops[k][i] = [cx, y(v), v];
      }));
      ["This year", "Next year"].forEach((t, i) => txt(svg, t, L + slot * (i + 0.5), H - 8, { a: "middle", size: 12, fill: INK2 }));
      tops.forEach((p, k) => p[0] && p[1] && path(svg, p, k ? GROUP : STOCK, 2, { dash: "5 4" }));
      for (const p of tops.flat()) if (p) txt(svg, g0(p[2]), p[0], p[2] >= 0 ? p[1] - 6 : p[1] + 14, { a: "middle", size: 12.5, w: 700, fill: INK });
    });
    legendRow(host, [[c.tk, STOCK], [`${yard(s)} (${s.g1.n} companies over ${big(s.minCap)})`, GROUP]]);
  }

  // a picture for each profile: [stock y1, y2, group y1, y2], loss-making in year one
  const ART = {
    long: { 1: [20, 38, 12, 16], 2: [30, 30, 12, 16], 3: [38, 24, 12, 16], 4: [24, 16, 12, 16], 5: [5, 26, 12, 16], 6: [4, 9, 12, 16], 7: [-16, 7, 12, 16], 8: [-16, 26, 12, 16], 9: [-32, 40, 12, 16], 10: [-32, -14, 12, 16] },
    short: { 1: [-12, -34, 12, 15], 2: [-34, -14, 12, 15], 3: [2, -32, 12, 15], 4: [7, -20, 14, 16], 5: [-20, 6, 12, 15], 6: [3, 7, 14, 18], 7: [14, 18, 14, 18], 8: [-30, 26, 12, 15], 9: [-34, -12, 12, 15], 10: [-14, -36, 12, 15] },
  };
  function gallery(host, dir, now, tk) {
    const g = el("div", "sw-gallery");
    for (let i = 1; i <= 10; i++) {
      const [name, tier] = TC.PROFILES[dir][i], loss = dir === "long" ? i >= 9 : i >= 8, c = el("div", `cell ${tier}${i === now ? " now" : ""}`);
      const W = 120, H = 74, svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, width: "100%", height: H, "aria-hidden": "true" }), y = (v) => 37 - v * 0.82;
      const [a, b, p, q] = ART[dir][i];
      line(svg, 4, y(0), W - 4, y(0), { c: "var(--baseline)" });
      [[a, p], [b, q]].forEach((pair, k) => pair.forEach((v, j) => rect(svg, 14 + k * 52 + j * 21, Math.min(y(v), y(0)), 18, Math.max(1, Math.abs(y(v) - y(0))), j ? GROUP : STOCK, { r: 2, op: j ? ".7" : "1" })));
      c.append(svg, el("strong", null, name));
      if (loss) c.append(el("span", "tag", "loss-making"));
      c.append(el("span", "tier", i === now ? `▲ ${tk}` : { fits: "✓ fits", risky: "! high risk", no: "✗ no" }[tier]));
      g.append(c);
    }
    host.append(g);
  }
  function drawProfile(host, c) {
    if (!c.s || !c.o) { host.append(el("div", "meta", "Growth for this company or its group is not available.")); return; }
    pairBars(host, c.o, c.s, c);
    const d = c.dir || "long", p = c.profile;
    if (p) {
      const [name, tier] = TC.PROFILES[d][p];
      host.append(equation([{ v: name, k: `${tier === "fits" ? "fits" : tier === "risky" ? "high risk" : "does not fit"} a ${d}`, tone: tier === "fits" ? "for" : tier === "risky" ? "context" : "against" }]));
      if (c.s && c.s.use !== "median" && c.profileMed && c.profileMed !== p) host.append(el("div", "meta", `Close call: against the median instead of the average it would be “${TC.PROFILES[d][c.profileMed][0].toLowerCase()}”.`));
      if (c.o.flip1 || c.o.flip2 || c.o.small) host.append(el("div", "meta", "Earnings start from a very small or negative base here, so the percentages exaggerate."));
    }
    host.append(part(d === "long" ? "What to look for in a long, best first" : "What to look for in a short"));
    gallery(host, d, p, c.tk);
    if (d === "short") host.append(el("div", "meta", "The first one often comes too late: by then the price has usually fallen already. 4 tends to come earlier."));
  }
  function drawSeq(host, c) {
    pairBars(host, c.o, c.s, c);
    host.append(equation([{ v: g0(c.o.g1), k: "this year" }, "→", { v: g0(c.o.g2), k: "next year" }, "=", { v: c.o.g1 < 0 && c.o.g2 < 0 ? (c.o.g2 > c.o.g1 + TC.FLAT ? "shrinking by less" : c.o.g2 < c.o.g1 - TC.FLAT ? "shrinking faster" : "steady") : c.o.g2 > c.o.g1 + TC.FLAT ? "speeding up" : c.o.g2 < c.o.g1 - TC.FLAT ? "slowing" : "steady", k: c.tk }, "→", result(c.marks ? c.marks.seq : "context", c.dir)]));
  }
  function drawTail(host, c) {
    const s = c.s, r = s.rows.filter((q) => num(q.g1) && num(q.g2)).sort((a, b) => b.cap - a.cap).slice(0, 14), H = 34 + r.length * 24;
    art(host, H, "Growth this year and next for the largest companies in the group", (svg, W) => {
      const cl = (v) => Math.max(-60, Math.min(120, v)), all = r.flatMap((q) => [cl(q.g1), cl(q.g2)]), lo = Math.min(0, ...all), hi = Math.max(10, ...all), L = 64, R = 20, x = (v) => L + (cl(v) - lo) / (hi - lo) * (W - L - R);
      line(svg, x(0), 18, x(0), H - 6, { c: "var(--baseline)" });
      for (const g of niceTicks(lo, hi, 5)) txt(svg, signed(g, 0), x(g), 12, { a: "middle" });
      r.forEach((q, i) => {
        const y = 32 + i * 24, up = q.g2 >= q.g1, col = up ? UP : DOWN;
        txt(svg, q.sym, L - 8, y + 4, { a: "end", size: 11.5, fill: q.sym === c.tk ? INK : INK2, w: q.sym === c.tk ? 700 : 500 });
        line(svg, x(q.g1), y, x(q.g2), y, { c: col, w: 2.5 });
        const hd = svgEl("path", { d: up ? `M${x(q.g2) - 6},${y - 4}L${x(q.g2) + 1},${y}L${x(q.g2) - 6},${y + 4}Z` : `M${x(q.g2) + 6},${y - 4}L${x(q.g2) - 1},${y}L${x(q.g2) + 6},${y + 4}Z` }); hd.style.fill = col; svg.append(hd);
        tip(dot(svg, x(q.g1), y, 4, col, { ring: true }), q.name, [["This year", g0(q.g1)], ["Next year", g0(q.g2)]]);
      });
    });
    host.append(equation([{ v: g0(s.g1.mean), k: "group, this year" }, "→", { v: g0(s.g2.mean), k: "group, next year" }, "=", { v: s.g2.mean > s.g1.mean + TC.FLAT ? "tailwind" : s.g2.mean < s.g1.mean - TC.FLAT ? "slowing" : "steady", k: s.label }, "→", result(c.marks ? c.marks.tail : "context", c.dir)]));
  }
  function drawEst(host, c) {
    const t = c.e.trend || {}, days = [90, 60, 30, 7, 0], S = [];
    for (const [k, name, col] of [["fy2", "Next year", STOCK], ["fy1", "This year", GROUP]]) if (t[k] && t[k][0]) S.push({ label: name, color: col, v: t[k].map((q) => (q / t[k][0] - 1) * 100 * Math.sign(t[k][0])) });
    if (!S.length) { host.append(el("div", "meta", "no data")); return; }
    const H = 220;
    art(host, H, "How analyst estimates changed over 90 days", (svg, W) => {
      const all = S.flatMap((s) => s.v), m = Math.max(1, ...all.map(Math.abs)) * 1.15, L = 46, R = 122, T = 12, B = 24, x = (i) => L + (90 - days[i]) / 90 * (W - L - R), y = (v) => T + (1 - (v + m) / (2 * m)) * (H - T - B);
      for (const g of niceTicks(-m, m, 4)) { line(svg, L, y(g), W - R, y(g), g === 0 ? { c: "var(--baseline)", w: 1.5 } : {}); txt(svg, signed(g, 1), L - 6, y(g) + 3.5, { a: "end" }); }
      days.forEach((d, i) => txt(svg, d ? `${d}d ago` : "now", x(i), H - 6, { a: "middle" }));
      const labs = S.map((s) => ({ s, y: y(s.v[4]) + 4 })); spread(labs, 15, T + 8, H - B);
      for (const s of S) { path(svg, s.v.map((q, i) => [x(i), y(q)]), s.color, 2.5); s.v.forEach((q, i) => dot(svg, x(i), y(q), 4, s.color, { ring: true })); }
      for (const l of labs) txt(svg, `${l.s.label} ${signed(l.s.v[4], 1)}`, W - R + 8, l.y, { size: 12, w: 650, fill: INK });
    });
    const rv = c.e.revisions || {};
    for (const [k, name] of [["fy2", "Next year"], ["fy1", "This year"]]) if (rv[k] && rv[k][0] + rv[k][1] > 0) {
      const r = el("div", "sw-votes"), [u, d] = rv[k];
      const bar = el("div", "bar"); const a = el("span", "up", `▲ ${u}`), b = el("span", "dn", `▼ ${d}`); a.style.flex = u || 0.001; b.style.flex = d || 0.001; if (u) bar.append(a); if (d) bar.append(b);
      r.append(el("span", "nm", `${name}: analysts raising or cutting, 30 days`), bar);
      host.append(r);
    }
  }
  function drawPe(host, c) {
    const { o, s } = c, H = 150;
    art(host, H, "P/E against its group, this year and next", (svg, W) => {
      const v = [o.pe1, o.pe2, s.pe1.mean, s.pe2.mean].filter(num), lo = Math.max(0, Math.min(...v) * 0.75), hi = Math.max(...v) * 1.15, L = 76, R = 16, x = (q) => L + (q - lo) / (hi - lo) * (W - L - R);
      for (const g of niceTicks(lo, hi, 5)) { line(svg, x(g), 14, x(g), H - 24); txt(svg, g + "×", x(g), H - 8, { a: "middle" }); }
      [["This year", o.pe1, s.pe1.mean], ["Next year", o.pe2, s.pe2.mean]].forEach(([t, a, b], i) => {
        const y = 44 + i * 56; txt(svg, t, L - 10, y + 4, { a: "end", size: 12, fill: INK2 });
        if (num(a) && num(b)) { line(svg, x(a), y, x(b), y, { c: a > b ? UP : DOWN, w: 5 }); const lab = signed((a / b - 1) * 100, 0); txt(svg, lab, (x(a) + x(b)) / 2, y + 19, { a: "middle", size: 11, fill: INK2, w: 600 }); }
        const near = num(a) && num(b) && Math.abs(x(a) - x(b)) < 64;
        if (num(b)) { dot(svg, x(b), y, 7, GROUP, { ring: true }); txt(svg, x1(b), x(b) + (near ? (a > b ? -8 : 8) : 0), y - 12, { a: near ? (a > b ? "end" : "start") : "middle", size: 11.5, fill: INK2 }); }
        if (num(a)) { dot(svg, x(a), y, 8, STOCK, { ring: true }); txt(svg, x1(a), x(a) + (near ? (a > b ? 8 : -8) : 0), y - 12, { a: near ? (a > b ? "start" : "end") : "middle", size: 12.5, w: 700, fill: INK }); }
      });
    });
    legendRow(host, [[c.tk, STOCK], [`${yard(s)} (${s.pe1.n})`, GROUP]]);
    host.append(part("How each P/E is reached"), equation([{ v: usd(o.price, 2), k: "price" }, "÷", { v: eps$(o.e1), k: "this year’s EPS" }, "=", { v: x1(o.pe1), k: "this year" }]), equation([{ v: usd(o.price, 2), k: "price" }, "÷", { v: eps$(o.e2), k: "next year’s EPS" }, "=", { v: x1(o.pe2), k: "next year" }]));
    if (num(o.pe1) && num(o.e2) && o.e2 > 0) { const t = o.pe1 * o.e2; host.append(part("If the market keeps paying the same P/E"), equation([{ v: x1(o.pe1), k: "P/E" }, "×", { v: eps$(o.e2), k: "next year’s EPS" }, "=", { v: usd(t, 2), k: signed((t / o.price - 1) * 100, 0) + " from here", tone: "main" }])); }
  }
  function drawPeg(host, c) {
    const { o, s } = c, rows = [["This year", o.pe1, o.g1, o.peg1, s.peg1.mean], ["Next year", o.pe2, o.g2, o.peg2, s.peg2.mean]];
    for (const [t, p, g, v] of rows) host.append(part(t), equation([{ v: x1(p), k: "P/E" }, "÷", { v: g0(g), k: "growth" }, "=", { v: num(v) ? v.toFixed(2) : "n/a", k: "PEG", tone: "main" }]));
    const vals = rows.flatMap((r) => [r[3], r[4]]).filter(num), max = Math.max(2, ...vals.map((v) => Math.min(v, 12))) * 1.1, min = Math.min(0, ...vals.map((v) => Math.max(v, -6))), H = 138;
    art(host, H, "PEG against its group and against 1", (svg, W) => {
      const L = 76, R = 40, x = (v) => L + (Math.max(min, Math.min(max, v)) - min) / (max - min) * (W - L - R);
      line(svg, x(0), 10, x(0), H - 20, { c: "var(--baseline)", w: 1.5 }); line(svg, x(1), 10, x(1), H - 20, { c: INK, w: 1.5, dash: "4 3" }); txt(svg, "1", x(1), H - 6, { a: "middle", size: 11.5, w: 700, fill: INK });
      rows.forEach(([t, , , v, g], i) => {
        const y = 18 + i * 54; txt(svg, t, L - 10, y + 22, { a: "end", size: 12, fill: INK2 });
        for (const [q, col, dy] of [[v, STOCK, 0], [g, GROUP, 20]]) { if (!num(q)) { txt(svg, "n/a", x(0) + 6, y + dy + 13); continue; } const a = Math.min(x(0), x(q)), w = Math.max(2, Math.abs(x(q) - x(0))); rect(svg, a, y + dy, w, 16, col); txt(svg, q.toFixed(2), q >= 0 ? x(q) + 5 : x(q) - 5, y + dy + 12, { a: q >= 0 ? "start" : "end", size: 11.5, w: 650, fill: INK }); }
      });
    });
    legendRow(host, [[c.tk, STOCK], [yard(s), GROUP]]);
  }
  function priceLine(host, items, aria) {
    const v = items.map((i) => i.v).filter(num), lo = Math.min(...v), hi = Math.max(...v), pad = (hi - lo || hi * 0.1) * 0.18;
    art(host, 92, aria, (svg, W) => {
      const L = 14, R = 14, x = (q) => L + (q - lo + pad) / (hi - lo + 2 * pad) * (W - L - R), y = 50;
      line(svg, L, y, W - R, y, { c: "var(--baseline)", w: 3 });
      const now = items.find((i) => i.now), tgt = items.find((i) => i.main);
      if (now && tgt) line(svg, x(now.v), y, x(tgt.v), y, { c: tgt.v >= now.v ? UP : DOWN, w: 6 });
      const s = items.map((i) => ({ ...i, x: x(i.v), w: Math.max(i.t.length, usd(i.v, 2).length) * 6.6 })).sort((a, b) => a.x - b.x);
      let edge = [-1e9, -1e9];
      for (const i of s) { dot(svg, i.x, y, i.now || i.main ? 8 : 5, i.now ? INK : i.main ? STOCK : MUTED, { ring: true }); const side = edge[0] + 6 <= i.x - i.w / 2 ? 0 : 1; const cx = Math.max(i.w / 2, Math.min(W - i.w / 2, i.x)); edge[side] = cx + i.w / 2; const base = side ? y + 24 : y - 28; txt(svg, usd(i.v, 2), cx, base, { a: "middle", size: 12.5, w: 700, fill: INK }); txt(svg, i.t, cx, base + 13, { a: "middle", size: 11, fill: INK2 }); }
    });
  }
  /* ---- company guidance ---- */
  const guideNum = (r) => (v) => (r.unit === "per_share" ? (r.cur === "USD" ? epsUsd(v) : v.toFixed(2) + " " + r.cur) : r.unit === "millions" ? (r.cur === "USD" ? big3Usd(v * 1e6) : big3Usd(v * 1e6).replace("$", "") + " " + r.cur) : signed(v, Math.abs(v) < 10 && v % 1 ? 1 : 0));
  /** "$14.90 to $15.10", "about $15.00", "at least $9.50" */
  function guideText(r, lo = r.low, hi = r.high) {
    let f = guideNum(r);
    // a narrow range must not print the same figure twice
    if (num(lo) && num(hi) && lo !== hi && f(lo) === f(hi)) f = r.unit === "millions" ? (v) => (r.cur === "USD" ? "$" : "") + (Math.abs(v) >= 1000 ? (v / 1000).toFixed(3) + "B" : v.toFixed(1) + "M") + (r.cur === "USD" ? "" : " " + r.cur) : r.unit === "pct_growth" ? (v) => signed(v, 1) : (v) => (r.cur === "USD" ? "$" : "") + v.toFixed(3) + (r.cur === "USD" ? "" : " " + r.cur);
    return num(lo) && num(hi) ? (lo === hi ? "about " + f(lo) : `${f(lo)} to ${f(hi)}`) : num(lo) ? "at least " + f(lo) : num(hi) ? "at most " + f(hi) : "n/a";
  }
  // "adjusted" means different things: for revenue it is organic or currency-neutral growth
  const guideBasis = (r) => (r.basis === "gaap" ? "as reported" : r.basis === "adjusted" ? (r.metric === "revenue" ? "organic or currency-neutral" : "adjusted") : "");
  const guideWhat = (r) => `${r.metric === "eps" ? "EPS" : "revenue"}${r.unit === "pct_growth" ? " growth" : ""}, ${r.period || (r.horizon === "year" ? "the year" : "the quarter")}`;
  /** The one-line reading: the figure, what it is, its basis, and whether it moved (a first figure for a period is not news). */
  const guideHead = (r) => `${guideText(r)} ${guideWhat(r)}${guideBasis(r) ? " (" + guideBasis(r) + ")" : ""}${["raised", "lowered", "reaffirmed", "narrowed"].includes(r.action) ? " · " + r.action : ""}`;
  const WHY = { past: "that period has since been reported", quarter: "analysts’ figures here do not cover that quarter", year: "a year analysts’ figures here do not cover", growth: "analysts’ figures here give no growth rate for a quarter’s EPS",
    gaap: "analysts’ figures are adjusted, and this one is as reported", basis: "the release does not say which basis this is on, and it is far from analysts’ figure", organic: "it is organic or currency-neutral growth, and analysts’ figures are as reported",
    variant: "another version of a figure already compared above", currency: "a different currency from the estimates", base: "last year’s figure is not in yet", estimate: "no analyst figure to set beside it" };

  /** One guidance item as a strip: the company's range, what it said before, and analysts. */
  function guideStrip(host, r) {
    const f = guideNum(r), st = r.street, had = num(r.prevLow) || num(r.prevHigh);
    const vals = [r.low, r.high, r.prevLow, r.prevHigh, st && st.avg, st && st.low, st && st.high].filter(num), lo0 = Math.min(...vals), hi0 = Math.max(...vals);
    const span = hi0 - lo0 || Math.abs(hi0) * 0.1 || 1, lo = lo0 - span * 0.22, hi = hi0 + span * 0.22;
    const lanes = [["Company", "now"], ...(had ? [["Before", "prev"]] : []), ...(st ? [["Analysts", "st"]] : [])], H = 30 + lanes.length * 34;
    art(host, H, `${guideWhat(r)}: company guidance ${guideText(r)}${st ? ", analysts average " + f(st.avg) : ""}`, (svg, W) => {
      const L = 74, Rt = 14, x = (v) => L + (v - lo) / (hi - lo) * (W - L - Rt);
      const bar = (a, b, y, col, o = {}) => {
        const open = !num(a) || !num(b), xa = num(a) ? x(a) : L, xb = num(b) ? x(b) : W - Rt;
        if (num(a) && num(b) && a === b) { dot(svg, xa, y + 8, 6, col, { ring: true, ...o }); return [xa, xa]; }
        rect(svg, xa, y, Math.max(3, xb - xa), 16, col, { r: 3, ...o });
        if (open) { const tipX = num(a) ? W - Rt : L, s = num(a) ? 1 : -1, hd = svgEl("path", { d: `M${tipX - s * 2},${y - 3}L${tipX + s * 9},${y + 8}L${tipX - s * 2},${y + 19}Z` }); hd.style.fill = col; if (o.op) hd.style.fillOpacity = o.op; svg.append(hd); }
        return [xa, xb];
      };
      const ends = (a, b, xa, xb, y, w) => {
        if (num(a) && num(b) && a === b) { txt(svg, f(a), xa, y - 4, { a: "middle", size: 11.5, w, fill: INK }); return; }
        const close = xb - xa < 96;
        if (num(a)) txt(svg, f(a), close ? xa - 5 : xa, close ? y + 12 : y - 4, { a: close ? "end" : "start", size: 11.5, w, fill: INK });
        if (num(b)) txt(svg, f(b), close ? xb + 5 : xb, close ? y + 12 : y - 4, { a: close ? "start" : "end", size: 11.5, w, fill: INK });
      };
      lanes.forEach(([name, kind], i) => {
        const y = 22 + i * 34;
        txt(svg, name, L - 12, y + 12, { a: "end", size: 12, fill: INK2 });
        line(svg, L, y + 8, W - Rt, y + 8, { c: "var(--grid)" });
        if (kind === "now") { const [xa, xb] = bar(r.low, r.high, y, GUIDE); ends(r.low, r.high, xa, xb, y, 700); }
        if (kind === "prev") { const [xa, xb] = bar(r.prevLow, r.prevHigh, y, GUIDE, { op: ".3" }); ends(r.prevLow, r.prevHigh, xa, xb, y, 500); }
        if (kind === "st") {
          if (num(st.low) && num(st.high)) { line(svg, x(st.low), y + 8, x(st.high), y + 8, { c: STOCK, w: 3 }); for (const e of [st.low, st.high]) line(svg, x(e), y + 2, x(e), y + 14, { c: STOCK, w: 2 }); }
          dot(svg, x(st.avg), y + 8, 6, STOCK, { ring: true });
          txt(svg, "average " + f(st.avg), x(st.avg), y - 4, { a: x(st.avg) > W - 90 ? "end" : x(st.avg) < L + 60 ? "start" : "middle", size: 11.5, w: 650, fill: INK });
        }
      });
    });
  }
  function drawGuidance(host, c) {
    const gd = c.f.guidance, rows = c.guide || [];
    if (!rows.length) host.append(part("This program found no EPS or revenue forecast it could read with confidence"), el("p", "meta", "One may still be in the release: open the filing below. The outlook may also be on the earnings call or in the slides, which are not read here."));
    if (rows.length && c.guideOld) host.append(el("p", "meta", "This is from an old release, or the periods it covers have ended. A newer release has not been read yet."));
    for (const r of rows.slice(0, 6)) {
      const what = guideWhat(r), head = part(`${what[0].toUpperCase() + what.slice(1)}${guideBasis(r) ? " (" + guideBasis(r) + ")" : ""}`);
      if (["raised", "lowered", "reaffirmed", "narrowed"].includes(r.action)) head.append(document.createTextNode(" "), el("span", "sw-tag", r.action));
      host.append(head);
      guideStrip(host, r);
      // shown to enough places that the sum on screen adds up
      // per-share figures get a third or fourth decimal when two decimals would hide the gap being shown
      const places = (a, b, gap) => [2, 3, 4].find((d) => Math.abs((+a.toFixed(d) / +b.toFixed(d) - 1) * 100 - gap) < 0.06) || 4;
      const dps = r.unit === "per_share" && r.street && num(r.gap) && r.street.avg > 0 ? places(r.mid, r.street.avg, r.gap) : 2;
      const fine = r.unit === "pct_growth" ? (v) => signed(v, 1) : r.unit === "millions" ? (v) => (r.cur === "USD" ? "$" : "") + (Math.abs(v) >= 1000 ? (v / 1000).toFixed(3) + "B" : v.toFixed(1) + "M") + (r.cur === "USD" ? "" : " " + r.cur) : (v) => (r.cur === "USD" ? "$" : "") + v.toFixed(dps) + (r.cur === "USD" ? "" : " " + r.cur);
      if (r.street && num(r.gap)) {
        const floor = r.form === "floor", cap = r.form === "ceiling";
        const mid = { v: fine(r.mid), k: floor ? "the least the company expects" : cap ? "the most the company expects" : num(r.low) && num(r.high) && r.low !== r.high ? "middle of the company’s range" : "the company’s figure" }, avg = { v: fine(r.street.avg), k: "analysts’ average" };
        const flat = Math.abs(r.gap) < 0.05, gapTxt = flat ? (r.unit === "pct_growth" ? "0.0 pts" : "0.0%") : r.unit === "pct_growth" ? signed(r.gap, 1).replace("%", " pts") : signed(r.gap, 1);
        const verdict = flat ? "the same" : floor ? (r.gap > 0 ? "its floor is above analysts" : "analysts are above its floor") : cap ? (r.gap > 0 ? "analysts are under its ceiling" : "its ceiling is below analysts") : r.gap > 0 ? "company above analysts" : "company below analysts";
        host.append(equation([mid, r.unit === "pct_growth" ? "−" : "vs", avg, "=", { v: gapTxt, k: verdict, tone: "main" }]));
      }
      else if (WHY[r.why]) host.append(el("p", "meta", "Not set beside analysts: " + WHY[r.why] + "."));
    }
    const p = c.guideOld ? null : TC.guidancePrice(rows.find((r) => r.metric === "eps" && r.year === 1 && r.street), c.o);
    if (p && (!c.e.cur || c.e.cur === "USD")) {
      host.append(part("If the company is right and today’s PEG holds"));
      host.append(equation([{ v: p.peg.toFixed(2), k: "PEG today" }, "×", { v: p.g.toFixed(1), k: "growth % to its forecast" }, "×", { v: eps$(p.eps), k: "its EPS forecast" }, "=", { v: usd(p.price, 2), k: `price ${signed((p.price / c.k.spot - 1) * 100, 0)}`, tone: "main" }]));
    }
    if (gd && (gd.url || gd.filed)) {
      const src = el("p", "meta", "Source: the company’s earnings release" + (gd.filed ? ", filed " + gd.filed : "") + ". ");
      if (gd.url) { const a = el("a", null, "Open the filing at the SEC"); a.href = gd.url; a.target = "_blank"; a.rel = "noopener noreferrer"; src.append(a); }
      host.append(src);
    }
    for (const q of [...new Set(rows.slice(0, 4).map((r) => r.sentence).filter(Boolean))].slice(0, 3)) host.append(el("p", "sw-quote", "“" + q + "”"));
  }

  function drawPegTarget(host, c) {
    const { o, k } = c, at = (peg) => TC.pegPrice(o, peg);
    host.append(part("If the market pays a PEG of 1 for next year’s growth"));
    host.append(equation([{ v: "1", k: "PEG" }, "×", { v: o.g2.toFixed(1), k: "growth %, next year" }, "×", { v: eps$(o.e2), k: "EPS, next year" }, "=", { v: usd(c.pegP, 2), k: "price", tone: "main" }]));
    const marks = [{ v: k.spot, t: "price now", now: true }, { v: c.pegP, t: `PEG of 1 ${signed((c.pegP / k.spot - 1) * 100, 0)}`, main: true }];
    const own = TC.pegUsable(o) ? at(o.peg1) : null;
    priceLine(host, marks, "Price now against the price at a PEG of 1");
    if (num(own)) {
      host.append(part("If it keeps today’s PEG instead"));
      host.append(equation([{ v: o.peg1.toFixed(2), k: "PEG today" }, "×", { v: o.g2.toFixed(1), k: "growth %, next year" }, "×", { v: eps$(o.e2), k: "EPS, next year" }, "=", { v: usd(own, 2), k: `price ${signed((own / k.spot - 1) * 100, 0)}`, tone: "main" }]));
    } else if (num(o.peg1) && o.peg1 > 0) host.append(el("p", "meta", `Today’s PEG of ${o.peg1.toFixed(2)} rests on growth of only ${g0(o.g1)}, too little for it to be carried into a price (this dashboard’s own line: ${TC.PEG_MIN_GROWTH}%).`));
  }
  function drawStreet(host, c) {
    const g = c.f.target || {}, k = c.k, pts = k.days.map((d, i) => [d, k.m.closes[i]]).filter((p) => num(p[1])).slice(-252);
    const gap = equation([{ v: usd(g.mean, 2), k: `average of ${g.n} analysts` }, "vs", { v: usd(k.spot, 2), k: "price" }, "=", { v: g0((g.mean / k.spot - 1) * 100), k: "gap", tone: g.mean >= k.spot ? "for" : "against" }]);
    if (pts.length < 2) { priceLine(host, [{ v: k.spot, t: "price", now: true }, { v: g.mean, t: "analyst average", main: true }], "Price against the analyst target"); host.append(gap); return; }
    const end = pts[pts.length - 1], yr = TC.addDays(end[0], 365), fan = [[g.high, "high", MUTED], [g.mean, "average", STOCK], [g.low, "low", MUTED]].filter((x) => num(x[0]));
    lines(host, { aria: "Price over a year and analyst targets a year ahead", h: 280, right: 104, fmt: (v) => "$" + fmt.num(v, 0), legend: false,
      series: [{ label: c.tk, color: INK2, pts, end: true }, ...fan.map(([v, t, col]) => ({ label: "Target, " + t, color: col, pts: [[end[0], k.spot], [yr, v]], dash: "5 4", w: t === "average" ? 2.5 : 1.5, endLabel: `${t} $${fmt.num(v, 0)}` }))], points: [{ d: end[0], v: end[1], label: "$" + fmt.num(k.spot, 0), c: INK }] });
    host.append(gap);
  }
  function drawSales(host, c) {
    const q = c.f.quarterly || [], a = c.f.annual || [], r = c.f.revEst || {}, big = inCur(c.f.cur, bigUsd), big3 = inCur(c.f.cur, big3Usd);
    const last = q[q.length - 1], yr = last ? q.find((x) => Math.abs(TC.days(x[0], last[0]) - 365) < 25) : null;
    if (last && yr) {
      host.append(part("Latest quarter against the same quarter a year earlier"));
      bars(host, { h: 190, bars: q.map((x) => ({ label: mon(x[0]), full: "Quarter to " + x[0], v: x[1], dim: x !== last && x !== yr, what: "Revenue" })), fmt: big, aria: "Quarterly revenue" });
      host.append(equation([{ v: big3(last[1]), k: mon(last[0]) }, "vs", { v: big3(yr[1]), k: mon(yr[0]) }, "=", { v: signed((last[1] / yr[1] - 1) * 100, 1), k: "growth", tone: last[1] >= yr[1] ? "for" : "against" }]));
    }
    if (a.length > 1) {
      host.append(part("By fiscal year, and what analysts expect"));
      const at = a[a.length - 1][0], B = a.slice(-3).map((x) => ({ label: mon(x[0]), full: "Year to " + x[0], v: x[1], what: "Revenue" }));
      const base = c.f.eps && c.f.eps.fye ? c.f.eps.fye : at;
      for (const [k, n] of [["fy1", 1], ["fy2", 2]]) if (r[k] && num(r[k].avg)) B.push({ label: mon(shift(base, n)), full: "Year to " + mon(shift(base, n)), v: r[k].avg, low: r[k].low, high: r[k].high, kind: "est", what: "Analyst average" });
      bars(host, { h: 240, bars: B, arrows: B.slice(1).map((b, i) => ({ to: i + 1, g: TC.growth(b.v, B[i].v), hl: b.kind === "est" })), fmt: big, aria: "Annual revenue and estimates" });
    }
    if (!host.children.length) host.append(equation([{ v: signed(c.stock && c.stock.revenueGrowthPct, 1), k: "latest quarter against a year earlier, as reported by Yahoo", tone: "main" }]));
  }
  function drawMargin(host, c) {
    const q = (c.f.quarterly || []).filter((x) => num(x[2])).map((x) => [x[0], x[2] / x[1] * 100]), a = (c.f.annual || []).filter((x) => num(x[2])).map((x) => [x[0], x[2] / x[1] * 100]);
    const l = (c.f.quarterly || []).filter((x) => num(x[2])).pop(), big3 = inCur(c.f.cur, big3Usd);
    if (a.length > 1) { host.append(part("By fiscal year")); bars(host, { h: 180, bars: a.map(([d, v]) => ({ label: mon(d), v, what: "Operating margin" })), fmt: (v) => v.toFixed(1) + "%", aria: "Operating margin by year" }); }
    if (q.length > 1) { host.append(part("By quarter")); bars(host, { h: 180, bars: q.map(([d, v], i) => ({ label: mon(d), v, what: "Operating margin", dim: i < q.length - 1 })), fmt: (v) => v.toFixed(1) + "%", aria: "Operating margin by quarter" }); }
    if (l) host.append(equation([{ v: big3(l[2]), k: "operating income, " + mon(l[0]) }, "÷", { v: big3(l[1]), k: "revenue" }, "=", { v: pct(l[2] / l[1] * 100), k: "margin", tone: "main" }]));
  }
  function drawBalance(host, c) {
    const s = c.stock, has = (v) => num(v);
    if (has(s.interestCoverage)) { host.append(part("Interest coverage: profit ÷ interest bill")); scale(host, { aria: "Interest coverage", min: 0, max: Math.max(12, Math.min(40, s.interestCoverage * 1.15)), fmt: (v) => v + "×", zones: [{ to: 3, tone: "bad", label: "weak" }, { to: 5, tone: "warn" }, { to: Math.max(12, Math.min(40, s.interestCoverage * 1.15)), tone: "good", label: "comfortable" }], marks: [{ v: s.interestCoverage, label: s.interestCoverage + "×", main: true }] }); }
    if (has(s.debtToEquity)) { const mx = Math.max(300, Math.min(600, s.debtToEquity * 1.15)); host.append(part("Debt ÷ equity")); scale(host, { aria: "Debt to equity", min: 0, max: mx, fmt: (v) => v + "%", zones: [{ to: 100, tone: "good", label: "light" }, { to: 200, tone: "warn" }, { to: mx, tone: "bad", label: "heavy" }], marks: [{ v: s.debtToEquity, label: s.debtToEquity.toFixed(0) + "%", main: true }] }); }
    if (has(s.currentRatio)) { const mx = Math.max(3, Math.min(6, s.currentRatio * 1.15)); host.append(part("Current ratio: short-term assets ÷ short-term bills")); scale(host, { aria: "Current ratio", min: 0, max: mx, fmt: (v) => String(v), zones: [{ to: 1, tone: "bad", label: "thin" }, { to: 1.5, tone: "warn" }, { to: mx, tone: "good", label: "comfortable" }], marks: [{ v: s.currentRatio, label: s.currentRatio.toFixed(2), main: true }] }); }
  }
  function drawTrap(host, c) {
    const { o } = c;
    host.append(part("Earnings fall this year, and a recovery is forecast for next"));
    host.append(equation([{ v: g0(o.g1), k: "growth this year", tone: "against" }, "→", { v: g0(o.g2), k: "forecast for next year", tone: o.g2 > 0 ? "for" : "" }]));
    host.append(part("In a stock that has already halved"));
    drawSlide(host, c);
  }
  /** The fiscal year in progress as twelve months, with what has gone and the quarters reported. */
  function drawYear(host, c) {
    const fy = c.fy, e = c.e, end = shift(e.fye, 1), done = e.soFar ? e.soFar.n : 0;
    host.append(part(`Fiscal year to ${mon(end)}`));
    art(host, 84, `${fy.months} of 12 months of the fiscal year have gone`, (svg, W) => {
      const L = 8, Rt = 8, w = (W - L - Rt) / 12, y = 26, h = 20;
      for (let i = 0; i < 12; i++) rect(svg, L + i * w + 1, y, w - 2, h, i < fy.months ? STOCK : MUTED, { op: i < fy.months ? ".85" : ".2", r: 2 });
      for (let q = 1; q <= 4; q++) { const x = L + q * 3 * w; txt(svg, `Q${q}${q <= done ? " reported" : ""}`, x - 1.5 * w, y + h + 16, { a: "middle", size: 11, w: q <= done ? 650 : 400, fill: q <= done ? INK : INK2 }); if (q < 4) line(svg, x, y - 4, x, y + h + 4, { c: "var(--baseline)", w: 1.5 }); }
      const x = L + Math.min(12, fy.frac * 12) * w;
      line(svg, x, y - 8, x, y + h + 2, { c: INK, w: 2 });
      txt(svg, fy.ended ? "year ended" : "today", Math.max(L + 24, Math.min(W - Rt - 28, x)), y - 12, { a: "middle", size: 11.5, w: 700, fill: INK });
    });
    host.append(equation([{ v: g0(c.o.g1), k: fy.ended ? "this year, all but reported" : `this year, ${fy.months} of 12 months gone` }, "→", { v: g0(c.o.g2), k: "next year, all still ahead", tone: "main" }]));
  }
  function drawCap(host, c) {
    const L = c.dir !== "short";
    scale(host, { aria: "Company size", log: true, min: 0.3e9, max: 6e12, fmt: big, zones: [{ to: 1e9, tone: "mid", label: "micro" }, { to: 3e9, tone: "mid", label: "small" }, { to: 10e9, tone: c.dir && L ? "good" : "mid", label: "mid" }, { to: 20e9, tone: "mid", label: "large" }, { to: 40e9, tone: c.dir && !L ? "good" : "mid", label: "large" }, { to: 6e12, tone: c.dir && !L ? "good" : "mid", label: "mega" }], marks: [{ v: c.f.mcap, label: `${c.tk} ${big(c.f.mcap)}`, main: true }] });
    host.append(equation([{ v: big(c.f.mcap), k: c.tk }, "vs", { v: L ? "$3B to $10B" : "$20B or more", k: L ? "room to double, proven business" : "hard to be taken over" }, "→", result(c.marks ? c.marks.cap : "context", c.dir)]));
  }
  function weeklyPts(c) { const w = c.f.weekly; return w ? w.v.map((v, i) => [TC.addDays(w.start, i * 7), v]) : []; }
  function drawSlide(host, c) {
    const p = weeklyPts(c), s = c.slide, from = Math.max(0, p.length - 156), pts = p.slice(from), ma = [];
    for (let i = Math.max(39, from); i < p.length; i++) ma.push([p[i][0], p.slice(i - 39, i + 1).reduce((a, q) => a + q[1], 0) / 40]);
    const pk = p[Math.max(0, Math.min(p.length - 1, s.at))], lw = p[Math.max(0, Math.min(p.length - 1, s.lowAt))];
    lines(host, { aria: "Three years of price, the high, and half the high", h: 290, right: 96, fmt: (v) => "$" + fmt.num(v, 0), floor: 0,
      series: [{ label: c.tk, color: STOCK, pts, endLabel: signed(s.drop, 0) }, ...(ma.length > 1 ? [{ label: "40-week average", color: MUTED, pts: ma, dash: "5 4", w: 1.75, end: false }] : [])],
      levels: [{ v: s.peak, label: "high" }, { v: s.peak / 2, label: "half gone" }], bands: [{ lo: 0, hi: s.peak / 2, c: "var(--critical)", op: ".12" }, { lo: s.peak / 2, hi: s.peak * 0.97, c: "var(--good)", op: ".07" }], points: [...(pk ? [{ d: pk[0], v: pk[1], label: "$" + fmt.num(pk[1], 0), c: INK, below: true }] : []), ...(s.worst <= -20 && lw && s.worst < s.drop - 3 ? [{ d: lw[0], v: lw[1], label: signed(s.worst, 0), c: DOWN }] : [])] });
    const st = ["early", "window", "late"], nm = { early: "Too early", window: "On the way down", late: "Too late" }, sb = { early: "still above its 200-day average", window: "broken down, less than half gone", late: s.worst <= -50 && s.drop > -50 ? "halved already, now off its low" : "half or more already gone" };
    const row = el("div", "sw-stages");
    for (const x of st) { const b = el("div", "st " + (x === "window" ? "good" : "bad") + (x === s.stage ? " now" : "")); b.append(el("strong", null, nm[x]), el("span", null, sb[x])); row.append(b); }
    host.append(row);
  }
  function drawCover(host, c) {
    const s = c.f.short, mx = Math.max(45, s.days * 4.4);
    host.append(equation([{ v: fmt.num(s.shares / 1e6, 1) + "M", k: "shares sold short" }, "÷", { v: fmt.num(s.adv30 / 1e6, 1) + "M", k: "traded per day (30 days)" }, "=", { v: s.days.toFixed(1), k: "days to buy back", tone: "main" }]));
    scale(host, { aria: "Days to cover", min: 0, max: mx, fmt: (v) => v + "d", zones: [{ to: 15, tone: "good", label: "fine" }, { to: 20, tone: "warn" }, { to: 30, tone: "bad", label: "risky" }, { to: mx, tone: "bad", label: "dangerous" }], marks: [{ v: s.days, label: `${s.days.toFixed(1)} days`, main: true }, { v: s.days * 4, label: `${(s.days * 4).toFixed(0)} if shorts were ¼ of trading` }] });
    if (num(s.pctFloat)) { host.append(part("Short interest, share of the float")); const mx2 = Math.max(0.3, s.pctFloat * 1.3); scale(host, { aria: "Short interest", min: 0, max: mx2 * 100, fmt: (v) => v + "%", zones: [{ to: mx2 * 100, tone: "mid" }], marks: [{ v: s.pctFloat * 100, label: pct(s.pctFloat * 100), main: true, color: STOCK }, ...(num(s.prior) && s.shares ? [{ v: s.pctFloat * 100 * s.prior / s.shares, label: "month before" }] : [])] }); }
    host.append(el("div", "meta", `Reported ${s.asOf || "—"}. There is no set danger level for short interest; days to cover is the one to watch.`));
  }
  function drawDiv(host, c) {
    const d = c.f.div || {}, k = c.k, r = d.recent || [];
    if (!r.length) { host.append(equation([{ v: "No dividend", k: "nothing owed while short", tone: "context" }])); return; }
    bars(host, { h: 180, bars: r.map(([q, v]) => ({ label: mon(q), full: "Ex-dividend " + q, v, what: "Per share" })), fmt: (v) => "$" + v.toFixed(2), aria: "Recent dividends" });
    const rate = num(d.rate) ? d.rate : r.slice(-4).reduce((a, x) => a + x[1], 0);
    host.append(equation([{ v: usd(rate, 2), k: "a year per share" }, "÷", { v: usd(k.spot, 2), k: "price" }, "=", { v: pct(rate / k.spot * 100, 2), k: "you would owe while short", tone: "main" }]));
    if (num(d.payout)) { host.append(part("Share of profit paid out (a high share is more likely to be cut)")); const mx = Math.max(1.2, Math.min(2, d.payout * 1.1)) * 100; scale(host, { aria: "Payout ratio", min: 0, max: mx, fmt: (v) => v + "%", zones: [{ to: 60, tone: "good", label: "covered" }, { to: 100, tone: "warn", label: "stretched" }, { to: mx, tone: "bad" }], marks: [{ v: d.payout * 100, label: pct(d.payout * 100, 0), main: true }] }); }
    if (k.m.exDiv) host.append(equation([{ v: k.m.exDiv, k: "next ex-dividend date" }]));
  }

  /* ================================ micro rows ================================ */

  /** Everything the micro evidence needs about one stock, or null when there is no fundamentals block. */
  // a group's averages are worked out once per download, however many companies are compared with it
  const groupStats = new WeakMap();
  /** The yardstick by name: average or median, and how many companies were left out of it by choice. */
  const yard = (s) => `${s.label} ${s.word || "average"}${s.left ? `, ${s.left} left out (your choice)` : ""}`;
  const statsOf = (g) => { if (!g || typeof g !== "object") return TC.peerStats(g); if (!groupStats.has(g)) groupStats.set(g, TC.peerStats(g)); return groupStats.get(g); };
  function context(tk, dir, k, stock, group, by) {
    const f = k && k.m ? k.m.fund : null;
    if (!f || f.equity === false) return null;
    const o = TC.ownNumbers(f.eps, k.spot, !f.eps || !f.eps.cur || f.eps.cur === "USD"), s = statsOf(group), w = f.weekly ? f.weekly.v : null;
    const c = { tk, dir, k, stock, f, e: f.eps, o, s, by, slide: w ? TC.slide(w, k.spot, k.m.sma200) : null };
    const usd = !f.eps || !f.eps.cur || f.eps.cur === "USD";
    c.pegP = o && usd ? TC.pegPrice(o) : null;                                  // next year's price at a PEG of 1
    c.peRel = o && s && num(o.pe1) && num(s.pe1.mean) && s.pe1.mean > 0 ? (o.pe1 / s.pe1.mean - 1) * 100 : null;
    c.flags = stock && Array.isArray(stock.balanceSheetFlags) ? stock.balanceSheetFlags : [];
    c.hold = usd ? TC.holdPrice(o) : null;
    c.fy = f.eps ? TC.yearProgress(f.eps.fye, k.today) : null;
    c.guide = TC.guidanceRows(f);
    c.guideOld = TC.guidanceStale(f, k.today);
    const t2 = f.eps && f.eps.trend ? f.eps.trend.fy2 : null;
    c.estChange = t2 && t2[0] ? (t2[4] / t2[0] - 1) * 100 * Math.sign(t2[0]) : null;
    // growth has no meaning from a base of exactly zero, so such a company has no profile
    if (o && s && num(o.g1) && num(o.g2) && num(s.g1.mean) && num(s.g2.mean)) {
      const flat = (q) => ({ g1: s.g1[q], g2: s.g2[q], pe1: s.pe1[q], pe2: s.pe2[q] });
      const d = dir || "long", r = TC.setupMarks(d, o, flat("mean"), { cap: f.mcap, estChange: c.estChange, days: f.short ? f.short.days : null, slide: c.slide });
      c.ready = r.profile !== null;
      c.profile = r.profile;
      c.marks = r.marks;
      c.profileMed = (d === "long" ? TC.longProfile(o, flat("median")) : TC.shortProfile(o, flat("median"))) || r.profile;
      // a turnaround and a value trap are the same numbers: earnings down now with a recovery forecast.
      // Far down its slide, the question is whether next year's number is real.
      const lp = TC.longProfile(o, flat("mean")), sp = TC.shortProfile(o, flat("mean"));
      c.turn = (lp === 8 || lp === 9 || sp === 5 || sp === 8) && o.g1 < -TC.FLAT && o.g2 > 0;      // a real fall, with a recovery actually forecast
      c.trap = c.turn && !!c.slide && c.slide.stage === "late";
      c.weak = d === "long" && TC.PROFILES.long[lp][1] === "fits" && TC.weakGrowth(o, flat("mean"));
      c.own = r.profile > 10;                                                                        // outside the ten usual profiles
    } else if (o) c.marks = TC.setupMarks(dir || "long", o, {}, { cap: f.mcap, estChange: c.estChange, days: f.short ? f.short.days : null, slide: c.slide }).marks;
    return c;
  }

  function microRows(c) {
    if (!c) return [];
    const { o, s, e, f, stock: st, marks: m, k, dir } = c, out = [];
    const add = (group, id, name, value, mark, mn, draw, foot) => out.push({ group, id, name, value, mark, mini: mn, draw, foot });
    const G = "Earnings growth against its group", V = "Valuation", Z = "Size and positioning", H = "Company";
    const mean = (q) => (s && s[q] ? s[q].mean : null);
    if (c.ready) {
      add(G, "profile", "Growth profile", TC.PROFILES[dir || "long"][c.profile][0] + (c.weak ? " (a weak group, or little growth of its own)" : c.own ? " (not one of the ten usual profiles)" : c.profileMed !== c.profile ? " (close call)" : ""), m.profile, mini("bars", { v: [o.g1, mean("g1"), o.g2, mean("g2")], c: [STOCK, GROUP, STOCK, GROUP] }), (h) => drawProfile(h, c), `Growth is measured from the last reported fiscal year. Compared with: ${yard(s)}, companies over ${big(s.minCap)}.${s.use === "median" ? "" : ` One company counts for at most ±${TC.CAP_GROWTH}% in an average.`}`);
      add(G, "eg1", "Earnings growth, this year", `${g0(o.g1)} vs ${g0(mean("g1"))}${o.flip1 || Math.abs(o.e0) < 0.25 || Math.abs(o.e1) < 0.25 ? " (tiny base)" : Math.abs(o.g1) > 150 ? " (a very large figure)" : ""}`, m.eg1, mini("bars", { v: [...e.hist.slice(-3).map((x) => x.v), o.e1, o.e2], c: Array(5).fill(STOCK), est: [0, 0, 0, 1, 1].slice(-(Math.min(3, e.hist.length) + 2)) }), (h) => drawEps(h, c, 1), "Estimates are analyst averages.");
      add(G, "eg2", "Earnings growth, next year", `${g0(o.g2)} vs ${g0(mean("g2"))}`, m.eg2, mini("bars", { v: [o.g2, mean("g2")], c: [STOCK, GROUP] }), (h) => drawEps(h, c, 2), "Estimates are analyst averages.");
      add(G, "seq", "Speeding up or slowing", `${g0(o.g1)} → ${g0(o.g2)}`, m.seq, mini("bars", { v: [o.g1, o.g2], c: [STOCK, STOCK] }), (h) => drawSeq(h, c));
      add(G, "tail", "Its group’s direction", `${g0(mean("g1"))} → ${g0(mean("g2"))}`, m.tail, mini("bars", { v: [mean("g1"), mean("g2")], c: [GROUP, GROUP] }), (h) => drawTail(h, c));
    } else if (e && o) add(G, "eg1", "Earnings growth, this year", g0(o.g1), "context", mini("bars", { v: e.hist.slice(-3).map((x) => x.v).concat([o.e1, o.e2]) }), (h) => drawEps(h, c, 0));
    const gd = f.guidance, gh = c.guide[0], CG = "What the company itself forecasts";
    if (gh && c.guideOld) add(CG, "guide", "Company guidance", `last on file is from ${gd.filed || "an old release"}`, "context", mini("pos", {}), (h) => drawGuidance(h, c), "The release this was read from is old, or the periods it covers have ended. A newer release has not been read yet.");
    else if (gh) add(CG, "guide", "Company guidance", guideHead(gh), "context",
      mini("bars", { v: c.guide.slice(0, 4).map((r) => (num(r.gap) ? r.gap : 0)), c: c.guide.slice(0, 4).map(() => GUIDE) }), (h) => drawGuidance(h, c), `Read by a program from the company’s earnings release${gd.filed ? " filed " + gd.filed : ""}. It can miss or misread a figure: check the release before relying on it.`);
    else if (gd && gd.status === "none_found") add(CG, "guide", "Company guidance", "none found in its latest release", "context", mini("pos", {}), (h) => drawGuidance(h, c), "This program found no EPS or revenue forecast it could read with confidence. One may still be in the release, or on the earnings call or slides, which it does not read.");
    if (c.fy && c.ready) add(G, "fy", "This fiscal year so far", c.fy.ended ? "ended, report awaited" : `${c.fy.months} of 12 months gone`, "context", mini("pos", { p: c.fy.frac }), (h) => drawYear(h, c), "With little of the year left, this year is mostly known and next year’s numbers carry more of the weight.");
    if (e && num(c.estChange)) add(G, "est", "Analysts’ next-year estimate, 90 days", signed(c.estChange, 1), m ? m.est : "context", mini("line", { v: e.trend.fy2 }), (h) => drawEst(h, c));
    if (c.ready && num(o.pe1) && num(o.pe2) && num(mean("pe1")) && num(mean("pe2"))) add(V, "pe", "P/E against its group", `${x1(o.pe1)} → ${x1(o.pe2)} vs ${x1(mean("pe1"))} → ${x1(mean("pe2"))}`, m.pe, mini("bars", { v: [o.pe1, mean("pe1"), o.pe2, mean("pe2")], c: [STOCK, GROUP, STOCK, GROUP] }), (h) => drawPe(h, c), dir === "short" ? "A short looks for a discount to the group in both years, with its own P/E rising as earnings fall." : "A long looks for a premium to the group in both years, with P/E falling as earnings grow.");
    if (c.ready && (num(o.peg1) || num(o.peg2))) add(V, "peg", "PEG ratio", `${num(o.peg1) ? o.peg1.toFixed(2) : "n/a"} → ${num(o.peg2) ? o.peg2.toFixed(2) : "n/a"}`, m.peg, mini("bars", { v: [o.peg1, o.peg2], c: [STOCK, STOCK] }), (h) => drawPeg(h, c), dir === "short" ? "A PEG that turns negative confirms that growth does." : "Above 1 in both years says the market pays up for this growth. A minor check.");
    if (num(c.pegP)) {
      const up = (c.pegP / k.spot - 1) * 100, rebound = num(o.g1) && o.g1 < 0;      // growth after a fall is a recovery, not a rate to pay for
      add(V, "pegt", "Price at a PEG of 1, next year", `${usd(c.pegP, 0)} (${g0(up)})`, "context", mini("pos", { p: 0.5 + Math.max(-0.5, Math.min(0.5, up / 120)), q: 0.5 }), (h) => drawPegTarget(h, c),
        o.small ? "Tiny earnings make the growth percentage huge, so this price means little here." : rebound ? "Next year’s growth is a rebound from this year’s fall, so one times that growth says little." : "What the price would be if the market paid one times next year’s growth. A what-if, never evidence for or against: a PEG is not cheap or dear by itself.");
    }
    if (f.target && num(f.target.mean)) { const gap = (f.target.mean / k.spot - 1) * 100; add(V, "street", "Analyst target", `${usd(f.target.mean, 0)} (${g0(gap)})`, "context", mini("pos", { p: 0.5 + Math.max(-0.5, Math.min(0.5, gap / 80)), q: 0.5 }), (h) => drawStreet(h, c)); }
    if (num(f.mcap)) add(Z, "cap", "Company size", big(f.mcap), m ? m.cap : "context", mini("pos", { p: (Math.log(f.mcap) - Math.log(0.3e9)) / (Math.log(6e12) - Math.log(0.3e9)), zone: dir === "short" ? [0.42, 1] : [0.23, 0.35] }), (h) => drawCap(h, c));
    if (dir === "short" && c.slide) add(Z, "slide", "How far it has fallen", `${g0(c.slide.drop)} from its 3-year high`, m ? m.slide : "context", mini("line", { v: f.weekly.v.slice(-156) }), (h) => drawSlide(h, c), "The aim is the middle of a slide: after it breaks down, before half is gone. A rough guide from price alone.");
    if (f.short && num(f.short.days)) add(Z, "cover", "Days for shorts to buy back", `${f.short.days.toFixed(1)} days`, m ? m.cover : "context", mini("pos", { p: f.short.days / 45, q: 15 / 45 }), (h) => drawCover(h, c));
    if (dir === "short") { const dv = TC.dividendState(k.m, c.by || TC.addDays(k.today, 60), k.today), y = f.div && num(f.div.rate) ? f.div.rate / k.spot * 100 : 0; add(Z, "div", "Dividend you would owe", dv.state === "none" ? "none" : `${y ? pct(y, 1) + " a year, " : ""}${dv.state === "due" ? "due in this trade" : dv.why}`, "context", mini("bars", { v: ((f.div && f.div.recent) || []).slice(-6).map((x) => x[1]), c: Array(6).fill(STOCK) }), (h) => drawDiv(h, c)); }
    const q = f.quarterly || [], last = q[q.length - 1], yr = last ? q.find((x) => Math.abs(TC.days(x[0], last[0]) - 365) < 25) : null;
    const rg = last && yr ? (last[1] / yr[1] - 1) * 100 : st ? st.revenueGrowthPct : null;
    if (num(rg)) add(H, "sales", "Revenue growth", signed(rg, 1), "context", mini("bars", { v: q.map((x) => x[1]), c: q.map(() => STOCK) }), (h) => drawSales(h, c), "Already reported, so it fills in the picture; it is not a reason by itself.");
    const om = q.filter((x) => num(x[2]));
    if (om.length > 1) add(H, "margin", "Operating margin", pct(om[om.length - 1][2] / om[om.length - 1][1] * 100), "context", mini("line", { v: om.map((x) => x[2] / x[1]) }), (h) => drawMargin(h, c));
    if (st && [st.interestCoverage, st.debtToEquity, st.currentRatio].some(num)) add(H, "bs", "Balance sheet", (st.balanceSheetFlags || []).length ? `${st.balanceSheetFlags.length} flag${st.balanceSheetFlags.length > 1 ? "s" : ""}` : "no flags", "context", mini("pos", { p: (st.balanceSheetFlags || []).length ? 0.2 : 0.8 }), (h) => drawBalance(h, c), "The lines (3×, 200%, 1.0) are this dashboard’s own. More debt than its peers is not by itself a bad sign: ask what the debt is for.");
    if (c.trap) add(H, "trap", "Value-trap risk", `recovery forecast after falling as much as ${g0(c.slide.worst)}`, dir === "long" ? "against" : "context", mini("bars", { v: [o.g1, o.g2], c: [DOWN, STOCK], est: [0, 1] }), (h) => drawTrap(h, c), "A forecast recovery in a stock that has already halved: the question is whether next year’s number is real.");
    return out;
  }
  const lean = (v, dir) => (v === 0 || !dir ? "context" : v === (dir === "short" ? -1 : 1) ? "for" : "against");
  const markOf = (r, dir) => (!dir ? "none" : r.mark || lean(r.lean || 0, dir));

  function tally(rows, dir) {
    const c = { for: 0, against: 0, neutral: 0 };
    for (const r of rows) { const m = markOf(r, dir); c[m === "for" ? "for" : m === "against" ? "against" : "neutral"]++; }
    return c;
  }

  /** The list itself: miniature, name, reading, mark. Each row opens its picture. */
  function list(host, rows, dir) {
    const w = el("div", "sw-list");
    let g = null;
    rows.forEach((r, i) => {
      if (r.group && r.group !== g) { g = r.group; w.append(el("div", "sw-group", g)); }
      const m = markOf(r, dir), b = el("button", "sw-row");
      b.type = "button";
      b.setAttribute("aria-label", `${r.name}: ${r.value}. ${m === "none" ? "" : m === "context" ? "Context. " : `${m} a ${dir}. `}Show how this was worked out`);
      const mn = el("span", "mn"); if (r.mini) mn.append(r.mini);
      b.append(mn, el("span", "nm", r.name), el("span", "vl", r.value), el("span", "mk " + m, m === "none" ? "" : MARKS[m]), el("span", "chev", "›"));
      b.addEventListener("click", () => open(rows, i, dir, b));
      w.append(b);
    });
    host.append(w);
  }

  /* ================================ the popup ================================ */

  let shut = null;        // closes the open popup, if any
  function open(rows, at, dir, from) {
    if (shut) shut();
    const dlg = document.createElement("dialog");
    dlg.className = "sw-dialog";
    let i = at, stack = [];
    const head = el("div", "sw-head"), body = el("div", "sw-body"), foot = el("div", "sw-foot meta");
    const icon = (t, label, fn) => { const b = el("button", "ghost-btn sw-ic", t); b.type = "button"; b.setAttribute("aria-label", label); b.addEventListener("click", fn); return b; };
    const draw = () => {
      tooltip.hide();
      const r = stack.length ? stack[stack.length - 1] : rows[i], m = markOf(r, dir);
      head.replaceChildren();
      const t = el("div", "ti");
      t.append(el("strong", null, r.name), el("span", "vl", r.value));
      if (m !== "none") t.append(el("span", "chip " + m, m === "context" ? "context" : `${MARKS[m]} ${m} a ${dir}`));
      const nav = el("div", "nav");
      if (stack.length) nav.append(icon("‹ Back", "Back", () => { stack.pop(); draw(); }));
      else if (rows.length > 1) nav.append(icon("‹", "Previous", () => { i = (i + rows.length - 1) % rows.length; draw(); }), icon("›", "Next", () => { i = (i + 1) % rows.length; draw(); }));
      nav.append(icon("✕", "Close", () => shut && shut()));
      head.append(t, nav);
      body.replaceChildren();
      body.scrollTop = 0;
      try { r.draw(body, { open: (x) => { stack.push(x); draw(); } }); } catch (e) { console.error(e); body.replaceChildren(el("div", "meta", "This picture could not be drawn from the current data.")); }
      foot.textContent = r.foot || "";
      foot.hidden = !r.foot;
      // tooltips live in the page; a modal dialog covers the page, so bring them inside
      dlg.append(tooltip.node);
    };
    dlg.append(head, body, foot);
    // tidy up at once rather than waiting for the browser's close event
    const end = () => {
      if (shut !== end) return;
      shut = null;
      tooltip.hide();
      document.body.append(tooltip.node);
      if (dlg.open) dlg.close();
      dlg.remove();
      if (from && from.isConnected) from.focus({ preventScroll: true });
    };
    shut = end;
    dlg.addEventListener("cancel", (e) => { e.preventDefault(); if (stack.length) { stack.pop(); draw(); } else end(); });
    dlg.addEventListener("click", (e) => { if (e.target === dlg) end(); });
    dlg.addEventListener("keydown", (e) => { if (e.target.closest(".chart-wrap") || stack.length) return; if (e.key === "ArrowLeft") { i = (i + rows.length - 1) % rows.length; draw(); } else if (e.key === "ArrowRight") { i = (i + 1) % rows.length; draw(); } });
    dlg.addEventListener("close", end);
    document.body.append(dlg);
    dlg.showModal();
    draw();
  }
  const close = () => { if (shut) shut(); };

  return { yard, guideText, guideWhat, guideHead, macroRows, microRows, context, list, tally, pairBars, equation, markOf, close };
};
