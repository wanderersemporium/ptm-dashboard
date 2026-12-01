/* PTM Quant Dashboard — front-end. Renders data.json produced by fetch_data.py. */
"use strict";

/* ================================ utilities ================================ */

const $ = (sel, root) => (root || document).querySelector(sel);
const SVGNS = "http://www.w3.org/2000/svg";

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null) n.textContent = text;
  return n;
}
function svgEl(tag, attrs) {
  const n = document.createElementNS(SVGNS, tag);
  for (const k in attrs || {}) n.setAttribute(k, attrs[k]);
  return n;
}
const isNum = (v) => typeof v === "number" && isFinite(v);
const fmt = {
  num: (v, d = 2) => (isNum(v) ? v.toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: 0 }) : "—"),
  fix: (v, d = 1) => (isNum(v) ? v.toFixed(d) : "—"),
  signed: (v, d = 1, suf = "") => (isNum(v) ? (v > 0 ? "+" : "") + v.toFixed(d) + suf : "—"),
  money: (v) => (isNum(v) ? "$" + v.toLocaleString("en-US", { maximumFractionDigits: 2, minimumFractionDigits: 2 }) : "—"),
  cap: (v) => {
    if (!isNum(v)) return "—";
    if (v >= 1e12) return "$" + (v / 1e12).toFixed(2) + "T";
    if (v >= 1e9) return "$" + (v / 1e9).toFixed(1) + "B";
    return "$" + (v / 1e6).toFixed(0) + "M";
  },
  date: (iso) => iso || "—",
};

/* ================================ tooltip ================================ */

const tooltip = {
  node: null,
  show(html_rows, x, y) {
    const t = this.node;
    t.replaceChildren(...html_rows);
    t.hidden = false;
    const r = t.getBoundingClientRect();
    let left = x + 14, top = y + 12;
    if (left + r.width > innerWidth - 8) left = x - r.width - 12;
    if (top + r.height > innerHeight - 8) top = y - r.height - 10;
    t.style.left = left + "px";
    t.style.top = top + "px";
  },
  hide() { this.node.hidden = true; },
};

function ttRows(dateLabel, entries) {
  const rows = [];
  if (dateLabel) rows.push(el("div", "tt-date", dateLabel));
  for (const e of entries) {
    const row = el("div", "tt-row");
    const k = el("span", "k");
    const sw = el("span", "swatch-line");
    sw.style.borderTopColor = e.color;
    k.append(sw, document.createTextNode(e.label));
    const v = el("span", "v", e.value);
    row.append(k, v);
    rows.push(row);
  }
  return rows;
}

/* ================================ charts ================================ */

function niceTicks(min, max, count = 3) {
  if (min === max) { min -= 1; max += 1; }
  const span = max - min;
  const step0 = span / count;
  const mag = Math.pow(10, Math.floor(Math.log10(step0)));
  let step = mag;
  for (const m of [1, 2, 2.5, 5, 10]) { if (step0 <= m * mag) { step = m * mag; break; } }
  const ticks = [];
  for (let t = Math.ceil(min / step) * step; t <= max + 1e-9 && ticks.length < 60; t += step) ticks.push(+t.toFixed(10));
  return ticks;
}

/**
 * Responsive mount: measures the container, calls build(width) once laid out,
 * and rebuilds on meaningful width changes. build(w) must return a node.
 */
function responsiveMount(host, build) {
  let lastW = -1;
  const render = () => {
    const w = Math.round(host.getBoundingClientRect().width) || 0;
    if (w < 40 || Math.abs(w - lastW) < 16) return; // hidden/zero-width: wait for a later signal
    lastW = w;
    host.replaceChildren(build(w));
  };
  // Build as soon as the current task finishes (the host is in the DOM by then).
  // Microtasks don't depend on the frame loop, so this also works in throttled
  // or background tabs where requestAnimationFrame never fires.
  queueMicrotask(render);
  requestAnimationFrame(render);
  if (typeof ResizeObserver !== "undefined") {
    let t = null;
    new ResizeObserver(() => { clearTimeout(t); t = setTimeout(render, 120); }).observe(host);
  }
}

/**
 * Multi-series line chart with crosshair tooltip + keyboard access.
 * series: [{label, color, dates[], values[]}]  (first series defines emphasis)
 * opts: {height, axis:boolean, yFmt, areaWash:boolean, endDot:boolean, legend:boolean, categories: [..] }
 */
function lineChart(container, series, opts = {}) {
  const H = opts.height || 120;
  const axis = opts.axis !== false;
  const padL = axis ? 44 : 4, padR = 12, padT = 8, padB = axis ? 20 : 4;
  const yFmt = opts.yFmt || ((v) => fmt.num(v, 2));

  // unified x domain (dates of the longest series; others matched by date)
  const xKeys = opts.categories
    ? opts.categories
    : series.reduce((a, s) => (s.dates.length > a.length ? s.dates : a), []);
  const maps = series.map((s) => {
    if (opts.categories) return s.values;
    const m = new Map();
    s.dates.forEach((d, i) => m.set(d, s.values[i]));
    return xKeys.map((d) => (m.has(d) ? m.get(d) : null));
  });

  const all = maps.flat().filter(isNum);
  if (!all.length) { container.append(el("div", "meta", "no data")); return; }
  let lo = Math.min(...all), hi = Math.max(...all);
  const vpad = (hi - lo || Math.abs(hi) || 1) * 0.07;
  lo -= vpad; hi += vpad;

  const firstIdx = (vals) => { for (let i = 0; i < vals.length; i++) if (isNum(vals[i])) return i; return 0; };
  const lastIdx = (vals) => { for (let i = vals.length - 1; i >= 0; i--) if (isNum(vals[i])) return i; return -1; };

  const wrap = el("div", "chart-wrap");
  wrap.tabIndex = 0;
  wrap.setAttribute("role", "img");
  wrap.setAttribute("aria-label", opts.ariaLabel || series.map((s) => s.label).join(", "));
  container.append(wrap);
  if (opts.legend && series.length > 1) {
    const lg = el("div", "legend");
    for (const s of series) {
      const k = el("span", "key");
      const sw = el("span", "swatch-line");
      sw.style.borderTopColor = s.color;
      k.append(sw, document.createTextNode(s.label));
      lg.append(k);
    }
    container.append(lg);
  }

  responsiveMount(wrap, (W) => {
    const x = (i) => padL + (i / Math.max(1, xKeys.length - 1)) * (W - padL - padR);
    const y = (v) => padT + (1 - (v - lo) / (hi - lo)) * (H - padT - padB);
    const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H });

    if (axis) {
      for (const t of niceTicks(lo + vpad, hi - vpad, 3)) {
        if (t < lo || t > hi) continue;
        svg.append(svgEl("line", { x1: padL, x2: W - padR, y1: y(t), y2: y(t), stroke: "var(--grid)", "stroke-width": 1 }));
        const lbl = svgEl("text", { x: padL - 6, y: y(t) + 3.5, "text-anchor": "end", "font-size": 10, fill: "var(--muted)" });
        lbl.textContent = yFmt(t);
        svg.append(lbl);
      }
      const xl = (i, anchor) => {
        const lbl = svgEl("text", { x: x(i), y: H - 6, "text-anchor": anchor, "font-size": 10, fill: "var(--muted)" });
        lbl.textContent = opts.categories || !/^\d{4}-/.test(xKeys[i]) ? xKeys[i] : String(xKeys[i]).slice(0, 7);
        svg.append(lbl);
      };
      if (opts.categories) xKeys.forEach((_, i) => xl(i, "middle"));
      else { xl(0, "start"); xl(xKeys.length - 1, "end"); }
    }

    series.forEach((s, si) => {
      const vals = maps[si];
      let d = "", started = false;
      vals.forEach((v, i) => {
        if (!isNum(v)) { started = false; return; }
        d += (started ? "L" : "M") + x(i).toFixed(1) + "," + y(v).toFixed(1);
        started = true;
      });
      if (!d) return;
      if (opts.areaWash && si === 0) {
        const li = lastIdx(vals), fi = firstIdx(vals);
        const da = d + `L${x(li).toFixed(1)},${(H - padB).toFixed(1)}L${x(fi).toFixed(1)},${(H - padB).toFixed(1)}Z`;
        const area = svgEl("path", { d: da, "fill-opacity": 0.1, stroke: "none" });
        area.style.fill = s.color;
        svg.append(area);
      }
      const p = svgEl("path", { d, fill: "none", "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round" });
      p.style.stroke = s.color;
      svg.append(p);
      if (opts.endDot !== false) {
        const li = lastIdx(vals);
        if (li >= 0) {
          const dot = svgEl("circle", { cx: x(li), cy: y(vals[li]), r: 4, "stroke-width": 2 });
          dot.style.fill = s.color;
          dot.style.stroke = "var(--surface)";
          svg.append(dot);
        }
      }
    });

    if (isNum(opts.markIndex)) {
      const mi = Math.max(0, Math.min(xKeys.length - 1, opts.markIndex));
      const mk = svgEl("line", { x1: x(mi), x2: x(mi), y1: padT, y2: H - padB, stroke: "var(--serious)", "stroke-width": 1.5 });
      svg.append(mk);
    }
    if (opts.onPick) {
      svg.style.cursor = "pointer";
      svg.addEventListener("click", (ev) => {
        const rect = wrap.getBoundingClientRect();
        const i = Math.round(((ev.clientX - rect.left - padL) / (W - padL - padR)) * (xKeys.length - 1));
        opts.onPick(Math.max(0, Math.min(xKeys.length - 1, i)));
      });
    }
    const cross = svgEl("line", { y1: padT, y2: H - padB, stroke: "var(--baseline)", "stroke-width": 1, visibility: "hidden" });
    svg.append(cross);
    const focusDots = series.map((s) => {
      const c = svgEl("circle", { r: 4.5, "stroke-width": 2, visibility: "hidden" });
      c.style.fill = s.color;
      c.style.stroke = "var(--surface)";
      svg.append(c);
      return c;
    });

    let curIdx = -1;
    function showAt(idx, clientX, clientY) {
      idx = Math.max(0, Math.min(xKeys.length - 1, idx));
      curIdx = idx;
      cross.setAttribute("x1", x(idx));
      cross.setAttribute("x2", x(idx));
      cross.setAttribute("visibility", "visible");
      const entries = [];
      series.forEach((s, si) => {
        const v = maps[si][idx];
        if (isNum(v)) {
          focusDots[si].setAttribute("cx", x(idx));
          focusDots[si].setAttribute("cy", y(v));
          focusDots[si].setAttribute("visibility", "visible");
          entries.push({ label: s.label, color: s.color, value: (opts.yTooltipFmt || yFmt)(v) });
        } else focusDots[si].setAttribute("visibility", "hidden");
      });
      const rect = wrap.getBoundingClientRect();
      const px = clientX !== undefined ? clientX : rect.left + x(idx);
      const py = clientY !== undefined ? clientY : rect.top + rect.height / 2;
      tooltip.show(ttRows(opts.categories ? String(xKeys[idx]) : fmt.date(xKeys[idx]), entries), px, py);
    }
    function hideCross() {
      curIdx = -1;
      cross.setAttribute("visibility", "hidden");
      focusDots.forEach((d) => d.setAttribute("visibility", "hidden"));
      tooltip.hide();
    }
    wrap._api = { showAt, hideCross, count: xKeys.length, cur: () => curIdx };

    svg.addEventListener("pointermove", (ev) => {
      const rect = wrap.getBoundingClientRect();
      const relX = ev.clientX - rect.left;
      const idx = Math.round(((relX - padL) / (W - padL - padR)) * (xKeys.length - 1));
      showAt(idx, ev.clientX, ev.clientY);
    });
    svg.addEventListener("pointerleave", hideCross);
    return svg;
  });

  // focus/keyboard bound once on the persistent wrapper, dispatched to the live build
  wrap.addEventListener("focus", () => wrap._api && wrap._api.showAt(wrap._api.count - 1));
  wrap.addEventListener("blur", () => wrap._api && wrap._api.hideCross());
  wrap.addEventListener("keydown", (ev) => {
    const api = wrap._api;
    if (!api) return;
    const cur = api.cur();
    if (ev.key === "ArrowLeft") { api.showAt((cur < 0 ? api.count - 1 : cur) - 1); ev.preventDefault(); }
    else if (ev.key === "ArrowRight") { api.showAt((cur < 0 ? api.count - 1 : cur) + 1); ev.preventDefault(); }
    else if (ev.key === "Escape") api.hideCross();
  });
}

/** Small signed bar chart (GDP quarters). data: [{q, v}] */
function barChart(container, data, opts = {}) {
  const H = opts.height || 110;
  const padL = 40, padR = 8, padT = 12, padB = 18;
  const vals = data.map((d) => d.v);
  let lo = Math.min(0, ...vals), hi = Math.max(0, ...vals);
  const span = hi - lo || 1;
  lo -= span * 0.14; hi += span * 0.14;

  const wrap = el("div", "chart-wrap");
  wrap.tabIndex = 0;
  wrap.setAttribute("role", "img");
  wrap.setAttribute("aria-label", opts.ariaLabel || "Bar chart, " + data.length + " periods");
  container.append(wrap);

  // keyboard parity: arrows walk the bars, showing the same tooltip as hover
  let kbIdx = -1;
  const showBar = (i) => {
    kbIdx = Math.max(0, Math.min(data.length - 1, i));
    const d = data[kbIdx];
    const rect = wrap.getBoundingClientRect();
    const slotW = (rect.width - padL - padR) / data.length;
    tooltip.show(
      ttRows(d.q, [{ label: opts.tooltipLabel || "Value", color: cssVar(d.v >= 0 ? "--div-pos" : "--div-neg"), value: fmt.signed(d.v, 1, "%") }]),
      rect.left + padL + slotW * kbIdx + slotW / 2, rect.top + rect.height / 2);
  };
  wrap.addEventListener("focus", () => showBar(data.length - 1));
  wrap.addEventListener("blur", () => { kbIdx = -1; tooltip.hide(); });
  wrap.addEventListener("keydown", (ev) => {
    if (ev.key === "ArrowLeft") { showBar((kbIdx < 0 ? data.length : kbIdx) - 1); ev.preventDefault(); }
    else if (ev.key === "ArrowRight") { showBar(kbIdx + 1); ev.preventDefault(); }
    else if (ev.key === "Escape") { kbIdx = -1; tooltip.hide(); }
  });

  responsiveMount(wrap, (W) => {
    const y = (v) => padT + (1 - (v - lo) / (hi - lo)) * (H - padT - padB);
    const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H });

    for (const t of niceTicks(lo, hi, 3)) {
      svg.append(svgEl("line", { x1: padL, x2: W - padR, y1: y(t), y2: y(t), stroke: "var(--grid)", "stroke-width": 1 }));
      const lbl = svgEl("text", { x: padL - 6, y: y(t) + 3.5, "text-anchor": "end", "font-size": 10, fill: "var(--muted)" });
      lbl.textContent = fmt.signed(t, 1);
      svg.append(lbl);
    }
    svg.append(svgEl("line", { x1: padL, x2: W - padR, y1: y(0), y2: y(0), stroke: "var(--baseline)", "stroke-width": 1 }));

    const slot = (W - padL - padR) / data.length;
    const bw = Math.max(6, Math.min(24, slot - 8));
    data.forEach((d, i) => {
      const cx = padL + slot * i + slot / 2;
      const x0 = cx - bw / 2;
      const y0 = y(0), y1 = y(d.v);
      const top = Math.min(y0, y1), h = Math.abs(y0 - y1);
      const r = Math.min(4, h);
      let path;
      if (d.v >= 0) {
        path = `M${x0},${y0}V${top + r}Q${x0},${top} ${x0 + r},${top}H${x0 + bw - r}Q${x0 + bw},${top} ${x0 + bw},${top + r}V${y0}Z`;
      } else {
        const bot = top + h;
        path = `M${x0},${y0}V${bot - r}Q${x0},${bot} ${x0 + r},${bot}H${x0 + bw - r}Q${x0 + bw},${bot} ${x0 + bw},${bot - r}V${y0}Z`;
      }
      const bar = svgEl("path", { d: path });
      bar.style.fill = d.v >= 0 ? "var(--div-pos)" : "var(--div-neg)";
      const hit = svgEl("rect", { x: padL + slot * i, y: padT, width: slot, height: H - padT - padB, fill: "transparent" });
      hit.addEventListener("pointermove", (ev) => {
        bar.style.opacity = "0.75";
        tooltip.show(ttRows(d.q, [{ label: opts.tooltipLabel || "Value", color: cssVar(d.v >= 0 ? "--div-pos" : "--div-neg"), value: fmt.signed(d.v, 1, "%") }]), ev.clientX, ev.clientY);
      });
      hit.addEventListener("pointerleave", () => { bar.style.opacity = "1"; tooltip.hide(); });
      svg.append(bar, hit);
      const lbl = svgEl("text", { x: cx, y: H - 5, "text-anchor": "middle", "font-size": 9, fill: "var(--muted)" });
      const q = "Q" + (Math.floor((parseInt(d.q.slice(5, 7), 10) - 1) / 3) + 1);
      lbl.textContent = d.q.slice(2, 4) + q;
      svg.append(lbl);
    });
    // label extremes only
    const ext = [vals.indexOf(Math.max(...vals)), vals.indexOf(Math.min(...vals))];
    for (const i of new Set(ext)) {
      const d = data[i];
      const lbl = svgEl("text", {
        x: padL + slot * i + slot / 2, y: d.v >= 0 ? y(d.v) - 4 : y(d.v) + 12,
        "text-anchor": "middle", "font-size": 10, "font-weight": 650, fill: "var(--ink-2)",
      });
      lbl.textContent = fmt.signed(d.v, 1);
      svg.append(lbl);
    }
    return svg;
  });
}

function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || "#888";
}

/** Diverging tide gauge, -100..+100. Zone labels are HTML so they never shrink. */
function gauge(container, score) {
  const H = 34, trackY = 16, trackH = 10;
  const g = el("div", "gauge");
  const svgHost = el("div");
  g.append(svgHost);

  responsiveMount(svgHost, (W) => {
    const padL = 6, padR = 6;
    const x = (v) => padL + ((v + 100) / 200) * (W - padL - padR);
    const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: "img" });
    svg.setAttribute("aria-label", `Tide score ${score} on a scale from -100 (risk-off) to +100 (risk-on)`);

    const track = svgEl("rect", { x: padL, y: trackY, width: W - padL - padR, height: trackH, rx: 5 });
    track.style.fill = "var(--div-mid)";
    svg.append(track);

    for (const b of [-40, -15, 15, 40]) {
      svg.append(svgEl("line", { x1: x(b), x2: x(b), y1: trackY - 3, y2: trackY + trackH + 3, stroke: "var(--baseline)", "stroke-width": 1 }));
    }
    svg.append(svgEl("line", { x1: x(0), x2: x(0), y1: trackY - 5, y2: trackY + trackH + 5, stroke: "var(--muted)", "stroke-width": 1 }));

    const x0 = x(0), x1 = x(Math.max(-100, Math.min(100, score)));
    const fill = svgEl("rect", { x: Math.min(x0, x1), y: trackY, width: Math.max(2, Math.abs(x1 - x0)), height: trackH, rx: 5 });
    fill.style.fill = score >= 0 ? "var(--div-pos)" : "var(--div-neg)";
    svg.append(fill);

    const needle = svgEl("path", { d: `M${x1 - 5},${trackY - 10}L${x1 + 5},${trackY - 10}L${x1},${trackY - 2}Z` });
    needle.style.fill = "var(--ink)";
    svg.append(needle);
    return svg;
  });

  const zones = el("div", "gauge-zones");
  for (const [name, pct] of [["RISK-OFF", 30], ["LEAN SHORT", 12.5], ["NEUTRAL", 15], ["LEAN LONG", 12.5], ["RISK-ON", 30]]) {
    const z = el("span", null, name);
    z.style.flex = `0 0 ${pct}%`;
    z.style.textAlign = "center";
    zones.append(z);
  }
  g.append(zones);
  container.append(g);
}

/* ============================== renderers ============================== */

/** Collapsible table twin for a chart — the WCAG-clean equivalent. */
function tableDetails(container, summary, headers, rows) {
  const det = el("details", "data-table-details");
  det.append(el("summary", null, summary));
  const scroll = el("div", "table-scroll");
  const tbl = el("table");
  const thead = el("thead");
  const hr = el("tr");
  headers.forEach((h, i) => {
    const th = el("th", i === 0 ? "txt" : null, h);
    th.style.cursor = "default";
    hr.append(th);
  });
  thead.append(hr);
  tbl.append(thead);
  const tb = el("tbody");
  for (const r of rows) {
    const tr = el("tr");
    tr.style.cursor = "default";
    r.forEach((c, i) => tr.append(el("td", i === 0 ? "txt" : null, c == null ? "—" : String(c))));
    tb.append(tr);
  }
  tbl.append(tb);
  scroll.append(tbl);
  det.append(scroll);
  container.append(det);
}

function sigChip(signal, label) {
  const cls = signal === 1 ? "bull" : signal === -1 ? "bear" : signal === 0 ? "neut" : "nodata";
  const ico = signal === 1 ? "▲" : signal === -1 ? "▼" : signal === 0 ? "●" : "◌";
  const chip = el("span", "sig " + cls);
  chip.append(el("span", "ico", ico), document.createTextNode(label || (signal === 1 ? "Bullish" : signal === -1 ? "Bearish" : signal === 0 ? "Neutral" : "No data")));
  return chip;
}

function srcBadge(ind) {
  if (ind.proxy) {
    const b = el("span", "src-badge manual", "STAND-IN");
    b.title = "Moody's Baa–10Y spread rescaled to high-yield units (real high-yield data covers only the last 3 years)";
    return b;
  }
  if (ind.noHistory) {
    const b = el("span", "src-badge stale", "NO HISTORY");
    b.title = "Not part of the historical reconstruction";
    return b;
  }
  if (ind.licensed) {
    const b = el("span", "src-badge manual", "LICENSED");
    b.title = "Licensed for private viewing only, so it is not published here";
    return b;
  }
  if (/stand-in/i.test(ind.source || "") && ind.staleness === "fresh") {
    const b = el("span", "src-badge manual", "STAND-IN");
    b.title = ind.source;
    return b;
  }
  const live = !/^manual/i.test(ind.source || "manual");
  let cls = live ? "live" : "manual";
  let text = live ? "LIVE" : "MANUAL";
  if (ind.staleness === "aging") { text += ` · ${ind.staleDays}d`; }
  if (ind.staleness === "stale" || ind.staleness === "no data") { cls = "stale"; text = (live ? "STALE FEED" : "STALE") + (ind.staleDays ? ` · ${ind.staleDays}d` : ""); }
  const b = el("span", "src-badge " + cls, text);
  b.title = ind.source || "";
  return b;
}

function renderIndicators(data) {
  const grid = $("#indicator-grid");
  for (const ind of data.indicators) {
    const card = el("div", "card ind-card");
    if (ind.signal === null || ind.effectiveWeight === 0) card.classList.add("excluded");

    const top = el("div", "ind-top");
    top.append(el("span", "ind-name", ind.name), srcBadge(ind));
    card.append(top);

    const vr = el("div", "ind-value-row");
    vr.append(el("span", "ind-value", ind.display));
    vr.append(sigChip(ind.signal, ind.signalLabel));
    card.append(vr);

    const extras = [];
    const ex = ind.extra || {};
    if (isNum(ex.t10y3m)) extras.push(`3M–10Y: ${fmt.signed(ex.t10y3m, 2)} pp`);
    if (isNum(ex.igOas)) extras.push(`IG OAS: ${fmt.fix(ex.igOas, 2)} pp`);
    if (isNum(ex.threeMonthChange)) extras.push(`3m Δ: ${fmt.signed(ex.threeMonthChange, 2)}`);
    if (isNum(ex.sixMonthChange)) extras.push(`6m Δ: ${fmt.signed(ex.sixMonthChange, 2)}`);
    if (isNum(ex.momPct)) extras.push(`MoM: ${fmt.signed(ex.momPct, 2)}%`);
    if (isNum(ex.oneMonthChange)) extras.push(`1m Δ: ${fmt.signed(ex.oneMonthChange, 1)}`);
    if (isNum(ex.tenDayAvg)) extras.push(`10d avg: ${fmt.fix(ex.tenDayAvg, 1)}`);
    if (isNum(ex.noMinusInv)) extras.push(`New Orders − Inventories: ${fmt.signed(ex.noMinusInv, 1)}`);
    if (isNum(ex.previous)) extras.push(`prev: ${fmt.num(ex.previous, 1)}`);
    if (isNum(ex.sixMonthPct)) extras.push(`6m: ${fmt.signed(ex.sixMonthPct, 1)}%`);
    if (isNum(ex.yoyPct)) extras.push(`YoY: ${fmt.signed(ex.yoyPct, 1)}%`);
    if (extras.length) card.append(el("div", "ind-extra", extras.join("  ·  ")));

    if (ind.spark && ind.spark.values && ind.spark.values.length > 1) {
      const c = el("div");
      lineChart(c, [{ label: ind.name, color: "var(--series-1)", dates: ind.spark.dates, values: ind.spark.values }],
        { height: 52, axis: false, areaWash: true, ariaLabel: ind.name + " history" });
      card.append(c);
    }

    card.append(el("p", "ind-rationale", ind.rationale));

    const foot = el("div", "ind-foot");
    const wtxt = ind.effectiveWeight === ind.weight
      ? `weight ${ind.weight}`
      : `weight ${ind.weight} → ${ind.effectiveWeight}${ind.effectiveWeight === 0 ? " (excluded)" : " (staleness-adjusted)"}`;
    foot.append(el("span", null, wtxt), el("span", null, "as of " + fmt.date(ind.asOf)));
    card.append(foot);
    grid.append(card);
  }

  // data-table twin
  const tbl = el("table");
  const thead = el("thead");
  const hr = el("tr");
  for (const h of ["Indicator", "Value", "Signal", "As of", "Age (d)", "Weight", "Effective", "Source"]) {
    const th = el("th", h === "Indicator" || h === "Signal" || h === "Source" ? "txt" : null, h);
    th.style.cursor = "default";
    hr.append(th);
  }
  thead.append(hr);
  tbl.append(thead);
  const tb = el("tbody");
  for (const ind of data.indicators) {
    const tr = el("tr");
    tr.style.cursor = "default";
    tr.append(
      el("td", "txt", ind.name),
      el("td", null, ind.display),
      el("td", "txt", ind.signalLabel),
      el("td", null, fmt.date(ind.asOf)),
      el("td", null, ind.staleDays == null ? "—" : String(ind.staleDays)),
      el("td", null, String(ind.weight)),
      el("td", null, String(ind.effectiveWeight)),
      el("td", "txt", ind.source || ""),
    );
    tb.append(tr);
  }
  tbl.append(tb);
  $("#indicator-table").append(tbl);
}

function renderCurve(data) {
  const snap = data.yieldCurveSnapshot;
  const panel = $("#curve-chart");
  if (!snap) { panel.append(el("div", "meta", "curve snapshot unavailable")); return; }
  const palette = ["var(--ord-3)", "var(--ord-2)", "var(--ord-1)"]; // newest darkest-emphasis
  const series = snap.series.map((s, i) => ({
    label: s.label, color: palette[i] || "var(--muted)", values: s.yields, dates: snap.maturities,
  })).reverse();
  lineChart(panel, series, {
    height: 170, categories: snap.maturities, legend: true,
    yFmt: (v) => fmt.fix(v, 1) + "%", yTooltipFmt: (v) => fmt.fix(v, 2) + "%",
    ariaLabel: "Treasury yield curve today vs 6 months and 1 year ago",
  });
  panel.append(el("div", "meta", "An inverted front end (short yields above long) signals restrictive policy; re-steepening from inversion has historically preceded slowdowns. As of " + snap.asOf + "."));
  tableDetails(panel, "Data table — curve snapshot",
    ["Maturity", ...snap.series.map((s) => s.label)],
    snap.maturities.map((m, i) => [m, ...snap.series.map((s) => isNum(s.yields[i]) ? s.yields[i].toFixed(2) + "%" : null)]));
}

function verdictBanner(verdict, text) {
  const map = {
    confirming: ["good", "✓"], contracting: ["critical", "▼"],
    unconfirmed: ["warning", "◐"], exhausting: ["serious", "⚠"], neutral: ["", "•"],
  };
  const [cls, ico] = map[verdict] || ["", "•"];
  const b = el("div", "banner " + cls);
  b.append(el("span", "b-ico", ico), el("span", null, text));
  return b;
}

function renderCoincident(data) {
  const row = $("#coincident-row");
  const co = data.coincident || {};
  const hs = co.housingStarts;

  const tile = el("div", "card");
  tile.append(el("div", "tile-label", "Housing Starts (SAAR)"));
  tile.append(el("div", "tile-value", hs ? hs.display : "—"));
  if (hs) {
    const d = el("div");
    const yoy = el("span", "tile-delta " + ((hs.yoyPct ?? 0) >= 0 ? "up" : "down"), fmt.signed(hs.yoyPct, 1, "% YoY"));
    const m3 = el("span", "meta", "   ·   " + fmt.signed(hs.threeMonthPct, 1, "% over 3m") + "   ·   as of " + fmt.date(hs.asOf));
    d.append(yoy, m3);
    tile.append(d);
    if (hs.spark) {
      const c = el("div");
      lineChart(c, [{ label: "Housing starts", color: "var(--series-2)", dates: hs.spark.dates, values: hs.spark.values }],
        { height: 60, axis: false, areaWash: true, ariaLabel: "Housing starts history" });
      tile.append(c);
    }
  }
  tile.append(el("p", "tile-note", "Ground physically broken — capital being spent and commodities consumed right now. Verification only."));
  row.append(tile);

  const chartCard = el("div", "card wide");
  const tr = el("div", "card-title-row");
  tr.append(el("h3", null, "Did the leading signal translate? Permits (lead) vs Starts (now)"));
  tr.append(el("span", "src-badge live", "LIVE · FRED"));
  chartCard.append(tr);
  if (co.permitsSpark && hs && hs.spark) {
    const c = el("div");
    lineChart(c, [
      { label: "Building permits (leads 3–6m)", color: "var(--series-1)", dates: co.permitsSpark.dates, values: co.permitsSpark.values },
      { label: "Housing starts (coincident)", color: "var(--series-2)", dates: hs.spark.dates, values: hs.spark.values },
    ], { height: 150, legend: true, yFmt: (v) => fmt.num(v, 0) + "k", ariaLabel: "Permits vs housing starts" });
    chartCard.append(c);
  }
  if (co.confirmation) chartCard.append(verdictBanner(co.verdict, co.confirmation));
  if (co.permitsSpark && hs && hs.spark) {
    const startsByDate = new Map(hs.spark.dates.map((d, i) => [d, hs.spark.values[i]]));
    const last12 = co.permitsSpark.dates.slice(-12);
    tableDetails(chartCard, "Data table — last 12 months",
      ["Month", "Permits (k)", "Starts (k)"],
      last12.map((d) => {
        const i = co.permitsSpark.dates.indexOf(d);
        return [d.slice(0, 7), fmt.num(co.permitsSpark.values[i], 0), startsByDate.has(d) ? fmt.num(startsByDate.get(d), 0) : null];
      }));
  }
  row.append(chartCard);
}

function renderTide(data) {
  const t = data.tide;
  const card = $("#tide-card");
  const tr = el("div", "card-title-row");
  tr.append(el("h3", null, "Composite Tide Score — weighted leading indicators"));
  card.append(tr);

  const noData = !isNum(t.score);
  const hero = el("div", "tide-hero");
  hero.append(el("span", "tide-score", noData ? "—" : fmt.signed(t.score, 1)));
  const bias = el("span", "tide-bias", t.bias);
  bias.style.color = noData ? "var(--serious)" : t.score >= 15 ? "var(--delta-good)" : t.score <= -15 ? "var(--critical)" : "var(--ink-2)";
  hero.append(bias);
  card.append(hero);

  if (!noData) gauge(card, t.score);
  card.append(el("p", "tide-guidance", t.guidance));
  const noteBits = [`${t.componentsUsed} of ${t.componentsTotal} indicators in the composite (weight ${t.weightUsed})`];
  if (t.excluded && t.excluded.length) noteBits.push("not in the score: " + t.excluded.join(", "));
  if (!t._fwd && data.indicators.some((x) => /^manual/.test(x.source || "") && x.effectiveWeight > 0))
    noteBits.push("includes private readings, so it can differ from the public page");
  card.append(el("div", "meta", noteBits.join(" · ")));

  // backtest scoreboard: forward S&P returns from the viewed date
  if (t._fwd) {
    const p = el("div", "fwd-panel");
    p.append(el("div", "tile-label", "What happened next — S&P 500 from " + t._fwdDate));
    const rowEl = el("div", "fwd-returns");
    [["+1 month", t._fwd[0]], ["+3 months", t._fwd[1]], ["+6 months", t._fwd[2]], ["+12 months", t._fwd[3]]].forEach(([k, v]) => {
      const fr = el("div", "fr");
      fr.append(el("span", "k", k));
      fr.append(el("span", "v " + (isNum(v) ? (v >= 0 ? "up" : "down") : ""), isNum(v) ? fmt.signed(v, 1, "%") : "—"));
      rowEl.append(fr);
    });
    p.append(rowEl);
    p.append(el("div", "meta", "Index price return after this date — the scoreboard for the bias call above. “—” means that horizon hasn't happened yet."));
    card.append(p);
  }

  // divergence banner
  const dv = t.divergence || {};
  const sevMap = { good: ["good", "✓"], warning: ["warning", "◆"], serious: ["serious", "⚠"], critical: ["critical", "⚠"], info: ["", "•"] };
  const [cls, ico] = sevMap[dv.severity] || ["", "•"];
  const b = el("div", "banner " + cls);
  b.append(el("span", "b-ico", ico), el("span", null, dv.message || ""));
  $("#divergence-banner").append(b);

  // topbar chip
  const chip = $("#topbar-bias");
  chip.textContent = (t._fwd ? "⏱ " + t._fwdDate + " · " : "") +
    (noData ? "Tide — · NO DATA" : `Tide ${fmt.signed(t.score, 0)} · ${t.bias}`);
  chip.style.borderColor = noData ? "var(--serious)" : t.score >= 15 ? "var(--good)" : t.score <= -15 ? "var(--critical)" : "var(--border)";
}

function renderSpx(data) {
  const s = data.spx;
  const card = $("#spx-card");
  const tr = el("div", "card-title-row");
  tr.append(el("h3", null, "Market Check — S&P 500 as the discounting engine"));
  tr.append(el("span", "src-badge live", "LIVE · FRED"));
  card.append(tr);
  if (!s) { card.append(el("div", "meta", "unavailable")); return; }

  const hero = el("div", "ind-value-row");
  hero.append(el("span", "ind-value", fmt.num(s.price, 0)));
  hero.append(sigChip(s.signal, s.signalLabel + " trend"));
  const d = el("span", "tile-delta " + ((s.sixMonthReturnPct ?? 0) >= 0 ? "up" : "down"), fmt.signed(s.sixMonthReturnPct, 1, "% / 6m"));
  hero.append(d);
  card.append(hero);

  const c = el("div");
  lineChart(c, [
    { label: "S&P 500", color: "var(--series-1)", dates: s.spark.dates, values: s.spark.values },
    { label: "200-day average", color: "var(--ord-1)", dates: s.sparkMa.dates, values: s.sparkMa.values },
  ], { height: 150, legend: true, yFmt: (v) => fmt.num(v, 0), ariaLabel: "S&P 500 vs 200-day average" });
  card.append(c);
  card.append(el("p", "tile-note", s.note + " The index is deliberately excluded from the composite — it is the check against it."));
  const maByDate = new Map(s.sparkMa.dates.map((d, i) => [d, s.sparkMa.values[i]]));
  tableDetails(card, "Data table — last 12 weeks",
    ["Week", "S&P 500", "200-day avg"],
    s.spark.dates.slice(-12).map((d, ri) => {
      const i = s.spark.dates.length - 12 + ri;
      return [d, fmt.num(s.spark.values[i], 0), maByDate.has(d) ? fmt.num(maByDate.get(d), 0) : null];
    }));
}

const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);

/** Most recent run of days at the marked level on or before `asOf`. Runs are split, as in
 *  the study, when more than 26 weeks pass without one. */
function lastStressRun(hits, asOf) {
  const past = (hits || []).filter((h) => h[0] <= asOf);
  if (!past.length) return null;
  let i = past.length - 1;
  while (i > 0 && daysBetween(past[i - 1][0], past[i][0]) <= 26 * 7) i--;
  const run = past.slice(i);
  const peak = run.reduce((a, b) => (b[1] > a[1] ? b : a));
  return { first: run[0][0], last: run[run.length - 1][0], days: run.length, peak, prev: i > 0 ? past[i - 1][0] : null };
}

function agoText(days, histRow) {
  const word = histRow ? "earlier" : "ago";
  if (days <= 0) return histRow ? "that day" : "today";
  if (days < 60) return `${days} day${days === 1 ? "" : "s"} ${word}`;
  if (days < 730) return `${Math.round(days / 30.44)} months ${word}`;
  return `${(days / 365.25).toFixed(1)} years ${word}`;
}

/** Market stress: context only, never part of the Tide Score. */
function renderStress(data, histRow) {
  const card = $("#stress-card");
  const s = data.stress;
  const tr = el("div", "card-title-row");
  tr.append(el("h3", null, "Market stress: context, not a buy signal"), el("span", "src-badge", "NOT IN TIDE SCORE"));
  card.append(tr);
  if (!s || !isNum(s.pct)) {
    card.append(el("p", "tile-note", histRow
      ? "Not available at this date."
      : "Unavailable: the S&P price history could not be read on the last update."));
    return;
  }

  const cols = el("div", "stress-cols");
  const left = el("div"), right = el("div");
  cols.append(left, right);
  card.append(cols);

  // reading + meter
  const p = Math.floor(s.pct);   // never round up to the marked level
  const hero = el("div", "tide-hero");
  hero.append(el("span", "tide-score", String(p)), el("span", "stress-of", "out of 100"));
  left.append(hero);
  const meter = el("div", "stress-meter");
  meter.setAttribute("role", "img");
  meter.setAttribute("aria-label", `Market stress ${p} out of 100. Past extreme episodes began at ${s.cut}.`);
  const fill = el("div", "stress-fill");
  fill.style.width = Math.max(1, Math.min(100, s.pct)) + "%";
  const tick = el("div", "stress-tick");
  tick.style.left = s.cut + "%";
  meter.append(fill, tick);
  const scale = el("div", "stress-scale");
  const cutLabel = el("span", "stress-cut", `${s.cut}: past extremes began`);
  scale.append(el("span", null, "0 calm"), cutLabel);
  left.append(meter, scale);
  left.append(el("p", "tide-guidance", (p >= 100 ? "As high as any week" : p <= 0 ? "As low as any week" : `More stressed than ${p}% of weeks`) +
    " from 1979 to 2025. " + (s.pct >= s.cut
    ? "That is in the range of the 16 extreme episodes shown here."
    : "That is below the level of the 16 extreme episodes shown here.")));

  const run = lastStressRun(s.hits, s.asOf);
  const last = el("div", "stress-last");
  if (run) {
    const now = s.pct >= s.cut;
    const span = run.days === 1 ? `1 trading day, reading ${Math.floor(run.peak[1])}`
      : `${run.days} trading days ${now ? "since " + fmt.date(run.first) : `between ${fmt.date(run.first)} and ${fmt.date(run.last)}`}, peaking at ${Math.floor(run.peak[1])} on ${fmt.date(run.peak[0])}`;
    last.append(el("div", "tile-label", now ? `At ${s.cut} or higher now. Before this stretch` : `Last time it was ${s.cut} or higher`));
    const when = now ? run.prev : run.last;
    const v = el("div", "stress-when");
    v.append(el("strong", null, when ? fmt.date(when) : "none since " + fmt.date(s.hitsFrom)));
    if (when) v.append(el("span", "meta", agoText(daysBetween(when, s.asOf), histRow)));
    last.append(v, el("div", "meta", (now ? "This stretch: " : "That stretch: ") + span));
  } else {
    last.append(el("div", "tile-label", `Last time it was ${s.cut} or higher`),
      el("div", "meta", s.hitsFrom ? "None since " + fmt.date(s.hitsFrom) : "Not available"));
  }
  left.append(last);

  const vix = (data.indicators || []).find((i) => i.id === "vix");
  const stats = el("div", "fwd-returns");
  [["Volatility, past month", fmt.num(s.vol, 1) + "%", `higher than ${s.volRank}% of past 5 years`],
   ["S&P vs 200-day average", fmt.signed(s.gap, 1, "%"), s.gap < 0 ? "below its average" : "above its average"],
   ["VIX", vix && isNum(vix.value) ? fmt.num(vix.value, 1) : "—", "shown for reference"]].forEach(([k, v, n]) => {
    const fr = el("div", "fr");
    fr.append(el("span", "k", k), el("span", "v", v), el("span", "k", n));
    stats.append(fr);
  });
  left.append(stats);

  // track record
  const rec = s.record || [];
  const ups = rec.filter((r) => r[1] > 0).length;
  right.append(el("div", "tile-label", `What happened after readings of ${s.cut} or higher, 1962–2025`));
  const line = el("p", "tide-guidance");
  line.append(el("strong", null, `Up a year later in ${ups} of ${rec.length} episodes (${Math.round(ups / rec.length * 100)}%). Any week since 1962: 75%.`),
    document.createTextNode(" High stress looks like past bottoms, but it did not improve the odds, and it does not say the fall is over."));
  right.append(line);
  right.append(el("div", "tile-label", `The ${rec.length - ups} times the S&P was lower a year later`));
  const fails = el("div", "fwd-returns");
  rec.filter((r) => r[1] <= 0).forEach(([d, r, f]) => {
    const fr = el("div", "fr");
    fr.append(el("span", "k", fmt.date(d)), el("span", "v down", fmt.signed(r, 1, "%")), el("span", "k", `low point ${fmt.signed(f, 0, "%")}`));
    fr.title = `A year after ${d}: ${fmt.signed(r, 1, "%")}. Deepest further fall within that year: ${fmt.signed(f, 1, "%")}.`;
    fails.append(fr);
  });
  right.append(fails);
  tableDetails(right, `Data table: all ${rec.length} episodes`,
    ["First week", "S&P a year later", "Deepest further fall"],
    rec.map(([d, r, f]) => [d, fmt.signed(r, 1, "%"), fmt.signed(f, 1, "%")]));

  card.append(el("p", "tile-note",
    "Two inputs, equally weighted: how volatile the S&P has been over the past month compared with its past 5 years, and how far it is below its 200-day average. " +
    "Correlation with being near a market bottom: 0.58 in 1979–2002, 0.62 in 2003–2025, and 0.47 in 1962–78, which was held back as a test. Bottoms are identified in hindsight. The last-time line uses daily closes; the track record uses weekly ones." +
    (histRow ? " The scale and the track record use data through 2025, which nobody had at this date." : "")));
}

function renderLagging(data) {
  const row = $("#lagging-row");
  const lg = data.lagging || {};

  if (lg.gdp) {
    const card = el("div", "card wide");
    const tr = el("div", "card-title-row");
    tr.append(el("h3", null, "Reported Real GDP (QoQ SAAR)"));
    tr.append(el("span", "src-badge live", "LIVE · BEA/FRED"));
    card.append(tr);
    barChart(card, lg.gdp.recent.map((r) => ({ q: r.q, v: r.v })),
      { height: 120, ariaLabel: "Reported real GDP, quarter over quarter annualized, last 8 quarters", tooltipLabel: "Real GDP QoQ (SAAR)" });
    card.append(el("p", "tile-note", lg.gdp.note));
    tableDetails(card, "Data table — last 8 quarters",
      ["Quarter", "Real GDP QoQ (SAAR)"],
      lg.gdp.recent.map((r) => [r.q, fmt.signed(r.v, 1, "%")]));
    row.append(card);
  }
  if (lg.profits) {
    const card = el("div", "card");
    card.append(el("div", "tile-label", "Corporate Profits (trailing)"));
    card.append(el("div", "tile-value", lg.profits.display));
    card.append(el("div", "meta", "as of " + fmt.date(lg.profits.asOf)));
    card.append(el("p", "tile-note", lg.profits.note));
    row.append(card);
  }
  if (lg.completions) {
    const card = el("div", "card");
    card.append(el("div", "tile-label", "Housing Completions"));
    card.append(el("div", "tile-value", lg.completions.display));
    const dl = el("div");
    dl.append(el("span", "tile-delta " + ((lg.completions.yoyPct ?? 0) >= 0 ? "up" : "down"), fmt.signed(lg.completions.yoyPct, 1, "% YoY")),
      el("span", "meta", "  ·  as of " + fmt.date(lg.completions.asOf)));
    card.append(dl);
    if (lg.completions.spark) {
      const c = el("div");
      lineChart(c, [{ label: "Completions", color: "var(--series-1)", dates: lg.completions.spark.dates, values: lg.completions.spark.values }],
        { height: 54, axis: false, areaWash: true, ariaLabel: "Housing completions history" });
      card.append(c);
    }
    if (lg.completions.cycleNote) card.append(el("p", "tile-note", lg.completions.cycleNote));
    row.append(card);
  }
}

/* ------------------------------ stage 4: screen ------------------------------ */

const screenState = { sortKey: "impliedUpsidePct", sortDir: -1, sector: "", selected: null };

const COLS = [
  { key: "ticker", label: "Ticker", txt: true },
  { key: "sector", label: "Sector", txt: true },
  { key: "price", label: "Price", fmt: (v) => fmt.money(v) },
  { key: "forwardPE", label: "Fwd P/E", fmt: (v) => fmt.fix(v, 1) },
  { key: "fwdPeVsSectorPct", label: "vs Sector", fmt: (v) => fmt.signed(v, 0, "%"), signed: true, invert: true },
  { key: "pegRatio", label: "PEG", fmt: (v) => fmt.fix(v, 2) },
  { key: "peF1", label: "PE F1", fmt: (v) => fmt.fix(v, 1) },
  { key: "pegF1", label: "PEG F1", fmt: (v) => fmt.fix(v, 2) },
  { key: "pegF2", label: "PEG F2", fmt: (v) => fmt.fix(v, 2) },
  { key: "evToEbitda", label: "EV/EBITDA", fmt: (v) => fmt.fix(v, 1) },
  { key: "growthDefaultPct", label: "EPS Gr %", fmt: (v) => fmt.signed(v, 1), signed: true },
  { key: "impliedTarget", label: "PEG Target", fmt: (v) => fmt.money(v) },
  { key: "impliedUpsidePct", label: "Upside", fmt: (v) => fmt.signed(v, 1, "%"), signed: true },
  { key: "flags", label: "Health", txt: true },
  { key: "spark", label: "1Y", txt: true },
];

function renderScreen(data) {
  const sectors = [...new Set(data.stocks.map((s) => s.sector))].sort();
  const sel = $("#sector-filter");
  if (!sectors.includes(screenState.sector)) screenState.sector = "";
  sel.replaceChildren();
  const all = el("option", null, "All sectors");
  all.value = "";
  sel.append(all);
  for (const s of sectors) {
    const o = el("option", null, s);
    o.value = s;
    sel.append(o);
  }
  sel.value = screenState.sector;
  sel.onchange = () => { screenState.sector = sel.value; drawTable(data); };
  screenState.selected = null;
  drawTable(data);
}

function drawTable(data) {
  const tblEl = $("#stock-table");
  tblEl.replaceChildren();
  const rows = data.stocks.filter((s) => !screenState.sector || s.sector === screenState.sector);
  $("#screen-meta").textContent = `${rows.length} of ${data.stocks.length} names · PEG baselines per sector (config.json) · click a row for the calculator`;

  const { sortKey, sortDir } = screenState;
  rows.sort((a, b) => {
    let av = a[sortKey], bv = b[sortKey];
    if (sortKey === "flags") { av = a.balanceSheetFlags.length; bv = b.balanceSheetFlags.length; }
    if (typeof av === "string" && typeof bv === "string") return sortDir * av.localeCompare(bv);
    const an = isNum(av), bn = isNum(bv);
    if (!an && !bn) return 0;   // missing values sort last, stably, regardless of direction
    if (!an) return 1;
    if (!bn) return -1;
    return sortDir * (av - bv);
  });

  const thead = el("thead");
  const hr = el("tr");
  for (const col of COLS) {
    const th = el("th", col.txt ? "txt" : null, col.label + (screenState.sortKey === col.key ? (screenState.sortDir < 0 ? " ↓" : " ↑") : ""));
    if (screenState.sortKey === col.key) {
      th.classList.add("sorted");
      th.setAttribute("aria-sort", screenState.sortDir < 0 ? "descending" : "ascending");
    }
    if (col.key !== "spark") {
      const doSort = () => {
        if (screenState.sortKey === col.key) screenState.sortDir *= -1;
        else { screenState.sortKey = col.key; screenState.sortDir = col.txt ? 1 : -1; }
        drawTable(data);
      };
      th.tabIndex = 0;
      th.setAttribute("role", "columnheader");
      th.addEventListener("click", doSort);
      th.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); doSort(); } });
    } else th.style.cursor = "default";
    hr.append(th);
  }
  thead.append(hr);
  tblEl.append(thead);

  const tb = el("tbody");
  for (const s of rows) {
    const tr = el("tr");
    if (screenState.selected === s.ticker) tr.classList.add("sel");

    const tdT = el("td", "txt");
    tdT.append(el("span", "tk", s.ticker), document.createTextNode(" "), el("span", "tk-name", s.name));
    tr.append(tdT);
    tr.append(el("td", "txt", s.sector));
    for (const col of COLS.slice(2, COLS.length - 2)) {
      const v = s[col.key];
      let txt = col.fmt(v);
      const flagged = (col.key === "impliedTarget" || col.key === "impliedUpsidePct") && s.pegNotes && s.pegNotes.length;
      if (flagged) txt += " †";
      const td = el("td", null, txt);
      if (flagged) td.title = s.pegNotes.join("\n");
      if (col.signed && isNum(v)) td.classList.add((col.invert ? v < 0 : v > 0) ? "pos" : "neg");
      tr.append(td);
    }
    const tdF = el("td", "txt");
    if (s.valueTrapRisk) { const f = el("span", "flag-dot", "⚠ value trap? "); f.style.color = "var(--serious)"; f.title = "Cheap vs sector with balance-sheet flags"; tdF.append(f); }
    if (s.balanceSheetFlags.length) { const f = el("span", "flag-dot", `▲ ${s.balanceSheetFlags.length} flag${s.balanceSheetFlags.length > 1 ? "s" : ""}`); f.style.color = "var(--critical)"; f.title = s.balanceSheetFlags.join("\n"); tdF.append(f); }
    if (!s.valueTrapRisk && !s.balanceSheetFlags.length) { const f = el("span", "flag-dot", "✓ clean"); f.style.color = "var(--delta-good)"; tdF.append(f); }
    tr.append(tdF);

    const tdS = el("td", "spark-cell");
    if (s.spark && s.spark.values.length > 1) {
      const first = s.spark.values[0], last = s.spark.values[s.spark.values.length - 1];
      const mini = el("div");
      mini.style.width = "90px";
      lineChart(mini, [{ label: s.ticker, color: last >= first ? "var(--series-1)" : "var(--div-neg)", dates: s.spark.dates, values: s.spark.values }],
        { height: 26, axis: false, endDot: false, ariaLabel: s.ticker + " one-year price" });
      tdS.append(mini);
    }
    tr.append(tdS);

    const open = () => { screenState.selected = s.ticker; drawTable(data); renderDetail(data, s); };
    tr.tabIndex = 0;
    tr.setAttribute("aria-label", `Open ${s.ticker} detail and target-price calculator`);
    tr.addEventListener("click", open);
    tr.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); open(); } });
    tb.append(tr);
  }
  tblEl.append(tb);
}

function kvRow(k, v, cls) {
  const r = el("div", "kv");
  r.append(el("span", "k", k), el("span", "v" + (cls ? " " + cls : ""), v));
  return r;
}

function renderDetail(data, s) {
  const card = $("#stock-detail");
  card.hidden = false;
  card.replaceChildren();

  const h = el("div", "detail-h");
  const left = el("div");
  left.append(el("span", "big", `${s.ticker} — ${s.name}`));
  left.append(el("div", "meta", `${s.sector}${s.industry ? " · " + s.industry : ""} · ${fmt.cap(s.marketCap)} · β ${fmt.fix(s.beta, 2)}`));
  h.append(left);
  h.append(el("span", "ind-value", fmt.money(s.price)));
  card.append(h);

  const grid = el("div", "detail-grid");

  // --- left: price history + analyst context
  const cLeft = el("div");
  if (s.spark) {
    lineChart(cLeft, [{ label: s.ticker + " weekly close", color: "var(--series-1)", dates: s.spark.dates, values: s.spark.values }],
      { height: 150, areaWash: true, yFmt: (v) => fmt.num(v, 0), ariaLabel: s.ticker + " one-year price history" });
  }
  cLeft.append(kvRow("Street mean target", fmt.money(s.analystTarget) + (isNum(s.analystCount) ? ` (${s.analystCount} analysts)` : "")));
  if (s.recommendation) cLeft.append(kvRow("Street view", s.recommendation.replace(/_/g, " ")));

  // Forward-year estimate grid (EPS / EG / PE / PEG × FY1–FY3), quant-comps style
  const f = s.fwd || {};
  if (f.epsFy1 != null || f.epsFy2 != null) {
    cLeft.append(el("div", "tile-label fwd-title", "Forward estimates (Yahoo consensus)"));
    const ft = el("table", "fwd-table");
    const th = el("thead");
    const hr0 = el("tr");
    ["", "FY1", "FY2", "FY3"].forEach((h, i) => hr0.append(el("th", i === 0 ? "txt" : null, h)));
    th.append(hr0);
    ft.append(th);
    const tb = el("tbody");
    const rows = [
      ["EPS", f.epsFy1, f.epsFy2, f.epsFy3, (v) => fmt.fix(v, 2)],
      ["EG %", f.egF1Pct, f.egF2Pct, f.egF3Pct, (v) => fmt.signed(v, 1)],
      ["P/E", f.peF1, f.peF2, f.peF3, (v) => fmt.fix(v, 1)],
      ["PEG", f.pegF1, f.pegF2, f.pegF3, (v) => fmt.fix(v, 2)],
    ];
    for (const [label, v1, v2, v3, fmtFn] of rows) {
      const tr = el("tr");
      tr.style.cursor = "default";
      tr.append(el("td", "txt", label), el("td", null, fmtFn(v1)), el("td", null, fmtFn(v2)), el("td", null, fmtFn(v3)));
      tb.append(tr);
    }
    ft.append(tb);
    cLeft.append(ft);
    const bits = [];
    if (f.epsFy0 != null) bits.push(`FY0 (TTM) EPS ${fmt.fix(f.epsFy0, 2)}`);
    if (isNum(f.analysts)) bits.push(`${f.analysts} analysts`);
    bits.push(`FY3 = FY2 grown at ${f.egF3Source || "F2 growth"}`);
    cLeft.append(el("div", "meta", bits.join(" · ")));
  }
  cLeft.append(kvRow("Revenue growth (YoY)", fmt.signed(s.revenueGrowthPct, 1, "%")));
  cLeft.append(kvRow("Gross / Op margin", `${fmt.fix(s.grossMarginPct, 1)}% / ${fmt.fix(s.operatingMarginPct, 1)}%`));
  cLeft.append(kvRow("ROE", fmt.fix(s.roePct, 1) + "%"));
  cLeft.append(kvRow("Free cash flow", fmt.cap(s.fcf)));
  grid.append(cLeft);

  // --- middle: valuation vs sector + balance sheet
  const cMid = el("div");
  cMid.append(el("h4", null, ""));
  const secMeta = data.sectorMeta[s.sector] || {};
  cMid.append(kvRow("Trailing P/E", fmt.fix(s.trailingPE, 1)));
  cMid.append(kvRow("Forward P/E", fmt.fix(s.forwardPE, 1)));
  cMid.append(kvRow(`Sector median fwd P/E (${secMeta.count || 0} names)`, fmt.fix(secMeta.medianForwardPE, 1)));
  cMid.append(kvRow("Premium/discount to sector", fmt.signed(s.fwdPeVsSectorPct, 0, "%"), isNum(s.fwdPeVsSectorPct) ? (s.fwdPeVsSectorPct > 0 ? "fail" : "pass") : null));
  cMid.append(kvRow("PEG (trailing)", fmt.fix(s.pegRatio, 2)));
  cMid.append(kvRow("EV / EBITDA", fmt.fix(s.evToEbitda, 1)));
  cMid.append(el("div", "tile-label", " "));
  cMid.append(el("div", "tile-label", "Balance-sheet health (screen pre-filter)"));
  cMid.append(kvRow("Interest coverage", isNum(s.interestCoverage) ? s.interestCoverage + "×" : "n/a (negligible debt cost or not reported)",
    isNum(s.interestCoverage) ? (s.interestCoverage >= 5 ? "pass" : s.interestCoverage >= 3 ? null : "fail") : null));
  cMid.append(kvRow("Debt / Equity", isNum(s.debtToEquity) ? fmt.fix(s.debtToEquity, 0) + "%" : "—",
    isNum(s.debtToEquity) ? (s.debtToEquity <= 100 ? "pass" : s.debtToEquity <= 200 ? null : "fail") : null));
  cMid.append(kvRow("Current ratio", fmt.fix(s.currentRatio, 2),
    isNum(s.currentRatio) ? (s.currentRatio >= 1.5 ? "pass" : s.currentRatio >= 1 ? null : "fail") : null));
  for (const f of s.balanceSheetFlags) {
    const w = el("div", "kv");
    w.append(el("span", "k", "⚠ " + f));
    cMid.append(w);
  }
  if (s.valueTrapRisk) {
    const w = el("div", "kv");
    w.append(el("span", "k", "⚠ Trades cheap vs sector with balance-sheet flags — classic value-trap profile. Verify turnaround catalysts before touching."));
    cMid.append(w);
  }
  grid.append(cMid);

  // --- right: PEG implied target calculator
  const cRight = el("div", "calc");
  cRight.append(el("h4", null, "Implied target price — P = PEG × G × Forward EPS"));

  const state = {
    peg: s.pegBaseline || data.config.pegBaseline || 1.15,
    g: isNum(s.growthDefaultPct) ? s.growthDefaultPct : 10,
    eps: isNum(s.forwardEps) ? s.forwardEps : 0,
  };

  const pegLbl = el("label");
  const gLbl = el("label");
  const pegTxt = el("span");
  const gTxt = el("span");
  const pegIn = document.createElement("input");
  pegIn.type = "range"; pegIn.min = "0.5"; pegIn.max = "2.5"; pegIn.step = "0.05"; pegIn.value = String(state.peg);
  const gIn = document.createElement("input");
  gIn.type = "range"; gIn.min = "0"; gIn.max = "60"; gIn.step = "0.5"; gIn.value = String(Math.max(0, Math.min(60, state.g)));
  const epsWrap = el("label", null, "Forward EPS  ");
  const epsIn = document.createElement("input");
  epsIn.type = "number"; epsIn.step = "0.01"; epsIn.value = isNum(s.forwardEps) ? String(s.forwardEps) : "";
  epsWrap.append(epsIn);

  const out = el("div", "calc-out");
  const target = el("div", "target");
  const upside = el("div", "tile-delta");
  const cmp = el("div", "meta");
  out.append(target, upside, cmp);

  function recalc() {
    state.peg = parseFloat(pegIn.value);
    state.g = parseFloat(gIn.value);
    state.eps = parseFloat(epsIn.value);
    pegTxt.textContent = `PEG baseline (sector norm ≈ 1.0–1.3): ${state.peg.toFixed(2)}`;
    gTxt.textContent = `Expected EPS growth G: ${state.g.toFixed(1)}%`;
    if (isNum(state.peg) && isNum(state.g) && isNum(state.eps) && state.g > 0 && state.eps > 0) {
      const p = state.peg * state.g * state.eps;
      target.textContent = fmt.money(p);
      const up = isNum(s.price) ? (p / s.price - 1) * 100 : null;
      upside.textContent = isNum(up) ? fmt.signed(up, 1, "% vs live price") : "";
      upside.className = "tile-delta " + ((up ?? 0) >= 0 ? "up" : "down");
      const fy = s.fwd || {};
      const fyBits = [];
      if (isNum(fy.egF1Pct)) fyBits.push(`EG F1 ${fmt.signed(fy.egF1Pct, 1)}%`);
      if (isNum(fy.egF2Pct)) fyBits.push(`EG F2 ${fmt.signed(fy.egF2Pct, 1)}%`);
      cmp.textContent = `Growth candidates — fwd/trailing implied: ${fmt.signed(s.growthEpsImpliedPct, 1, "%")} · reported: ${fmt.signed(s.growthReportedPct, 1, "%")}` +
        (fyBits.length ? ` · consensus: ${fyBits.join(", ")}` : "");
    } else {
      target.textContent = "n/a";
      upside.textContent = "PEG pricing needs positive growth and positive forward EPS";
      upside.className = "tile-delta";
      cmp.textContent = "";
    }
  }
  pegIn.addEventListener("input", recalc);
  gIn.addEventListener("input", recalc);
  epsIn.addEventListener("input", recalc);

  pegLbl.append(pegTxt, pegIn);
  gLbl.append(gTxt, gIn);
  cRight.append(pegLbl, gLbl, epsWrap, out);
  for (const note of s.pegNotes || []) {
    const n = el("div", "formula");
    n.append(el("span", null, "⚠ " + note));
    cRight.append(n);
  }
  cRight.append(el("div", "formula", "Reverse-engineered PEG: a stock deserving PEG ≈ baseline at growth G should trade at P = baseline × G × EPS_fwd. Compare to the live price to flag mispriced outliers — then verify the story qualitatively."));
  grid.append(cRight);

  card.append(grid);
  recalc();
  card.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

/* ================================ theme ================================ */

function initTheme() {
  const btn = $("#theme-toggle");
  const seq = ["auto", "light", "dark"];
  const label = { auto: "◐ Auto", light: "○ Light", dark: "● Dark" };
  let cur = "auto";
  try { cur = localStorage.getItem("ptm-theme") || "auto"; } catch (e) { /* storage unavailable */ }
  apply(cur);
  btn.addEventListener("click", () => {
    cur = seq[(seq.indexOf(cur) + 1) % seq.length];
    try { localStorage.setItem("ptm-theme", cur); } catch (e) { /* per-viewer nicety only */ }
    apply(cur);
  });
  function apply(mode) {
    if (mode === "auto") document.documentElement.removeAttribute("data-theme");
    else document.documentElement.setAttribute("data-theme", mode);
    btn.textContent = label[mode];
  }
}

/* ================================ history mode ================================ */

const DIV_META = {
  none: { severity: "info", message: "No strong market-vs-fundamentals divergence at this date." },
  bearish_divergence: { severity: "critical", message: "BEARISH DIVERGENCE — the market was trending up while leading fundamentals deteriorated. Valuations exposed to downgrades." },
  bullish_divergence: { severity: "warning", message: "BULLISH DIVERGENCE — the market was selling off while leading fundamentals improved." },
  aligned_bullish: { severity: "good", message: "ALIGNED — market trend and fundamentals both bullish at this date." },
  aligned_bearish: { severity: "serious", message: "ALIGNED — market trend and fundamentals both bearish at this date." },
};

const SPARK_YEARS = 5;            // card charts show a trailing 5-year window in both modes
const HOUST_PUB_LAG_DAYS = 50;    // housing starts publish ~7 weeks after the month

function shiftDate(iso, days) {
  const t = new Date(iso + "T00:00:00Z");
  t.setUTCDate(t.getUTCDate() + days);
  return t.toISOString().slice(0, 10);
}

function sliceSpark(sp, dateStr) {
  if (!sp || !sp.dates || !sp.dates.length) return null;
  let i = sp.dates.length - 1;
  while (i >= 0 && sp.dates[i] > dateStr) i--;
  if (i < 1) return null;
  return { dates: sp.dates.slice(0, i + 1), values: sp.values.slice(0, i + 1) };
}

function windowSpark(sp, years = SPARK_YEARS) {
  if (!sp || !sp.dates || sp.dates.length < 2) return sp;
  const cut = shiftDate(sp.dates[sp.dates.length - 1], -365 * years);
  let i = 0;
  while (i < sp.dates.length && sp.dates[i] < cut) i++;
  return { dates: sp.dates.slice(i), values: sp.values.slice(i) };
}

/** Trailing-window spark built from the weekly snapshot rows ending at endIdx. */
function rowsSpark(h, key, endIdx, years = SPARK_YEARS) {
  const cut = shiftDate(h.rows[endIdx].d, -365 * years);
  const dates = [], values = [];
  for (let i = endIdx; i >= 0 && h.rows[i].d >= cut; i--) {
    const r = h.rows[i];
    const v = key === "_spx" ? r.x[0] : key === "_ma" ? r.x[1] : r.v[key];
    if (isNum(v)) { dates.push(r.d); values.push(v); }
  }
  dates.reverse();
  values.reverse();
  return dates.length > 1 ? { dates, values } : null;
}

/** Live view: same data, card charts trimmed to the trailing window. */
function liveView(data) {
  const co = data.coincident || {};
  return {
    ...data,
    indicators: data.indicators.map((i) => ({ ...i, spark: windowSpark(i.spark) })),
    spx: data.spx ? { ...data.spx, spark: windowSpark(data.spx.spark), sparkMa: windowSpark(data.spx.sparkMa) } : data.spx,
    coincident: {
      ...co,
      housingStarts: co.housingStarts ? { ...co.housingStarts, spark: windowSpark(co.housingStarts.spark) } : co.housingStarts,
      permitsSpark: windowSpark(co.permitsSpark),
    },
  };
}

function fmtIndVal(id, v) {
  if (!isNum(v)) return "—";
  switch (id) {
    case "yield_curve": return fmt.signed(v, 2, " pp");
    case "real_rates": return v.toFixed(2) + "%";
    case "m2": return fmt.signed(v, 2, "% YoY");
    case "credit_spreads": return v.toFixed(2) + " pp";
    case "vix": return v.toFixed(1);
    case "consumer_expectations": return v.toFixed(1);
    case "building_permits": return fmt.num(v, 0) + "k";
    default: return fmt.num(v, 2);
  }
}

function synthCoincident(data, dateStr) {
  const co = data.coincident || {};
  const hs = co.housingStarts;
  const published = shiftDate(dateStr, -HOUST_PUB_LAG_DAYS);
  const sp = hs ? sliceSpark(hs.spark, published) : null;
  if (!sp || sp.values.length < 13) return { housingStarts: null, permitsSpark: null, confirmation: null, verdict: null };
  const n = sp.values.length;
  const last = sp.values[n - 1];
  return {
    housingStarts: {
      ...hs,
      value: last,
      display: fmt.num(last, 0) + "k",
      asOf: sp.dates[n - 1],
      yoyPct: +(((last / sp.values[n - 13]) - 1) * 100).toFixed(1),
      threeMonthPct: +(((last / sp.values[n - 4]) - 1) * 100).toFixed(1),
      spark: windowSpark(sp),
    },
    permitsSpark: windowSpark(sliceSpark(co.permitsSpark, published)),
    confirmation: null,
    verdict: null,
  };
}

function synthView(data, idx) {
  const h = data.history;
  const row = h.rows[idx];
  const dateStr = row.d;
  const proxyNote = "Stand-in value: Moody's Baa–10Y spread rescaled to high-yield units. " +
    "FRED only serves the last 3 years of the licensed high-yield series.";
  const W = (data.config && data.config.weights) || {};
  const usedIds = Object.keys(row.g);

  const indicators = data.indicators.map((live) => {
    if (h.ids.includes(live.id)) {
      const has = row.g[live.id] !== undefined;
      const sig = has ? row.g[live.id] : null;
      return {
        ...live,
        display: has ? fmtIndVal(live.id, row.v[live.id]) : "—",
        value: has ? row.v[live.id] : null,
        signal: sig,
        signalLabel: sig === 1 ? "Bullish" : sig === -1 ? "Bearish" : sig === 0 ? "Neutral" : "No data",
        effectiveWeight: has ? live.weight : 0,
        staleness: "fresh",
        staleDays: null,
        asOf: dateStr,
        rationale: live.id === "credit_spreads" && row.cp ? proxyNote : "",
        proxy: live.id === "credit_spreads" && !!row.cp,
        extra: {},
        spark: rowsSpark(h, live.id, idx),
      };
    }
    return {
      ...live,
      display: "—", value: null, signal: null, signalLabel: "No data",
      effectiveWeight: 0, staleness: "no data", staleDays: null, asOf: null,
      rationale: "", extra: {}, spark: null, noHistory: true,
    };
  });

  const tide = {
    score: row.s,
    bias: h.biasLabels[row.b],
    guidance: `Historical reconstruction from ${usedIds.length} live-feed indicators. ` +
      "ISM, NFIB, China PMI and ESI are not part of the reconstruction, " +
      "so a historical score is not directly comparable with today's.",
    divergence: DIV_META[h.divTypes[row.dv]] || DIV_META.none,
    componentsUsed: usedIds.length,
    componentsTotal: data.indicators.length,
    excluded: data.indicators.map((i) => i.id).filter((id) => !usedIds.includes(id)),
    weightUsed: +usedIds.reduce((a, id) => a + (W[id] || 0), 0).toFixed(2),
    _fwd: row.f,
    _fwdDate: dateStr,
  };

  const [price, ma200, ret6m, msig] = row.x;
  const spx = {
    price, ma200, asOf: dateStr,
    sixMonthReturnPct: ret6m,
    aboveMa200: isNum(price) && isNum(ma200) && price > ma200,
    signal: msig,
    signalLabel: msig === 1 ? "Bullish" : msig === -1 ? "Bearish" : "Neutral",
    note: "Trend state reconstructed as of this date.",
    spark: rowsSpark(h, "_spx", idx) || { dates: [dateStr], values: [price] },
    sparkMa: rowsSpark(h, "_ma", idx) || { dates: [], values: [] },
  };

  const curve = row.c ? {
    maturities: (data.yieldCurveSnapshot && data.yieldCurveSnapshot.maturities) || ["3M", "2Y", "5Y", "10Y", "30Y"],
    series: [
      { label: "As of " + dateStr, yields: row.c[0] },
      { label: "6 months before", yields: row.c[1] },
      { label: "1 year before", yields: row.c[2] },
    ],
    asOf: dateStr,
  } : null;

  return {
    ...data,
    indicators, tide, spx,
    stress: data.stress && row.st
      ? { ...data.stress, pct: row.st[0], vol: row.st[1], volRank: row.st[2], gap: row.st[3], asOf: dateStr }
      : null,
    yieldCurveSnapshot: curve,
    coincident: synthCoincident(data, dateStr),
    errors: [],
  };
}

/* ---------- scrollable history: Tide Score, market stress and the S&P 500 ---------- */

const HX_RANGES = [["1Y", 1], ["3Y", 3], ["5Y", 5], ["10Y", 10], ["All", 0]];
// View state survives re-renders (moving the History lever, refreshing the data).
// `end` is the row at the right edge of the view; null means "stay on the latest week".
const hx = { years: 5, end: null, lastMark: null };
try {
  const y = Number(localStorage.getItem("ptm-history-years"));
  if (HX_RANGES.some((r) => r[1] === y) && localStorage.getItem("ptm-history-years") !== null) hx.years = y;
} catch (e) { /* storage unavailable: use the default */ }

/** Stretches of days at the marked stress level, as row positions, merged when a week or less apart. */
function hxBands(hits, dates) {
  const t = dates.map((d) => Date.parse(d));
  const pos = (ms) => {
    if (ms <= t[0]) return 0;
    let lo = 0, hi = t.length - 1;
    if (ms >= t[hi]) return hi;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (t[m] <= ms) lo = m; else hi = m; }
    return lo + (ms - t[lo]) / (t[hi] - t[lo]);
  };
  const out = [];
  for (const [d] of hits || []) {
    const ms = Date.parse(d);
    if (ms < t[0]) continue;
    const prev = out[out.length - 1];
    if (prev && ms - prev.ms <= 7 * 86400000) { prev.ms = ms; prev.b = pos(ms); }
    else out.push({ a: pos(ms), b: pos(ms), ms });
  }
  return out;
}

function historyExplorer(host, data, histIdx, onPick) {
  const h = data.history, rows = h.rows, N = rows.length;
  const dates = rows.map((r) => r.d);
  const cut = (data.stress && data.stress.cut) || 95;
  const panels = [
    { key: "tide", label: "Tide Score", color: "var(--series-1)", h: 128, get: (r) => r.s, domain: [-100, 100], ticks: [-50, 0, 50], f: (v) => fmt.signed(v, 1), tf: (v) => fmt.signed(v, 0) },
    { key: "stress", label: "Market stress", color: "var(--series-3)", h: 104, get: (r) => (r.st ? r.st[0] : null), domain: [0, 102], ticks: [0, 50, cut], f: (v) => String(Math.floor(v)), tf: (v) => fmt.num(v, 0), cut },
    { key: "spx", label: "S&P 500", color: "var(--series-2)", h: 128, get: (r) => r.x[0], f: (v) => fmt.num(v, 0), tf: (v) => fmt.num(v, 0), note: " · scale fits the dates shown" },
  ];
  for (const p of panels) p.vals = rows.map(p.get);
  const bands = hxBands(data.stress && data.stress.hits, dates);

  const span = () => Math.min(N - 1, hx.years ? hx.years * 52.18 : N - 1);
  const endIdx = () => Math.max(span(), Math.min(N - 1, hx.end === null ? N - 1 : hx.end));

  // keep a newly chosen date in view
  if (histIdx !== hx.lastMark) {
    if (histIdx === null) hx.end = null;
    else if (histIdx < endIdx() - span() || histIdx > endIdx()) hx.end = histIdx + span() / 2;
    hx.lastMark = histIdx;
  }

  const controls = el("div", "hx-controls");
  const ranges = el("div", "hx-group");
  ranges.setAttribute("role", "group");
  ranges.setAttribute("aria-label", "How much history to show at once");
  const rangeBtns = HX_RANGES.map(([label, years]) => {
    const b = el("button", "ghost-btn", label);
    b.type = "button";
    b.addEventListener("click", () => {
      const mid = endIdx() - span() / 2, atEnd = hx.end === null;
      hx.years = years;
      try { localStorage.setItem("ptm-history-years", String(years)); } catch (e) { /* ignore */ }
      hx.end = atEnd ? null : mid + span() / 2;
      api.refresh();
    });
    ranges.append(b);
    return [b, years];
  });
  const nav = el("div", "hx-group");
  const navBtn = (text, title, fn) => {
    const b = el("button", "ghost-btn", text);
    b.type = "button";
    b.title = title;
    b.addEventListener("click", fn);
    nav.append(b);
    return b;
  };
  const older = navBtn("◀ Older", "Scroll back in time", () => { hx.end = endIdx() - span() * 0.8; api.refresh(); });
  const newer = navBtn("Newer ▶", "Scroll forward in time", () => {
    const e = endIdx() + span() * 0.8;
    hx.end = e >= N - 1 ? null : e;
    api.refresh();
  });
  const latest = navBtn("Latest", "Jump to the most recent week", () => { hx.end = null; api.refresh(); });
  controls.append(ranges, nav);

  const readout = el("div", "hx-readout");
  readout.setAttribute("aria-live", "polite");
  const rDate = el("strong", "hx-date");
  readout.append(rDate);
  const rVals = panels.map((p) => {
    const s = el("span", "hx-val"), sw = el("span", "swatch-line"), v = el("strong");
    sw.style.borderTopColor = p.color;
    s.append(sw, document.createTextNode(p.label + " "), v);
    readout.append(s);
    return v;
  });
  const setReadout = (i) => {
    rDate.textContent = dates[i] + (i === histIdx ? " (viewing)" : "");
    panels.forEach((p, k) => { rVals[k].textContent = isNum(p.vals[i]) ? p.f(p.vals[i]) : "—"; });
  };

  const mount = el("div");
  host.append(controls, readout, mount);
  const key = el("div", "legend");
  const bk = el("span", "key");
  bk.append(el("span", "hx-band-key"), document.createTextNode(`Shaded: days with market stress at ${cut} or higher`));
  key.append(bk);
  host.append(key);

  const api = { refresh() {} };

  responsiveMount(mount, (W) => {
    const padL = 44, padR = 12, titleH = 18, gapH = 8, axisH = 18;
    const pw = W - padL - padR;
    let top = 0;
    for (const p of panels) { p.y0 = top + titleH; p.y1 = p.y0 + p.h; top = p.y1 + gapH; }
    const H = top - gapH + axisH, bottom = H - axisH;

    const root = el("div");
    const wrap = el("div", "hx-scroll");
    wrap.tabIndex = 0;
    wrap.setAttribute("role", "group");
    wrap.setAttribute("aria-label", "Scrollable weekly history of the Tide Score, market stress and the S&P 500. Arrow keys move one week, Page Up and Page Down scroll, Home and End jump, Enter opens that date.");
    const spacer = el("div", "hx-spacer");
    spacer.style.height = H + "px";
    const view = el("div", "hx-view");
    view.style.width = W + "px";
    const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H });
    view.append(svg);
    spacer.append(view);
    wrap.append(spacer);

    // overview strip: all of history with the visible window marked
    const OH = 46;
    const ov = svgEl("svg", { viewBox: `0 0 ${W} ${OH}`, width: W, height: OH, "aria-hidden": "true", class: "hx-overview" });
    const ox = (i) => padL + (i / (N - 1)) * pw;
    const spx = panels[2].vals.filter(isNum);
    const oLo = Math.log(Math.min(...spx)), oHi = Math.log(Math.max(...spx));
    const oy = (v) => 4 + (1 - (Math.log(v) - oLo) / (oHi - oLo || 1)) * (OH - 18);
    for (const b of bands) ov.append(svgEl("rect", { x: ox(b.a) - 0.5, y: 0, width: Math.max(1.5, ox(b.b) - ox(b.a) + 1), height: OH - 12, class: "hx-band" }));
    let od = "";
    panels[2].vals.forEach((v, i) => { if (isNum(v)) od += (od ? "L" : "M") + ox(i).toFixed(1) + "," + oy(v).toFixed(1); });
    ov.append(svgEl("path", { d: od, fill: "none", stroke: "var(--muted)", "stroke-width": 1.2 }));
    if (isNum(histIdx)) ov.append(svgEl("line", { x1: ox(histIdx), x2: ox(histIdx), y1: 0, y2: OH - 12, stroke: "var(--ink)", "stroke-width": 1.5 }));
    const win = svgEl("rect", { y: 0.5, height: OH - 13, rx: 4, class: "hx-window" });
    ov.append(win);
    const yr = (d) => Number(d.slice(0, 4));
    for (let y = yr(dates[0]), every = pw < 480 ? 5 : 2; y <= yr(dates[N - 1]); y++) {
      if (y % every) continue;
      const i = dates.findIndex((d) => yr(d) === y);
      const t = svgEl("text", { x: ox(i), y: OH - 1, "text-anchor": "middle", "font-size": 10, fill: "var(--muted)" });
      t.textContent = y;
      ov.append(t);
    }

    let a = 0, b = 1, curIdx = -1;
    const x = (i) => padL + ((i - a) / (b - a)) * pw;
    let cross = null, dots = [];

    function draw() {
      svg.replaceChildren();
      const i0 = Math.max(0, Math.floor(a)), i1 = Math.min(N - 1, Math.ceil(b));
      const clip = svgEl("clipPath", { id: "hx-clip" });
      clip.append(svgEl("rect", { x: padL, y: 0, width: pw, height: H }));
      svg.append(clip);

      // shared time axis
      const pxMonth = pw / ((b - a) / 4.348);
      const step = [1, 3, 6, 12, 24, 60].find((m) => m * pxMonth >= 58) || 120;
      const bucket = (i) => { const d = dates[i]; return Math.floor((yr(d) * 12 + Number(d.slice(5, 7)) - 1) / step); };
      for (let i = Math.max(1, i0); i <= i1; i++) {
        if (bucket(i) === bucket(i - 1) || x(i) < padL || x(i) > W - padR) continue;
        svg.append(svgEl("line", { x1: x(i), x2: x(i), y1: panels[0].y0, y2: bottom, stroke: "var(--grid)", "stroke-width": 1 }));
        if (x(i) < padL + 8 || x(i) > W - padR - 8) continue;
        const t = svgEl("text", { x: x(i), y: H - 4, "text-anchor": "middle", "font-size": 10, fill: "var(--muted)" });
        t.textContent = step >= 12 ? dates[i].slice(0, 4) : dates[i].slice(0, 7);
        svg.append(t);
      }

      const plot = svgEl("g", { "clip-path": "url(#hx-clip)" });
      for (const bd of bands) {
        if (bd.b < a - 1 || bd.a > b + 1) continue;
        const x0 = x(bd.a), w = Math.max(2, x(bd.b) - x0);
        for (const p of panels) plot.append(svgEl("rect", { x: x0 - 1, y: p.y0, width: w + 1, height: p.h, class: "hx-band" }));
      }
      svg.append(plot);

      dots = [];
      for (const p of panels) {
        const t = svgEl("text", { x: padL, y: p.y0 - 5, "font-size": 12, "font-weight": 650, fill: "var(--ink-2)" });
        t.textContent = p.label;
        if (p.note) {
          const n = svgEl("tspan", { "font-weight": 400, fill: "var(--muted)", "font-size": 11 });
          n.textContent = p.note;
          t.append(n);
        }
        svg.append(t);
        let [lo, hi] = p.domain || [0, 0], ticks = p.ticks;
        if (!p.domain) {
          const v = p.vals.slice(i0, i1 + 1).filter(isNum);
          lo = Math.min(...v); hi = Math.max(...v);
          const pad = (hi - lo || 1) * 0.07;
          lo -= pad; hi += pad;
          ticks = niceTicks(lo, hi, 3);
        }
        p.y = (v) => p.y1 - ((v - lo) / (hi - lo)) * p.h;
        for (const tk of ticks) {
          const strong = (p.key === "tide" && tk === 0) || tk === p.cut;
          svg.append(svgEl("line", { x1: padL, x2: W - padR, y1: p.y(tk), y2: p.y(tk), stroke: strong ? "var(--baseline)" : "var(--grid)", "stroke-width": 1, ...(tk === p.cut ? { "stroke-dasharray": "4 3" } : {}) }));
          const lb = svgEl("text", { x: padL - 6, y: p.y(tk) + 3.5, "text-anchor": "end", "font-size": 10, fill: "var(--muted)" });
          lb.textContent = p.tf(tk);
          svg.append(lb);
        }
        let d = "", on = false;
        for (let i = i0; i <= i1; i++) {
          const v = p.vals[i];
          if (!isNum(v)) { on = false; continue; }
          d += (on ? "L" : "M") + x(i).toFixed(1) + "," + p.y(v).toFixed(1);
          on = true;
        }
        const g = svgEl("g", { "clip-path": "url(#hx-clip)" });
        g.append(svgEl("path", { d: d || "M0,0", fill: "none", stroke: p.color, "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round" }));
        svg.append(g);
        const dot = svgEl("circle", { r: 4.5, "stroke-width": 2, stroke: "var(--surface)", fill: p.color, visibility: "hidden" });
        dots.push(dot);
      }

      if (isNum(histIdx) && histIdx >= a - 0.01 && histIdx <= b + 0.01) {
        svg.append(svgEl("line", { x1: x(histIdx), x2: x(histIdx), y1: panels[0].y0, y2: bottom, stroke: "var(--ink)", "stroke-width": 1.5, class: "hx-mark" }));
        panels.forEach((p) => {
          if (isNum(p.vals[histIdx])) svg.append(svgEl("circle", { cx: x(histIdx), cy: p.y(p.vals[histIdx]), r: 4, fill: p.color, stroke: "var(--surface)", "stroke-width": 2 }));
        });
      }
      cross = svgEl("line", { y1: panels[0].y0, y2: bottom, stroke: "var(--muted)", "stroke-width": 1, visibility: "hidden" });
      svg.append(cross, ...dots);
      win.setAttribute("x", ox(a));
      win.setAttribute("width", Math.max(4, ox(b) - ox(a)));
    }

    const restIdx = () => (isNum(histIdx) && histIdx >= a && histIdx <= b ? histIdx : Math.min(N - 1, Math.floor(b + 1e-6)));
    function hide() {
      curIdx = -1;
      cross.setAttribute("visibility", "hidden");
      dots.forEach((d) => d.setAttribute("visibility", "hidden"));
      tooltip.hide();
      setReadout(restIdx());
    }
    function showAt(i, cx, cy) {
      curIdx = Math.max(Math.ceil(a - 1e-6), Math.min(Math.floor(b + 1e-6), i));
      cross.setAttribute("x1", x(curIdx));
      cross.setAttribute("x2", x(curIdx));
      cross.setAttribute("visibility", "visible");
      panels.forEach((p, k) => {
        const v = p.vals[curIdx];
        dots[k].setAttribute("visibility", isNum(v) ? "visible" : "hidden");
        if (isNum(v)) { dots[k].setAttribute("cx", x(curIdx)); dots[k].setAttribute("cy", p.y(v)); }
      });
      setReadout(curIdx);
      const r = wrap.getBoundingClientRect();
      tooltip.show(ttRows(dates[curIdx], panels.map((p) => ({ label: p.label, color: p.color, value: isNum(p.vals[curIdx]) ? p.f(p.vals[curIdx]) : "—" }))),
        cx !== undefined ? cx : r.left + x(curIdx), cy !== undefined ? cy : r.top + 60);
    }
    const idxAt = (clientX) => Math.round(a + ((clientX - wrap.getBoundingClientRect().left - padL) / pw) * (b - a));

    function apply() {
      const s = span();
      b = endIdx();
      a = b - s;
      draw();
      hide();
      for (const [btn, y] of rangeBtns) btn.setAttribute("aria-pressed", String(y === hx.years));
      older.disabled = a <= 0.01;
      newer.disabled = latest.disabled = b >= N - 1 - 0.01;
    }
    // hx state -> native scroll position
    function place() {
      const s = span();
      spacer.style.width = Math.max(W, padL + padR + (pw * (N - 1)) / s) + "px";
      apply();
      wrap.scrollLeft = (a * pw) / s;
    }
    // native scrolling (trackpad, touch, scrollbar) -> hx state
    wrap.addEventListener("scroll", () => {
      if (!wrap.isConnected || !wrap.clientWidth) return;   // a chart that was just replaced still reports a scroll
      const s = span(), na = (wrap.scrollLeft * s) / pw;
      if (Math.abs(na - a) * (pw / s) < 1.5) return;   // our own placement, rounded to a pixel
      const atEnd = wrap.scrollLeft >= wrap.scrollWidth - wrap.clientWidth - 1.5;
      hx.end = atEnd ? null : na + s;
      apply();
    });

    let drag = null;
    wrap.addEventListener("pointerdown", (ev) => {
      if (ev.pointerType === "mouse" && ev.button === 0) drag = { x: ev.clientX, left: wrap.scrollLeft, moved: false, id: ev.pointerId };
      else drag = null;
    });
    wrap.addEventListener("pointermove", (ev) => {
      if (drag && ev.pointerId === drag.id && (ev.buttons & 1)) {
        const dx = ev.clientX - drag.x;
        if (!drag.moved && Math.abs(dx) > 4) { drag.moved = true; wrap.setPointerCapture(ev.pointerId); wrap.classList.add("dragging"); }
        if (drag.moved) { wrap.scrollLeft = drag.left - dx; return; }
      }
      if (ev.pointerType !== "touch") showAt(idxAt(ev.clientX), ev.clientX, ev.clientY);
    });
    const endDrag = () => { wrap.classList.remove("dragging"); if (drag && !drag.moved) drag = null; };
    wrap.addEventListener("pointerup", endDrag);
    wrap.addEventListener("pointercancel", () => { wrap.classList.remove("dragging"); drag = null; });
    wrap.addEventListener("pointerleave", () => { if (!drag || !drag.moved) hide(); });
    wrap.addEventListener("click", (ev) => {
      if (drag && drag.moved) { drag = null; return; }   // the end of a drag, not a pick
      const px = ev.clientX - wrap.getBoundingClientRect().left;
      if (px < padL - 6) return;
      tooltip.hide();
      onPick(Math.max(0, Math.min(N - 1, idxAt(ev.clientX))));
    });
    wrap.addEventListener("blur", hide);
    wrap.addEventListener("keydown", (ev) => {
      const cur = curIdx < 0 ? restIdx() : curIdx;
      const move = (i) => {
        i = Math.max(0, Math.min(N - 1, i));
        if (i < a) { hx.end = i + span(); place(); } else if (i > b) { hx.end = i >= N - 1 ? null : i; place(); }
        showAt(i);
      };
      const k = ev.key;
      if (k === "ArrowLeft") move(cur - 1);
      else if (k === "ArrowRight") move(cur + 1);
      else if (k === "PageUp") older.click();
      else if (k === "PageDown") newer.click();
      else if (k === "Home") { hx.end = 0; place(); }
      else if (k === "End") { hx.end = null; place(); }
      else if (k === "Enter" && curIdx >= 0) { const i = curIdx; tooltip.hide(); hx.refocus = true; onPick(i); }
      else if (k === "Escape") hide();
      else return;
      ev.preventDefault();
    });

    // overview: drag the window, or press anywhere to jump there
    let grab = null;
    const ovIdx = (ev) => ((ev.clientX - ov.getBoundingClientRect().left - padL) / pw) * (N - 1);
    const moveWin = (mid) => {
      const e = mid + span() / 2;
      hx.end = e >= N - 1 - 0.5 ? null : Math.max(span(), e);
      place();
    };
    ov.addEventListener("pointerdown", (ev) => {
      ev.preventDefault();
      const i = ovIdx(ev), mid = (a + b) / 2;
      grab = i >= a && i <= b ? i - mid : 0;
      ov.setPointerCapture(ev.pointerId);
      moveWin(i - grab);
    });
    ov.addEventListener("pointermove", (ev) => { if (grab !== null) moveWin(ovIdx(ev) - grab); });
    const drop = () => { grab = null; };
    ov.addEventListener("pointerup", drop);
    ov.addEventListener("pointercancel", drop);

    api.refresh = place;
    root.append(wrap, ov);
    apply();
    queueMicrotask(() => {   // the scroll position can only be set once this is in the page
      place();
      if (hx.refocus) { hx.refocus = false; wrap.focus({ preventScroll: true }); }   // keep keyboard users in place
    });
    return root;
  });
}

function renderHistoryChart(data, histIdx) {
  const cardEl = $("#tide-history-card");
  const host = $("#tide-history");
  const h = data.history;
  if (!h || !h.rows || h.rows.length < 2) { cardEl.hidden = true; return; }
  cardEl.hidden = false;
  host.replaceChildren();
  $("#history-since").textContent = "WEEKLY · SINCE " + h.rows[0].d.slice(0, 4);
  historyExplorer(host, data, histIdx, (i) => setHistory(i >= h.rows.length - 1 ? null : i));
  tableDetails(host, "Data table — weekly snapshots (last 26)",
    ["Week", "Tide", "Bias", "Stress", "S&P 500", "S&P +3m", "S&P +6m"],
    h.rows.slice(-26).map((r) => [r.d, fmt.signed(r.s, 1), h.biasLabels[r.b], r.st ? Math.floor(r.st[0]) : null, fmt.num(r.x[0], 0),
      isNum(r.f[1]) ? fmt.signed(r.f[1], 1, "%") : "—", isNum(r.f[2]) ? fmt.signed(r.f[2], 1, "%") : "—"]));
}

function syncHistoryBar(data, histIdx) {
  const h = data.history;
  const bar = $("#history-bar");
  if (!h || !h.rows || h.rows.length < 2) { bar.hidden = true; return; }
  bar.hidden = false;
  const slider = $("#history-slider");
  slider.min = "0";
  slider.max = String(h.rows.length - 1);
  slider.value = String(histIdx === null ? h.rows.length - 1 : histIdx);
  $("#history-date").textContent = histIdx === null ? "today (live)" : h.rows[histIdx].d;
  $("#history-today").hidden = histIdx === null;
}

let CURRENT = null;
let CURRENT_HIST = null;

function setHistory(idx) {
  if (!CURRENT) return;
  renderAll(CURRENT, idx);
}

function initHistoryControls() {
  const slider = $("#history-slider");
  let t = null;
  slider.addEventListener("input", () => {
    if (!CURRENT || !CURRENT.history) return;
    const rows = CURRENT.history.rows;
    const i = parseInt(slider.value, 10);
    $("#history-date").textContent = i >= rows.length - 1 ? "today (live)" : rows[i].d;
    clearTimeout(t);
    t = setTimeout(() => setHistory(i >= rows.length - 1 ? null : i), 140);
  });
  $("#history-today").addEventListener("click", () => setHistory(null));
}

/* ================================ boot & refresh ================================ */

function renderAll(data, histIdx = null) {
  CURRENT = data;
  CURRENT_HIST = isNum(histIdx) ? histIdx : null;
  const row = CURRENT_HIST !== null && data.history ? data.history.rows[CURRENT_HIST] : null;
  const view = row ? synthView(data, CURRENT_HIST) : liveView(data);

  for (const id of ["#indicator-grid", "#indicator-table", "#curve-chart", "#coincident-row",
    "#divergence-banner", "#tide-card", "#spx-card", "#stress-card", "#lagging-row", "#history-note"]) {
    $(id).replaceChildren();
  }
  const detail = $("#stock-detail");
  detail.hidden = true;
  detail.replaceChildren();

  $("#generated-at").textContent = row
    ? "viewing " + row.d + " — historical reconstruction"
    : "data as of " + (data.generatedAtLocal || data.generatedAt);

  renderIndicators(view);
  renderCurve(view);
  renderCoincident(view);
  renderTide(view);
  renderSpx(view);
  renderStress(view, row);
  renderLagging(data);          // lagging + screen always show current data
  renderScreen(data);
  renderHistoryChart(data, CURRENT_HIST);
  syncHistoryBar(data, CURRENT_HIST);

  // history mode: dim the current-only sections and explain the reconstruction
  $("#stage4").classList.toggle("history-dim", !!row);
  $("#lagging-row").classList.toggle("history-dim", !!row);
  const strip = document.querySelector("#stage3 .strip-label");
  if (strip) strip.classList.toggle("history-dim", !!row);
  if (row) {
    const b = el("div", "banner warning");
    b.append(el("span", "b-ico", "⏱"),
      el("span", null, `Time travel — viewing ${row.d}. ${data.history.note} ` +
        "Stage 4 and the lagging strip still show CURRENT data (dimmed)."));
    $("#history-note").append(b);
  }

  if (!row && ageHours(data) > STALE_AFTER_HOURS) {
    const b = el("div", "banner critical");
    b.append(el("span", "b-ico", "⚠"), el("span", null,
      `This data was last pulled ${ageText(data)}. The automatic refresh may have stopped, so treat every reading below as out of date.`));
    $("#history-note").append(b);
  }

  if (typeof TW !== "undefined") TW.onData();   // the trade workflow always shows live data

  if (!row && data.errors && data.errors.length) {
    const b = el("div", "banner warning");
    b.append(el("span", "b-ico", "◆"), el("span", null, "Some feeds failed on the last fetch: " + data.errors.join(" · ")));
    $("#divergence-banner").append(b);
  }
}

const RUN_PAGE = "https://github.com/wanderersemporium/ptm-dashboard/actions/workflows/deploy.yml";
const STALE_AFTER_HOURS = 12;

const ageHours = (data) => (Date.now() - Date.parse(data.generatedAt)) / 3600000;

function ageText(data) {
  const h = ageHours(data);
  if (h < 1) return Math.max(1, Math.round(h * 60)) + " min ago";
  return h < 48 ? Math.round(h) + " h ago" : Math.round(h / 24) + " days ago";
}

function refreshNote(cls, text, withRunLink) {
  const b = el("div", "banner " + cls);
  b.setAttribute("role", "status");
  const body = el("span", null, text);
  if (withRunLink && location.hostname.endsWith("github.io")) {
    const a = el("a", null, "Owner: run a full re-pull on GitHub");
    a.href = RUN_PAGE;
    a.target = "_blank";
    a.rel = "noopener";
    body.append(document.createTextNode(" "), a);
  }
  b.append(el("span", "b-ico", cls === "good" ? "✓" : cls ? "⚠" : "•"), body);
  $("#refresh-note").replaceChildren(b);
}

/** Published pages cannot run the pipeline, so Refresh fetches the newest published data. */
async function loadNewestPublished(btn) {
  if (btn.dataset.busy) return;
  btn.dataset.busy = "1";
  const label = btn.textContent;
  btn.textContent = "⟳ Checking…";
  try {
    const resp = await fetch("data.json?t=" + Date.now(), { cache: "no-store" });
    if (!resp.ok) throw new Error("HTTP " + resp.status);
    const fresh = await resp.json();
    const newer = Date.parse(fresh.generatedAt) > Date.parse(CURRENT.generatedAt);
    if (newer) renderAll(fresh);
    refreshNote(newer ? "good" : "", (newer ? "Updated. " : "Already showing the newest published data. ") +
      "Last pulled " + ageText(fresh) + ".", true);
  } catch (err) {
    refreshNote("serious", "Could not load the newest data: " + String(err.message || err));
  } finally {
    btn.textContent = label;
    delete btn.dataset.busy;
  }
}

function initRefresh(serverless) {
  const btn = $("#refresh-btn");
  const onLocalServer = ["localhost", "127.0.0.1"].includes(location.hostname);
  if (serverless) {
    btn.disabled = true;
    btn.title = "Refresh needs a web address. Open http://localhost:8742 instead of the file directly.";
    return;
  }
  if (!onLocalServer) {
    btn.title = "Load the newest published data now";
    btn.addEventListener("click", () => loadNewestPublished(btn));
    return;
  }
  const IDLE = "↻ Refresh data";
  btn.addEventListener("click", async () => {
    if (btn.dataset.busy) return;
    btn.dataset.busy = "1";
    const main = $("#main");
    main.classList.add("refreshing");
    btn.textContent = "⟳ Refreshing…";
    try {
      const kick = await fetch("/refresh", { method: "POST" });
      if (!kick.ok && kick.status !== 202) throw new Error("HTTP " + kick.status);
      const t0 = Date.now();
      let done = false;
      while (Date.now() - t0 < 300000) {
        await new Promise((res) => setTimeout(res, 2500));
        btn.textContent = `⟳ Refreshing… ${Math.round((Date.now() - t0) / 1000)}s`;
        const st = await (await fetch("/refresh/status?t=" + Date.now())).json();
        if (!st.running) {
          if (st.ok === false) throw new Error(st.detail || "refresh script failed");
          const resp = await fetch("data.json?t=" + Date.now());
          if (!resp.ok) throw new Error("HTTP " + resp.status + " reloading data.json");
          renderAll(await resp.json());
          done = true;
          break;
        }
      }
      if (!done) throw new Error("Timed out waiting — the fetch may still be running; reload the page in a minute.");
    } catch (err) {
      refreshNote("serious", "Refresh failed: " + String(err.message || err));
    } finally {
      main.classList.remove("refreshing");
      btn.textContent = IDLE;
      delete btn.dataset.busy;
    }
  });
}

async function boot() {
  tooltip.node = $("#tooltip");
  initTheme();
  let data;
  let serverless = false;
  try {
    const resp = await fetch("data.json?t=" + Date.now());
    if (!resp.ok) throw new Error("HTTP " + resp.status);
    data = await resp.json();
  } catch (err) {
    // file:// fallback: fetch() is blocked there, but data.js loads fine
    if (window.PTM_DATA) {
      data = window.PTM_DATA;
      serverless = true;
    } else {
      const box = $("#load-error");
      box.hidden = false;
      box.append(
        el("h3", null, "Couldn't load data.json"),
        el("p", null, "Generate the data first, then open via the local server or reopen this file:"),
        el("pre", null, "cd ptm-dashboard\npython3 fetch_data.py\n→ open http://localhost:8742  (or re-open index.html)"),
        el("p", "meta", String(err)),
      );
      return;
    }
  }

  $("#main").hidden = /^#trade/.test(location.hash);
  initHistoryControls();
  renderAll(data);
  initRefresh(serverless);
}

boot();
