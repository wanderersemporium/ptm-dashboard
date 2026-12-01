/* Research — one industry, screened. The bottom-up starting point: take a whole industry,
   see what the market pays most and least for, ask whether growth explains it, and come away
   with a few outliers worth more work. Draws only; every figure comes from trade_calc.js
   (TC.screenGroup) and the whole-market file. */
"use strict";

const IndustryScreen = (() => {
  const { num } = TC;
  const KEY = "ptm-screen";
  const UP = "var(--series-1)", DOWN = "var(--div-neg)", MUTED = "var(--muted)", INK = "var(--ink)", INK2 = "var(--ink-2)";
  let host = null, api = null;
  const st = { industry: "", lens: "long", step: null, key: "pe1", dir: -1, pick: null };
  try { const o = JSON.parse(localStorage.getItem(KEY)); if (o && typeof o === "object") { if (typeof o.industry === "string") st.industry = o.industry; if (o.lens === "short") st.lens = "short"; } } catch (e) { /* a remembered choice only */ }
  const remember = () => { try { localStorage.setItem(KEY, JSON.stringify({ industry: st.industry, lens: st.lens })); } catch (e) { /* per-viewer nicety */ } };

  const g0 = (v) => (num(v) ? fmt.signed(v, Math.abs(v) < 10 ? 1 : 0, "%") : "—");
  const x1 = (v) => (num(v) ? v.toFixed(1) : "—");
  const btn = (label, fn, cls = "ghost-btn") => { const b = el("button", cls, label); b.type = "button"; b.addEventListener("click", fn); return b; };

  function mount(node, hooks) { host = node; api = hooks; refresh(); }

  /** Industries in the market file, by sector, each with how many companies it holds. */
  function industries(u) {
    const by = new Map();
    for (const r of u.rows) if (r.industry) { const o = by.get(r.industry) || { name: r.industry, sector: r.sector || "Other", n: 0 }; o.n++; by.set(r.industry, o); }
    return [...by.values()].sort((a, b) => a.sector.localeCompare(b.sector) || a.name.localeCompare(b.name));
  }

  function refresh() {
    if (!host || !api) return;
    const u = api.universe();
    // every action redraws the card: remember which control was in use and where the table was scrolled
    const inUse = document.activeElement, focusKey = inUse && host.contains(inUse) ? inUse.dataset.k : null, old = host.querySelector(".table-scroll"), left = old ? old.scrollLeft : 0;
    host.replaceChildren();
    queueMicrotask(() => {
      const t = host.querySelector(".table-scroll");
      if (t) t.scrollLeft = left;
      const again = focusKey ? [...host.querySelectorAll("[data-k]")].find((x) => x.dataset.k === focusKey) : null;
      if (again) again.focus({ preventScroll: true });
    });
    if (!u) { host.hidden = true; return; }
    host.hidden = false;
    const all = industries(u);
    if (!all.some((x) => x.name === st.industry)) {
      // start where your list already is: the industry of its first company, else the largest group
      const mine = api.firstIndustry(all.filter((x) => x.n >= 5).map((x) => x.name));      // one with a group of its own
      st.industry = all.some((x) => x.name === mine) ? mine : (all.slice().sort((a, b) => b.n - a.n)[0] || {}).name || "";
    }
    const info = all.find((x) => x.name === st.industry);
    const group = info ? api.group(info.name, info.sector) : null;
    const scr = group ? TC.screenGroup(group) : null;

    const card = el("div", "card wide isc");
    const head = el("div", "card-title-row");
    head.append(el("h3", null, "Find the outliers in one industry"), el("span", "src-badge", scr && scr.fetchedAt ? "MARKET FILE " + String(scr.fetchedAt).slice(0, 10) : ""));
    card.append(head);

    // ---- controls
    const bar = el("div", "filter-row");
    const sel = document.createElement("select");
    sel.id = "isc-industry";
    sel.dataset.k = "industry";
    let og = null;
    for (const x of all) {
      if (!og || og.label !== x.sector) { og = document.createElement("optgroup"); og.label = x.sector; sel.append(og); }
      const o = el("option", null, `${x.name} (${x.n})`);
      o.value = x.name;
      og.append(o);
    }
    sel.value = st.industry;
    sel.addEventListener("change", () => { st.industry = sel.value; st.step = null; st.pick = null; remember(); refresh(); });
    const f1 = el("div", "tw-field"), l1 = el("label", null, "Industry");
    l1.htmlFor = sel.id;
    f1.append(l1, sel);
    const lens = el("div", "tw-choice");
    lens.setAttribute("role", "group");
    lens.setAttribute("aria-label", "Which side to look for");
    for (const [v, t] of [["long", "▲ Long lens"], ["short", "▼ Short lens"]]) {
      const b = btn(t, () => { st.lens = v; st.step = null; remember(); refresh(); });
      b.setAttribute("aria-pressed", String(st.lens === v));
      b.dataset.k = "lens " + v;
      lens.append(b);
    }
    bar.append(f1, lens);
    card.append(bar);

    if (!scr) {
      card.append(el("p", "meta", u.untagged ? "The market file came through without most of its industry labels, so no group is formed from it. It is rebuilt about once a day." : info ? "Too few companies with estimates in this industry to compare." : "No industries in the market file."));
      host.append(card);
      return;
    }
    const clean = (r) => !r.odd && !(st.lens === "long" && r.weak);       // full colour only for passes that are not weak or distorted
    const L = st.lens === "long", steps = L ? TC.LONG_STEPS : TC.SHORT_STEPS, prog = (r) => (L ? r.long : r.short);
    const set = api.groupSet(scr.label);

    // ---- the group's own direction
    const a = scr.avg, tiles = el("div", "tw-tiles");
    const tile = (label, value, note, cls) => { const d = el("div", "card tw-tile"); d.append(el("div", "tile-label", label), el("div", "tile-value" + (cls ? " " + cls : ""), value)); if (note) d.append(el("div", "meta", note)); return d; };
    if (scr.kind === "sector") card.append(el("p", "isc-sector", `Too few companies in ${info.name} to compare on their own (${info.n}), so they are compared with all ${scr.n} in ${scr.label}. Leaving a company out, or choosing the median, then applies to every small industry in ${scr.label}.`));
    const few = (k, what) => (num(a[k]) ? "" : `only ${scr.stats && scr.stats[k] ? scr.stats[k].n : 0} companies with ${what}; at least 3 are needed${scr.excluded ? ", so put one back" : ""}`);
    tiles.append(
      tile(scr.kind === "sector" ? `Companies in ${scr.label}` : "Companies", String(scr.n), `${scr.withEst} with estimates${scr.excluded ? `, ${scr.excluded} left out of the ${scr.median ? "median" : "average"}` : ""}; all over $${(scr.minCap / 1e9).toFixed(0)}B`),
      tile(`Group growth, this year → next`, `${g0(a.g1)} → ${g0(a.g2)}`, scr.backdrop.shrinking ? "shrinking in both years" : scr.backdrop.growthRising ? "speeding up: a tailwind" : scr.backdrop.recovering ? "recovering from a fall this year" : scr.backdrop.growthRising === false ? "not speeding up" : few("g1", "growth this year")),
      tile(`Group P/E, this year → next`, `${x1(a.pe1)} → ${x1(a.pe2)}`, few("pe1", "a P/E") || (scr.backdrop.peFalling ? "falling, on the companies with a P/E in both years: earnings are rising" : "")),
      tile(`Group PEG, this year → next`, `${num(a.peg1) ? a.peg1.toFixed(2) : "—"} → ${num(a.peg2) ? a.peg2.toFixed(2) : "—"}`, few("peg1", "a PEG") || (scr.median ? "medians" : "averages, within the limits below"))
    );
    card.append(tiles);

    // ---- the filters in order, with how many survive each
    const fn = scr.funnel[st.lens], fun = el("div", "isc-funnel");
    fun.setAttribute("role", "group");
    fun.setAttribute("aria-label", "Filters in order; choose one to show only the companies that get that far");
    fn.forEach((s, i) => {
      if (i) fun.append(el("span", "isc-arrow", "→"));
      const b = btn("", () => { st.step = st.step === i ? null : i; refresh(); }, "isc-step" + (s.n === 0 ? " none" : ""));
      b.append(el("strong", null, String(s.n)), el("span", null, i ? s.label : "companies with estimates"));
      b.setAttribute("aria-pressed", String(st.step === i));
      b.dataset.k = "step " + i;
      fun.append(b);
    });
    card.append(fun);

    // ---- the whole group at a glance
    const plot = el("div", "chart-wrap");
    plot.setAttribute("role", "img");
    plot.setAttribute("aria-label", `Each company in ${scr.label}: its P/E against the group across, its growth against the group up. ${fn[fn.length - 1].n} pass every ${L ? "long" : "short"} filter.`);
    card.append(plot);
    const pts = scr.rows.filter((r) => r.o && num(r.o.pe1) && num(r.o.g1) && num(a.pe1) && num(a.g1)).map((r) => ({ r, x: (r.o.pe1 / a.pe1 - 1) * 100, y: r.o.g1 - a.g1 }));
    responsiveMount(plot, (W) => {
      const H = 300, PL = 46, PR = 14, PT = 22, PB = 34, X = [-100, 150], Y = [-80, 80];
      const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H });
      const cx = (v) => PL + (Math.max(X[0], Math.min(X[1], v)) - X[0]) / (X[1] - X[0]) * (W - PL - PR), cy = (v) => PT + (1 - (Math.max(Y[0], Math.min(Y[1], v)) - Y[0]) / (Y[1] - Y[0])) * (H - PT - PB);
      const rect = (x, y, w, h, fill, op) => { const q = svgEl("rect", { x, y, width: Math.max(0, w), height: Math.max(0, h), rx: 4 }); q.style.fill = fill; q.style.fillOpacity = op; svg.append(q); };
      const line = (x1_, y1, x2, y2, c, w = 1) => { const q = svgEl("line", { x1: x1_, y1, x2, y2, "stroke-width": w }); q.style.stroke = c; svg.append(q); };
      const text = (s, x, y, o = {}) => { const t = svgEl("text", { x, y, "text-anchor": o.a || "start", "font-size": o.size || 11 }); t.textContent = s; t.style.fill = o.fill || MUTED; if (o.w) t.style.fontWeight = o.w; svg.append(t); return t; };
      // the corner each lens looks in
      if (L) rect(cx(0), PT, cx(X[1]) - cx(0), cy(0) - PT, "var(--good)", ".08"); else rect(PL, cy(0), cx(0) - PL, H - PB - cy(0), "var(--critical)", ".08");
      for (const v of [-50, 0, 50, 100]) { line(cx(v), PT, cx(v), H - PB, v === 0 ? "var(--baseline)" : "var(--grid)", v === 0 ? 1.5 : 1); text(v === 0 ? "group" : fmt.signed(v, 0, "%"), cx(v), H - PB + 14, { a: "middle", size: 10.5 }); }
      for (const v of [-50, 0, 50]) { line(PL, cy(v), W - PR, cy(v), v === 0 ? "var(--baseline)" : "var(--grid)", v === 0 ? 1.5 : 1); text(v === 0 ? "group" : fmt.signed(v, 0), PL - 6, cy(v) + 4, { a: "end", size: 10.5 }); }
      text("P/E this year against the group →", W - PR, H - 4, { a: "end", size: 11, fill: INK2 });
      text("↑ growth this year against the group, points", PL, 12, { size: 11, fill: INK2 });
      text(L ? "paid a premium and growing faster" : "", W - PR - 4, PT + 14, { a: "end", size: 11, fill: INK2, w: 650 });
      if (!L) text("at a discount and growing slower", PL + 6, H - PB - 8, { size: 11, fill: INK2, w: 650 });
      const full = steps.length, order = pts.slice().sort((p, q) => prog(p.r) - prog(q.r));
      const spots = new Map();
      for (const p of order) {
        const n = prog(p.r), done = n === full && clean(p.r), px = p.x < X[0] ? -1 : p.x > X[1] ? 1 : 0, py = p.y < Y[0] ? 1 : p.y > Y[1] ? -1 : 0;
        // a company beyond the edge sits on it with an arrowhead pointing out; companies sharing a spot are nudged apart
        const at = Math.round(cx(p.x)) + "," + Math.round(cy(p.y)), k = spots.get(at) || 0, nudge = k * 9;
        spots.set(at, k + 1);
        const X0 = cx(p.x) - (py ? (px > 0 ? nudge : -nudge) : 0), Y0 = cy(p.y) + (px && !py ? nudge : 0);
        const c = svgEl("circle", { cx: X0, cy: Y0, r: done ? 7 : 5 });
        if (px || py) { const h = svgEl("path", { d: "M-3.5,-7L3.5,-7L0,-12Z", transform: `translate(${X0},${Y0}) rotate(${Math.atan2(py, px) * 180 / Math.PI + 90})` }); h.style.fill = MUTED; svg.append(h); }
        c.style.fill = done ? (L ? UP : DOWN) : MUTED;
        c.style.fillOpacity = done ? "1" : n ? ".55" : ".3";
        c.style.stroke = "var(--surface)";
        c.setAttribute("stroke-width", 2);
        if (st.pick === p.r.sym) { c.style.stroke = INK; c.setAttribute("stroke-width", 2.5); }
        c.style.cursor = "pointer";
        const show = (e) => tooltip.show(ttRows(`${p.r.sym} · ${p.r.name}`, [
          { label: "P/E this year", color: INK, value: `${x1(p.r.o.pe1)} (${fmt.signed(p.x, 0, "%")} vs group)` },
          { label: "Growth this year", color: INK, value: `${g0(p.r.o.g1)} (${fmt.signed(p.y, 0)} pts)` },
          { label: "Growth next year", color: INK, value: g0(p.r.o.g2) },
          { label: "Size", color: INK, value: `${fmt.cap(p.r.cap)}${p.r.size ? ", " + p.r.size + " cap" : ""}` },
          ...(num(p.r.analysts) ? [{ label: "Analysts behind the estimates", color: INK, value: String(p.r.analysts) }] : []),
          { label: L ? "Long filters passed" : "Short filters passed", color: done ? (L ? UP : DOWN) : MUTED, value: `${n} of ${full}` }]), e.clientX, e.clientY);
        c.addEventListener("pointermove", show);
        c.addEventListener("pointerleave", () => tooltip.hide());
        c.addEventListener("click", () => { st.pick = st.pick === p.r.sym ? null : p.r.sym; refresh(); });
        svg.append(c);
        if (done || st.pick === p.r.sym) { const t = text(p.r.sym, X0 + (X0 > W - 70 ? -10 : 10), Y0 + 4, { a: X0 > W - 70 ? "end" : "start", size: 11.5, fill: INK, w: 700 }); t.style.paintOrder = "stroke"; t.style.stroke = "var(--surface)"; t.style.strokeWidth = "3px"; }
      }
      return svg;
    });
    const lg = el("div", "legend");
    const key = (label, color, op) => { const k = el("span", "key"), d = el("span", "isc-dot"); d.style.background = color; d.style.opacity = op; k.append(d, document.createTextNode(label)); return k; };
    lg.append(key(`passes every ${L ? "long" : "short"} filter`, L ? UP : DOWN, "1"), key("passes some", MUTED, ".6"), key("passes none", MUTED, ".3"), el("span", "key", `${num(a.pe1) && scr.withEst - pts.length ? `${scr.withEst - pts.length} without a P/E or this year’s growth (losses, estimates not in dollars, or no last-year figure) are in the table only. ` : ""}Points beyond the edges sit on them.`));
    card.append(lg);

    // ---- the table, ranked the way the group is first read: by what the market pays
    const cols = [
      { k: "rank", t: "#", title: "Rank by P/E this year: what the market pays most for comes first" },
      { k: "sym", t: "Company", txt: true },
      { k: "cap", t: "Size" },
      { k: "pe1", t: "P/E FY1" }, { k: "pe2", t: "P/E FY2" },
      { k: "g1", t: "Growth FY1" }, { k: "g2", t: "Growth FY2" },
      { k: "peg1", t: "PEG FY1" }, { k: "peg2", t: "PEG FY2" },
      { k: "profile", t: "Growth profile", txt: true },
      { k: "prog", t: L ? "Long filters" : "Short filters", txt: true, title: steps.map((s, i) => `${i + 1}. ${s[1]}`).join("\n") },
      { k: "act", t: "", txt: true },
    ];
    const val = (r, k) => (k === "sym" ? r.sym : k === "cap" ? r.cap : k === "prog" ? prog(r) : k === "rank" ? (r.rank ? r.rank.pe1 : null) : k === "profile" ? (L ? r.lp : r.sp) : r.o ? r.o[k] : null);
    let rows = scr.rows.slice();
    if (st.step !== null) rows = rows.filter((r) => r.o && prog(r) >= st.step);
    rows.sort((p, q) => {
      const x = val(p, st.key), y = val(q, st.key);
      if (typeof x === "string") return st.dir * x.localeCompare(y);
      return num(x) && num(y) ? st.dir * (x - y) : num(x) ? -1 : num(y) ? 1 : p.sym.localeCompare(q.sym);
    });
    const wrap = el("div", "table-scroll"), tb = el("table", "tw-table isc-table"), thead = el("thead"), hr = el("tr");
    for (const c of cols) {
      const th = el("th", c.txt ? "txt" : null, c.t + (st.key === c.k ? (st.dir < 0 ? " ↓" : " ↑") : ""));
      if (c.title) th.title = c.title;
      if (c.k !== "act") {
        th.dataset.k = "col " + c.k;
        const sort = () => { if (st.key === c.k) st.dir *= -1; else { st.key = c.k; st.dir = c.k === "sym" || c.k === "rank" || c.k === "profile" ? 1 : -1; } refresh(); };
        th.tabIndex = 0;
        th.setAttribute("aria-sort", st.key === c.k ? (st.dir < 0 ? "descending" : "ascending") : "none");
        if (st.key === c.k) th.classList.add("sorted");
        th.addEventListener("click", sort);
        th.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); sort(); } });
      } else th.style.cursor = "default";
      hr.append(th);
    }
    thead.append(hr);
    const body = el("tbody");
    // the yardstick row
    const avgRow = el("tr", "isc-avg");
    avgRow.style.cursor = "default";
    const word = scr.median ? "Group median" : "Group average";
    [["", 0], [word, 1], ["", 0], [x1(a.pe1), 0], [x1(a.pe2), 0], [g0(a.g1), 0], [g0(a.g2), 0], [num(a.peg1) ? a.peg1.toFixed(2) : "—", 0], [num(a.peg2) ? a.peg2.toFixed(2) : "—", 0], ["", 1], ["", 1], ["", 1]].forEach(([t, txt]) => avgRow.append(el("td", txt ? "txt" : null, t)));
    body.append(avgRow);
    // above or below the yardstick, shown with an arrow as well as a tint
    const cmp = (td, v, ref, pe) => { if (!num(v) || !num(ref)) return; if (!pe) v = Math.max(-TC.CAP_GROWTH, Math.min(TC.CAP_GROWTH, v)); const hi = pe ? v > ref * (1 + TC.FLAT_PE) : v > ref + TC.FLAT, lo = pe ? v < ref * (1 - TC.FLAT_PE) : v < ref - TC.FLAT; if (hi || lo) { td.append(el("span", "isc-mark " + (hi ? "hi" : "lo"), hi ? " ▲" : " ▼")); td.title = hi ? "above the group" : "below the group"; } };
    for (const r of rows) {
      const tr = el("tr", (r.out ? "out " : "") + (st.pick === r.sym ? "sel" : "")), o = r.o;
      tr.style.cursor = "default";
      const n = prog(r), nm = el("td", "txt");
      nm.append(el("span", "tk", r.sym), document.createTextNode(" "), el("span", "tk-name", r.name));
      if (r.out) nm.append(document.createTextNode(" "), el("span", "tw-chip", "left out of the " + (scr.median ? "median" : "average")));
      if (o && (o.small || o.flip1 || o.flip2)) { const d = el("span", "isc-mark", " †"); d.title = "Tiny earnings or a swing between profit and loss: its growth figures say little, and it can skew the group’s average."; nm.append(d); }
      const size = el("td", null, fmt.cap(r.cap));
      if (r.size) size.append(el("div", "cell-sub", r.size + " cap"));
      const pe1 = el("td", null, o ? x1(o.pe1) : "—"), pe2 = el("td", null, o ? x1(o.pe2) : "—"), g1 = el("td", null, o ? g0(o.g1) : "—"), g2 = el("td", null, o ? g0(o.g2) : "—");
      if (o) { cmp(pe1, o.pe1, a.pe1, true); cmp(pe2, o.pe2, a.pe2, true); cmp(g1, o.g1, a.g1); cmp(g2, o.g2, a.g2); }
      if (o && o.partial) g1.title = "Last year's EPS is missing, so this year's growth cannot be worked out. Its other figures still count in the group's averages.";
      if (!o) pe1.title = "No analyst estimates"; else if (!num(o.pe1)) pe1.title = r.cur !== "USD" ? `Estimates are in ${r.cur}` : "Loss-making: no P/E";
      const p = L ? r.lp : r.sp, prof = el("td", "txt", p ? TC.PROFILES[st.lens][p][0] : "—");
      if (p) { const kind = TC.PROFILES[st.lens][p][1]; if (kind === "fits") prof.classList.add("isc-fit"); else if (kind === "risky") prof.title = "A turnaround shape: higher risk"; }
      const dots = el("td", "txt");
      steps.forEach(([id, label], i) => {
        const key = `${st.lens}_${id}`, yes = r.checks[key], unk = !r.o || (r.unknown && r.unknown[key]);
        const d = el("span", "isc-tick " + (i < n ? "yes" : yes ? "later" : unk ? "unk" : "no"), i < n ? "✓" : yes ? "•" : unk ? "?" : "✗");
        d.title = `${i + 1}. ${label}: ${yes ? "yes" : unk ? "cannot be measured here" : "no"}`;
        dots.append(d);
      });
      if (n === steps.length && L && r.weak) dots.append(el("div", "cell-sub isc-warn", r.lp && [8, 9].includes(r.lp) ? "Turnaround: earnings fall this year" : "ahead of a weak group, or little growth of its own"));
      if (n === steps.length && r.odd) dots.append(el("div", "cell-sub isc-warn", "† tiny earnings or a swing between loss and profit"));
      if (n === steps.length && num(r.analysts) && r.analysts < 3) dots.append(el("div", "cell-sub isc-warn", `rests on ${r.analysts} analyst${r.analysts === 1 ? "" : "s"}`));
      if (n === steps.length) {
        const extra = L ? [[r.checks.peg, "PEG above 1 in both years"], [r.checks.faster, "growth speeding up"], [r.checks.peFalls, "its own P/E falls next year"]] : [[r.checks.peFalls === null ? null : !r.checks.peFalls, "its own P/E rises next year (earnings falling)"]];
        const good = extra.filter((x) => x[0] === true).map((x) => x[1]), not = extra.filter((x) => x[0] === false).map((x) => x[1]);
        dots.append(el("div", "cell-sub", [good.length ? "also: " + good.join(", ") : "", not.length ? "not: " + not.join(", ") : ""].filter(Boolean).join(" · ")));
      }
      const act = el("td", "txt"), box = el("div", "tw-rowacts");
      const keyOf = (b, k) => { b.dataset.k = k + " " + r.sym; return b; };
      if (api.inList(r.sym)) box.append(el("span", "meta", "in your list")); else box.append(keyOf(btn("+ Add to my list", () => api.add(r.sym)), "add"));
      if (o) {
        const lo = btn(r.out ? "Put back" : "Leave out", () => api.setGroup(scr.label, { ex: r.out ? set.ex.filter((x) => x !== r.sym) : [...set.ex, r.sym] }));
        lo.title = r.out ? "Count this company in the group’s figures again" : "See the group’s figures without this company, if its numbers skew them";
        box.append(keyOf(lo, "out"));
      }
      act.append(box);
      tr.append(el("td", null, r.rank && r.rank.pe1 ? String(r.rank.pe1) : "—"), nm, size, pe1, pe2, g1, g2, el("td", null, o && num(o.peg1) ? o.peg1.toFixed(2) : "—"), el("td", null, o && num(o.peg2) ? o.peg2.toFixed(2) : "—"), prof, dots, act);
      body.append(tr);
    }
    tb.append(thead, body);
    wrap.append(tb);
    card.append(wrap);
    if (!rows.length) card.append(el("p", "meta", "No company gets this far. Choose an earlier step, or the other lens."));

    // ---- how the yardstick is worked out
    const tools = el("div", "filter-row isc-tools");
    const medBtn = el("div", "tw-choice");
    medBtn.setAttribute("role", "group");
    medBtn.setAttribute("aria-label", "Compare each company with");
    for (const [v, t] of [[0, "Plain average"], [1, "Median"]]) { const b = btn(t, () => api.setGroup(scr.label, { med: v }), "ghost-btn"); b.setAttribute("aria-pressed", String(!!set.med === !!v)); b.dataset.k = "med " + v; medBtn.append(b); }
    tools.append(el("span", "meta", "Compare each company with the group’s"), medBtn);
    if (scr.excluded) tools.append(btn(`Put all ${scr.excluded} back`, () => api.setGroup(scr.label, { ex: [] })));
    card.append(tools);
    card.append(el("p", "meta", `This dashboard’s own lines: ${scr.median ? "" : `in the average, growth counts for at most ±${TC.CAP_GROWTH}%, a P/E for at most ${TC.CAP_PE} and a PEG for at most 10, and PEGs at or below zero are left out. `}Within 3% (P/E) or 2 points (growth) of the group counts as level with it. Marks: ✓ passed in order, • would pass but an earlier step did not, ✗ no, ? cannot be measured, ▲ ▼ above or below the group, † distorted growth.`));
    card.append(el("p", "tile-note", L
      ? "A premium P/E in both years is what the market pays up for; growth ahead of the group in both years is the usual reason. What survives is an outlier worth more work, not a trade: the reasons, the catalysts and the timing still have to be found. Use Leave out or Median when one company skews the group. Your choices here also apply in the trade workflow."
      : "A discount in both years is what the market has marked down; growth that is behind the group and turning down is the usual reason. Shorts are looked for among companies of $20B or more. What survives is an outlier worth more work, not a trade: is the business really worse, or is it a one-off or a plan? How far has it already fallen? Your choices here also apply in the trade workflow."));
    host.append(card);
  }

  return { mount, refresh, show: (industry) => { if (industry) { st.industry = industry; st.step = null; st.pick = null; remember(); refresh(); } } };
})();
