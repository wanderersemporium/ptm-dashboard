/* Quant Dashboard — front-end. Renders data.json produced by fetch_data.py. */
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
/** Whether a later script loaded. A script that failed part-way leaves its name unusable even for typeof, so this must catch. */
const loaded = (name) => { try { return name === "TW" ? !!TW : name === "MACRO" ? !!MACRO : !!IndustryScreen; } catch (e) { return false; } };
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
    svg.setAttribute("aria-label", `Tide score ${score} on a scale from -100 (every indicator bearish) to +100 (every indicator bullish)`);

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
  for (const [name, pct] of [["WELL BELOW", 30], ["BELOW", 12.5], ["NEAR ZERO", 15], ["ABOVE", 12.5], ["WELL ABOVE", 30]]) {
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
  tr.append(el("h3", null, "Tide Score — this dashboard’s tally of the leading indicators"));
  card.append(tr);

  const noData = !isNum(t.score);
  const hero = el("div", "tide-hero");
  hero.append(el("span", "tide-score", noData ? "—" : fmt.signed(t.score, 1)));
  const bias = el("span", "tide-bias", t.bias);
  bias.style.color = noData ? "var(--serious)" : "var(--ink-2)";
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
    const p = el("details", "fwd-panel");
    p.append(el("summary", "tile-label", "Reveal what followed: S&P 500 from " + t._fwdDate));
    const rowEl = el("div", "fwd-returns");
    [["+1 month", t._fwd[0]], ["+3 months", t._fwd[1]], ["+6 months", t._fwd[2]], ["+12 months", t._fwd[3]]].forEach(([k, v]) => {
      const fr = el("div", "fr");
      fr.append(el("span", "k", k));
      fr.append(el("span", "v " + (isNum(v) ? (v >= 0 ? "up" : "down") : ""), isNum(v) ? fmt.signed(v, 1, "%") : "—"));
      rowEl.append(fr);
    });
    p.append(rowEl);
    p.append(el("div", "meta", "Index price return after this date. “—” means that horizon hasn't happened yet. Over the whole history no score level predicted these returns."));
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
  chip.textContent = t._fwd ? "⏱ Replaying " + t._fwdDate : "";
  chip.style.borderColor = "var(--border)";
}

/* The bias itself is a judgment call, recorded with its date; the tally only informs it. */
function renderCall(data) {
  const card = $("#call-card");
  if (!card || !loaded("TW") || !TW.call) return;
  const keep = card.querySelector("input") ? card.querySelector("input").value : "", had = document.activeElement && card.contains(document.activeElement) && document.activeElement.tagName === "INPUT";
  card.replaceChildren();
  const tr = el("div", "card-title-row");
  tr.append(el("h3", null, "Your macro call"), el("span", "src-badge", "PRIVATE · SAVED WITH YOUR TRADES"));
  card.append(tr);
  const cur = TW.call();
  const row = el("div", "call-row");
  const group = el("div", "tw-choice call-choice");
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", "Your portfolio bias");
  const note = document.createElement("input");
  note.type = "text"; note.maxLength = 400; note.placeholder = "Why, in a line (optional)"; note.value = keep;
  note.setAttribute("aria-label", "Why, in a line");
  note.disabled = CURRENT_HIST !== null;
  for (const [v, label] of Object.entries(TW.CALLS)) {
    const b = el("button", "ghost-btn", (v === "long" ? "▲ " : v === "short" ? "▼ " : "◆ ") + label);
    b.type = "button";
    b.setAttribute("aria-pressed", String(!!cur && cur.v === v));
    b.disabled = CURRENT_HIST !== null;          // nothing is recorded while looking at the past
    b.addEventListener("click", () => { if (!TW.settled()) return; const why = note.value; note.value = ""; TW.setCall(v, why); });
    group.append(b);
  }
  row.append(group, note);
  card.append(row);
  const run = TW.callRun(), days = run ? run.days : null;
  const state = el("p", "call-state");
  if (cur) {
    state.append(el("strong", null, TW.CALLS[cur.v]), document.createTextNode(` since ${run.since}` + (run.note ? `: ${run.note}` : "") + ". "));
    state.append(el("span", days > 7 ? "call-due" : "meta", days > 7 ? `Last reviewed ${days} days ago; the macro read is a weekly job. Press your call again to confirm it, or change it.` : days === 0 ? "Reviewed today." : `Reviewed ${days} day${days === 1 ? "" : "s"} ago.`));
  } else state.append(document.createTextNode("No call recorded yet. Read the indicators above, then choose. Whatever the lean, both longs and shorts are still looked for."));
  card.append(state);
  card.append(el("p", "meta", "A lean, never all one way. Neutral still holds positions, only with no directional bet, and is a normal choice while waiting for a suspected turn to be confirmed. The lean changes how many ideas turn up on each side (good shorts are scarcer while growth is positive), not the type of stock looked for."));
  const log = TW.calls().slice(-8);
  if (log.length > 1 || (log.length === 1 && cur)) {
    const strip = el("div", "call-log");
    strip.setAttribute("aria-label", "Your recent calls");
    log.forEach((c, i) => {
      const chip = el("span", "call-chip " + c.v, `${c.d.slice(5)} ${c.v === "long" ? "▲" : c.v === "short" ? "▼" : "◆"}`);
      chip.title = `${c.d}: ${TW.CALLS[c.v]}${c.note ? " — " + c.note : ""}${c.view && loaded("MACRO") && MC.situation(c.view) ? ` (situation ${MC.situation(c.view)})` : ""}`;
      strip.append(chip);
      if (i === log.length - 1) { const u = el("button", "ghost-btn call-undo", "Undo last"); u.type = "button"; u.title = "Remove the most recent entry"; u.disabled = CURRENT_HIST !== null; u.addEventListener("click", () => { if (TW.settled()) TW.withdrawCall(c.u); }); strip.append(u); }
    });
    card.append(strip);
  }
  // the top bar carries your call, not the tally
  if (!CURRENT_HIST && CURRENT_HIST !== 0) {
    const chip = $("#topbar-bias");
    chip.textContent = run ? `Your call: ${TW.CALLS[run.v]} · ${days === 0 ? "today" : days + (days === 1 ? " day" : " days")}` : "No macro call recorded";
    chip.style.borderColor = run && days > 7 ? "var(--serious)" : "var(--border)";
  }
  if (had) { const n = card.querySelector("input"); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }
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
// Your list, with growth measured from each company's last reported fiscal year and compared
// with every US-listed company over $3B in the same industry. Rows come from the trade
// workflow's own calculations (TW.research), so both views always agree.

const screenState = { sortKey: "fit", sortDir: 1, sector: "", selected: null, search: null };

const growthTxt = (v) => fmt.signed(v, Math.abs(v) < 10 ? 1 : 0, "%");
const COLS = [
  { key: "ticker", label: "Ticker", txt: true },
  { key: "industry", label: "Group", txt: true, title: "The group each company is compared with: its industry, or its sector when the industry is small" },
  { key: "cap", label: "Size", fmt: (v) => fmt.cap(v), title: "Market value" },
  { key: "price", label: "Price", fmt: (v) => fmt.money(v) },
  { key: "pe1", label: "P/E FY1", fmt: (v) => fmt.fix(v, 1), sub: "peRel", subFmt: (v) => fmt.signed(v, 0, "% vs group"), title: "Price ÷ expected EPS for the fiscal year in progress, and its premium or discount to the group average. Sorted high to low, this shows what the market pays most for." },
  { key: "g1", label: "Growth FY1", fmt: growthTxt, signed: true, sub: "g1Rel", subFmt: (v) => fmt.signed(v, 0, " pts vs group"), title: "Expected EPS growth this fiscal year, measured from the last reported year, and the gap to the group's average growth" },
  { key: "g2", label: "Growth FY2", fmt: growthTxt, signed: true, sub: "g2Rel", subFmt: (v) => fmt.signed(v, 0, " pts vs group"), title: "Expected EPS growth next fiscal year, and the gap to the group's average growth" },
  { key: "pe2", label: "P/E FY2", fmt: (v) => fmt.fix(v, 1), sub: "pe2Rel", subFmt: (v) => fmt.signed(v, 0, "% vs group"), title: "Price ÷ expected EPS for next fiscal year" },
  { key: "peg1", label: "PEG FY1", fmt: (v) => fmt.fix(v, 2), title: "P/E ÷ growth %, this fiscal year" },
  { key: "peg2", label: "PEG FY2", fmt: (v) => fmt.fix(v, 2), title: "P/E ÷ growth %, next fiscal year" },
  { key: "pegUp", label: "At PEG 1, FY2", fmt: (v, r) => `${fmt.money(r.pegP)} (${fmt.signed(v, 0, "%")})`, title: "Next year's growth % × next year's EPS: the price if the market pays a PEG of 1 for that growth. A what-if, not a forecast." },
  { key: "fit", label: "Growth profile", txt: true, title: "Which growth profile the numbers match: a long looks for growth ahead of its group in both years; a short for growth that turns down while the group does not. Sorted this way, ties go to the bigger P/E premium." },
  { key: "flags", label: "Health", txt: true },
  { key: "spark", label: "1Y", txt: true },
  { key: "x", label: "", txt: true },
];
const FIT_ORDER = { long: 0, weak: 1, turn: 2, none: 3, short: 4 };
const FIT_LABEL = { long: "Growth fits a long", short: "Growth fits a short", turn: "Turnaround", weak: "Ahead of a weak group", none: "Neither" };

function screenRows() {
  return loaded("TW") && TW.research ? TW.research() : [];
}

function renderScreen(data) {
  const slot = $("#screen-search");
  if (slot && !screenState.search && loaded("TW") && TW.searchBox) {
    screenState.search = TW.searchBox((raw) => { const r = TW.addTicker(raw); $("#screen-note").textContent = r.msg || ""; }, "Add any ticker");
    slot.replaceChildren(screenState.search.node);
  }
  const isc = $("#industry-screen");
  if (isc && !screenState.industry && loaded("IndustryScreen") && loaded("TW") && TW.universe) {
    screenState.industry = true;
    IndustryScreen.mount(isc, { universe: TW.universe, group: TW.groupFor, groupSet: TW.groupSet, setGroup: TW.setGroup, inList: TW.inList,
      add: (sym) => { const r = TW.addTicker(sym); $("#screen-note").textContent = r.msg || ""; },
      firstIndustry: (big) => { const first = screenRows().find((r) => r.industry && r.equity && (!big || big.includes(r.industry))); return first ? first.industry : ""; } });
  } else if (isc && screenState.industry) IndustryScreen.refresh();
  const all = screenRows();
  const sectors = [...new Set(all.map((s) => s.sector).filter(Boolean))].sort();
  const sel = $("#sector-filter");
  if (!sectors.includes(screenState.sector)) screenState.sector = "";
  sel.replaceChildren();
  const any = el("option", null, "All sectors");
  any.value = "";
  sel.append(any);
  for (const s of sectors) {
    const o = el("option", null, s);
    o.value = s;
    sel.append(o);
  }
  sel.value = screenState.sector;
  sel.onchange = () => { screenState.sector = sel.value; drawTable(data); };
  const open = screenState.selected ? all.find((r) => r.ticker === screenState.selected) : null;
  if (screenState.selected && !open) { screenState.selected = null; $("#stock-detail").hidden = true; }
  else if (open && !$("#stock-detail").hidden && screenState.detailState !== detailState(open)) renderDetail(data, open, true);   // its detail arrived, or a fetch failed
  drawTable(data);
}

function drawTable(data) {
  const tblEl = $("#stock-table");
  tblEl.replaceChildren();
  const all = screenRows();
  const rows = all.filter((s) => !screenState.sector || s.sector === screenState.sector);
  $("#screen-meta").textContent = all.length
    ? `${rows.length} of ${all.length} in your list · growth from the last reported fiscal year · groups: US-listed companies over $3B in the same industry · click a row for the detail`
    : "Your list is empty. Search for any ticker or company name to add it.";

  const { sortKey, sortDir } = screenState;
  const val = (r) => (sortKey === "flags" ? (r.flags ? r.flags.length : null) : sortKey === "fit" ? (r.fit ? FIT_ORDER[r.fit] : null) : r[sortKey]);
  rows.sort((a, b) => {
    const av = val(a), bv = val(b);
    if (typeof av === "string" && typeof bv === "string") return sortDir * av.localeCompare(bv);
    const an = isNum(av), bn = isNum(bv);
    if (!an && !bn) return 0;   // missing values sort last, stably, regardless of direction
    if (!an) return 1;
    if (!bn) return -1;
    if (sortKey === "fit" && av === bv) { const n = (r) => (r.peOk ? 1 : 0) + (r.sizeOk ? 1 : 0); return n(b) - n(a) || (isNum(b.peRel) ? b.peRel : -1e9) - (isNum(a.peRel) ? a.peRel : -1e9); }
    return sortDir * (av - bv);
  });

  const thead = el("thead");
  const hr = el("tr");
  for (const col of COLS) {
    const th = el("th", col.txt ? "txt" : null, col.label + (screenState.sortKey === col.key ? (screenState.sortDir < 0 ? " ↓" : " ↑") : ""));
    if (col.title) th.title = col.title;
    if (screenState.sortKey === col.key) {
      th.classList.add("sorted");
      th.setAttribute("aria-sort", screenState.sortDir < 0 ? "descending" : "ascending");
    }
    if (col.key !== "spark" && col.key !== "x") {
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
    if (s.lite) {
      const why = s.busy ? "loading detail…" : s.failed ? "detail did not load" : !s.hasData ? "no data on this page" : "basics only";
      const chip = el("span", "tw-chip", why);
      chip.title = s.busy ? "Price history, balance sheet and earnings dates are being fetched." : s.failed ? String(s.failed) : TW.canLookup() ? "Open the row and use Load detail to fetch the rest." : "Price history and balance-sheet detail for names outside the starting list load on the Mac copy of this dashboard.";
      tdT.append(document.createTextNode(" "), chip);
    }
    tr.append(tdT);
    const tdG = el("td", "txt", s.equity ? s.industry || "—" : "Fund");
    if (s.sector) tdG.title = s.sector + (s.group ? ` · compared with ${s.group.n} companies in ${s.group.label}` : "");
    tr.append(tdG);
    for (const col of COLS.slice(2, COLS.length - 4)) {
      const v = s[col.key];
      const odd = s.small && isNum(v) && /^(g1|g2|peg1|peg2|pegUp)$/.test(col.key);
      const td = el("td", null, isNum(v) ? col.fmt(v, s) + (odd ? " †" : "") : "—");
      if (odd) td.title = "Tiny or negative earnings, or a rebound after a fall, make these growth figures a poor guide here.";
      if (col.signed && isNum(v)) td.classList.add(v > 0 ? "pos" : v < 0 ? "neg" : "flat");
      if (col.sub && isNum(v) && isNum(s[col.sub])) td.append(el("div", "cell-sub", col.subFmt(s[col.sub])));
      if (col.key === "cap" && s.capClass) td.append(el("div", "cell-sub", s.capClass + " cap"));
      tr.append(td);
    }
    const tdP = el("td", "txt");
    if (s.fit) {
      const f = el("span", "fit-chip fit-" + s.fit, FIT_LABEL[s.fit]);
      tdP.append(f, el("div", "cell-sub", s.fitText));
      if (s.fit === "long" || s.fit === "short") {
        // growth is one of three tests: what the market pays against the group, and size, sit beside it
        const mk = (ok, yes, no) => (ok === null ? "" : (ok ? "✓ " : "✗ ") + (ok ? yes : no));
        const side = s.fit === "long", bits = [mk(s.peOk, side ? "P/E premium both years" : "P/E discount both years", side ? "no P/E premium in both years" : "no P/E discount in both years"), mk(s.sizeOk, side ? "$3–10B" : "$20B or more", side ? "outside $3–10B" : "under $20B")].filter(Boolean);
        if (bits.length) tdP.append(el("div", "cell-sub", bits.join(" · ")));
      }
      if (s.trap) { const w = el("div", "cell-sub", `⚠ value-trap risk: fell as much as ${Math.abs(s.fall).toFixed(0)}%`); w.style.color = "var(--serious)"; w.title = "A recovery is forecast in a stock that has already halved: the question is whether next year's number is real."; tdP.append(w); }
    } else tdP.textContent = s.cur ? `estimates in ${s.cur}` : "—";
    tr.append(tdP);

    const tdF = el("td", "txt");
    if (!s.flags) tdF.textContent = "—";
    else {
      if (s.flags.length) { const f = el("span", "flag-dot", `▲ ${s.flags.length} flag${s.flags.length > 1 ? "s" : ""}`); f.style.color = "var(--critical)"; f.title = s.flags.join("\n"); tdF.append(f); }
      if (!s.flags.length) { const f = el("span", "flag-dot", "✓ clean"); f.style.color = "var(--delta-good)"; tdF.append(f); }
    }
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

    const tdX = el("td", "txt");
    const x = el("button", "ghost-btn tw-x", "✕");
    x.type = "button";
    x.title = "Remove from your list";
    x.setAttribute("aria-label", `Remove ${s.ticker} from your list`);
    x.addEventListener("click", (ev) => { ev.stopPropagation(); if (TW.settled()) TW.removeTicker(s.ticker); });
    tdX.append(x);
    tr.append(tdX);

    const open = () => { screenState.selected = s.ticker; drawTable(data); renderDetail(data, s); };
    tr.tabIndex = 0;
    tr.setAttribute("aria-label", `Open ${s.ticker} detail and price calculator`);
    tr.addEventListener("click", open);
    tr.addEventListener("keydown", (ev) => { if (ev.target === tr && (ev.key === "Enter" || ev.key === " ")) { ev.preventDefault(); open(); } });
    tb.append(tr);
  }
  tblEl.append(tb);
}

function kvRow(k, v, cls) {
  const r = el("div", "kv");
  r.append(el("span", "k", k), el("span", "v" + (cls ? " " + cls : ""), v));
  return r;
}

const detailState = (r) => [r.lite, r.busy, !!r.failed, r.hasData, ...(r.group ? [r.group.label, r.group.n, r.group.use, r.group.g1, r.group.pe1] : [])].join();
function renderDetail(data, r, quiet) {
  const card = $("#stock-detail");
  // figures typed into this company's calculator outlive a redraw of the same panel
  const typed = !card.hidden && card.dataset.ticker === r.ticker && card.dataset.typed === "1" ? [...card.querySelectorAll(".calc input")].map((i) => i.value) : null;
  card.dataset.ticker = r.ticker; delete card.dataset.typed;
  card.hidden = false;
  card.replaceChildren();
  screenState.detailState = detailState(r);
  const s = r.st || {}, g = r.group;

  const h = el("div", "detail-h");
  const left = el("div");
  left.append(el("span", "big", `${r.ticker} — ${r.name}`));
  left.append(el("div", "meta", [r.sector, r.industry, isNum(r.cap) ? fmt.cap(r.cap) + (r.capClass ? ` (${r.capClass} cap)` : "") : null, isNum(s.beta) ? "β " + fmt.fix(s.beta, 2) : null].filter(Boolean).join(" · ")));
  h.append(left);
  const acts = el("div", "detail-acts");
  acts.append(el("span", "ind-value", fmt.money(r.price)));
  const mk = (label, fn) => { const b = el("button", "ghost-btn", label); b.type = "button"; b.addEventListener("click", fn); return b; };
  if (r.lite && TW.canLookup() && !r.busy) acts.append(mk(r.failed ? "Try loading detail again" : "Load detail", () => TW.loadDetail(r.ticker)));
  if (r.busy) acts.append(el("span", "meta", "loading detail…"));
  else if (r.lite && r.failed) acts.append(el("span", "meta", String(r.failed)));
  acts.append(mk("Work this idea in the trade workflow", () => TW.startIdea(r.ticker)));
  h.append(acts);
  card.append(h);

  const grid = el("div", "detail-grid");

  // --- left: price history, analyst context, the estimates grid
  const cLeft = el("div");
  if (r.spark) {
    lineChart(cLeft, [{ label: r.ticker + " close", color: "var(--series-1)", dates: r.spark.dates, values: r.spark.values }],
      { height: 150, areaWash: true, yFmt: (v) => fmt.num(v, 0), ariaLabel: r.ticker + " one-year price history" });
  }
  if (r.target && isNum(r.target.mean)) cLeft.append(kvRow("Analysts' average target", fmt.money(r.target.mean) + (r.target.n ? ` (${r.target.n} analysts)` : "")));

  if (isNum(r.e1)) {
    const g3 = isNum(r.ltg) ? r.ltg : r.g2, e3 = isNum(r.e2) && r.e2 > 0 && isNum(g3) && !r.flip ? r.e2 * (1 + g3 / 100) : null;
    const pe3 = !r.cur && isNum(e3) && e3 > 0 && isNum(r.price) ? r.price / e3 : null, peg3 = isNum(pe3) && isNum(g3) && g3 > 0 ? pe3 / g3 : null;
    cLeft.append(el("div", "tile-label fwd-title", "Earnings estimates by fiscal year (analyst averages)"));
    const ft = el("table", "fwd-table");
    const th = el("thead");
    const hr0 = el("tr");
    ["", "FY0 last year", "FY1 this year", "FY2 next year", "FY3 extended"].forEach((t, i) => hr0.append(el("th", i === 0 ? "txt" : null, t)));
    th.append(hr0);
    ft.append(th);
    const tb = el("tbody");
    const money = (v) => (isNum(v) ? (r.cur ? "" : "$") + v.toFixed(2) : "—"), gr = (v) => (isNum(v) ? growthTxt(v) : "—"), x1 = (v) => fmt.fix(v, 1), x2 = (v) => fmt.fix(v, 2);
    const lines = [
      ["EPS" + (r.cur ? ` (${r.cur})` : ""), [r.e0, r.e1, r.e2, e3], money],
      ["Growth", [null, r.g1, r.g2, isNum(e3) ? g3 : null], gr],
      ["Group growth", [null, g && g.g1, g && g.g2, null], gr, true],
      ["P/E", [null, r.pe1, r.pe2, pe3], x1],
      ["Group P/E", [null, g && g.pe1, g && g.pe2, null], x1, true],
      ["PEG", [null, r.peg1, r.peg2, peg3], x2],
      ["Group PEG", [null, g && g.peg1, g && g.peg2, null], x2, true],
    ];
    for (const [label, vals, f, dim] of lines) {
      if (dim && !g) continue;
      const tr = el("tr", dim ? "dim" : null);
      tr.style.cursor = "default";
      tr.append(el("td", "txt", label), ...vals.map((v) => el("td", null, v === null || v === undefined ? "" : f(v))));
      tb.append(tr);
    }
    ft.append(tb);
    cLeft.append(ft);
    const bits = [];
    if (r.fye) bits.push(`FY0 ended ${r.fye} (analysts' adjusted figure)`);
    if (r.fy) bits.push(r.fy.ended ? "FY1 has ended and awaits its report" : `${r.fy.months} of 12 months of FY1 gone`);
    if (isNum(r.analysts) && r.analysts) bits.push(`${r.analysts} analysts`);
    if (g) bits.push(`group: ${g.n} companies in ${g.label}`);
    bits.push(`FY3 is not a forecast: FY2 grown at ${isNum(r.ltg) ? "the analysts' long-term rate" : "FY2's rate (no long-term rate published)"}`);
    if (r.cur) bits.push(`estimates are in ${r.cur}, so P/E is not shown`);
    cLeft.append(el("div", "meta", bits.join(" · ")));
  } else if (r.equity) cLeft.append(el("p", "meta", r.hasData ? "Growth cannot be measured for this company here: it needs both last year’s EPS on the analysts’ basis and their estimate for this year." : "No market data for this ticker on this page."));
  else cLeft.append(el("p", "meta", "A fund has no earnings, estimates or balance sheet of its own, so the company checks do not apply."));
  if (r.guide) {
    const row = kvRow("Company guidance, read by a program" + (r.guide.filed ? ` (release filed ${r.guide.filed})` : ""), r.guide.text);
    if (r.guide.url) { const a = el("a", null, "source"); a.href = r.guide.url; a.target = "_blank"; a.rel = "noopener noreferrer"; row.querySelector(".k").append(document.createTextNode(" · "), a); }
    cLeft.append(row);
  }
  if (isNum(s.revenueGrowthPct)) cLeft.append(kvRow("Revenue growth (YoY)", fmt.signed(s.revenueGrowthPct, 1, "%")));
  if (isNum(s.grossMarginPct) || isNum(s.operatingMarginPct)) cLeft.append(kvRow("Gross / Op margin", `${fmt.fix(s.grossMarginPct, 1)}% / ${fmt.fix(s.operatingMarginPct, 1)}%`));
  if (isNum(s.roePct)) cLeft.append(kvRow("ROE", fmt.fix(s.roePct, 1) + "%"));
  if (isNum(s.fcf)) cLeft.append(kvRow("Free cash flow", fmt.cap(s.fcf)));
  grid.append(cLeft);

  if (!r.equity) { grid.append(cLeft); card.append(grid); if (!quiet) card.scrollIntoView({ behavior: "smooth", block: "nearest" }); return; }
  // --- middle: where it sits against its group, and balance-sheet health
  const cMid = el("div");
  cMid.append(el("div", "tile-label", g ? `Against its group (${g.n} in ${g.label})` : "Against its group"));
  if (r.fit) cMid.append(kvRow("Growth profile", (r.fit === "long" ? "Fits a long: " : r.fit === "short" ? "Fits a short: " : r.fit === "weak" ? "Ahead of a weak group: " : "") + r.fitText));
  if (r.trap) {
    const w = el("div", "kv");
    w.append(el("span", "k", `⚠ Value-trap risk: a recovery is forecast in a stock that fell as much as ${Math.abs(r.fall).toFixed(0)}% from its three-year high${isNum(r.drop) ? ` (${Math.abs(r.drop).toFixed(0)}% below it now)` : ""}. The question is whether next year's number is real.`));
    cMid.append(w);
  }
  cMid.append(kvRow("P/E this year vs group", `${fmt.fix(r.pe1, 1)} vs ${fmt.fix(g && g.pe1, 1)}` + (isNum(r.peRel) ? ` (${fmt.signed(r.peRel, 0, "%")})` : "")));
  cMid.append(kvRow("P/E next year vs group", `${fmt.fix(r.pe2, 1)} vs ${fmt.fix(g && g.pe2, 1)}` + (isNum(r.pe2Rel) ? ` (${fmt.signed(r.pe2Rel, 0, "%")})` : "")));
  if (isNum(r.pe1) && isNum(r.pe2)) cMid.append(kvRow("Its own P/E, this year → next", `${fmt.fix(r.pe1, 1)} → ${fmt.fix(r.pe2, 1)} (${r.pe2 < r.pe1 ? "falling: earnings rising" : r.pe2 > r.pe1 ? "rising: earnings falling" : "flat"})`));
  if (isNum(r.hold) && isNum(r.price)) cMid.append(kvRow("Price if this year's P/E holds next year", `${fmt.money(r.hold)} (${fmt.signed((r.hold / r.price - 1) * 100, 0, "%")})`));
  cMid.append(kvRow("Growth this year vs group", `${isNum(r.g1) ? growthTxt(r.g1) : "—"} vs ${isNum(g && g.g1) ? growthTxt(g.g1) : "—"}`));
  cMid.append(kvRow("Growth next year vs group", `${isNum(r.g2) ? growthTxt(r.g2) : "—"} vs ${isNum(g && g.g2) ? growthTxt(g.g2) : "—"}`));
  if (isNum(s.evToEbit) || isNum(s.evToEbitda)) cMid.append(kvRow(`EV / EBIT (year to ${s.evToEbitYear || "its last report"}) · EV / EBITDA (last 12 months)`, `${fmt.fix(s.evToEbit, 1)} · ${fmt.fix(s.evToEbitda, 1)}`));
  cMid.append(el("div", "tile-label", " "));
  cMid.append(el("div", "tile-label", "Balance-sheet health (a later check; the pass and fail lines are this dashboard’s own)"));
  if (r.flags) {
    cMid.append(kvRow("Interest coverage", isNum(s.interestCoverage) ? s.interestCoverage + "×" : "n/a (negligible debt cost or not reported)",
      isNum(s.interestCoverage) ? (s.interestCoverage >= 5 ? "pass" : s.interestCoverage >= 3 ? null : "fail") : null));
    cMid.append(kvRow("Debt / Equity", isNum(s.debtToEquity) ? fmt.fix(s.debtToEquity, 0) + "%" : "—",
      isNum(s.debtToEquity) ? (s.debtToEquity <= 100 ? "pass" : s.debtToEquity <= 200 ? null : "fail") : null));
    cMid.append(kvRow("Current ratio", fmt.fix(s.currentRatio, 2),
      isNum(s.currentRatio) ? (s.currentRatio >= 1.5 ? "pass" : s.currentRatio >= 1 ? null : "fail") : null));
    for (const f of r.flags) {
      const w = el("div", "kv");
      w.append(el("span", "k", "⚠ " + f));
      cMid.append(w);
    }
  } else cMid.append(el("p", "meta", r.st ? "None of these figures is available for this company, so nothing here was checked." : TW.canLookup() ? "Not loaded yet. Use Load detail above." : "Balance-sheet figures for names outside the starting list load on the Mac copy of this dashboard."));
  grid.append(cMid);

  // --- right: price from PEG × growth × EPS
  const cRight = el("div", "calc");
  cRight.append(el("h4", null, "Price = PEG × growth % × EPS"));
  const ok = (v) => isNum(v) && v > 0;
  const presets = [];
  if (!r.cur && isNum(r.pegP)) presets.push(["Next year at a PEG of 1", 1, r.g2, r.e2]);      // only when the table shows that figure too
  // today's PEG is only carried forward when it rests on enough growth to mean something
  if (!r.cur && r.pegOk && ok(r.g2) && ok(r.e2)) presets.push(["Next year at today's PEG", r.peg1, r.g2, r.e2]);
  if (!r.cur && r.pegOk && ok(r.g1) && ok(r.e1)) presets.push(["This year at today's PEG", r.peg1, r.g1, r.e1]);
  const start = presets[0] || null;          // with no preset the boxes open empty: nothing is filled in that is not the company's own figure
  const num3 = (label, step) => {
    const w = el("label", null, label + "  ");
    const i = document.createElement("input");
    i.type = "number"; i.step = step; i.min = "0";
    w.append(i);
    return [w, i];
  };
  const [pegW, pegIn] = num3("PEG", "0.05"), [gW, gIn] = num3("EPS growth %", "0.5"), [epsW, epsIn] = num3("EPS", "0.01");
  const out = el("div", "calc-out");
  const target = el("div", "target");
  const upside = el("div", "tile-delta");
  out.append(target, upside);
  function recalc() {          // always from the figures as shown, so the boxes multiply to the price
    const peg = parseFloat(pegIn.value), gr = parseFloat(gIn.value), eps = parseFloat(epsIn.value);
    if (ok(peg) && ok(gr) && ok(eps)) {
      const p = peg * gr * eps;
      target.textContent = fmt.money(p);
      const up = isNum(r.price) ? (p / r.price - 1) * 100 : null;
      upside.textContent = isNum(up) ? fmt.signed(up, 1, "% vs the price now") : "";
      upside.className = "tile-delta";
    } else {
      target.textContent = "n/a";
      upside.textContent = "This needs positive growth and positive EPS";
      upside.className = "tile-delta";
    }
  }
  const set = (peg, gr, eps) => {
    const sig = (v, d) => String(+(Math.abs(v) < 1 ? v.toPrecision(3) : v.toFixed(d)));
    pegIn.value = sig(peg, 2); gIn.value = sig(gr, 2); epsIn.value = sig(eps, 2);
    recalc();
  };
  for (const i of [pegIn, gIn, epsIn]) i.addEventListener("input", () => { card.dataset.typed = "1"; recalc(); });
  if (presets.length) {
    const row = el("div", "calc-presets");
    for (const [label, peg, gr, eps] of presets) row.append(mk(label, () => { delete card.dataset.typed; set(peg, gr, eps); }));
    cRight.append(row);
  }
  cRight.append(pegW, gW, epsW, out);
  if (r.small) cRight.append(el("div", "formula", "⚠ Tiny or negative earnings, or growth that is a rebound from a fall, make a PEG price a poor guide for this company."));
  if (r.cur) cRight.append(el("div", "formula", `⚠ Estimates are in ${r.cur}; enter EPS in dollars to use this.`));
  cRight.append(el("div", "formula", "Change the EPS and growth to see what a new estimate or a guidance change does to the price if the PEG holds. A what-if, not a forecast."));
  grid.append(cRight);

  card.append(grid);
  if (typed && typed.length === 3) { [pegIn.value, gIn.value, epsIn.value] = typed; card.dataset.typed = "1"; recalc(); }
  else if (start) set(start[1], start[2], start[3]); else recalc();
  if (!quiet) card.scrollIntoView({ behavior: "smooth", block: "nearest" });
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
  none: { severity: "info", message: "The S&P 500's trend and this tally did not point clearly opposite ways at this date." },
  bearish_divergence: { severity: "info", message: "At this date the S&P 500 was trending up while this tally read down. They disagreed." },
  bullish_divergence: { severity: "info", message: "At this date the S&P 500 was trending down while this tally read up. They disagreed." },
  aligned_bullish: { severity: "info", message: "At this date the S&P 500's trend and this tally both read up." },
  aligned_bearish: { severity: "info", message: "At this date the S&P 500's trend and this tally both read down." },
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
  // dates the investment philosophy studies. They are mostly Sundays; each opens on the Friday before, and both dates are shown.
  const pick = $("#study-dates");
  for (const [d, why] of STUDY) { const o = document.createElement("option"); o.value = d; o.textContent = `${d}: ${why}`; pick.append(o); }
  pick.addEventListener("change", () => {
    const want = pick.value;
    pick.value = "";            // so the same date can be chosen again
    if (!want || !CURRENT || !CURRENT.history) return;
    const rows = CURRENT.history.rows;
    let i = rows.findIndex((r) => r.d > want) - 1;
    if (i === -2) i = rows.length - 1;
    if (i < 0) return;
    STUDY_NOTE[rows[i].d] = `the Friday on or before ${want}`;
    setHistory(i);
  });
}
const STUDY = [["2003-01-03", "a normal curve at low rates"], ["2005-07-24", "normal, Fed funds 3.25%"], ["2006-12-24", "short end above the 10-year"], ["2015-11-08", "curve replay"], ["2018-08-31", "manufacturing survey near its peak"], ["2019-02-17", "flat"], ["2019-08-30", "Fed funds above the 10-year"], ["2019-11-10", "after three cuts"], ["2019-12-29", "end of 2019"], ["2020-02-02", "inverting from the front"], ["2020-03-01", "the shock begins"], ["2020-06-07", "normal again"], ["2021-01-03", "a normal curve at very low rates"]];
const STUDY_NOTE = {};

/* ================================ boot & refresh ================================ */

function renderAll(data, histIdx = null) {
  CURRENT = data;
  CURRENT_HIST = isNum(histIdx) ? histIdx : null;
  const row = CURRENT_HIST !== null && data.history ? data.history.rows[CURRENT_HIST] : null;
  const view = row ? synthView(data, CURRENT_HIST) : liveView(data);

  for (const id of ["#indicator-grid", "#indicator-table", "#coincident-row",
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
  renderCoincident(view);
  renderTide(view);
  renderSpx(view);
  renderStress(view, row);
  renderLagging(data);          // lagging + screen always show current data
  renderScreen(data);
  renderCall(data);
  renderHistoryChart(data, CURRENT_HIST);
  syncHistoryBar(data, CURRENT_HIST);
  if (loaded("MACRO")) MACRO.render(data, row ? row.d : null);
  else for (const q of ["#mc-stage1", "#mc-stage2"]) $(q).replaceChildren(el("div", "card", "This part of the page did not load. Reload the page to try again."));

  // history mode: dim the current-only sections and explain the reconstruction
  $("#stage4").classList.toggle("history-dim", !!row);
  $("#lagging-row").classList.toggle("history-dim", !!row);
  $("#call-card").classList.toggle("history-dim", !!row);
  if (row) {
    const b = el("div", "banner warning");
    b.append(el("span", "b-ico", "⏱"),
      el("span", null, `Replaying ${row.d}${STUDY_NOTE[row.d] ? " (" + STUDY_NOTE[row.d] + ")" : ""}. ${data.history.note} ` +
        "Figures are today’s revised data, cut at that date. Your macro call, what you expect, stage 4 and the lagging strip stay as they are now (dimmed)."));
    $("#history-note").append(b);
  }

  if (!row && ageHours(data) > STALE_AFTER_HOURS) {
    const b = el("div", "banner critical");
    b.append(el("span", "b-ico", "⚠"), el("span", null,
      `This data was last pulled ${ageText(data)}. The automatic refresh may have stopped, so treat every reading below as out of date.`));
    $("#history-note").append(b);
  }

  if (loaded("TW")) TW.onData();   // the trade workflow always shows live data

  if (!row && data.errors && data.errors.length) {
    const b = el("div", "banner warning");
    b.append(el("span", "b-ico", "◆"), el("span", null, "Some feeds failed on the last fetch: " + data.errors.join(" · ")));
    $("#history-note").append(b);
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
      while (Date.now() - t0 < 600000) {      // the local server gives a refresh ten minutes; a daily market-file refresh needs about four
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
      let part = "";
      try {        // a refresh that ran out of time has usually saved everything but the market file
        const d = await (await fetch("data.json?t=" + Date.now())).json();
        if (CURRENT && d.generatedAt > CURRENT.generatedAt) { renderAll(d); part = " The part that did finish is shown."; }
      } catch (e) { /* nothing newer to show */ }
      refreshNote("serious", "Refresh failed: " + String(err.message || err) + part);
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
