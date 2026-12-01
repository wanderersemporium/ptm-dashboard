/* Trade workflow — screens. Uses the helpers in app.js and the math in trade_calc.js.
   Trades are private: kept in a file on the Mac (localhost) or in this browser (public page). */
"use strict";

const TW = (() => {
  const { num } = TC;
  const STEPS = [
    { id: "fund", n: 1, name: "Fundamentals" },
    { id: "time", n: 2, name: "Timing" },
    { id: "struct", n: 3, name: "Trade structure" },
    { id: "risk", n: 4, name: "Risk management" },
  ];
  const stepNo = (id) => STEPS.findIndex((s) => s.id === id);
  const onMac = ["localhost", "127.0.0.1"].includes(location.hostname);
  const today = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
  /** The local calendar day of a moment in time. */
  const dayOf = (ms) => { const d = new Date(ms); return isNaN(d) ? "" : new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
  // Lists are redrawn under the pointer after each change, so the second half of a double click would
  // land on a different row or button. One change at a time, with a breath between.
  let lastAct = 0;
  const settled = () => { const n = performance.now(), ok = n - lastAct > 600; if (ok) lastAct = n; return ok; };
  const trim = (s) => (typeof s === "string" ? s.trim() : "");
  const pct = (v, d = 1) => (num(v) ? (v < 0 && +v.toFixed(d) !== 0 ? "−" : "") + Math.abs(v).toFixed(d) + "%" : "—");
  const usd = (v, d = 0) => (num(v) ? (v < 0 ? "−$" : "$") + Math.abs(v).toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: d }) : v === Infinity ? "not limited" : "—");
  const sgnUsd = (v, d = 0) => (num(v) ? (v > 0 ? "+" : "") + usd(v, d) : usd(v));
  const rTxt = (v) => (num(v) ? (Math.abs(v) < 0.005 ? "" : v > 0 ? "+" : "−") + Math.abs(v).toFixed(2) + "R" : "—");
  const signed = (v, d = 1, suf = "%") => (num(v) ? (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v).toFixed(d) + suf : "—");
  const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
  const inDays = (iso) => { const n = TC.days(today(), iso); return n === 0 ? "today" : n > 0 ? `in ${plural(n, "day")}` : `${plural(-n, "day")} ago`; };

  /* ================================ journal ================================ */

  const KEY = "ptm-trades", LOOKKEY = "ptm-lookups", BACKKEY = "ptm-trades-backup", SIDEKEY = "ptm-list";
  const empty = () => ({ v: 1, settings: { u: 0 }, trades: [], gone: {}, watch: {}, groups: {}, calls: [], checks: {}, view: { u: 0 }, surveys: {} });
  const CALLS = { long: "Net long", neutral: "Neutral", short: "Net short" };
  const J = { doc: empty(), rev: 0, where: "browser", state: "saved", detail: "", timer: null, saving: false, again: false };

  const isDate = (x) => typeof x === "string" && /^(19|20)\d\d-\d\d-\d\d$/.test(x) && !isNaN(Date.parse(x)) && new Date(Date.parse(x)).toISOString().slice(0, 10) === x;
  const isTicker = (x) => typeof x === "string" && /^[A-Z0-9][A-Z0-9.\-]{0,9}$/.test(x);
  const RULES = ["account", "riskPct", "posPct", "heatPct", "maxOpen", "sectorPct", "grossPct", "netMin", "netMax", "minRR", "reviewDays"];

  /** Accept only what the screens can show. Anything malformed is dropped, not trusted:
   *  backups are files that anyone could have edited. */
  function sane(doc) {
    const d = empty();
    const obj = (x) => (x && typeof x === "object" && !Array.isArray(x) ? x : {});
    const arr = (x) => (Array.isArray(x) ? x : []);
    const txt = (x) => (typeof x === "string" ? x : "");
    const amount = (x, lo = 0) => (num(x) && x > lo && x < 1e12 ? x : undefined);
    const stamp = (x) => (num(x) && x > 0 ? Math.min(x, Date.now() + 86400000) : 1);   // nothing from the far future can win every merge
    // per-field stamps of the checklist's records: only known fields, only real times
    const stampsOf = (r, fields) => { const s = {}; for (const f of fields) { const v = obj(obj(r).s)[f]; if (num(v) && v > 0) s[f] = stamp(v); } return Object.keys(s).length ? { s } : {}; };
    const bag = (o, spec) => { const out = {}; for (const [k, f] of Object.entries(spec)) { const v = f(obj(o)[k]); if (v !== undefined && v !== "") out[k] = v; } return out; };
    const day = (x) => (isDate(x) ? x : undefined);
    const flag = (x) => (x === true ? true : undefined);
    const stepId = (x) => (["fund", "time", "struct", "risk"].includes(x) ? x : undefined);
    const plan = { entry: amount, stop: amount, target: amount, by: day };
    const viewOf = (v) => { const out = {}; for (const [k, ok] of Object.entries(TC.VIEW)) if (ok.includes(obj(v)[k])) out[k] = obj(v)[k]; if (txt(obj(v).undo)) out.undo = txt(v.undo).slice(0, 400); return out; };
    const readsOf = (r) => { const out = {}; for (const [k, x] of Object.entries(obj(r))) if (Object.hasOwn(TC.CHECKS, k) && Object.hasOwn(TC.CHECKS[k].reads, x)) out[k] = x; return out; };
    doc = obj(doc);
    d.settings = { u: num(obj(doc.settings).u) ? stamp(doc.settings.u) : 0 };
    for (const k of RULES) { const v = obj(doc.settings)[k]; if (num(v) && Math.abs(v) < 1e12) d.settings[k] = v; }
    for (const [k, v] of Object.entries(obj(doc.gone))) if (num(v)) d.gone[k] = stamp(v);
    for (const [k, w] of Object.entries(obj(doc.watch))) if (isTicker(k) && w && typeof w === "object" && num(w.u)) d.watch[k] = { u: stamp(w.u), on: w.on ? 1 : 0, ...(txt(w.n) ? { n: txt(w.n).slice(0, 60) } : {}) };
    const seen = new Set();
    for (const c of arr(doc.calls).map(obj)) {
      if (!num(c.u) || c.u <= 0 || c.u > 1e14 || seen.has(c.u) || !Object.hasOwn(CALLS, c.v) || !isDate(c.d)) continue;
      seen.add(c.u);
      const held = { ...viewOf(c.view) }, reads = readsOf(obj(c.view).reads);
      if (Object.keys(reads).length) held.reads = reads;
      d.calls.push({ u: c.u, d: c.d, v: c.v, ...(txt(c.note) ? { note: txt(c.note).slice(0, 400) } : {}), ...(num(c.tide) ? { tide: c.tide } : {}), ...(Object.keys(held).length ? { view: held } : {}), ...(c.x ? { x: 1 } : {}) });
    }
    for (const [k, c] of Object.entries(obj(doc.checks))) {
      if (!Object.hasOwn(TC.CHECKS, k) || !c || typeof c !== "object" || !num(c.u) || !isDate(c.d)) continue;
      d.checks[k] = { u: stamp(c.u), d: c.d, ...(Object.hasOwn(TC.CHECKS[k].reads, c.read) ? { read: c.read } : {}), ...(txt(c.note) ? { note: txt(c.note).slice(0, 400) } : {}), ...stampsOf(c, TC.CHECK_FIELDS) };
    }
    if (num(obj(doc.view).u)) d.view = { u: doc.view.u > 0 ? stamp(doc.view.u) : 0, ...viewOf(doc.view), ...stampsOf(doc.view, TC.VIEW_FIELDS) };
    for (const [kind, fields] of Object.entries(TC.SURVEYS)) {
      const months = {};
      for (const [m, row] of Object.entries(obj(obj(doc.surveys)[kind])).sort().slice(-TC.SURVEY_MONTHS)) {
        if (!/^(19|20)\d\d-(0[1-9]|1[0-2])$/.test(m) || !row || typeof row !== "object" || !num(row.u)) continue;
        months[m] = { u: stamp(row.u), ...stampsOf(row, fields) };            // a month with no figures left is a deletion, and is kept as one
        for (const f of fields) if (num(row[f]) && row[f] >= 0 && row[f] <= TC.SURVEY_MAX) months[m][f] = row[f];
      }
      if (Object.keys(months).length) d.surveys[kind] = months;
    }
    d.calls.sort((p, q) => p.u - q.u);
    d.calls = d.calls.slice(-400);
    for (const [k, g] of Object.entries(obj(doc.groups))) {
      if (!k || k.length > 80 || !g || typeof g !== "object" || !num(g.u)) continue;
      d.groups[k] = { u: stamp(g.u), med: g.med ? 1 : 0, ex: [...new Set(arr(g.ex).filter(isTicker))].slice(0, TC.MAX_LEFT_OUT) };
    }
    for (const t of arr(doc.trades)) {
      if (!t || typeof t !== "object" || !/^[a-z0-9_]{1,40}$/i.test(txt(t.id)) || !isTicker(t.ticker)) continue;
      const legs = arr(t.legs).map(obj).filter((l) => (l.side === 1 || l.side === -1) && (l.k === "stock" || ((l.k === "call" || l.k === "put") && amount(l.strike) && isDate(l.expiry))))
        .map((l) => (l.k === "stock" ? { k: l.k, side: l.side } : { k: l.k, side: l.side, strike: l.strike, expiry: l.expiry }));
      const fills = arr(t.fills).map(obj).filter((f) => (f.t === "open" || f.t === "close") && amount(f.qty) && isDate(f.date) && Array.isArray(f.px) && f.px.length === legs.length && f.px.every((x) => amount(x, -1e-9) !== undefined))
        .map((f) => ({ t: f.t, date: f.date, qty: f.qty, px: f.px.slice(), fee: amount(f.fee) || 0 }));
      let step = ["fund", "time", "struct", "risk", "live", "closed", "dropped"].includes(t.step) ? t.step : "fund";
      const o = {
        id: t.id, u: stamp(t.u), created: isDate(txt(t.created).slice(0, 10)) ? t.created : "2000-01-01T00:00:00Z", ticker: t.ticker, name: txt(t.name), sector: txt(t.sector),
        dir: t.dir === "long" || t.dir === "short" ? t.dir : null, mode: t.mode === "real" || t.mode === "paper" ? t.mode : null,
        fund: bag(t.fund, { thesis: txt, edge: txt, wrong: txt, risks: txt, sources: txt, macroOk: flag, microOk: flag, conviction: (x) => ([1, 2, 3, 4, 5].includes(x) ? x : undefined), beat: txt, divCut: (x) => (["yes", "no"].includes(x) ? x : undefined), phase: (x) => ([1, 2, 3, 4, 5].includes(x) ? x : undefined), cause: (x) => (["business", "oneoff", "invest", "unsure"].includes(x) ? x : undefined) }),
        time: bag(t.time, { ...plan, note: txt, go: (x) => (["now", "wait"].includes(x) ? x : undefined), trigger: txt }),
        struct: { catalysts: arr(obj(t.struct).catalysts).map(obj).filter((c) => isDate(c.d) && txt(c.name)).map((c) => ({ d: c.d, name: c.name, src: txt(c.src) })),
          ...bag(t.struct, { noCat: txt, kind: (x) => (typeof x === "string" && Object.hasOwn(TC.STRUCTURES, x) ? x : undefined), x: day, k1: amount, k2: amount }) },
        size: bag(t.size, { qty: amount, override: txt }), exit: bag(t.exit, { reason: txt, lesson: txt, followed: flag }), legs, fills,
        skips: arr(t.skips).map(obj).filter((x) => stepId(x.step)).map((x) => ({ step: x.step, why: txt(x.why), date: day(x.date) || "" })),
        notes: arr(t.notes).map(obj).filter((n) => isDate(n.date) && txt(n.text)).map((n) => ({ date: n.date, text: n.text })),
        ...bag(t, { theme: (x) => (typeof x === "string" ? x.slice(0, 40) : undefined), stopNow: amount, targetNow: amount, risk0: amount, byNow: day, imported: flag, dropWhy: txt, dropFrom: stepId }),
      };
      const q = {};
      for (const [k, v] of Object.entries(obj(obj(t.struct).q))) if (amount(v)) q[k] = v;
      if (Object.keys(q).length) o.struct.q = q;
      if (t.plan0) o.plan0 = bag(t.plan0, plan);
      if (obj(t.mark).px && isDate(t.mark.date) && Array.isArray(t.mark.px) && t.mark.px.length === legs.length && t.mark.px.every((x) => amount(x, -1e-9) !== undefined)) o.mark = { px: t.mark.px.slice(), date: t.mark.date };
      const broke = arr(t.broke).filter((x) => txt(x));
      if (broke.length) o.broke = broke;
      if (t.regime) o.regime = bag(t.regime, { call: (x) => (Object.hasOwn(CALLS, x) ? x : undefined), tide: (x) => (num(x) ? x : undefined), stress: (x) => (num(x) ? x : undefined) });
      if (obj(t.fund).snap) { const n = obj(t.fund.snap); o.fund.snap = { ...bag(n, { date: day, bias: txt, profile: txt, yard: (x) => (typeof x === "string" ? x.slice(0, 160) : undefined), call: (x) => (Object.hasOwn(CALLS, x) ? x : undefined), tide: (x) => (num(x) ? x : undefined), stress: (x) => (num(x) ? x : undefined) }), macro: bag(n.macro, { for: (x) => (num(x) ? x : undefined), against: (x) => (num(x) ? x : undefined), neutral: (x) => (num(x) ? x : undefined) }), micro: bag(n.micro, { for: (x) => (num(x) ? x : undefined), against: (x) => (num(x) ? x : undefined), neutral: (x) => (num(x) ? x : undefined) }) }; }
      if (step === "live" || step === "closed") {
        const left = TC.openQty(o);
        if (!legs.length || !fills.some((f) => f.t === "open") || !o.dir || !o.mode || left < -1e-9) step = "fund";   // not a usable position record
        else step = left > 1e-9 ? "live" : "closed";
      }
      d.trades.push({ ...o, step });
    }
    return d;
  }

  const readLocal = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } };
  function writeLocal(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } }

  const side = () => { const o = readLocal(SIDEKEY); return sane({ trades: [], ...(o && typeof o === "object" && !Array.isArray(o) ? o : {}) }); };
  const keepSide = () => writeLocal(SIDEKEY, J.doc);
  async function loadJournal() {
    J.doc = TC.merge(side(), sane(readLocal(KEY)));        // an older page may have rewritten the journal without the newer parts; on a tie the side copy stands
    if (!onMac) return;
    try {
      const r = await fetch("/journal", { cache: "no-store" });
      if (r.status === 404) return;                       // a plain file server: browser storage only
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || "HTTP " + r.status);
      J.where = "mac";
      adopt(j);
    } catch (e) {
      J.where = "mac";
      J.state = "error";
      J.detail = "Your saved trades could not be read from the Mac, so nothing will be saved over them. " + String(e.message || e);
      J.rev = null;                                       // blocks saving
    }
  }

  /** Switch to a merged journal without replacing the records the screen is editing: fields
   *  hold on to their record, so a swapped-in copy would silently swallow what is typed next. */
  function install(doc) {
    const mine = new Map(J.doc.trades.map((t) => [t.id, t]));
    doc.trades = doc.trades.map((t) => {
      const o = mine.get(t.id);
      if (o && o !== t && o.u !== t.u) overwrite(o, t);
      return o || t;
    });
    if (doc.settings !== J.doc.settings) { if ((doc.settings.u || 0) !== (J.doc.settings.u || 0)) overwrite(J.doc.settings, doc.settings); doc.settings = J.doc.settings; }
    J.doc = doc;
  }
  function overwrite(o, src) {
    const plain = (x) => x && typeof x === "object" && !Array.isArray(x);
    for (const k of Object.keys(o)) if (!Object.hasOwn(src, k)) delete o[k];
    for (const [k, v] of Object.entries(src)) if (plain(v) && plain(o[k])) overwrite(o[k], v); else o[k] = v;
  }

  /** Take in the Mac's copy. Anything only this browser has is added to it. */
  function adopt(j) {
    const theirs = sane(j.doc);
    const before = JSON.stringify(theirs);
    install(TC.merge(theirs, J.doc));
    J.rev = j.rev;
    writeLocal(KEY, J.doc);
    const mine = JSON.stringify(TC.merge(theirs, empty()));
    J.state = "saved";
    if (JSON.stringify(J.doc) !== mine && before !== JSON.stringify(J.doc)) save();
  }

  function save() {
    if (J.where !== "mac") install(TC.merge(TC.merge(J.doc, sane(readLocal(KEY))), side()));   // another tab may have saved since
    const ok = writeLocal(KEY, J.doc);
    keepSide();
    if (J.where !== "mac") {
      if (ok && navigator.storage && navigator.storage.persist && !J.asked) { J.asked = true; navigator.storage.persist().catch(() => {}); }   // ask the browser not to clear it
      J.state = ok ? "saved" : "error";
      J.detail = ok ? "" : "This browser is not allowing the page to save. Download a backup before closing it.";
      showStatus();
      return;
    }
    if (J.rev === null) { showStatus(); return; }
    J.state = "saving";
    showStatus();
    clearTimeout(J.timer);
    J.timer = setTimeout(push, 500);
  }

  async function push() {
    if (J.saving) { J.again = true; return; }
    J.saving = true;
    try {
      for (let i = 0; i < 4; i++) {
        const sent = JSON.stringify({ baseRev: J.rev, doc: J.doc });
        const r = await fetch("/journal", { method: "POST", headers: { "Content-Type": "application/json", "X-PTM": "1" }, body: sent });
        const j = await r.json();
        if (r.status === 409) { install(TC.merge(sane(j.doc), J.doc)); J.rev = j.rev; writeLocal(KEY, J.doc); listChanged(); continue; }
        if (!r.ok) throw new Error(j.error || "HTTP " + r.status);
        J.rev = j.rev;
        J.state = "saved"; J.detail = "";
        break;
      }
    } catch (e) {
      J.state = "error";
      J.detail = "Not saved to the Mac yet (kept in this browser, trying again). " + String(e.message || e);
      J.timer = setTimeout(push, 10000);
    }
    J.saving = false;
    if (J.again) { J.again = false; push(); }
    showStatus();
  }

  const touch = (t) => { t.u = Math.max(Date.now(), (t.u || 0) + 1); save(); };
  const get = (id) => J.doc.trades.find((t) => t.id === id) || null;
  const rules = () => J.doc.settings;

  /* ================================ market data ================================ */

  let LOOK = readLocal(LOOKKEY);
  if (!LOOK || typeof LOOK !== "object" || Array.isArray(LOOK)) LOOK = {};
  const cleaned = new WeakMap();      // raw block -> checked block, so the checking runs once per download
  const once = (raw, fn) => { if (!raw || typeof raw !== "object") return null; if (!cleaned.has(raw)) cleaned.set(raw, fn(raw)); return cleaned.get(raw); };
  const universe = () => (CURRENT ? once(CURRENT.universe, TC.cleanUniverse) : null);
  /** A comparison group from the market file, with your own choices for it: companies you left out
   *  of its averages, and the median instead of the average. Stored under the name the group goes by. */
  function groupFor(industry, sector) {
    const u = universe();
    if (!u) return null;
    const first = TC.universeGroup(u, industry, sector), set = first && Object.hasOwn(J.doc.groups, first.label) ? J.doc.groups[first.label] : null;
    return set && (set.med || set.ex.length) ? TC.universeGroup(u, industry, sector, set) : first;
  }
  /* ---- your macro call: the bias is a judgment, recorded with its date. A log, newest last. ---- */
  const calls = () => J.doc.calls.filter((c) => !c.x);
  const call = () => { const c = calls(); return c.length ? c[c.length - 1] : null; };
  function setCall(v, note) {
    if (!Object.hasOwn(CALLS, v) || replaying()) return;
    const last = J.doc.calls.length ? J.doc.calls[J.doc.calls.length - 1].u : 0;
    // what you saw and expected that day is frozen with the call
    const { u: _, s: __, ...held } = J.doc.view, reads = {};
    for (const [k, c] of Object.entries(J.doc.checks)) if (c.read) reads[k] = c.read;
    const view = { ...held, ...(Object.keys(reads).length ? { reads } : {}) };
    J.doc.calls.push({ u: Math.max(Date.now(), last + 1), d: today(), v, ...(trim(note) ? { note: trim(note).slice(0, 400) } : {}), ...(CURRENT && CURRENT.tide && num(CURRENT.tide.score) ? { tide: CURRENT.tide.score } : {}), ...(Object.keys(view).length ? { view } : {}) });
    save();
    listChanged();
  }
  function withdrawCall(u) { if (replaying()) return; const c = J.doc.calls.find((x) => x.u === u); if (c) { c.x = 1; save(); listChanged(); } }
  /** The unbroken run the current call belongs to: when the lean began, its latest reason, and when it was last confirmed. */
  function callRun() {
    const all = calls();
    if (!all.length) return null;
    const last = all[all.length - 1];
    let i = all.length - 1;
    while (i > 0 && all[i - 1].v === last.v) i--;
    const noted = all.slice(i).filter((c) => c.note).pop();
    return { v: last.v, since: all[i].d, note: noted ? noted.note : "", days: TC.days(last.d, today()) };
  }
  const callText = () => { const c = call(); return c ? `${CALLS[c.v]}, set ${c.d} (${inDays(c.d)})` : "not recorded yet"; };

  /* ---- the macro checklist: what you looked at, how you read it, and the survey figures you entered. Private. ---- */
  const replaying = () => typeof CURRENT_HIST !== "undefined" && CURRENT_HIST !== null;      // looking at the past: nothing is recorded
  const looked = (id) => (Object.hasOwn(J.doc.checks, id) ? J.doc.checks[id] : null);
  /** A record with some of its fields changed, each stamped so that another window's changes to the others survive. */
  function changed(old, next, fields) {
    const u = Math.max(Date.now(), ((old && old.u) || 0) + 1), s = {}, out = { u };
    for (const f of fields) {
      const same = old && old[f] === next[f] && (old[f] !== undefined || next[f] === undefined), t = same ? TC.fieldStamp(old, f) : u;
      if (next[f] !== undefined) out[f] = next[f];
      if ((old || next[f] !== undefined) && t) s[f] = t;
    }
    return { ...out, ...(Object.keys(s).length ? { s } : {}) };
  }
  /** Record that a row was looked at today, optionally with a read or a note. */
  function setCheck(id, patch = {}) {
    if (!Object.hasOwn(TC.CHECKS, id) || replaying()) return;
    const old = looked(id), next = { ...(old || {}), ...patch };
    if (!next.read || !Object.hasOwn(TC.CHECKS[id].reads, next.read)) delete next.read;
    if (trim(next.note)) next.note = trim(next.note).slice(0, 400); else delete next.note;
    J.doc.checks[id] = { ...changed(old, next, TC.CHECK_FIELDS), d: today() };
    save();
    macroChanged();
  }
  function setView(patch) {
    if (replaying()) return;
    const old = J.doc.view, next = { ...old, ...patch };
    for (const [k, ok] of Object.entries(TC.VIEW)) if (!ok.includes(next[k])) delete next[k];
    if (trim(next.undo)) next.undo = trim(next.undo).slice(0, 400); else delete next.undo;
    J.doc.view = changed(old, next, TC.VIEW_FIELDS);
    save();
    macroChanged();
  }
  const survey = (kind) => (Object.hasOwn(J.doc.surveys, kind) ? J.doc.surveys[kind] : {});
  /** Store one or many months of a survey: [[month, {field: number}]]. With add, figures not given keep what was
   *  stored; without it the month becomes exactly what is given (nothing: removed). Returns how many were stored. */
  function setSurvey(kind, rows, add) {
    if (!Object.hasOwn(TC.SURVEYS, kind) || replaying()) return 0;
    const store = J.doc.surveys[kind] || (J.doc.surveys[kind] = {});
    let n = 0;
    for (const [m, vals] of rows) {
      if (!/^(19|20)\d\d-(0[1-9]|1[0-2])$/.test(m)) continue;
      const old = store[m], next = {};
      for (const f of TC.SURVEYS[kind]) { const v = num(vals[f]) ? vals[f] : add && old ? old[f] : undefined; if (num(v) && v >= 0 && v <= TC.SURVEY_MAX) next[f] = v; }
      store[m] = changed(old, next, TC.SURVEYS[kind]);
      n++;
    }
    if (n) { save(); macroChanged(true); }
    return n;
  }
  function macroChanged(data) { try { if (typeof MACRO !== "undefined") MACRO.changed(!!data); } catch (e) { /* the checklist is not on the page */ } }

  const groupSet = (label) => (Object.hasOwn(J.doc.groups, label) ? J.doc.groups[label] : { u: 0, med: 0, ex: [] });
  function setGroup(label, patch) {
    if (!label || label.length > 80) return;
    const old = groupSet(label);
    J.doc.groups[label] = { u: Math.max(Date.now(), (old.u || 0) + 1), med: (patch.med ?? old.med) ? 1 : 0, ex: [...new Set((patch.ex ?? old.ex).filter(isTicker))].slice(0, TC.MAX_LEFT_OUT) };
    save();
    listChanged();
  }

  /* ---- your list: the tickers you have added. Until you change it, it is the published starting list. ---- */
  // the starting list is named in the data; an older file has only the companies whose facts loaded
  const published = () => (CURRENT && Array.isArray(CURRENT.list) ? CURRENT.list : ((CURRENT && CURRENT.stocks) || []).map((x) => x && x.ticker)).filter(isTicker);
  const hasOwnList = () => Object.keys(J.doc.watch).length > 0;
  function myList() {
    if (!hasOwnList()) return published();
    return Object.entries(J.doc.watch).filter(([, w]) => w.on).sort((a, b) => a[1].u - b[1].u).map(([k]) => k);
  }
  function setListed(tk, on) {
    const now = Date.now();
    // The first change makes the starting list yours. The copied entries get the lowest possible stamps,
    // so a real add or remove made on any device always wins over them when copies are merged.
    if (!hasOwnList()) published().forEach((x, i) => { J.doc.watch[x] = { u: 1 + i, on: 1 }; });
    const name = identity(tk).name;
    J.doc.watch[tk] = { u: Math.max(now, ((J.doc.watch[tk] || {}).u || 0) + 1), on: on ? 1 : 0, ...(name ? { n: name.slice(0, 60) } : {}) };
    save();
    listChanged();
  }
  /** Your list or its data changed: refresh whatever is showing it. */
  function listChanged() {
    if (typeof renderScreen === "function" && CURRENT) renderScreen(CURRENT);      // also redraws the industry screen
    if (typeof renderCall === "function" && CURRENT) renderCall(CURRENT);
    macroChanged(true);
    if (R.view === "opp" && opp.redraw) opp.redraw();
  }
  function pegOne(k) {
    const f = k && k.m.fund, e = f && f.eps;
    return e && (!e.cur || e.cur === "USD") ? TC.pegPrice(TC.ownNumbers(e, k.spot, true)) : null;
  }
  /** Your list as the Research screen shows it: each company's own figures, with growth measured
   *  from its last reported fiscal year, beside the averages of its group. */
  function research() {
    return myList().map((tk) => {
      const k = market(tk), st = stockRow(tk), id = identity(tk), f = k ? k.m.fund : null, equity = !(f && f.equity === false);
      const c = k && equity ? SHOW.context(tk, "long", k, st, peersOf(tk, k), null) : null, o = c ? c.o : null, s = c ? c.s : null;
      const mean = (q) => (s && s[q] && num(s[q].mean) ? s[q].mean : null), v = (q) => (o && num(o[q]) ? o[q] : null);
      const lp = c && c.ready ? c.profile : null, sp = c && c.ready ? TC.shortProfile(o, { g1: mean("g1"), g2: mean("g2") }) : null;
      const kind = (d, p) => (p ? TC.PROFILES[d][p][1] : null);
      const weak = kind("long", lp) === "fits" && TC.weakGrowth(o, { g1: mean("g1"), g2: mean("g2") });
      const fit = kind("long", lp) === "fits" ? (weak ? "weak" : "long") : kind("short", sp) === "fits" ? "short" : c && c.turn ? "turn" : lp ? "none" : null;
      // the two tests that sit beside growth: what the market pays against the group in both years, and size
      const hi = (a, b) => num(a) && num(b) && a > b * (1 + TC.FLAT_PE), lo = (a, b) => num(a) && num(b) && a < b * (1 - TC.FLAT_PE);
      const peOk = !o || ![o.pe1, o.pe2, mean("pe1"), mean("pe2")].every(num) ? null : fit === "short" ? lo(o.pe1, mean("pe1")) && lo(o.pe2, mean("pe2")) : hi(o.pe1, mean("pe1")) && hi(o.pe2, mean("pe2"));
      const price = k ? k.spot : st && num(st.price) ? st.price : null, cap = (f && f.mcap) || (st && num(st.marketCap) ? st.marketCap : null);
      const rel = (a, b) => (num(a) && num(b) && b > 0 ? (a / b - 1) * 100 : null), diff = (a, b) => (num(a) && num(b) ? a - b : null);
      let spark = st && st.spark && Array.isArray(st.spark.values) && st.spark.values.length > 1 ? st.spark : null;
      if (!spark && k && k.days.length === k.m.closes.length) {
        const pts = k.days.map((d, i) => [d, k.m.closes[i]]).filter((p) => num(p[1])).slice(-252).filter((_, i, a) => (a.length - 1 - i) % 5 === 0);
        if (pts.length > 10) spark = { dates: pts.map((p) => p[0]), values: pts.map((p) => p[1]) };
      }
      const flags = equity && st && Array.isArray(st.balanceSheetFlags) ? st.balanceSheetFlags : null, e = f && f.eps;
      return { ticker: tk, name: id.name, sector: id.sector, industry: (f && f.industry) || (st && st.industry) || "", equity, hasData: !!k, lite: !k || k.m.lite, busy: LK.busy.has(tk), failed: LK.failed.get(tk) || false,
        cap, capClass: TC.capClass(cap), price, cur: e && e.cur && e.cur !== "USD" ? e.cur : null, fye: e ? e.fye : null, analysts: e && e.fy1 ? e.fy1.n : null, ltg: e && num(e.ltg) ? e.ltg * 100 : null,
        e0: v("e0"), e1: v("e1"), e2: v("e2"), g1: v("g1"), g2: v("g2"), pe1: v("pe1"), pe2: v("pe2"), peg1: v("peg1"), peg2: v("peg2"), small: !!(o && (o.small || o.flip1 || o.flip2 || (num(o.g1) && o.g1 < 0 && num(o.g2) && o.g2 > 0))), flip: !!(o && (o.flip1 || o.flip2)),
        group: s ? { label: s.label, kind: s.kind, use: s.use, n: s.rows.length, g1: mean("g1"), g2: mean("g2"), pe1: mean("pe1"), pe2: mean("pe2"), peg1: mean("peg1"), peg2: mean("peg2") } : null,
        peRel: rel(v("pe1"), mean("pe1")), pe2Rel: rel(v("pe2"), mean("pe2")), g1Rel: diff(v("g1"), mean("g1")), g2Rel: diff(v("g2"), mean("g2")),
        pegP: c ? c.pegP : null, pegUp: c ? rel(c.pegP, price) : null, pegOk: TC.pegUsable(o), lp, sp, fit, peOk,
        sizeOk: !num(cap) ? null : fit === "short" ? cap >= TC.SHORT_CAP : cap >= TC.LONG_CAP[0] && cap <= TC.LONG_CAP[1],
        fitText: fit === "short" ? TC.PROFILES.short[sp][0] : lp ? TC.PROFILES.long[lp][0] : "",
        st, flags, trap: !!(c && c.trap), fall: c && c.slide ? c.slide.worst : null, drop: c && c.slide ? c.slide.drop : null, hold: c ? c.hold : null, fy: c ? c.fy : null, spark, target: f && f.target ? f.target : null,
        guide: c && c.guide[0] ? { text: c.guideOld ? "the last on file is old; a newer release has not been read" : SHOW.guideHead(c.guide[0]), filed: f.guidance.filed, url: f.guidance.url }
          : f && f.guidance && f.guidance.status === "none_found" ? { text: "none found by this program in its latest release", filed: f.guidance.filed, url: f.guidance.url } : null };
    });
  }

  function market(ticker) {
    const tr = CURRENT && CURRENT.trade, own = Object.hasOwn(LOOK, ticker) ? LOOK[ticker] : null, at = (x) => (x && TC.isIso(x.asOf) ? x.asOf : "");
    let raw = tr && tr.tickers && Object.hasOwn(tr.tickers, ticker) ? tr.tickers[ticker] : null, days = tr ? tr.days : null;
    if (own && own.trade && (!raw || at(own.trade) > at(raw))) { raw = own.trade; days = own.days; }
    let m = once(raw, TC.cleanMarket);
    if (!m) {            // not in the detailed data: use the basics from the whole-market file
      const u = universe(), r = u && u.by.get(ticker);
      m = r ? once(r, (x) => TC.liteMarket(x, TC.isIso((u.fetchedAt || "").slice(0, 10)) ? u.fetchedAt.slice(0, 10) : "")) : null;
      days = null;
    }
    if (!m) return null;
    return { m, days: (Array.isArray(days) ? days : []).filter(TC.isIso), rate: tr && num(tr.rate) ? tr.rate : 0.04, vol: m.vol, today: today(), spot: m.price };
  }
  function stockRow(ticker) {
    const d = CURRENT || {};
    return (d.stocks || []).find((s) => s.ticker === ticker) || (d.extraStocks || []).find((s) => s.ticker === ticker) ||
      (Object.hasOwn(LOOK, ticker) && LOOK[ticker] && LOOK[ticker].stock) || null;
  }
  /** Name and sector from wherever this page knows them. */
  function identity(ticker) {
    const st = stockRow(ticker), k = market(ticker), f = k && k.m.fund;
    const w = Object.hasOwn(J.doc.watch, ticker) ? J.doc.watch[ticker] : null;
    return { name: (st && st.name) || (f && f.name) || SYMNAME.get(ticker) || (w && w.n) || "", sector: (st && st.sector) || (f && f.sector) || "" };
  }
  /** Typical (one standard deviation) percent move by a date, and where the volatility came from. */
  function moveBy(ticker, iso) {
    const k = market(ticker);
    if (!k) return null;
    const n = TC.days(today(), iso);
    const q = k.vol ? TC.volAt(k.vol, k.vol.spot, iso, today()) : null;
    const v = q ? q.v * 100 : k.m.rv60;
    const mv = TC.typicalMove(v, n);
    return num(mv) ? { pct: mv, src: q ? "option prices" : "recent movement" } : null;
  }
  const iv30 = (k) => { const q = k && k.vol ? TC.volAt(k.vol, k.vol.spot, TC.addDays(today(), 30), today()) : null; return q ? q.v * 100 : null; };
  const avgMove = (m) => (m.earnings && m.earnings.past.length ? m.earnings.past.reduce((a, p) => a + Math.abs(p.move), 0) / m.earnings.past.length : null);

  function aligned(a, b) {
    const x = market(a), y = market(b);
    if (!x || !y) return [null, null];
    if (x.days === y.days) return [x.m.closes, y.m.closes];
    const my = new Map(y.days.map((d, i) => [d, y.m.closes[i]]));
    return [x.m.closes, x.days.map((d) => my.get(d) ?? null)];
  }

  /** Per-share price of each leg: the user's own mark when newer, else live price / model. */
  function marksFor(t) {
    const k = market(t.ticker);
    const own = t.mark && Array.isArray(t.mark.px) && t.mark.px.length === t.legs.length && t.mark.px.every(num) ? t.mark : null;
    if (k && !(own && own.date >= k.m.asOf)) {
      const px = t.legs.map((l) => { const v = TC.legValue(l, k.spot, today(), k); return v ? v.px : null; });
      if (px.every(num)) return { px, date: k.m.asOf, src: t.legs.some((l) => l.k !== "stock") ? "model" : "market" };
    }
    return own ? { px: own.px, date: own.date, src: "your price" } : null;
  }
  function exposureOf(t, qty, legs = t.legs) {
    const k = market(t.ticker);
    const own = t.mark && t.mark.px && legs[0] && legs[0].k === "stock" ? t.mark.px[0] : null;
    const S = k ? k.spot : own;
    let usdExp = null;
    if (num(S)) {
      const v = legs.every((l) => l.k === "stock") ? { delta: legs.reduce((a, l) => a + l.side, 0) } : k ? TC.unitValue(legs, S, today(), k) : null;
      if (v) usdExp = qty * v.delta * S;
    }
    if (!num(usdExp)) {        // no price here: use what was paid so the position still counts
      const a = TC.avgPx(t, "open");
      usdExp = a ? qty * TC.unitAt(legs, a) * (legs[0].k === "stock" || t.dir === "long" ? 1 : -1) : 0;
    }
    const f = k ? k.m.fund : null, row = universe() ? universe().by.get(t.ticker) : null;
    return { ticker: t.ticker, dir: t.dir, sector: t.sector || "Unknown", industry: (f && f.industry) || (row && row.industry) || null, cap: (f && f.mcap) || (row && row.cap) || null, profile: t.fund.snap ? t.fund.snap.profile : null, theme: t.theme || "", usd: usdExp, beta: k ? k.m.beta : null };
  }
  function peersOf(ticker, k) {
    const key = k && k.m.fund && k.m.fund.industry, tr = CURRENT && CURRENT.trade, own = Object.hasOwn(LOOK, ticker) ? LOOK[ticker] : null;
    const g = k && k.m.fund ? groupFor(k.m.fund.industry, k.m.fund.sector) : null;   // the whole market, when this page has it
    if (g) return g;
    const from = (p) => (p && typeof p === "object" && Object.hasOwn(p, key) ? once(p[key], TC.cleanPeers) : null);
    return key ? from(tr && tr.peers) || from(own && own.peers) : null;
  }
  const live = (mode) => J.doc.trades.filter((t) => t.step === "live" && (!mode || mode === "all" || t.mode === mode));
  const ideas = () => J.doc.trades.filter((t) => stepNo(t.step) >= 0);
  function portfolio(mode, extra) {
    const ps = live(mode).map((t) => ({ ...exposureOf(t, TC.openQty(t)), risk: TC.openRisk(t) }));
    return TC.exposures(extra ? [...ps, extra] : ps, rules().account);
  }

  /* ================================ evidence ================================ */

  const ev = (name, value, lean, note) => ({ name, value, lean, note });
  function timingEvidence(m) {
    const out = [], p = m.price;
    if (num(m.sma50) && num(m.sma200)) out.push(ev("Price against its averages", `50-day ${signed((p / m.sma50 - 1) * 100)}, 200-day ${signed((p / m.sma200 - 1) * 100)}`, p > m.sma50 && p > m.sma200 ? 1 : p < m.sma50 && p < m.sma200 ? -1 : 0, "Above both is an uptrend, below both is a downtrend."));
    if (num(m.rel3m)) out.push(ev("3 months against the S&P 500", signed(m.rel3m), m.rel3m > 2 ? 1 : m.rel3m < -2 ? -1 : 0, "Relative strength."));
    if (num(m.hi20) && num(m.lo20)) out.push(ev("20-day range", p > m.hi20 ? "above it" : p < m.lo20 ? "below it" : `${Math.round((p - m.lo20) / (m.hi20 - m.lo20) * 100)}% of the way up`, p > m.hi20 ? 1 : p < m.lo20 ? -1 : 0, `${fmt.money(m.lo20)} to ${fmt.money(m.hi20)}, not counting today.`));
    if (num(m.rsi)) out.push(ev("RSI (14 days)", m.rsi.toFixed(0), 0, m.rsi >= 70 ? "Stretched upward (70 or more)." : m.rsi <= 30 ? "Stretched downward (30 or less)." : "Not stretched."));
    if (num(m.atrPct)) out.push(ev("Normal daily range (ATR)", `${fmt.money(m.atr)} (${pct(m.atrPct)})`, 0, "A stop closer than one ATR can be hit by ordinary noise."));
    return out;
  }
  /* ================================ step gates ================================ */

  const NO_CAT = "No catalyst: ";
  function catalystsOk(t) { return t.struct.catalysts.length > 0 || trim(t.struct.noCat).length > 0; }
  /** Parts of a step that may not be passed over: without them there is nothing to time, structure or judge. */
  const mustHave = (t, step) => (step === "fund" ? !!t.dir && !!trim(t.fund.edge) : step === "struct" ? false : !TC.planProblems(t.dir, t.time, today()).length && t.time.go === "now");
  function gate(t, step) {
    const out = [];
    if (step === "fund") {
      if (!t.dir) out.push("Choose long or short.");
      const cr = callRun();
      if (!cr) out.push("Record your macro call (Research, stage 3).");
      else if (cr.days > 7) out.push(`Your macro call is ${cr.days} days old: confirm or change it (Research, stage 3).`);
      if (!t.fund.macroOk) out.push("Confirm you read the top-down evidence.");
      if (!t.fund.microOk) out.push("Confirm you read the bottom-up evidence.");
      if (!trim(t.fund.thesis)) out.push("Write the thesis.");
      if (!trim(t.fund.edge)) out.push("Say why the market prices it this way.");
      if (!trim(t.fund.wrong)) out.push("Say what would prove you wrong.");
      if (t.dir === "short" && !t.fund.cause) out.push("Say what is behind the earnings drop.");
      if (t.dir === "short" && !t.fund.phase) out.push("Say how far along its decline the stock is.");
      if (!num(t.fund.conviction)) out.push("Rate your conviction.");
    } else if (step === "time") {
      out.push(...TC.planProblems(t.dir, t.time, today()));
      if (!t.time.go) out.push("Decide: put it on now, or wait.");
      else if (t.time.go === "wait") out.push(trim(t.time.trigger) ? "You chose to wait. It stays on the waiting list until you change that to now." : "You chose to wait. Say what would make it timely.");
    } else if (step === "struct") {
      if (!catalystsOk(t)) out.push("Attach a catalyst, or explain why there is none.");
      const s = t.struct;
      if (!s.kind || !TC.STRUCTURES[s.kind]) out.push("Pick a structure.");
      else if (TC.STRUCTURES[s.kind].dir !== t.dir) out.push(`That structure is not for a ${t.dir} idea.`);
      else if (!TC.strikesOk(s.kind, s)) out.push("Choose a valid expiry and strikes.");
      else {
        const p = pricing(t, s.kind, s);
        if (!p.px) out.push("Enter a price for every leg.");
        else if (!num(p.risk)) out.push("These prices do not leave a defined risk. Check them.");
      }
    } else if (step === "risk") {
      const early = t.skips.some((s) => s.step === "fund");
      if (!mustHave(t, "fund")) out.push("Go back to Fundamentals: choose a side and say why the market prices it this way.");
      else if (!early && gate(t, "fund").length) out.push("Go back to Fundamentals: " + gate(t, "fund")[0]);
      if (TC.planProblems(t.dir, t.time, today()).length) out.push("Go back to Timing: the levels need attention.");
      else if (t.time.go !== "now") out.push("Go back to Timing: decide to put it on now, or wait.");
      else if (gate(t, "struct").length) out.push("Go back to Trade structure: " + gate(t, "struct")[0]);
      if (!num(rules().account) || !num(rules().riskPct)) out.push("Set your account size and risk per trade in Your rules.");
      if (!t.mode) out.push("Choose paper or real money.");
      if (!num(t.size.qty) || t.size.qty <= 0 || t.size.qty !== Math.floor(t.size.qty)) out.push("Set a whole number of units.");
      if (!out.length && sizing(t).checks.some((c) => !c.ok) && !trim(t.size.override)) out.push("A rule is broken. Change the size, or write why you are overriding it.");
    }
    return out;
  }

  /* ================================ structure pricing ================================ */

  const legKey = (l) => `${l.k}${l.side}${l.strike || ""}${l.expiry || ""}`;
  /** Prices one structure for the idea: each leg at the user's quote if entered, otherwise
   *  the model with the stock at the planned entry. */
  function pricing(t, kind, p) {
    const k = market(t.ticker), plan = t.time;
    if (!TC.STRUCTURES[kind] || !TC.strikesOk(kind, p) || !num(plan.entry) || !num(plan.stop) || !num(plan.target)) return { legs: [], px: null, src: [] };
    let legs = TC.STRUCTURES[kind].legs(p);
    const q = t.struct.q || {};
    const px = [], src = [];
    legs = legs.map((l, i) => {
      if (l.k === "stock") { px.push(plan.entry); src.push("entry"); return l; }
      const own = q[legKey(l)];
      const base = k && TC.volAt(k.vol, l.strike, l.expiry, today());
      if (num(own)) {
        px.push(own); src.push("yours");
        const iv = base ? TC.solveVol(l.k, k.spot, l.strike, TC.days(today(), l.expiry) / 365, k.rate, base.carry, own) : null;
        return iv ? { ...l, iv } : l;
      }
      const v = k ? TC.legValue(l, plan.entry, today(), k) : null;
      px.push(v ? v.px : null); src.push("model");
      return l;
    });
    if (!px.every(num)) return { legs, px: null, src };
    const at = (S, d) => { const v = k || legs.every((l) => l.k === "stock") ? TC.unitValue(legs, S, d, k || {}) : null; return v ? v.px - TC.unitAt(legs, px) : null; };
    const when = legs.reduce((a, l) => (l.expiry && l.expiry < a ? l.expiry : a), plan.by);
    const risk = TC.riskPerUnit(legs, px, plan), target = at(plan.target, when);
    return {
      legs, px, src, when, at, cost: TC.unitAt(legs, px), limits: TC.limits(legs, px), be: TC.breakevens(legs, px), risk,
      capital: TC.capitalPerUnit(legs, px), target, stop: at(plan.stop, when), rr: num(target) && num(risk) ? target / risk : null,
      now: k ? TC.unitValue(legs, plan.entry, today(), k) : legs.every((l) => l.k === "stock") ? { delta: legs[0].side, gamma: 0, vega: 0, theta: 0 } : null,
    };
  }

  function sizing(t) {
    const p = pricing(t, t.struct.kind, t.struct), r = rules(), qty = t.size.qty;
    const max = p.px ? TC.maxUnits(r.account, r, p.risk, p.capital) : null;
    const before = portfolio(t.mode);
    if (!p.px || !num(p.risk) || !num(qty) || qty <= 0) return { p, max, before, checks: [] };
    const extra = { ...exposureOf({ ...t, legs: p.legs }, qty, p.legs), risk: qty * p.risk };
    if (!market(t.ticker)) extra.usd = qty * p.legs[0].side * t.time.entry;
    const after = portfolio(t.mode, extra);
    const info = { riskPct: num(r.account) ? qty * p.risk / r.account * 100 : null, posPct: num(r.account) ? qty * p.capital / r.account * 100 : null, rr: p.rr, sector: extra.sector };
    return { p, max, before, after, extra, info, checks: TC.ruleChecks(after, r, info) };
  }

  /* ================================ small page helpers ================================ */

  function btn(label, fn, cls = "ghost-btn", title) {
    const b = el("button", cls, label);
    b.type = "button";
    if (title) b.title = title;
    b.addEventListener("click", fn);
    return b;
  }
  function card(title, badge) {
    const c = el("div", "card wide");
    if (title) {
      const r = el("div", "card-title-row");
      r.append(el("h3", null, title));
      if (badge) r.append(el("span", "src-badge", badge));
      c.append(r);
    }
    return c;
  }
  let uid = 0;
  function field(label, input, hint) {
    const w = el("div", "tw-field");
    const l = el("label", null, label);
    input.id = input.id || "tw-f" + ++uid;
    l.htmlFor = input.id;
    w.append(l, input);
    if (hint) w.append(el("span", "meta", hint));
    return w;
  }
  function input(type, value, onchange, attrs = {}) {
    const i = document.createElement(type === "area" ? "textarea" : "input");
    if (type !== "area") i.type = type;
    if (type === "number") i.step = attrs.step || "any";
    Object.assign(i, attrs);
    i.value = value ?? "";
    i.addEventListener("input", () => onchange(type === "number" ? (i.value === "" || !isFinite(i.valueAsNumber) ? null : i.valueAsNumber) : i.value));
    return i;
  }
  function choice(options, value, onchange, label) {
    const g = el("div", "tw-choice");
    g.setAttribute("role", "group");
    if (label) g.setAttribute("aria-label", label);
    const bs = options.map(([v, txt]) => {
      const b = btn(txt, () => { bs.forEach((x) => x.setAttribute("aria-pressed", String(x === b))); onchange(v); });
      b.setAttribute("aria-pressed", String(v === value));
      return b;
    });
    g.append(...bs);
    return g;
  }
  function select(options, value, onchange) {
    const s = document.createElement("select");
    for (const [v, txt] of options) { const o = el("option", null, txt); o.value = v; s.append(o); }
    s.value = value ?? "";
    s.addEventListener("change", () => onchange(s.value));
    return s;
  }
  function check(label, value, onchange) {
    const w = el("label", "tw-check");
    const i = document.createElement("input");
    i.type = "checkbox";
    i.checked = !!value;
    i.addEventListener("change", () => onchange(i.checked));
    w.append(i, document.createTextNode(label));
    return w;
  }
  function banner(cls, text, extra) {
    const b = el("div", "banner " + cls);
    const body = el("span", null, text);
    if (extra) body.append(document.createTextNode(" "), extra);
    b.append(el("span", "b-ico", { good: "✓", warning: "◆", serious: "⚠", critical: "⚠" }[cls] || "•"), body);
    return b;
  }
  function tile(label, value, note, cls) {
    const d = el("div", "card tw-tile");
    d.append(el("div", "tile-label", label), el("div", "tile-value" + (cls ? " " + cls : ""), value));
    if (note) d.append(el("div", "meta", note));
    return d;
  }
  /** cells: string | node | {t, cls}. rowOpts: {click, label, sel} per row. */
  function table(headers, rows, opts = {}) {
    const wrap = el("div", "table-scroll");
    const tb = el("table", "tw-table");
    const hr = el("tr");
    headers.forEach((h, i) => {
      const o = typeof h === "string" ? { t: h } : h;
      const th = el("th", o.txt || i === 0 ? "txt" : null, o.t);
      if (o.title) th.title = o.title;
      if (o.sort) {
        th.tabIndex = 0;
        th.setAttribute("aria-sort", o.sorted ? (o.sorted < 0 ? "descending" : "ascending") : "none");
        if (o.sorted) { th.classList.add("sorted"); th.textContent += o.sorted < 0 ? " ↓" : " ↑"; }
        th.addEventListener("click", o.sort);
        th.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); o.sort(); } });
      } else th.style.cursor = "default";
      hr.append(th);
    });
    const thead = el("thead");
    thead.append(hr);
    const body = el("tbody");
    rows.forEach((r, ri) => {
      const tr = el("tr");
      const ro = (opts.row && opts.row(ri)) || {};
      r.forEach((c, i) => {
        const o = c && typeof c === "object" && !(c instanceof Node) ? c : { t: c };
        const td = el("td", [(typeof headers[i] === "object" && headers[i].txt) || i === 0 ? "txt" : "", o.cls || ""].join(" ").trim() || null);
        if (o.title) td.title = o.title;
        if (o.t instanceof Node) td.append(o.t); else td.textContent = o.t ?? "—";
        tr.append(td);
      });
      if (ro.sel) tr.classList.add("sel");
      if (ro.click) {
        tr.tabIndex = 0;
        if (ro.label) tr.setAttribute("aria-label", ro.label);
        tr.addEventListener("click", (e) => { if (!e.target.closest("button, a, input, select")) ro.click(); });
        tr.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target === tr) ro.click(); });
      } else tr.style.cursor = "default";
      body.append(tr);
    });
    tb.append(thead, body);
    wrap.append(tb);
    return wrap;
  }
  function evidenceTable(list, dir) {
    const s = dir === "short" ? -1 : 1;
    const rows = list.map((e) => {
      const k = !dir ? "—" : e.lean === 0 ? "context" : e.lean === s ? "for" : "against";
      const mark = el("span", "tw-lean " + k);
      mark.textContent = { for: "✓ for", against: "✗ against", context: "• context" }[k] || "—";
      const name = el("div");
      name.append(el("div", null, e.name), el("div", "meta tw-wrap", e.note || ""));
      return [name, e.value, mark];
    });
    return table(["Evidence", { t: "Reading", txt: true }, { t: dir ? `For a ${dir}` : "Lean", txt: true }], rows);
  }

  /* ================================ charts ================================ */

  function frame(host, H, aria, draw) {
    const wrap = el("div", "chart-wrap");
    wrap.tabIndex = 0;
    wrap.setAttribute("role", "img");
    wrap.setAttribute("aria-label", aria);
    host.append(wrap);
    let api = null;
    responsiveMount(wrap, (W) => {
      const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H });
      api = draw(svg, W, wrap);
      const cross = svgEl("line", { y1: 8, y2: H - 22, stroke: "var(--baseline)", "stroke-width": 1, visibility: "hidden" });
      svg.append(cross);
      api.cross = cross;
      svg.addEventListener("pointermove", (e) => { const r = wrap.getBoundingClientRect(); api.show(api.at(e.clientX - r.left), e.clientX, e.clientY); });
      svg.addEventListener("pointerleave", () => { cross.setAttribute("visibility", "hidden"); tooltip.hide(); });
      return svg;
    });
    let cur = -1;
    wrap.addEventListener("focus", () => { if (api) { cur = api.n - 1; api.show(cur); } });
    wrap.addEventListener("blur", () => { if (api) { api.cross.setAttribute("visibility", "hidden"); tooltip.hide(); } });
    wrap.addEventListener("keydown", (e) => {
      if (!api || !["ArrowLeft", "ArrowRight", "Escape"].includes(e.key)) return;
      if (e.key === "Escape") { tooltip.hide(); return; }
      e.preventDefault();
      cur = Math.max(0, Math.min(api.n - 1, (cur < 0 ? api.n - 1 : cur) + (e.key === "ArrowLeft" ? -1 : 1)));
      api.show(cur);
    });
  }
  const pathOf = (pts) => { let d = "", on = false; for (const p of pts) { if (!p) { on = false; continue; } d += (on ? "L" : "M") + p[0].toFixed(1) + "," + p[1].toFixed(1); on = true; } return d; };
  function txt(svg, s, x, y, o = {}) { const t = svgEl("text", { x, y, "font-size": o.size || 10, "text-anchor": o.a || "start", fill: o.fill || "var(--muted)", ...(o.w ? { "font-weight": o.w } : {}) }); t.textContent = s; svg.append(t); return t; }
  function legendRow(host, items) {
    const lg = el("div", "legend");
    for (const [label, color, dash] of items) {
      const k = el("span", "key"), sw = el("span", "swatch-line");
      sw.style.borderTopColor = color;
      if (dash) sw.style.borderTopStyle = "dashed";
      k.append(sw, document.createTextNode(label));
      lg.append(k);
    }
    host.append(lg);
  }
  /** Keep level labels from sitting on top of each other. */
  function spread(items, gap, lo, hi) {
    const s = items.slice().sort((a, b) => a.y - b.y);
    for (let i = 1; i < s.length; i++) if (s[i].y - s[i - 1].y < gap) s[i].y = s[i - 1].y + gap;
    const over = s.length ? s[s.length - 1].y - hi : 0;
    if (over > 0) for (let i = s.length - 1, lim = hi; i >= 0; i--, lim -= gap) s[i].y = Math.min(s[i].y, lim);
    for (const x of s) x.y = Math.max(lo, x.y);
  }

  function priceChart(host, k, plan, name) {
    const c = k.m.closes, n = c.length, from = Math.max(0, n - 126);
    const sma = (w) => c.map((_, i) => { if (i + 1 < w) return null; const s = c.slice(i + 1 - w, i + 1); return s.every(num) ? s.reduce((a, b) => a + b, 0) / w : null; });
    const s50 = sma(50).slice(from), s200 = sma(200).slice(from), px = c.slice(from), days = k.days.slice(from);
    const lv = [["Entry", plan.entry], ["Stop", plan.stop], ["Target", plan.target]].filter(([, v]) => num(v) && v > 0);
    const all = [...px, ...s50, ...s200].filter(num), mid = all[all.length - 1];
    const near = lv.filter(([, v]) => v > mid * 0.3 && v < mid * 2.5);
    let lo = Math.min(...all, ...near.map((x) => x[1])), hi = Math.max(...all, ...near.map((x) => x[1]));
    const pad = (hi - lo) * 0.06; lo -= pad; hi += pad;
    const H = 260;
    frame(host, H, `${name}: six months of closing prices with the 50-day and 200-day averages and your levels`, (svg, W) => {
      const L = 48, Rr = 92, T = 10, B = 22;
      const x = (i) => L + (i / Math.max(1, px.length - 1)) * (W - L - Rr), y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
      for (const t of niceTicks(lo, hi, 4)) { svg.append(svgEl("line", { x1: L, x2: W - Rr, y1: y(t), y2: y(t), stroke: "var(--grid)" })); txt(svg, fmt.num(t, 0), L - 6, y(t) + 3.5, { a: "end" }); }
      txt(svg, days[0], L, H - 6); txt(svg, days[days.length - 1], W - Rr, H - 6, { a: "end" });
      const line = (vals, color, w) => { const p = svgEl("path", { d: pathOf(vals.map((v, i) => (num(v) ? [x(i), y(v)] : null))), fill: "none", "stroke-width": w, "stroke-linejoin": "round" }); p.style.stroke = color; svg.append(p); };
      line(s200, "var(--muted)", 1.5); line(s50, "var(--series-2)", 1.75); line(px, "var(--series-1)", 2);
      const labels = near.map(([t, v]) => ({ t, v, y: y(v) + 3.5 }));
      spread(labels, 13, T + 8, H - B);
      for (const l of labels) {
        svg.append(svgEl("line", { x1: L, x2: W - Rr, y1: y(l.v), y2: y(l.v), stroke: "var(--ink)", "stroke-width": 1.25, "stroke-dasharray": l.t === "Entry" ? "none" : "5 4" }));
        txt(svg, `${l.t} ${fmt.num(l.v, 2)}`, W - Rr + 6, l.y, { fill: "var(--ink)", w: 650, size: 11 });
      }
      const api = {
        n: px.length, at: (rx) => Math.max(0, Math.min(px.length - 1, Math.round((rx - L) / (W - L - Rr) * (px.length - 1)))),
        show(i, cx, cy) {
          api.cross.setAttribute("x1", x(i)); api.cross.setAttribute("x2", x(i)); api.cross.setAttribute("visibility", "visible");
          const r = svg.getBoundingClientRect();
          tooltip.show(ttRows(days[i], [["Close", "var(--series-1)", px[i]], ["50-day", "var(--series-2)", s50[i]], ["200-day", "var(--muted)", s200[i]]].filter((e) => num(e[2])).map(([label, color, v]) => ({ label, color, value: fmt.money(v) }))), cx ?? r.left + x(i), cy ?? r.top + H / 2);
        },
      };
      return api;
    });
    legendRow(host, [["Close", "var(--series-1)"], ["50-day average", "var(--series-2)"], ["200-day average", "var(--muted)"]]);
  }

  function payoffChart(host, t, p) {
    const pl = t.time, pts = [pl.entry, pl.stop, pl.target, ...p.legs.map((l) => l.strike).filter(num)];
    const a = Math.min(...pts), b = Math.max(...pts), span = Math.max(b - a, pl.entry * 0.06);
    const lo = Math.max(0.01, a - span * 0.35), hi = b + span * 0.35, N = 120;
    const S = [...Array(N + 1)].map((_, i) => lo + (hi - lo) * i / N);
    const stock = p.legs.every((l) => l.k === "stock");
    const exp = S.map((s) => TC.expiryProfit(p.legs, p.px, s)), byd = stock ? null : S.map((s) => p.at(s, p.when));
    const all = [...exp, ...(byd || []), 0].filter(num);
    let y0 = Math.min(...all), y1 = Math.max(...all);
    const pad = (y1 - y0 || 1) * 0.08; y0 -= pad; y1 += pad;
    const H = 250, unit = stock ? "share" : "contract";
    const same = !stock && p.when === p.legs[0].expiry;
    frame(host, H, `Profit or loss per ${unit} by stock price`, (svg, W) => {
      const L = 58, Rr = 14, T = 24, B = 22;
      const x = (s) => L + (s - lo) / (hi - lo) * (W - L - Rr), y = (v) => T + (1 - (v - y0) / (y1 - y0)) * (H - T - B);
      for (const g of niceTicks(y0, y1, 4)) { svg.append(svgEl("line", { x1: L, x2: W - Rr, y1: y(g), y2: y(g), stroke: "var(--grid)" })); txt(svg, usd(g), L - 6, y(g) + 3.5, { a: "end" }); }
      for (const g of niceTicks(lo, hi, 5)) txt(svg, "$" + fmt.num(g, 0), x(g), H - 6, { a: "middle" });
      svg.append(svgEl("line", { x1: L, x2: W - Rr, y1: y(0), y2: y(0), stroke: "var(--baseline)", "stroke-width": 1.5 }));
      for (const [n, v] of [["Stop", pl.stop], ["Entry", pl.entry], ["Target", pl.target]]) {
        svg.append(svgEl("line", { x1: x(v), x2: x(v), y1: T - 4, y2: H - B, stroke: "var(--muted)", "stroke-width": 1, "stroke-dasharray": "3 3" }));
        txt(svg, n, x(v), T - 9, { a: "middle", size: 11, fill: "var(--ink-2)", w: 650 });
      }
      const line = (vals, color) => { const q = svgEl("path", { d: pathOf(vals.map((v, i) => (num(v) ? [x(S[i]), y(v)] : null))), fill: "none", "stroke-width": 2, "stroke-linejoin": "round" }); q.style.stroke = color; svg.append(q); };
      if (byd && !same) line(byd, "var(--series-2)");
      line(exp, "var(--series-1)");
      const api = {
        n: N + 1, at: (rx) => Math.max(0, Math.min(N, Math.round((rx - L) / (W - L - Rr) * N))),
        show(i, cx, cy) {
          api.cross.setAttribute("x1", x(S[i])); api.cross.setAttribute("x2", x(S[i])); api.cross.setAttribute("visibility", "visible");
          const r = svg.getBoundingClientRect();
          const rows = [{ label: stock ? "Profit" : "At expiry", color: "var(--series-1)", value: sgnUsd(exp[i], 2) }];
          if (byd && !same && num(byd[i])) rows.push({ label: "On " + p.when, color: "var(--series-2)", value: sgnUsd(byd[i], 2) });
          tooltip.show(ttRows("Stock at " + fmt.money(S[i]), rows), cx ?? r.left + x(S[i]), cy ?? r.top + H / 2);
        },
      };
      return api;
    });
    if (byd && !same) legendRow(host, [["At expiry", "var(--series-1)"], [`On ${p.when} (model, volatility unchanged)`, "var(--series-2)"]]);
  }

  function histogram(host, rs) {
    const lo = Math.floor(Math.min(...rs, 0)), hi = Math.ceil(Math.max(...rs, 0)) || 1;
    const step = hi - lo > 12 ? Math.ceil((hi - lo) / 12) : hi - lo > 5 ? 1 : 0.5;
    const n = Math.max(1, Math.ceil((hi - lo) / step)), count = Array(n).fill(0);
    for (const r of rs) count[Math.min(n - 1, Math.max(0, Math.floor((r - lo) / step)))]++;
    const H = 170, max = Math.max(...count);
    frame(host, H, "How many finished trades landed at each result", (svg, W) => {
      const L = 30, Rr = 8, T = 12, B = 22, slot = (W - L - Rr) / n, y = (v) => T + (1 - v / max) * (H - T - B);
      for (const g of niceTicks(0, max, 3)) if (g === Math.round(g)) { svg.append(svgEl("line", { x1: L, x2: W - Rr, y1: y(g), y2: y(g), stroke: "var(--grid)" })); txt(svg, String(g), L - 5, y(g) + 3.5, { a: "end" }); }
      count.forEach((c, i) => {
        const a = lo + i * step;
        if (c) { const b = svgEl("rect", { x: L + i * slot + 1, y: y(c), width: Math.max(1, slot - 2), height: H - B - y(c), rx: 3 }); b.style.fill = a >= 0 ? "var(--div-pos)" : "var(--div-neg)"; svg.append(b); }
      });
      const every = Math.ceil(n * 34 / (W - L - Rr));
      for (let i = 0; i <= n; i += every) txt(svg, (lo + i * step).toFixed(step < 1 ? 1 : 0) + "R", L + i * slot, H - 6, { a: i === 0 ? "start" : i === n ? "end" : "middle" });
      const api = {
        n, at: (rx) => Math.max(0, Math.min(n - 1, Math.floor((rx - L) / slot))),
        show(i, cx, cy) {
          const r = svg.getBoundingClientRect(), a = lo + i * step;
          tooltip.show(ttRows(`${a.toFixed(1)}R to ${(a + step).toFixed(1)}R`, [{ label: "Trades", color: a >= 0 ? "var(--div-pos)" : "var(--div-neg)", value: String(count[i]) }]), cx ?? r.left + L + (i + 0.5) * slot, cy ?? r.top + H / 2);
        },
      };
      return api;
    });
  }

  const SHOW = TWShow({ callRun: () => callRun(), CALLS, frame, pathOf, txt, spread, legendRow, usd, sgnUsd, signed, pct });
  const microContext = (t, k) => SHOW.context(t.ticker, t.dir, k, stockRow(t.ticker), peersOf(t.ticker, k), t.time.by);

  /* ================================ routing and frame ================================ */

  const R = { view: "opp", id: null, step: null };
  let modeFilter = readLocal("ptm-trade-mode");
  if (!["all", "real", "paper"].includes(modeFilter)) modeFilter = "all";
  const host = () => $("#trade-main");

  function go(path) { const h = "#trade/" + path; if (location.hash === h) render(); else location.hash = h; }
  function readHash() {
    const p = location.hash.replace(/^#/, "").split("/");
    if (p[0] !== "trade") return false;
    R.view = p[1] || "opp"; R.id = null; R.step = null;
    if (R.view === "idea") {
      const t = get(p[2]);
      if (!t) R.view = "opp";
      else if (t.step === "live" || t.step === "closed") { R.view = "pos"; R.id = t.id; }
      else { R.id = t.id; R.step = stepNo(p[3]) >= 0 ? p[3] : stepNo(t.step) >= 0 ? t.step : "fund"; if (stepNo(t.step) >= 0 && stepNo(R.step) > stepNo(t.step)) R.step = t.step; }
    } else if (R.view === "pos") { if (get(p[2])) R.id = p[2]; else R.view = "risk"; }
    else if (!["opp", "fund", "time", "struct", "risk", "track", "rules"].includes(R.view)) R.view = "opp";
    return true;
  }

  function showView() {
    const on = readHash();
    $("#main").hidden = on || !CURRENT;
    host().hidden = !on || !CURRENT;
    for (const b of document.querySelectorAll("[data-view]")) b.setAttribute("aria-pressed", String((b.dataset.view === "trade") === on));
    if (on) render(); else { SHOW.close(); if (tooltip.node) tooltip.hide(); }
  }

  function render() {
    SHOW.close();
    if (!CURRENT || host().hidden) return;
    tooltip.hide();
    const h = host();
    h.replaceChildren();
    h.append(head(), el("div", "tw-status"), el("div", "tw-note"));
    try { h.append(flowMap()); } catch (e) { console.error(e); h.append(btn("Opportunity set", () => go("opp")), btn("Portfolio", () => go("risk"))); }
    showStatus();
    if (ageHours(CURRENT) > STALE_AFTER_HOURS) h.append(banner("critical", `Market data was last pulled ${ageText(CURRENT)}. Treat prices and volatility below as out of date.`));
    if (!CURRENT.trade) h.append(banner("warning", "Volatility, catalysts and option prices are not in this data yet. They arrive with the next data update; until then you can still enter levels yourself."));
    const body = el("div", "tw-body");
    h.append(body);
    try {
      ({ opp: viewOpp, fund: viewList, time: viewList, struct: viewList, idea: viewIdea, risk: viewPortfolio, pos: viewPosition, track: viewTrack, rules: viewRules })[R.view](body);
    } catch (e) {        // one bad record must not take the page down
      console.error(e);
      const b = banner("critical", "This screen could not be drawn (" + String(e.message || e) + "). Your trades are still saved. Download a backup and use the map above to reach the other screens.");
      b.classList.add("tw-broken");
      body.prepend(b);
    }
  }

  function head() {
    const w = el("div", "tw-head" + (R.view === "opp" ? "" : " compact"));
    const a = el("div");
    a.append(el("h2", null, "Trade workflow"), el("p", "stage-sub", "From an idea to a live position to a track record. Each step needs its work done before the next one opens. It records your decisions and checks them against your rules; it does not choose trades or place orders."));
    const b = el("div", "tw-head-btns");
    b.append(btn("Your rules", () => go("rules")), btn("Download backup", exportDoc), btn("Load backup", importDoc));
    w.append(a, b);
    return w;
  }

  function showStatus() {
    const s = $(".tw-status", host());
    if (!s) return;
    s.replaceChildren();
    const n = J.doc.trades.length;
    if (J.state === "error") { s.append(banner("critical", J.detail)); return; }
    if (J.where === "mac") s.append(el("span", "meta", J.state === "saving" ? "Saving…" : "Saved permanently on this Mac, with a second copy and dated copies. Private: never part of the public page."));
    else {
      const last = readLocal(BACKKEY);
      const own = Object.values(J.doc.watch).filter((w) => w.u > 1e6);            // list changes you made, not the copied starting list
      const newest = Math.max(0, ...J.doc.trades.map((t) => t.u || 0), ...own.map((w) => w.u), ...J.doc.calls.map((c) => c.u));
      const due = (n > 0 || own.length > 0 || J.doc.calls.length > 0) && !(num(last) && last >= newest - 7 * 86400000);
      const text = "Saved only in this browser on this device. Nobody else who opens the link can see it, and clearing the browser's data erases it.";
      if (!onMac && location.protocol.startsWith("http")) {
        const p = el("span", "meta", "On the Mac that runs this dashboard, use ");
        const a = el("a", null, "localhost:8742");
        a.href = "http://localhost:8742/#trade/opp";
        p.append(a, document.createTextNode(" instead: trades entered there are saved permanently on the Mac."));
        s.append(p);
      }
      if (due) s.append(banner("warning", text + (num(last) ? " Your last backup is more than a week behind your latest change." : " You have no backup yet."), btn("Download backup", exportDoc)));
      else s.append(el("span", "meta", text));
    }
  }

  function exportDoc() {
    const blob = new Blob([JSON.stringify(J.doc, null, 1)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `trades-${today()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    writeLocal(BACKKEY, Date.now());
    showStatus();
  }
  function importDoc() {
    const f = document.createElement("input");
    f.type = "file";
    f.accept = ".json,application/json";
    f.addEventListener("change", async () => {
      try {
        const raw = JSON.parse(await f.files[0].text());
        const d = sane(raw.doc && raw.doc.trades ? raw.doc : raw);
        const listed = Object.keys(d.watch).length, extras = listed + d.calls.length + Object.keys(d.groups).length + Object.keys(d.checks).length + Object.keys(d.surveys).length + (d.view.u ? 1 : 0);
        if (!d.trades.length && !RULES.some((k) => num(d.settings[k])) && !extras) throw new Error("there is nothing of yours in that file");
        const n = J.doc.trades.length;
        install(TC.merge(J.doc, d));
        save();
        listChanged();
        render();
        note("good", `Backup loaded: ${plural(d.trades.length, "trade")} read, ${J.doc.trades.length - n} new here${listed ? `, and a list of ${plural(listed, "ticker")}` : ""}. Where both copies had the same item, the most recently changed one was kept.`);
      } catch (e) { note("serious", "Could not load that backup: " + String(e.message || e)); }
    });
    f.click();
  }
  function note(cls, text) { const s = $(".tw-note", host()); if (!s) return; if (!text) { s.replaceChildren(); return; } const b = banner(cls, text); b.setAttribute("role", "status"); s.replaceChildren(b); }

  /* ------------------------------ flow map ------------------------------ */

  function flowMap() {
    const t = R.id ? get(R.id) : null, idea = t && stepNo(t.step) >= 0;
    const count = (s) => J.doc.trades.filter((x) => x.step === s).length;
    const here = R.view === "idea" ? R.step : R.view === "pos" ? (t.step === "closed" ? "track" : "risk") : R.view;
    const box = (id, title, sub, cls, fn) => {
      const b = btn("", fn, "flow-box " + cls);
      b.append(el("strong", null, title));
      for (const s of sub) if (s) b.append(el("span", null, s));
      if (here === id) { b.classList.add("here"); b.setAttribute("aria-current", "step"); }
      return b;
    };
    const stepBox = (s, sub) => {
      const passed = idea && stepNo(t.step) > stepNo(s.id), open = idea && stepNo(s.id) <= stepNo(t.step);
      const lines = idea && R.view === "idea"
        ? [passed ? (t.skips.some((k) => k.step === s.id) ? "✓ moved on early" : "✓ done") : open ? `${plural(gate(t, s.id).length, "item")} left` : "not open yet"]
        : sub;
      const b = box(s.id, s.name, lines, "main", () => (R.view === "idea" ? open && go(`idea/${t.id}/${s.id}`) : go(s.id)));
      if (R.view === "idea" && !open) b.disabled = true;
      return b;
    };
    const arrow = (c, label) => { const a = el("span", "flow-arrow", c); a.setAttribute("aria-hidden", "true"); if (label) a.title = label; return a; };
    const waiting = (s) => (count(s) ? plural(count(s), "idea") : "no ideas yet");
    const real = live("real").length, paper = live("paper").length;
    const closed = closedTrades("real").length, closedP = closedTrades("paper").length;

    const map = el("nav", "flow" + (R.view === "opp" ? "" : " compact"));
    map.setAttribute("aria-label", "Trade workflow");
    const theory = el("div", "flow-col");
    const p1 = el("div", "flow-panel theory");
    p1.append(stepBox(STEPS[0], ["most important", waiting("fund")]), arrow("→"), stepBox(STEPS[1], ["basics only", waiting("time")]));
    theory.append(el("div", "flow-title", "Theory"), box("opp", "Volatility / opportunity set", ["what is moving, and by how much"], "support opp", () => go("opp")), arrow("↓"), p1);
    const impl = el("div", "flow-col");
    const p2 = el("div", "flow-panel impl");
    p2.append(stepBox(STEPS[2], ["catalysts", waiting("struct")]), arrow("→"), stepBox(STEPS[3], [live().length ? `${live().length} live` : "live portfolio", count("risk") ? `${plural(count("risk"), "idea")} to size` : "stay in motion"]));
    const money = el("div", "flow-box support static");
    money.append(el("strong", null, "Real money trading"), el("span", null, `${real} live real · ${paper} live paper`));
    money.append(choice([["all", "All"], ["real", "Real"], ["paper", "Paper"]], modeFilter, (v) => { modeFilter = v; writeLocal("ptm-trade-mode", v); render(); }, "Show real or paper trades"));
    impl.append(el("div", "flow-title", "Implementation"), money, arrow("↓ ↑", "Each result feeds back into the next trade"), p2);
    const end = el("div", "flow-col end");
    end.append(box("track", "Track record", [`${closed} real · ${closedP} paper finished`, "meaningful from 100–150 real trades over at least a year"], "support", () => go("track")));
    map.append(theory, arrow("⇒"), impl, arrow("⇒"), end);
    return map;
  }

  /* ------------------------------ opportunity set ------------------------------ */

  const opp = { key: "rvRank", dir: -1, sector: "", redraw: null };
  function viewOpp(h) {
    const d = CURRENT, tr = d.trade;
    const vix = (d.indicators || []).find((i) => i.id === "vix");
    const tiles = el("div", "tw-tiles");
    tiles.append(tile("VIX", vix && num(vix.value) ? vix.value.toFixed(1) : "—", vix ? "as of " + vix.asOf : ""));
    if (tr && tr.spx) tiles.append(tile("S&P 500 volatility, 1 month", pct(tr.spx.rv20, 0), num(tr.spx.rvRank) ? `higher than ${Math.round(tr.spx.rvRank)}% of the past year` : ""));
    if (d.stress && num(d.stress.pct)) tiles.append(tile("Market stress", String(Math.floor(d.stress.pct)), "of 100, as of " + d.stress.asOf));
    { const c = callRun(); tiles.append(tile("Your macro call", c ? CALLS[c.v] : "Not recorded", c ? `since ${c.since}, reviewed ${c.days === 0 ? "today" : plural(c.days, "day") + " ago"}` : "set it in Research, stage 3")); }
    if (d.tide && num(d.tide.score)) tiles.append(tile("Tide Score", signed(d.tide.score, 1, ""), d.tide.bias));
    const nextEv = tr && (tr.calendar || []).find((e) => e.d >= today());
    if (nextEv) tiles.append(tile("Next scheduled release", nextEv.name, `${nextEv.d} (${inDays(nextEv.d)})`));
    h.append(tiles);

    const c = card("Your list: volatility and the opportunity set", tr ? "UPDATED " + fmtTime(tr.fetchedAt) : "");
    const bar = el("div", "filter-row"), slot = el("div"), body = el("div"), cal = el("div");
    const sb = searchBox((raw) => { const r = addTicker(raw); draw(); note(r.ok ? "" : "warning", r.msg || ""); });
    bar.append(sb.node, slot);
    c.append(bar, body);
    h.append(c, cal);
    // The table redraws on its own, so adding, removing or a finished lookup never disturbs what is being typed.
    function draw() {
      const list = myList();
      const rows = list.map((tk) => {
        const k = market(tk), id = identity(tk), m = k ? k.m : null, v = k ? iv30(k) : null, e = (m && m.earnings) || {};
        return { tk, k, m, name: id.name, sector: id.sector, price: m ? m.price : null, rv20: m ? m.rv20 : null, rvRank: m ? m.rvRank : null, atrPct: m ? m.atrPct : null, iv: v,
          ratio: num(v) && m && m.rv20 ? v / m.rv20 : null, move: m ? TC.typicalMove(v ?? m.rv60, 30) : null, beta: m ? m.beta : null, next: e.next || null, eMove: m ? avgMove(m) : null,
          open: J.doc.trades.filter((t) => t.ticker === tk && !["closed", "dropped"].includes(t.step)) };
      });
      const sectors = [...new Set(rows.map((r) => r.sector).filter(Boolean))].sort();
      if (!sectors.includes(opp.sector)) opp.sector = "";
      slot.replaceChildren(field("Sector", select([["", "All sectors"], ...sectors.map((x) => [x, x])], opp.sector, (v) => { opp.sector = v; draw(); })));
      const shown = rows.filter((r) => !opp.sector || r.sector === opp.sector);
      shown.sort((a, b) => {
        const x = a[opp.key], y = b[opp.key];
        if (typeof x === "string" || typeof y === "string") return opp.dir * String(x ?? "~").localeCompare(String(y ?? "~"));
        return num(x) && num(y) ? opp.dir * (x - y) : num(x) ? -1 : num(y) ? 1 : 0;
      });
      const H = (key, t, title, txt) => ({ t, title, txt, sorted: opp.key === key ? opp.dir : 0, sort: () => { if (opp.key === key) opp.dir *= -1; else { opp.key = key; opp.dir = key === "tk" || key === "next" ? 1 : -1; } draw(); } });
      const out = [];
      if (shown.length) out.push(table([
        H("tk", "Ticker"), { t: "", txt: true }, H("price", "Price"), H("rv20", "Vol 1m", "How much it has moved over the past month, annualized"),
        H("rvRank", "Vol rank", "Percent of the past year when one-month volatility was this low or lower"),
        H("atrPct", "Daily range", "Average true range, percent of price"), H("iv", "Implied vol", "30-day volatility implied by option prices"),
        H("ratio", "Implied ÷ 1m", "Above 1: options price in more movement than the past month showed"),
        H("move", "30-day move", "One standard deviation, up or down"), H("beta", "Beta", "Against the S&P 500, one year of daily returns"),
        H("next", "Next earnings", "", true), H("eMove", "Earnings move", "Average size of the last reactions, up or down"), { t: "" },
      ], shown.map((r) => {
        const nm = el("div"), lite = !r.m || r.m.lite, busy = LK.busy.has(r.tk);
        nm.append(el("span", "tk", r.tk), el("div", "tk-name", r.name));
        if (lite) {
          const why = busy ? "loading detail…" : LK.failed.has(r.tk) ? "detail did not load" : !r.m ? "no data on this page" : "basics only";
          const chip = el("span", "tw-chip", why);
          chip.title = busy ? "Price history, options and earnings dates are being fetched for this ticker." : LK.failed.has(r.tk) ? LK.failed.get(r.tk)
            : canLookup() ? "Use Load detail to fetch price history, options and earnings dates for this ticker." : "Price history, options and earnings dates for names outside the starting list load on the Mac copy of this dashboard.";
          nm.append(chip);
        }
        const acts = el("div", "tw-rowacts");
        acts.append(btn(r.open.length ? "Open idea" : "Start idea", () => (r.open.length ? openTrade(r.open[0]) : newIdea(r.tk))));
        if (lite && canLookup() && !busy) acts.append(btn("Load detail", () => { LK.failed.delete(r.tk); lookup(r.tk); draw(); }));
        const x = btn("✕", () => { if (!settled()) return; removeTicker(r.tk); draw(); }, "ghost-btn tw-x", "Remove from your list");
        x.setAttribute("aria-label", `Remove ${r.tk} from your list`);
        return [nm, acts, r.m ? fmt.money(r.price) : "—", pct(r.rv20, 0), num(r.rvRank) ? Math.round(r.rvRank) : "—", pct(r.atrPct), pct(r.iv, 0), num(r.ratio) ? r.ratio.toFixed(2) : "—", num(r.move) ? "±" + pct(r.move) : "—",
          num(r.beta) ? r.beta.toFixed(2) : "—", r.next ? `${r.next} (${inDays(r.next)})` : "—", num(r.eMove) ? `±${pct(r.eMove)} (${r.m.earnings.past.length})` : "—", x];
      })));
      else out.push(el("p", "meta", list.length ? "Nothing in this sector." : "Your list is empty. Search above for any ticker or company name to add it."));
      out.push(el("p", "tile-note", `${plural(list.length, "ticker")} in your list. Add any US-listed stock or fund with the search box; remove one with ✕. Movement creates opportunity and risk in equal measure: nothing here says which way. Options volatility is worked out from Yahoo's delayed quotes.`));
      if (tr && tr.failed && tr.failed.length) out.push(el("p", "meta", "Not refreshed on the last update (showing earlier figures if any): " + tr.failed.join(", ")));
      body.replaceChildren(...out);
      cal.replaceChildren();
      calendarCard(cal, list);
    }
    opp.redraw = () => { if (body.isConnected) draw(); };
    draw();
  }
  const fmtTime = (iso) => { const d = new Date(iso); return isNaN(d) ? "" : d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).toUpperCase(); };

  function calendarCard(h, list) {
    const tr = CURRENT.trade;
    if (!tr) return;
    const end = TC.addDays(today(), 45), rows = [];
    for (const e of tr.calendar || []) if (e.d >= today() && e.d <= end) rows.push([e.d, inDays(e.d), e.name, "Economy"]);
    const names = new Set([...list, ...J.doc.trades.filter((t) => !["closed", "dropped"].includes(t.step)).map((t) => t.ticker)]);
    for (const tk of names) {
      const k = market(tk), e = k && k.m.earnings, n = e && e.next;
      if (n && n >= today() && n <= end) rows.push([n, inDays(n), `${tk} earnings${e.nextWhen === "before" ? " (before the open)" : e.nextWhen === "after" ? " (after the close)" : ""}`, "Company"]);
    }
    rows.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[2] < b[2] ? -1 : 1));
    const c = card("Catalyst calendar: next 45 days");
    c.append(rows.length ? table(["Date", { t: "", txt: true }, { t: "Event", txt: true }, { t: "Type", txt: true }], rows) : el("p", "meta", "Nothing scheduled in the data."));
    c.append(el("p", "tile-note", "Economy releases, and earnings dates for your list and your open ideas. Sources: Federal Reserve, FRED release calendar, BEA, Yahoo Finance. Company dates can change, so confirm them with the company before relying on one."));
    h.append(c);
  }

  const canLookup = () => onMac && J.where === "mac";
  const hasFull = (tk) => { const k = market(tk); return !!k && !k.m.lite; };
  const LK = { busy: new Set(), queue: [], running: false, failed: new Map() };

  /** Add a ticker to your list. Returns {ok, tk, msg}; on the Mac its full detail starts loading. */
  function addTicker(raw) {
    let tk = trim(raw).toUpperCase();
    if (!isTicker(tk)) return { ok: false, msg: "Type a ticker symbol or pick a company from the list." };
    // a share class typed with a dot (BRK.B) is listed here with a dash
    const dashed = tk.replace(/\./g, "-"), u0 = universe();
    if (dashed !== tk && ((u0 && u0.by.has(dashed)) || SYMNAME.has(dashed))) tk = dashed;
    const already = myList().includes(tk), fetchIt = canLookup() && !hasFull(tk);
    if (fetchIt) lookup(tk);                       // first, so the row is drawn as loading
    if (!already) setListed(tk, true); else if (fetchIt) listChanged();
    const msg = already ? `${tk} is already in your list.` : !market(tk) && !canLookup() ? `${tk} added. This page has no market data for it; the copy on your Mac can load any ticker.` : `${tk} added to your list.`;
    return { ok: true, tk, msg };
  }
  function removeTicker(tk) {
    setListed(tk, false);
    const inUse = J.doc.trades.some((t) => t.ticker === tk && !["closed", "dropped"].includes(t.step));
    if (!inUse && Object.hasOwn(LOOK, tk)) { delete LOOK[tk]; writeLocal(LOOKKEY, LOOK); }
    LK.failed.delete(tk);
  }
  /** On the Mac, fetch a ticker's full detail in the background, one at a time. */
  function lookup(tk) {
    if (!canLookup() || LK.busy.has(tk) || hasFull(tk)) return;
    LK.busy.add(tk);
    LK.queue.push(tk);
    if (!LK.running) runLookups();
  }
  async function runLookups() {
    LK.running = true;
    while (LK.queue.length) {
      const tk = LK.queue.shift();
      try {
        const r = await fetch("/lookup", { method: "POST", headers: { "Content-Type": "application/json", "X-PTM": "1" }, body: JSON.stringify({ ticker: tk }) });
        const j = await r.json();
        if (!r.ok) throw new Error("Detail could not be loaded (" + (j.error || "HTTP " + r.status) + "). Try Load detail again; if it keeps failing, check the symbol.");
        if (universe()) delete j.peers;          // the market file already holds every group
        LOOK[tk] = j;
        trimLookups();
        LK.failed.delete(tk);
      } catch (e) { LK.failed.set(tk, /^Detail could not/.test(String(e.message)) ? e.message : "The Mac copy could not be reached. Try Load detail again."); }
      LK.busy.delete(tk);
      listChanged();
      if (R.view === "idea" && !typing() && !host().hidden && get(R.id) && get(R.id).ticker === tk) render();
    }
    LK.running = false;
  }
  /** Keep fetched detail only for tickers still in use and not yet covered by the regular data update. */
  function trimLookups() {
    const tr = CURRENT && CURRENT.trade, keep = new Set([...myList(), ...J.doc.trades.filter((t) => !["closed", "dropped"].includes(t.step)).map((t) => t.ticker)]);
    for (const tk of Object.keys(LOOK)) {
      const pub = tr && tr.tickers && Object.hasOwn(tr.tickers, tk) ? tr.tickers[tk] : null, mine = LOOK[tk] && LOOK[tk].trade;
      if (!keep.has(tk) || (pub && mine && String(pub.asOf || "") >= String(mine.asOf || "") && pub.fund)) delete LOOK[tk];
    }
    const keys = Object.keys(LOOK);
    for (const k of keys.slice(0, Math.max(0, keys.length - 40))) delete LOOK[k];
    writeLocal(LOOKKEY, LOOK);
  }

  let SYMS = null, symsP = null, SYMNAME = new Map();
  const AS_TYPED = "Add this ticker as typed";
  /** Every US-listed ticker and name, loaded the first time the search box is used. */
  function loadSymbols() {
    if (!symsP) symsP = fetch("symbols.json").then((r) => (r.ok ? r.json() : [])).then((a) => {
      const rows = Array.isArray(a) ? a : a && Array.isArray(a.rows) ? a.rows : [];
      SYMS = rows.filter((x) => Array.isArray(x) && isTicker(x[0]) && typeof x[1] === "string").map((x) => [x[0], x[1].slice(0, 60), x[2] === "E" ? "E" : "S"]);
      SYMNAME = new Map(SYMS.map((x) => [x[0], x[1]]));
    }).catch(() => { SYMS = []; });
    return symsP;
  }
  /** Type a ticker or a company name, pick from the matches. */
  function searchBox(onPick, label = "Add any ticker") {
    const wrap = el("div", "tw-search"), id = "tw-s" + ++uid, list = el("ul", "tw-suggest");
    let hi = -1, items = [];
    const inp = input("text", "", () => { hi = -1; draw(); if (!SYMS) loadSymbols().then(() => { if (inp.isConnected && inp.value) draw(); }); }, { placeholder: "Ticker or company name", autocomplete: "off", spellcheck: false, maxLength: 40 });
    inp.setAttribute("role", "combobox");
    inp.setAttribute("aria-autocomplete", "list");
    inp.setAttribute("aria-controls", id);
    list.id = id;
    list.setAttribute("role", "listbox");
    const close = () => { list.hidden = true; inp.setAttribute("aria-expanded", "false"); inp.removeAttribute("aria-activedescendant"); };
    const pick = (sym) => { inp.value = ""; items = []; close(); onPick(sym); };
    function draw() {
      const typed = trim(inp.value).toUpperCase();
      items = TC.searchTickers(typed, universe(), SYMS);
      if (/^[A-Z][A-Z0-9.\-]{0,9}$/.test(typed) && !items.some((x) => x.sym === typed || x.sym === typed.replace(/\./g, "-"))) items.push({ sym: typed, name: AS_TYPED, tag: "" });
      list.replaceChildren(...items.map((x, i) => {
        const li = el("li", i === hi ? "on" : null);
        li.id = id + "-" + i;
        li.setAttribute("role", "option");
        li.setAttribute("aria-selected", String(i === hi));
        li.append(el("strong", null, x.sym), el("span", "nm", x.name), el("span", "meta", x.tag));
        li.addEventListener("mousedown", (e) => { e.preventDefault(); pick(x.sym); });
        return li;
      }));
      list.hidden = !items.length;
      inp.setAttribute("aria-expanded", String(!list.hidden));
      if (hi >= 0 && items[hi]) inp.setAttribute("aria-activedescendant", id + "-" + hi); else inp.removeAttribute("aria-activedescendant");
    }
    inp.addEventListener("focus", () => { loadSymbols().then(() => { if (document.activeElement === inp && inp.value) draw(); }); });
    inp.addEventListener("blur", close);
    inp.addEventListener("keydown", (e) => {
      if ((e.key === "ArrowDown" || e.key === "ArrowUp") && items.length) { e.preventDefault(); hi = e.key === "ArrowDown" ? (hi + 1) % items.length : (hi <= 0 ? items.length : hi) - 1; draw(); }
      else if (e.key === "Enter") {
        e.preventDefault();
        const choose = () => {
          if (!inp.isConnected || !trim(inp.value)) return;
          draw();
          const typed = trim(inp.value).toUpperCase(), alt = typed.replace(/[. ]/g, "-");
          // the highlighted line; else a listed ticker that is exactly what was typed; else the first match
          const x = hi >= 0 ? items[hi] : items.find((q) => (q.sym === typed || q.sym === alt) && q.name !== AS_TYPED) || items[0];
          if (x) pick(x.sym);
        };
        // wait for the full ticker list first, so a fund or a small company is matched by its own symbol
        if (hi < 0 && !SYMS) loadSymbols().then(choose); else choose();
      } else if (e.key === "Escape") { items = []; hi = -1; close(); }
    });
    close();
    wrap.append(field(label, inp), list);
    return { node: wrap, input: inp };
  }

  function blank(ticker) {
    const s = identity(ticker);
    return { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 8), u: Date.now(), created: new Date().toISOString(), ticker, name: s.name, sector: s.sector,
      dir: null, mode: null, step: "fund", fund: {}, time: {}, struct: { catalysts: [] }, size: {}, legs: [], fills: [], skips: [], notes: [], exit: {} };
  }
  function newIdea(ticker) { if (canLookup() && !hasFull(ticker)) lookup(ticker); const t = blank(ticker); J.doc.trades.push(t); save(); go(`idea/${t.id}/fund`); }
  const openTrade = (t) => go(t.step === "live" || t.step === "closed" ? "pos/" + t.id : "idea/" + t.id);

  /* ------------------------------ idea lists ------------------------------ */

  function viewList(h) {
    const s = STEPS[stepNo(R.view)], list = ideas();
    const c = card(`Ideas in progress`);
    const order = list.slice().sort((a, b) => (b.step === s.id) - (a.step === s.id) || (b.u || 0) - (a.u || 0));
    if (!list.length) {
      c.append(el("p", null, "No ideas yet. Start one from the volatility and opportunity table."), btn("Go to the opportunity set", () => go("opp"), "tw-btn"));
    } else {
      c.append(table(["Idea", { t: "Direction", txt: true }, { t: "Ten parts", txt: true }, { t: "Step", txt: true }, { t: "Still needed", txt: true }, "Last worked on"], order.map((t) => {
        const nm = el("div");
        nm.append(el("span", "tk", t.ticker), document.createTextNode(" "), el("span", "tk-name", t.name));
        const g = gate(t, t.step);
        return [nm, t.dir || "not set", tickDots(ticksOf(t)), `${stepNo(t.step) + 1}. ${STEPS[stepNo(t.step)].name}`, g.length ? g[0] + (g.length > 1 ? ` (+${g.length - 1} more)` : "") : "ready to move on", inDays(dayOf(t.u))];
      }), { row: (i) => ({ click: () => openTrade(order[i]), label: "Open " + order[i].ticker, sel: order[i].step === s.id }) }));
      c.append(el("p", "tile-note", `Highlighted: at the ${s.name} step.`));
    }
    const dropped = J.doc.trades.filter((t) => t.step === "dropped").sort((a, b) => b.u - a.u);
    h.append(c);
    const wait = list.filter((t) => t.time.go === "wait").sort((a, b) => (a.u || 0) - (b.u || 0));
    if (wait.length) {
      const w = card("Waiting for the right moment");
      w.append(table(["Idea", { t: "Direction", txt: true }, { t: "What would make it timely", txt: true }, "Waiting"], wait.map((t) => [t.ticker, t.dir || "not set", el("div", "tw-wrap", t.time.trigger || "not written yet"), inDays(dayOf(t.u))]), { row: (i) => ({ click: () => go(`idea/${wait[i].id}/time`), label: "Open " + wait[i].ticker }) }));
      h.append(w);
    }
    if (dropped.length) {
      const d = card("Dropped ideas");
      d.append(table(["Idea", { t: "Why", txt: true }, ""], dropped.slice(0, 20).map((t) => [t.ticker, t.dropWhy || "—", btn("Bring back", () => { t.step = t.dropFrom || "fund"; touch(t); render(); })])));
      h.append(d);
    }
  }

  /* ------------------------------ one idea ------------------------------ */

  /** The idea's ten parts, worked out for its own side. */
  function ticksOf(t) {
    const k = market(t.ticker), c = microContext(t, k), run = callRun(), f = t.fund, cap = c && num(c.f.mcap) ? c.f.mcap : null, s = t.struct;
    const heads = t.dir === "short" ? headChecks(t, k).map((r) => r[1]) : null;
    return TC.ideaTicks({ dir: t.dir, call: run ? run.days : null, macroOk: f.macroOk, microOk: f.microOk, edge: f.edge, pe: t.dir && c && c.marks ? c.marks.pe : null, catalysts: s.catalysts.map((x) => x.d), today: today(), by: t.byNow || t.time.by, go: t.time.go, kind: s.kind, x: s.x, beat: f.beat,
      sizeOk: !t.dir || !num(cap) ? null : t.dir === "short" ? cap >= TC.SHORT_CAP : cap >= TC.LONG_CAP[0] && cap <= TC.LONG_CAP[1], fits: t.dir && c && c.ready ? { fits: c.weak ? null : true, risky: null, no: false }[TC.PROFILES[t.dir][c.profile][1]] : null, heads, conviction: f.conviction });
  }
  function tickDots(ticks) {
    const w = el("span", "tk-dots");
    w.setAttribute("role", "img");
    w.setAttribute("aria-label", `${ticks.filter((x) => x.ok === true).length} of ten parts in place`);
    for (const x of ticks) { const d = el("span", x.ok === true ? "on" : x.ok === false ? "off" : "open"); d.title = `${x.label}: ${x.ok === true ? "yes" : x.ok === false ? "not yet" : "cannot be told"}`; w.append(d); }
    return w;
  }
  function ideaStrip(t) {
    const ticks = ticksOf(t), n = ticks.filter((x) => x.ok === true).length, c = el("div", "card wide tk-strip"), g = el("div", "tk-grid");
    const head = el("div", "card-title-row");
    head.append(el("h3", null, n === 10 ? "An idea: all ten parts are in place" : t.dir ? `Potential ${t.dir}: ${n} of 10 parts in place` : `${n} of 10 parts in place`));
    for (const x of ticks) { const b = el("div", "tk-cell " + (x.ok === true ? "on" : x.ok === false ? "off" : "open")); b.append(el("strong", null, x.ok === true ? "✓" : x.ok === false ? "○" : "?"), el("span", null, x.label)); g.append(b); }
    c.append(head, g, el("p", "meta", "Ten things the investment philosophy asks of an idea. Setting them out as a list, and the 7 days for a recent call, are this dashboard’s own. A question mark is something the data here cannot tell."));
    return c;
  }
  function viewIdea(h) {
    const t = get(R.id), k = market(t.ticker);
    const top = el("div", "card wide tw-idea-head");
    const left = el("div");
    left.append(el("div", "big", `${t.ticker}${t.name ? " — " + t.name : ""}`));
    left.append(el("div", "meta", [t.sector, k ? `${fmt.money(k.spot)} on ${k.m.asOf}` : "no market data here: enter levels yourself", `started ${dayOf(Date.parse(t.created)) || t.created.slice(0, 10)}`].filter(Boolean).join(" · ")));
    const right = el("div", "tw-inline");
    right.append(choice([["long", "▲ Long"], ["short", "▼ Short"]], t.dir, (v) => {
      if (t.dir === v) return;
      // what was read and judged was for the other side: those parts start over, what you wrote stays
      if (t.dir) { delete t.fund.snap; delete t.fund.macroOk; delete t.fund.microOk; if (["time", "struct", "risk"].includes(t.step)) t.step = "fund"; }
      t.dir = v; delete t.struct.kind; touch(t);
      if (R.step !== t.step && t.step === "fund") go(`idea/${t.id}/fund`); else render();
    }, "Direction"));
    let arm = false;
    const drop = btn(t.step === "dropped" ? "Bring back" : "Drop idea", () => {
      if (t.step === "dropped") { t.step = t.dropFrom || "fund"; touch(t); render(); return; }
      const why = el("div", "tw-inline");
      let reason = "";
      if (arm) return;
      arm = true;
      why.append(field("Why drop it? (kept so you can learn from it)", input("text", "", (v) => { reason = v; })), btn("Drop", () => { t.dropFrom = t.step; t.step = "dropped"; t.dropWhy = trim(reason); touch(t); go("fund"); }), btn("Cancel", render));
      top.append(why);
    });
    right.append(drop, btn("Delete", () => {
      if (arm) return;
      arm = true;
      const w = el("div", "tw-inline");
      w.append(el("span", null, "Delete this idea completely?"), btn("Delete", () => { remove(t); go("fund"); }, "ghost-btn danger"), btn("Cancel", render));
      top.append(w);
    }));
    top.append(left, right);
    h.append(top);
    if (t.step === "dropped") { h.append(banner("warning", "This idea was dropped" + (t.dropWhy ? ": " + t.dropWhy : "."))); return; }
    h.append(ideaStrip(t));
    ({ fund: stepFund, time: stepTime, struct: stepStruct, risk: stepRisk })[R.step](h, t, k);
  }
  function remove(t) { J.doc.trades = J.doc.trades.filter((x) => x.id !== t.id); J.doc.gone[t.id] = Date.now() + 1; save(); }

  let mapTimer = null;
  function refreshMap(id) {
    clearTimeout(mapTimer);
    mapTimer = setTimeout(() => {
      const old = $(".flow", host()), strip = $(".tk-strip", host()), t = get(id);
      if (old && R.id === id && !old.contains(document.activeElement)) old.replaceWith(flowMap());
      if (strip && R.id === id && t) strip.replaceWith(ideaStrip(t));
    }, 300);
  }

  /** The list of what is still missing, and the button to the next step. Rebuilt as fields change. */
  function gateBox(t, step, onPass) {
    const c = el("div", "card wide tw-gate");
    const draw = (first) => {
      if (first !== true) refreshMap(t.id);
      c.replaceChildren();
      const g = gate(t, step), next = STEPS[stepNo(step) + 1], current = t.step === step;
      if (g.length) {
        c.append(el("div", "tile-label", "Still needed before moving on"));
        const ul = el("ul");
        for (const x of g) ul.append(el("li", null, x));
        c.append(ul);
      } else c.append(el("div", "tile-label", "✓ Everything on this step is done"));
      if (!next) return;
      const row = el("div", "tw-inline");
      const pass = (why) => {
        if (why) t.skips.push({ step, why, date: today() });
        // an idea with no dated catalyst is recorded as an exception to the investment philosophy, in your words
        if (step === "struct") { t.skips = t.skips.filter((s) => s.why.indexOf(NO_CAT) !== 0); if (!t.struct.catalysts.length) t.skips.push({ step: "struct", why: NO_CAT + trim(t.struct.noCat), date: today() }); }
        if (onPass) onPass();
        t.step = next.id;
        touch(t);
        go(`idea/${t.id}/${next.id}`);
      };
      if (!current) row.append(btn(`Go to ${next.name}`, () => go(`idea/${t.id}/${next.id}`), "tw-btn"));
      else if (!g.length) row.append(btn(`Next: ${next.name}`, () => pass(), "tw-btn"));
      else if (mustHave(t, step)) {
        let why = "";
        const b = btn("Move on anyway", () => { if (trim(why)) pass(trim(why)); });
        b.disabled = true;
        row.append(field("Moving on without these is outside the investment philosophy. Say why: it is recorded and compared in the track record", input("text", "", (v) => { why = v; b.disabled = !trim(v); })), b);
      }
      c.append(row);
    };
    draw(true);
    return { node: c, draw };
  }

  function stepFund(h, t, k) {
    const f = t.fund, c = microContext(t, k), mac = SHOW.macroRows(CURRENT), mic = SHOW.microRows(c);
    const g = gateBox(t, "fund", () => {
      f.snap = { date: today(), tide: CURRENT.tide && CURRENT.tide.score, bias: CURRENT.tide && CURRENT.tide.bias, ...(call() ? { call: call().v } : {}), stress: CURRENT.stress && CURRENT.stress.pct, macro: SHOW.tally(mac, t.dir), micro: SHOW.tally(mic, t.dir), ...(c && c.s ? { yard: SHOW.yard(c.s) } : {}) };
      if (c && c.ready) f.snap.profile = TC.PROFILES[t.dir][c.profile][0];
    });
    const set = (key) => (v) => { f[key] = v; touch(t); g.draw(); };
    h.append(el("h3", "tw-h", "Quantitative process"));
    const row = el("div", "panel-row tw-two");
    for (const [title, sub, list, key, text] of [["Macroeconomic", "TOP DOWN", mac, "macroOk", "I have read the top-down evidence"], ["Microeconomic", "BOTTOM UP", mic, "microOk", "I have read the bottom-up evidence"]]) {
      const cd = card(title, sub);
      if (list.length) {
        const n = SHOW.tally(list, t.dir), bar = el("div", "sw-tally");
        if (t.dir) for (const [cls, v, label] of [["for", n.for, `for a ${t.dir}`], ["against", n.against, "against"], ["context", n.neutral, "context"]]) if (v) { const p = el("span", cls, `${v} ${label}`); p.style.flex = v; bar.append(p); }
        if (t.dir) cd.append(bar); else cd.append(el("p", "meta", "Choose long or short above to mark each reading."));
        if (key === "microOk" && c && c.ready) {
          const box = el("div", "sw-setup"), p = TC.PROFILES[t.dir || "long"][c.profile];
          box.append(el("div", "ttl", t.dir ? `${t.ticker} as a ${t.dir}: ${p[0].toLowerCase()}` : `${t.ticker} against its group`));
          SHOW.pairBars(box, c.o, c.s, c);
          if (t.dir) {
            const cap = c.f.mcap, sz = !num(cap) ? null : t.dir === "short" ? cap >= TC.SHORT_CAP : cap >= TC.LONG_CAP[0] && cap <= TC.LONG_CAP[1], row3 = el("div", "tk-three"), word = t.dir === "long" ? "above" : "below";
            for (const [ok, yes, no, q] of [[{ fits: c.weak ? null : true, risky: null, no: false }[p[1]], `growth profile fits a ${t.dir}`, `growth profile does not fit a ${t.dir}`, c.weak ? "growth profile fits, but weakly" : "high-risk growth profile"], [{ for: true, against: false }[c.marks.pe] ?? null, `P/E ${word} the group in both years`, `P/E on the other side of the group`, "P/E gives no clear message"], [sz, t.dir === "short" ? "$20B or more" : "$3B to $10B", t.dir === "short" ? "under $20B" : "outside $3B to $10B", "size not known"]])
              row3.append(el("div", "chip " + (ok === true ? "for" : ok === false ? "against" : "context"), ok === true ? "✓ " + yes : ok === false ? "✗ " + no : "? " + q));
            box.append(row3);
          }
          cd.append(box);
        }
        if (key === "microOk" && c && !c.ready) cd.append(banner("warning", c.o ? "The numbers for this company’s group did not load, so the comparison against it is missing." : "Analyst earnings estimates are not available for this company, so growth cannot be compared."));
        cd.append(el("p", "meta sw-hint", "Click any line to see how it was worked out."));
        SHOW.list(cd, list, t.dir);
      } else cd.append(el("p", "meta", k && k.m.fund && k.m.fund.equity === false ? "This is a fund, so company evidence does not apply." : "No company data for this ticker here. Do this part from your own sources and note them below."));
      cd.append(check(text, f[key], set(key)));
      row.append(cd);
    }
    h.append(row, el("h3", "tw-h", "Qualitative process"));
    const q = card("Your judgment");
    q.append(field("The idea: why this stock, why this side, and why in the next one to three months?", input("area", f.thesis, set("thesis"), { rows: 3 })),
      field(t.dir === "short" ? "Why is the market marking this stock down, and is it right to?" : "Why is the market paying up for this stock, and is it right to?", input("area", f.edge, set("edge"), { rows: 2 }), "There is always a reason for a premium or a discount; most often it is growth ahead of, or behind, the group."),
      field("What would prove you wrong?", input("area", f.wrong, set("wrong"), { rows: 2 }), "It locks when you record the entry, so it cannot be moved afterwards."));
    if (t.dir === "short") {
      const cw = el("div", "tw-field");
      cw.append(el("span", "tw-flabel", "What is behind the earnings drop?"), choice(CAUSES, f.cause, (v) => { f.cause = v; touch(t); render(); }, "What is behind the earnings drop"));
      q.append(cw);
      // how far along the decline: only the middle of it is worth being short
      const pw = el("div", "tw-field"), strip = el("div", "tw-phases");
      strip.setAttribute("role", "group");
      strip.setAttribute("aria-label", "How far along its decline the stock is");
      PHASES.forEach(([n, name, what, ok]) => {
        const b = btn("", () => { f.phase = n; touch(t); render(); }, "tw-phase" + (ok ? " ok" : ""));
        b.append(el("strong", null, `${n}. ${name}`), el("span", null, what));
        b.setAttribute("aria-pressed", String(f.phase === n));
        strip.append(b);
      });
      pw.append(el("span", "tw-flabel", "How far along its decline is it?"), strip);
      if (f.phase === 1) pw.append(banner("warning", "Not confirmed yet. The usual confirmation is analysts cutting their estimates and the price breaking lower."));
      if (f.phase >= 4) pw.append(banner("warning", "Most of the fall has already happened. A stock this far down can sit still for years or snap back."));
      q.append(pw, shortChecks(t, k, c));
    }
    q.append(field(t.dir === "short" ? "Why should it lag both its sector and the market?" : "Why should it beat both its sector and the market?", input("text", f.beat, set("beat")), "A stock that only matches the market is worse than owning the market."));
    const themes = [...new Set(J.doc.trades.map((x) => trim(x.theme)).filter(Boolean))].slice(0, 12), ti = input("text", t.theme, (v) => { t.theme = trim(v).slice(0, 40); touch(t); g.draw(); }, { maxLength: 40 });
    if (themes.length) { const dl = document.createElement("datalist"); dl.id = "tw-themes"; for (const x of themes) { const o = document.createElement("option"); o.value = x; dl.append(o); } ti.setAttribute("list", "tw-themes"); q.append(dl); }
    q.append(field("Theme (optional): the story it belongs to, so the book can be checked for too much of one", ti));
    q.append(field("Management, competition, industry, key risks (optional)", input("area", f.risks, set("risks"), { rows: 2 })),
      field("Sources and notes (optional)", input("area", f.sources, set("sources"), { rows: 2 })));
    const cv = el("div", "tw-field");
    cv.append(el("span", "tw-flabel", "Conviction (1 low, 5 high)"), choice([1, 2, 3, 4, 5].map((n) => [n, String(n)]), f.conviction, set("conviction"), "Conviction"));
    q.append(cv);
    h.append(q, g.node);
  }
  const PHASES = [[1, "Topping", "growth slowing, the company still repeats its outlook", false], [2, "Confirmed", "the outlook is cut, holders sell", true], [3, "Reset", "a lower growth rate is accepted, turnaround talk starts", true],
    [4, "In a hole", "down by half or more, a new plan", false], [5, "Turnaround or not", "the plan works, or it does not", false]];
  /** The four checks a short gets before it goes further: name, true/false/null, what the data says. */
  function headChecks(t, k) {
    const f = k && k.m.fund, days = f && f.short ? f.short.days : null, by = t.time.by || TC.addDays(today(), 60), dv = TC.dividendState(k ? k.m : null, by, today());
    return [
      ["The business is weakening", t.fund.cause ? t.fund.cause === "business" : null, t.fund.cause ? (CAUSES.find((x) => x[0] === t.fund.cause) || [])[1] : "not answered yet"],
      ["In the middle of its decline", t.fund.phase ? t.fund.phase === 2 || t.fund.phase === 3 : null, t.fund.phase ? `phase ${t.fund.phase}` : "not answered yet"],
      ["Shorts can get out", num(days) ? days < TC.DAYS_TO_COVER[0] : null, num(days) ? `${days.toFixed(1)} days to buy back` : "no short-interest data"],
      ["No dividend to pay in the trade", { none: true, after: true, due: t.fund.divCut === "yes" ? true : false }[dv.state] ?? null, dv.why + (dv.state === "due" && t.fund.divCut ? `; you expect ${t.fund.divCut === "yes" ? "it to be cut" : "no cut"}` : "")],
    ];
  }
  function shortChecks(t, k, c) {
    const f = k && k.m.fund, rows = headChecks(t, k), dv = TC.dividendState(k ? k.m : null, t.time.by || TC.addDays(today(), 60), today());
    const w = el("div", "tw-field"), box = el("div", "tw-checks");
    for (const [name, ok, note] of rows) {
      const d = el("div", "tw-checkbox " + (ok === true ? "yes" : ok === false ? "no" : "open"));
      d.append(el("strong", null, (ok === true ? "✓ " : ok === false ? "✗ " : "? ") + name), el("span", null, note));
      box.append(d);
    }
    const si = f && f.short && num(f.short.pctFloat) ? `${(f.short.pctFloat * 100).toFixed(1)}% of the float is sold short` : "share of the float sold short: no data here";
    const sd = el("div", "tw-checkbox open");
    sd.append(el("strong", null, "Short interest: yours to read"), el("span", null, si + "; no level is dangerous by itself"));
    box.append(sd);
    if (dv.state === "due") { const dw = el("div", "tw-field"); dw.append(el("span", "tw-flabel", "Do you expect that dividend to be cut?"), choice([["yes", "Yes, cut"], ["no", "No"]], t.fund.divCut, (v) => { t.fund.divCut = v; touch(t); render(); }, "Do you expect the dividend to be cut")); w.append(dw); }
    const all = rows.every((r) => r[1] === true);
    w.append(el("span", "tw-flabel", "Head-checks for a short (this dashboard’s grouping)"), box, el("span", "meta", all ? "The four that can be ticked are in place, and short interest is yours to judge. A reason to keep working on it, not a trade yet." : "Each cross or question mark is something to settle before going further."));
    return w;
  }
  const CAUSES = [["business", "The business is weakening"], ["oneoff", "A one-off or accounting"], ["invest", "Planned investment for growth"], ["unsure", "Not sure yet"]];

  /** From today to the be-right date, with the 20-to-60-trading-day window shaded and each catalyst marked. */
  function windowBar(t) {
    const by = t.time.by, w = el("div");
    if (!isDate(by) || by <= today()) return w;
    const n = TC.weekdays(today(), by), [lo, hi] = TC.HORIZON, max = Math.max(n, hi) * 1.12, cats = t.struct.catalysts.filter((c) => c.d >= today()).map((c) => ({ n: TC.weekdays(today(), c.d), name: c.name, d: c.d }));
    const box = el("div", "chart-wrap");
    box.setAttribute("role", "img"); box.setAttribute("aria-label", `${n} trading days to ${by}; the investment philosophy works in ${lo} to ${hi}`);
    w.append(box);
    responsiveMount(box, (W) => {
      const svg = svgEl("svg", { viewBox: `0 0 ${W} 58`, width: W, height: 58 }), x = (d) => 4 + Math.min(d, max) / max * (W - 8);
      const r = (a, b, c, o) => { const q = svgEl("rect", { x: x(a), y: 22, width: Math.max(1, x(b) - x(a)), height: 12, rx: 3 }); q.style.fill = c; q.style.fillOpacity = o; svg.append(q); };
      r(0, max, "var(--muted)", ".16"); r(lo, hi, "var(--series-2)", ".3");
      const ln = svgEl("line", { x1: x(n), x2: x(n), y1: 14, y2: 38, "stroke-width": 3 }); ln.style.stroke = "var(--series-1)"; svg.append(ln);
      const half = `${n} trading days`.length * 3.2;
      txt(svg, `${n} trading days`, Math.max(half, Math.min(W - half, x(n))), 11, { a: "middle", size: 11.5, w: 700, fill: "var(--ink)" });
      for (const c of cats) { const d = svgEl("circle", { cx: x(c.n), cy: 28, r: 5, "stroke-width": 2 }); d.style.fill = c.d > by ? "var(--series-3)" : "var(--ink)"; d.style.stroke = "var(--surface)"; const tt = svgEl("title"); tt.textContent = `${c.name}, ${c.d}`; d.append(tt); svg.append(d); }
      txt(svg, String(lo), x(lo), 52, { a: "middle" }); txt(svg, String(hi), x(hi), 52, { a: "middle" });
      return svg;
    });
    const outside = n < lo || n > hi, late = cats.filter((c) => c.d > by);
    w.append(el("p", "meta", (outside ? `${n} trading days: outside the ${lo} to ${hi} the investment philosophy works in. ` : "") + (late.length ? `${late.map((c) => c.name).join(", ")} ${late.length > 1 ? "fall" : "falls"} after your date. ` : "") + "Dots are attached catalysts. Weekdays are counted and holidays ignored, which is this dashboard’s own count."));
    return w;
  }
  /** For a short judged to be still topping: has the fall been confirmed? */
  function confirmPair(t, k) {
    const c = microContext(t, k), m = k.m, est = c && num(c.estChange) ? c.estChange < -1 : null, px = num(m.sma200) && num(m.lo55) ? m.price < m.sma200 && m.price < m.lo55 : null, box = el("div", "tw-checks");
    for (const [name, ok, note] of [["Analysts have cut next year’s estimate by more than 1% (this dashboard’s own line)", est, c && num(c.estChange) ? `${signed(c.estChange)} over 90 days` : "no data"], ["Price has broken lower", px, num(m.sma200) ? "below its 200-day average and its 55-day low (this dashboard’s own definition)" : "no data"]]) { const d = el("div", "tw-checkbox " + (ok === true ? "yes" : ok === false ? "no" : "open")); d.append(el("strong", null, (ok === true ? "✓ " : ok === false ? "✗ " : "? ") + name), el("span", null, note)); box.append(d); }
    const w = el("div", "tw-field");
    w.append(el("span", "tw-flabel", "You judged it still topping. Is the fall confirmed?"), box);
    return w;
  }
  function stepTime(h, t, k) {
    const p = t.time, g = gateBox(t, "time"), row = el("div", "panel-row tw-two");
    const left = card("Price and your levels", "THIS DASHBOARD’S OWN BASICS"), chart = el("div"), right = card("Levels");
    const redraw = () => { chart.replaceChildren(); if (k && k.m.closes.filter(num).length > 20) priceChart(chart, k, p, t.ticker); };
    const hasChart = !!k && k.m.closes.filter(num).length > 20;
    if (hasChart) { left.append(chart, evidenceTable(timingEvidence(k.m).map((e) => ({ ...e, lean: 0 })), t.dir), el("p", "meta", "The investment philosophy’s own timing checklist is not available here, so these are context only.")); redraw(); if (t.dir === "short" && t.fund.phase === 1) left.append(confirmPair(t, k)); }
    else {
      left.append(el("p", "meta", canLookup() ? (LK.busy.has(t.ticker) ? "Loading this ticker’s price history…" : "Price history for this ticker is not loaded yet.") : "This page has no price history for this ticker. The copy on your Mac can load it; you can still enter your levels by hand here."));
      if (canLookup() && !LK.busy.has(t.ticker)) left.append(btn("Load detail", () => { LK.failed.delete(t.ticker); lookup(t.ticker); render(); }));
    }
    const inputs = {}, out = el("div", "tw-out");
    const set = (key) => (v) => { if (v === null || v === "") delete p[key]; else p[key] = v; touch(t); calc(); };
    const s = t.dir === "short" ? -1 : 1;
    const preset = (key, label, v) => btn(`${label} ${fmt.num(v, 2)}`, () => { p[key] = +v.toFixed(2); inputs[key].value = p[key]; touch(t); calc(); }, "ghost-btn tw-preset");
    const presets = { entry: el("div", "tw-presets"), stop: el("div", "tw-presets"), target: el("div", "tw-presets") };
    for (const [key, label] of [["entry", "Entry price"], ["stop", "Stop: the price that says you are wrong"], ["target", "Target price"]]) {
      inputs[key] = input("number", p[key], set(key), { min: 0, inputMode: "decimal" });
      right.append(field(label, inputs[key]), presets[key]);
    }
    const win = el("div"), goBox = el("div", "tw-field"), trig = field("What would make it timely?", input("text", p.trigger, set("trigger")));
    right.append(field("Be right by", input("date", p.by, set("by"), { min: TC.addDays(today(), 1) }), "If it has not worked by this date, the idea is due for review."), win,
      field("Timing notes (optional)", input("area", p.note, set("note"), { rows: 2 })), out);
    goBox.append(el("span", "tw-flabel", "Your timing decision"), choice([["now", "Put it on now"], ["wait", "Wait"]], p.go, (v) => { p.go = v; touch(t); render(); }, "Your timing decision"));
    right.append(goBox);
    if (p.go === "wait") right.append(trig);
    let timer = null;
    function calc() {
      clearTimeout(timer);
      timer = setTimeout(redraw, 250);
      const m = k && k.m, e = p.entry;
      for (const x of Object.values(presets)) x.replaceChildren();
      if (m && t.dir) {
        presets.entry.append(preset("entry", "Price now", m.price));
        if (num(e)) {
          const ok = (v, side) => num(v) && v > 0 && (v - e) * s * side > e * 0.001;
          for (const [l, v] of [["1.5 ATR", e - s * 1.5 * m.atr], ["2 ATR", e - s * 2 * m.atr], s > 0 ? ["20-day low", m.lo20] : ["20-day high", m.hi20], s > 0 ? ["55-day low", m.lo55] : ["55-day high", m.hi55], ["50-day avg", m.sma50], ["200-day avg", m.sma200]]) if (ok(v, -1)) presets.stop.append(preset("stop", l, v));
          const risk = num(p.stop) ? Math.abs(e - p.stop) : null;
          for (const [l, v] of [["2× risk", risk ? e + s * 2 * risk : null], ["3× risk", risk ? e + s * 3 * risk : null], s > 0 ? ["55-day high", m.hi55] : ["55-day low", m.lo55], s > 0 ? ["1-year high", m.hi252] : ["1-year low", m.lo252], ["PEG of 1 (a what-if)", pegOne(k)]]) if (ok(v, 1)) presets.target.append(preset("target", l, v));
        }
      }
      win.replaceChildren(windowBar(t));
      out.replaceChildren();
      const rr = TC.rewardRisk(p);
      if (num(e) && num(p.stop) && num(p.target) && !TC.planProblems(t.dir, { ...p, by: "9999-12-31" }, today()).length) {
        const sd = Math.abs(p.stop / e - 1) * 100, td = Math.abs(p.target / e - 1) * 100;
        out.append(kvRow("Reward to risk", rr.toFixed(2) + " to 1", num(rules().minRR) ? (rr >= rules().minRR ? "pass" : "fail") : null));
        out.append(kvRow("Distance to stop", `${pct(sd)}${m && m.atr ? ` (${(Math.abs(e - p.stop) / m.atr).toFixed(1)} ATR)` : ""}`), kvRow("Distance to target", pct(td)));
        if (p.by && p.by > today()) {
          const mv = moveBy(t.ticker, p.by);
          if (mv) {
            out.append(kvRow(`Typical move by ${p.by}`, `±${pct(mv.pct)} (from ${mv.src})`));
            out.append(kvRow("Target, in typical moves", (td / mv.pct).toFixed(2) + "×"), kvRow("Stop, in typical moves", (sd / mv.pct).toFixed(2) + "×"));
            if (td / mv.pct > 2) out.append(banner("warning", "The target is more than two typical moves away for the time allowed."));
          }
        }
        if (m && m.atr && Math.abs(e - p.stop) < m.atr) out.append(banner("warning", "The stop is closer than one normal day's range, so noise alone could hit it."));
      }
      g.draw();
    }
    row.append(left, right);
    h.append(row, g.node);
    if (!t.dir) h.prepend(banner("warning", "Choose long or short first."));
    calc();
  }

  function stepStruct(h, t, k) {
    const s = t.struct, p = t.time, g = gateBox(t, "struct");
    /* catalysts */
    const cc = card("Catalysts", "WHAT MAKES IT MOVE, AND WHEN");
    const cal = [];
    const m = k && k.m;
    if (m && m.earnings && m.earnings.next) cal.push({ d: m.earnings.next, name: `${t.ticker} earnings`, src: "Yahoo" });
    if (m && m.exDiv) cal.push({ d: m.exDiv, name: `${t.ticker} ex-dividend`, src: "Yahoo" });
    for (const e of (CURRENT.trade && CURRENT.trade.calendar) || []) if (e.d >= today() && p.by && e.d <= p.by) cal.push(e);
    for (const x of s.catalysts) if (!cal.some((y) => y.d === x.d && y.name === x.name)) cal.push(x);
    cal.sort((a, b) => (a.d < b.d ? -1 : 1));
    const has = (c) => s.catalysts.some((x) => x.d === c.d && x.name === c.name);
    if (cal.length) cc.append(table(["", { t: "Event", txt: true }, { t: "Date", txt: true }, { t: "", txt: true }], cal.map((c) => {
      const i = document.createElement("input");
      i.type = "checkbox"; i.checked = has(c);
      i.setAttribute("aria-label", "Attach " + c.name + " on " + c.d);
      i.addEventListener("change", () => { s.catalysts = s.catalysts.filter((x) => !(x.d === c.d && x.name === c.name)); if (i.checked) s.catalysts.push({ d: c.d, name: c.name, src: c.src }); touch(t); g.draw(); warn(); });
      return [i, c.name, `${c.d} (${inDays(c.d)})`, p.by && c.d > p.by ? "after your date to be right by" : ""];
    })));
    let cn = "", cd = "";
    const addRow = el("div", "tw-inline");
    addRow.append(field("Add your own catalyst", input("text", "", (v) => { cn = v; }, { placeholder: "product launch, court ruling, guidance…" })), field("Date", input("date", "", (v) => { cd = v; }, { min: today() })),
      btn("Add", () => { if (trim(cn) && isDate(cd)) { s.catalysts.push({ d: cd, name: trim(cn), src: "you" }); touch(t); render(); } }));
    cc.append(addRow, field("The investment philosophy asks for a catalyst inside the window. None here because… (only needed if none is attached; it is kept with the trade)", input("text", s.noCat, (v) => { s.noCat = v; touch(t); g.draw(); })));
    if (m && m.earnings && m.earnings.past.length) {
      const past = m.earnings.past;
      cc.append(el("p", "tile-note", `Last ${past.length} earnings reactions: ${past.map((x) => signed(x.move)).join(", ")}. Average size ${pct(avgMove(m))}.`));
    }
    h.append(cc);

    const sc = card("Compare structures"), detail = el("div");
    if (TC.planProblems(t.dir, p, today()).length) {
      sc.append(el("p", "meta", "Finish the Timing step first: structures are compared at your entry, stop, target and date."));
      h.append(sc, g.node);
      return;
    }
    const exps = k && k.vol ? k.vol.exps.filter((e) => TC.days(today(), e.d) > 0) : [];
    if (!s.x || (exps.length && !exps.some((e) => e.d === s.x))) { const need = s.catalysts.reduce((a, c) => (c.d > a ? c.d : a), p.by); const pick = exps.find((e) => e.d >= need) || exps[exps.length - 1]; s.x = pick ? pick.d : s.x; }
    const strikesFor = (x) => { const e = exps.find((q) => q.d === x); return e ? e.k : []; };
    const paramsFor = (kind) => (s.kind === kind && TC.strikesOk(kind, s) ? { x: s.x, k1: s.k1, k2: s.k2 } : { x: s.x, ...TC.defaultStrikes(kind, strikesFor(s.x), p) });
    const choose = (kind) => { const d = paramsFor(kind); s.kind = kind; s.k1 = d.k1 ?? null; s.k2 = d.k2 ?? null; s.q = {}; touch(t); render(); };
    if (exps.length) sc.append(field("Option expiry", select(exps.map((e) => [e.d, `${e.d} (${plural(TC.days(today(), e.d), "day")})`]), s.x, (v) => { s.x = v; if (s.kind) { const d = TC.defaultStrikes(s.kind, strikesFor(v), p); s.k1 = d.k1 ?? null; s.k2 = d.k2 ?? null; } s.q = {}; touch(t); render(); }), "Starts at the first standard monthly expiry on or after your date and catalysts."));
    else sc.append(el("p", "meta", "No option data for this ticker here, so only shares can be compared. You can still choose an option structure from the list and type the strikes and your broker's prices."));
    const kinds = Object.keys(TC.STRUCTURES).filter((x) => TC.STRUCTURES[x].dir === t.dir);
    const cmp = el("div");
    sc.append(cmp);
    const drawCompare = () => cmp.replaceChildren(table([
      { t: "Structure" }, { t: "Strikes", txt: true }, { t: "Pay (or receive)", title: "Per share or per contract of 100 shares" }, { t: "Risk", title: "Shares: loss at your stop. Options: the most you can lose." },
      { t: "Most you can make" }, { t: "Breakeven at expiry" }, { t: `At target`, title: "If the stock is at your target on your date" }, { t: "At stop", title: "If the stock is at your stop on your date" }, { t: "Made per $1 risked", title: "Profit at target divided by risk" }, "",
    ], kinds.map((kind) => {
      const st = TC.STRUCTURES[kind], d = paramsFor(kind), ok = TC.strikesOk(kind, d);
      const q = ok ? pricing(t, kind, d) : null;
      const b = btn(s.kind === kind ? "✓ Chosen" : "Choose", () => choose(kind));
      if (!q || !q.px) return [st.name, st.k ? [d.k1, d.k2].filter(num).join(" / ") || "—" : "", "—", "—", "—", "—", "—", "—", "—", b];
      return [st.name, st.k ? [d.k1, d.k2].filter(num).join(" / ") : "", q.cost >= 0 ? usd(q.cost, 2) : `receive ${usd(-q.cost, 2)}`, usd(q.risk, 2), usd(q.limits.gain, 2), q.be.map((x) => fmt.money(x)).join(", ") || "—",
        { t: sgnUsd(q.target, 2), cls: q.target > 0 ? "pos" : "neg" }, { t: sgnUsd(q.stop, 2), cls: q.stop > 0 ? "pos" : "neg" }, num(q.rr) ? q.rr.toFixed(2) : "—", b];
    }), { row: (i) => ({ sel: kinds[i] === s.kind }) }));
    drawCompare();
    sc.append(el("p", "tile-note", `Assumes the stock is at your entry of ${fmt.money(p.entry)} today and at the target or stop on ${p.by}. Option prices are a model built from Yahoo's delayed quotes; before fees, with volatility unchanged and no early exercise. A stop on shares can be jumped by an overnight gap. Strikes start at your entry, with the far leg at your target (or at your stop for a sold spread).`));
    sc.append(el("p", "tile-note", "These eight structures and this comparison are this dashboard’s own; the investment philosophy’s structures are not available here."));
    sc.append(el("p", "tile-note", "The last column is not like for like: shares count only the loss at your stop, while options count everything you can lose. Shares look better the tighter the stop, and a tight stop is also the one most easily hit by noise."));
    if (k && k.vol) {
      const v = iv30(k);
      if (num(v) && num(m.rv20)) sc.append(el("p", "tile-note", `Options price in ${pct(v, 0)} volatility over the next 30 days. The stock moved at ${pct(m.rv20, 0)} over the past month${num(m.rvRank) ? `, which is higher than ${Math.round(m.rvRank)}% of the past year` : ""}. Option data from ${fmtTime(k.vol.fetchedAt).toLowerCase()}.`));
    }
    h.append(sc, detail);

    const warnBox = el("div");
    function warn() {
      warnBox.replaceChildren();
      const st = TC.STRUCTURES[s.kind];
      if (!st || !st.k || !s.x) return;
      const late = s.catalysts.filter((c) => c.d > s.x);
      if (late.length) warnBox.append(banner("serious", `${late.map((c) => c.name).join(", ")} ${late.length > 1 ? "fall" : "falls"} after this option expires.`));
      if (p.by > s.x) warnBox.append(banner("warning", `The option expires before your date to be right by (${p.by}), so the figures above are for expiry day.`));
    }
    function drawDetail() {
      detail.replaceChildren();
      const st = TC.STRUCTURES[s.kind];
      if (!st) return;
      const c = card("Chosen: " + st.name);
      const ctl = el("div", "tw-inline");
      if (st.k) {
        const ks = strikesFor(s.x);
        const pick = (key, label) => field(label, ks.length ? select(ks.map((x) => [String(x), fmt.num(x, 2)]), String(s[key] ?? ""), (v) => { s[key] = parseFloat(v); s.q = {}; touch(t); render(); })
          : input("number", s[key], (v) => { s[key] = v; s.q = {}; touch(t); g.draw(); }, { min: 0 }));
        if (!ks.length) ctl.append(field("Expiry", input("date", s.x, (v) => { s.x = v; s.q = {}; touch(t); g.draw(); }, { min: today() })));
        ctl.append(pick("k1", st.k === 1 ? "Strike" : s.kind.startsWith("short") ? "Sell strike" : "Buy strike"));
        if (st.k === 2) ctl.append(pick("k2", s.kind.startsWith("short") ? "Buy strike (protection)" : "Sell strike"));
        if (!ks.length) ctl.append(btn("Show legs", render));
      }
      c.append(ctl);
      if (!TC.strikesOk(s.kind, s)) c.append(banner("warning", st.k === 2 ? "Choose two different strikes in the right order." : "Choose an expiry and a strike."));
      else {
        const q = pricing(t, s.kind, s), out = el("div", "panel-row tw-two");
        if (st.k) {
          c.append(table(["Leg", { t: "Model price" }, { t: "Your broker's price" }], q.legs.map((l, i) => {
            const mk = k ? TC.legValue({ ...l, iv: undefined }, p.entry, today(), k) : null;
            const key = legKey(l);
            const inp = input("number", (s.q || {})[key], (v) => { s.q = s.q || {}; if (num(v) && v > 0) s.q[key] = v; else delete s.q[key]; touch(t); g.draw(); clearTimeout(drawDetail.t); drawDetail.t = setTimeout(refresh, 400); }, { min: 0, inputMode: "decimal" });
            inp.setAttribute("aria-label", "Your price for this leg");
            return [el("div", "tw-leg", `${l.side > 0 ? "Buy" : "Sell"} ${t.ticker} ${l.expiry} ${fmt.num(l.strike, 2)} ${l.k}`), mk ? fmt.money(mk.px) : "—", inp];
          })));
          c.append(el("p", "tile-note", "Type the mid price your broker shows, per share. It replaces the model everywhere below."));
        }
        c.append(out);
        const refresh = () => {
          out.replaceChildren();
          drawCompare();
          const r = pricing(t, s.kind, s);
          if (!r.px) { out.append(el("p", "meta", "Enter a price for every leg to see the payoff.")); return; }
          const a = el("div"), b = el("div"), unit = st.k ? "contract" : "share";
          payoffChart(a, t, r);
          b.append(kvRow(r.cost >= 0 ? `Cost per ${unit}` : `Received per ${unit}`, usd(Math.abs(r.cost), 2)), kvRow(st.k ? "Most you can lose" : "Loss at your stop", usd(r.risk, 2)), kvRow("Most you can make", usd(r.limits.gain, 2)),
            kvRow("Breakeven at expiry", r.be.map((x) => fmt.money(x)).join(", ") || "—"), kvRow(`At target on ${r.when}`, sgnUsd(r.target, 2)), kvRow(`At stop on ${r.when}`, sgnUsd(r.stop, 2)), kvRow("Made per $1 risked", num(r.rr) ? "$" + r.rr.toFixed(2) : "—"));
          if (r.now && st.k) b.append(kvRow("Moves like this many shares (delta)", r.now.delta.toFixed(0)), kvRow("Value change per day, nothing else moving (theta)", sgnUsd(r.now.theta, 2)), kvRow("Value change per volatility point (vega)", sgnUsd(r.now.vega, 2)));
          out.append(a, b);
        };
        refresh();
      }
      c.append(warnBox);
      detail.append(c);
      warn();
    }
    drawDetail();
    h.append(g.node);
  }

  function rulesNeeded(h) {
    h.append(banner("warning", "Set your account size and risk per trade first. They are yours to choose, so nothing is filled in for you.", btn("Open your rules", () => go("rules"))));
  }

  function stepRisk(h, t, k) {
    const bad = ["fund", "time", "struct"].flatMap((s) => (t.skips.some((x) => x.step === s) && s === "fund" ? [] : gate(t, s)));
    if (TC.planProblems(t.dir, t.time, today()).length || gate(t, "struct").length) {
      h.append(banner("warning", "Earlier steps have changed or are incomplete: " + bad.join(" "), btn("Go back", () => go(`idea/${t.id}/${TC.planProblems(t.dir, t.time, today()).length ? "time" : "struct"}`))));
      return;
    }
    if (!num(rules().account) || !num(rules().riskPct)) rulesNeeded(h);
    const row = el("div", "panel-row tw-two"), c1 = card("Size"), c2 = card("Check against your rules"), c3 = card("Record the entry"), out1 = el("div"), out2 = el("div");
    const m = el("div", "tw-field");
    m.append(el("span", "tw-flabel", "Paper or real money?"), choice([["paper", "Practice (does not count)"], ["real", "Real money"]], t.mode, (v) => { t.mode = v; touch(t); calc(); }, "Paper or real money"));
    const unit = TC.STRUCTURES[t.struct.kind].k ? "contracts" : "shares";
    const qIn = input("number", t.size.qty, (v) => { t.size.qty = v; touch(t); calc(); }, { min: 1, step: "1", inputMode: "numeric" });
    c1.append(m, field(`How many ${unit}?`, qIn), out1);
    const ov = field("Overriding a rule? Say why (kept with the trade)", input("text", t.size.override, (v) => { t.size.override = v; touch(t); draw3(); }));
    c2.append(out2, ov);
    row.append(c1, c2);
    h.append(row, c3);
    function calc() {
      const z = sizing(t), r = rules();
      out1.replaceChildren(); out2.replaceChildren();
      if (z.p.px) {
        out1.append(kvRow("Structure", TC.STRUCTURES[t.struct.kind].name), kvRow(`Risk per ${unit.slice(0, -1)}`, usd(z.p.risk, 2)));
        if (num(z.max)) {
          out1.append(kvRow("Most your rules allow", plural(z.max, unit.slice(0, -1))));
          if (z.max > 0) out1.append(btn(`Use ${fmt.num(z.max, 0)}`, () => { t.size.qty = z.max; qIn.value = z.max; touch(t); calc(); }, "ghost-btn tw-preset"));
          else out1.append(banner("warning", `One ${unit.slice(0, -1)} already risks or costs more than your rules allow.`));
        }
        if (z.extra) {
          out1.append(kvRow("Money at risk", `${usd(z.extra.risk)}${num(z.info.riskPct) ? ` (${pct(z.info.riskPct, 2)} of account)` : ""}`), kvRow("Cash tied up", `${usd(t.size.qty * z.p.capital)}${num(z.info.posPct) ? ` (${pct(z.info.posPct)})` : ""}`), kvRow("Profit at target", sgnUsd(t.size.qty * z.p.target)), kvRow("Market exposure", sgnUsd(z.extra.usd)));
          const e = k && k.m.earnings, av = k && avgMove(k.m);
          if (e && e.next && e.next <= t.time.by && num(av) && z.extra.risk > 0) {
            const S = t.time.entry * (1 + (t.dir === "long" ? -1 : 1) * av / 100), v = z.p.at(S, today());
            if (num(v)) out1.append(banner(-v * t.size.qty > z.extra.risk * 1.001 ? "serious" : "", `Earnings on ${e.next} fall inside this trade. An average reaction (${pct(av)}) against you would cost about ${usd(-v * t.size.qty)}, or ${(-v * t.size.qty / z.extra.risk).toFixed(1)}× your planned risk. Gaps can jump a stop.`));
          }
          const cs = live(t.mode).filter((x) => x.ticker !== t.ticker).map((x) => { const [a, b] = aligned(t.ticker, x.ticker); const co = TC.correlation(a, b); return num(co) ? { tk: x.ticker, c: co * (x.dir === t.dir ? 1 : -1) } : null; }).filter(Boolean).sort((a, b) => b.c - a.c);
          if (cs.length) out1.append(kvRow("Moves most like your open", `${cs[0].tk} (${cs[0].c.toFixed(2)})`, cs[0].c > 0.7 ? "fail" : null));
          if (live(t.mode).some((x) => x.ticker === t.ticker)) out1.append(banner("warning", `You already hold ${t.ticker} in this portfolio.`));
        }
      }
      if (z.after) {
        const fmtv = (c) => (c.unit === "%" ? pct(c.value) : num(c.value) ? fmt.num(c.value, 2) : "—");
        if (z.extra) out2.append(bookCard([...live(t.mode).map((q) => exposureOf(q, TC.openQty(q))), { ...z.extra, dir: t.dir }], "The book with this trade in it", "Nothing to point out with this trade in."));
        if (z.checks.length) out2.append(table(["Rule", "With this trade", { t: "Your limit" }, { t: "", txt: true }], z.checks.map((c) => [c.name, fmtv(c), c.limit + (c.unit || ""), { t: c.ok ? "✓ ok" : "✗ broken", cls: c.ok ? "pos" : "neg" }])));
        else out2.append(el("p", "meta", "You have not set any limits to check. Add them in Your rules."));
        const b = z.before, a = z.after, line = (n, key) => [n, pct(b[key]), pct(a[key])];
        if (num(r.account)) out2.append(el("div", "tile-label tw-gap", `${t.mode === "real" ? "Real" : t.mode === "paper" ? "Paper" : "Whole"} portfolio, percent of account`), table(["", "Before", "After"], [line("Gross exposure", "grossPct"), line("Net exposure (long minus short)", "netPct"), line("Net exposure, beta adjusted", "betaPct"), line("Total open risk", "heatPct")]));
      } else out2.append(el("p", "meta", "Choose a size to check it."));
      ov.hidden = !z.checks.some((c) => !c.ok) && !trim(t.size.override);
      refreshMap(t.id);
      draw3();
    }
    const fill = { date: today(), fee: 0, px: null };
    function draw3() {
      const keep = document.activeElement && c3.contains(document.activeElement);
      if (keep) return;
      c3.replaceChildren(el("div", "card-title-row"));
      c3.firstChild.append(el("h3", null, "Record the entry"));
      const gaps = gate(t, "risk");
      if (gaps.length) {
        c3.append(el("div", "tile-label", "Still needed"));
        const ul = el("ul"); gaps.forEach((x) => ul.append(el("li", null, x)));
        c3.append(ul);
        return;
      }
      const p = pricing(t, t.struct.kind, t.struct);
      fill.px = p.px.map((x) => +x.toFixed(2));
      c3.append(el("p", "meta", "Place the order with your broker, then record what you actually got. This page does not place orders."));
      const r = el("div", "tw-inline");
      r.append(field("Date", input("date", fill.date, (v) => { fill.date = v; }, { max: today() })));
      p.legs.forEach((l, i) => r.append(field(l.k === "stock" ? "Price paid or received" : `${l.side > 0 ? "Bought" : "Sold"} ${fmt.num(l.strike, 2)} ${l.k} at`, input("number", fill.px[i], (v) => { fill.px[i] = v; }, { min: 0 }))));
      r.append(field("Fees ($)", input("number", fill.fee, (v) => { fill.fee = v || 0; }, { min: 0 })));
      const msg = el("div");
      r.append(btn(`Record ${t.mode === "real" ? "real" : "paper"} entry: ${fmt.num(t.size.qty, 0)} ${unit}`, () => {
        const strip = p.legs.map(({ iv, ...l }) => l);
        if (!isDate(fill.date) || fill.date > today() || !fill.px.every((x) => num(x) && x >= 0) || !(fill.px.some((x) => x > 0))) { msg.replaceChildren(banner("warning", "Enter a date up to today and a price for every leg.")); return; }
        const risk = TC.riskPerUnit(strip, fill.px, t.time);
        if (!num(risk)) { msg.replaceChildren(banner("warning", "At that price there is no defined risk (check it against your stop).")); return; }
        t.legs = strip;
        t.fills = [{ t: "open", date: fill.date, qty: t.size.qty, px: fill.px.slice(), fee: fill.fee || 0 }];
        t.stopNow = t.time.stop; t.targetNow = t.time.target;
        t.plan0 = { entry: t.time.entry, stop: t.time.stop, target: t.time.target, by: t.time.by };
        t.broke = sizing(t).checks.filter((c) => !c.ok).map((c) => c.name);
        t.regime = { ...(call() ? { call: call().v } : {}), tide: CURRENT.tide && CURRENT.tide.score, stress: CURRENT.stress && CURRENT.stress.pct };
        setRisk(t);
        t.step = "live";
        touch(t);
        go("pos/" + t.id);
      }, "tw-btn"));
      c3.append(r, msg);
    }
    calc();
  }
  function setRisk(t) {
    const plan = t.plan0 || t.time;
    t.risk0 = t.fills.filter((f) => f.t === "open").reduce((a, f) => { const r = TC.riskPerUnit(t.legs, f.px, plan); return a + (num(r) ? r * f.qty : 0); }, 0);
  }

  /* ------------------------------ live portfolio ------------------------------ */

  function alerts(t) {
    const out = [], k = market(t.ticker), s = t.dir === "short" ? -1 : 1, S = k ? k.spot : null, td = today();
    const add = (sev, text) => out.push({ sev, text, t });
    if (num(S)) {
      if (num(t.stopNow) && (S - t.stopNow) * s <= 0) add(3, `${t.ticker} is at ${fmt.money(S)}, through your stop of ${fmt.money(t.stopNow)}.`);
      else if (num(t.targetNow) && (S - t.targetNow) * s >= 0) add(2, `${t.ticker} is at ${fmt.money(S)}, at or past your target of ${fmt.money(t.targetNow)}.`);
    } else add(1, `${t.ticker} has no market price here. Update its price yourself.`);
    if (!num(t.stopNow) && t.legs.every((l) => l.k === "stock")) add(2, `${t.ticker} has no stop.`);
    const by = t.byNow || t.time.by;
    if (by && by < td) add(2, `${t.ticker} is past the date you gave it to be right (${by}).`);
    const x = t.legs.map((l) => l.expiry).filter(Boolean).sort()[0];
    if (x && TC.days(td, x) < 0) add(3, `${t.ticker} option expired on ${x}. Record how it finished.`);
    else if (x && TC.days(td, x) <= 14) add(2, `${t.ticker} option expires ${inDays(x)} (${x}).`);
    const open = TC.opened(t), seen = t.notes.map((n) => n.date).sort().pop() || open;
    for (const c of t.struct.catalysts) {
      const n = TC.days(td, c.d);
      if (n < 0 && c.d >= open && seen <= c.d) add(2, `${c.name} happened on ${c.d} and ${t.ticker} has no review since. Does the thesis still hold?`);
      else if (n >= 0 && n <= 5) add(1, `${t.ticker}: ${c.name} ${inDays(c.d)}.`);
    }
    if (t.struct.catalysts.length && t.struct.catalysts.every((c) => c.d < td) && !(by && by < td)) add(1, `Nothing is left ahead of ${t.ticker} inside its date: every attached catalyst has passed.`);
    const held = TC.weekdays(open, td);
    if (num(held) && held > TC.HORIZON[1]) add(1, `${t.ticker} has been held ${held} trading days, past the one-to-three-month window (this dashboard’s own count).`);
    if (t.dir === "short" && k) {
      const f = k.m.fund, dc = f && f.short ? f.short.days : null, dv = TC.dividendState(k.m, t.byNow || t.time.by || TC.addDays(td, 60), td);
      if (num(dc) && dc >= TC.DAYS_TO_COVER[0]) add(1, `${t.ticker}: it would take shorts ${dc.toFixed(1)} days to buy back.`);
      if (dv.state === "due") add(1, `${t.ticker}: ${dv.why}.`);
    }
    const e = k && k.m.earnings && k.m.earnings.next;
    if (e && TC.days(td, e) >= 0 && TC.days(td, e) <= 5 && !t.struct.catalysts.some((c) => c.d === e)) add(1, `${t.ticker} reports earnings ${inDays(e)}, which is not among this trade's catalysts.`);
    if (num(rules().reviewDays) && TC.days(seen, td) >= rules().reviewDays) add(1, `${t.ticker} has not been reviewed for ${plural(TC.days(seen, td), "day")}.`);
    return out;
  }

  /** The investment philosophy's book rules as a picture of both sides and a short list. Described, never enforced. */
  function bookCard(ps, title, clear) {
    const c = card(title, "DESCRIBED, NOT ENFORCED"), run = callRun(), L = ps.filter((p) => p.dir === "long"), M = ps.filter((p) => p.dir === "short");
    if (!ps.length) { c.append(el("p", "meta", "No open positions yet.")); return c; }
    const sum = (a) => a.reduce((s, p) => s + Math.abs(p.usd || 0), 0), l = sum(L), s = sum(M), mx = Math.max(l, s, 1);
    const bar = el("div", "bk-split");
    bar.setAttribute("role", "img");
    bar.setAttribute("aria-label", `${plural(M.length, "short")} worth ${usd(s)}, ${plural(L.length, "long")} worth ${usd(l)}`);
    for (const [cls, n, v, w] of [["short", M.length, s, "short"], ["long", L.length, l, "long"]]) { const half = el("div", "bk-half " + cls), b = el("div", "bk-bar"); b.style.width = (v / mx) * 100 + "%"; half.append(b, el("span", null, `${plural(n, w)} · ${usd(v)}`)); bar.append(half); }
    c.append(bar, el("p", "meta", run ? `Your call: ${CALLS[run.v]}, reviewed ${run.days === 0 ? "today" : plural(run.days, "day") + " ago"}.` : "No macro call recorded (Research, stage 3)."));
    const rows = TC.bookChecks(ps, run ? { v: run.v, d: run.since } : null);
    if (!rows.length) c.append(el("p", "meta", clear));
    else { const ul = el("ul", "tw-todo"); for (const r of rows) { const li = el("li", "s" + (r.sev + (r.sev ? 1 : 0))); li.append(el("span", "ico", ["○", "◆", "⚠"][r.sev]), el("span", "tw-grow", r.text)); ul.append(li); } c.append(ul); }
    return c;
  }

  function viewPortfolio(h) {
    const list = live(modeFilter), r = rules(), x = portfolio(modeFilter === "all" ? null : modeFilter);
    if (!num(r.account)) rulesNeeded(h);
    const pl = list.map((t) => ({ t, mk: marksFor(t) })).map((o) => ({ ...o, p: TC.profit(o.t, o.mk && o.mk.px) }));
    const known = pl.filter((o) => num(o.p.total)), total = known.reduce((a, o) => a + o.p.total, 0);
    const tiles = el("div", "tw-tiles"), of = (v) => (num(v) ? pct(v) + " of account" : "");
    tiles.append(tile("Open positions", String(list.length), modeFilter === "all" ? "real and paper together" : modeFilter + " only"),
      tile("Profit on open positions", list.length ? sgnUsd(total) : "—", known.length < list.length ? `${list.length - known.length} without a price` : num(r.account) && list.length ? pct(total / r.account * 100, 2) + " of account" : "", total > 0 ? "up" : total < 0 ? "down" : ""),
      tile("Total open risk", usd(x.heat), of(x.heatPct) || "if every stop is hit"), tile("Long", usd(x.long), of(x.longPct)), tile("Short", usd(x.short), of(x.shortPct)),
      tile("Net exposure", sgnUsd(x.net), of(x.netPct)), tile("Net, beta adjusted", x.betaKnown ? sgnUsd(x.beta) : "—", x.betaKnown ? of(x.betaPct) : "a beta is missing"));
    h.append(tiles);

    h.append(bookCard(list.map((t) => exposureOf(t, TC.openQty(t))), "The book against the investment philosophy", "Nothing to point out: both sides are held, sizes and groups are as the investment philosophy has them."));

    const todo = list.flatMap(alerts);
    for (const i of ideas()) {
      const n = TC.days(dayOf(i.u), today());
      if (num(r.reviewDays) && n >= r.reviewDays) todo.push({ sev: 0, text: `${i.ticker} idea has sat at ${STEPS[stepNo(i.step)].name} for ${plural(n, "day")}. Move it on or drop it.`, t: i });
    }
    for (const t of closedTrades(modeFilter)) if (!trim(t.t.exit.lesson)) todo.push({ sev: 0, text: `${t.t.ticker} closed on ${t.closed} without a lesson written down.`, t: t.t });
    todo.sort((a, b) => b.sev - a.sev);
    const m = card("Stay in motion", todo.length ? plural(todo.length, "item") : "");
    if (todo.length) {
      const ul = el("ul", "tw-todo");
      for (const a of todo.slice(0, 30)) {
        const li = el("li", "s" + a.sev);
        li.append(el("span", "ico", ["○", "◆", "⚠", "⚠"][a.sev]), el("span", "tw-grow", a.text), btn("Open", () => openTrade(a.t)));
        ul.append(li);
      }
      m.append(ul);
    } else m.append(el("p", "meta", list.length ? "Nothing needs attention right now." : "No live positions. Ideas reach this point through the steps above."));
    h.append(m);

    const c = card("Live positions");
    if (list.length) c.append(table(["Position", { t: "", txt: true }, { t: "Structure", txt: true }, "Size", "Quantity", "Entry", "Now", "Profit", "R", "Stop", "Target", "Held", { t: "Next catalyst", txt: true }], pl.map(({ t, mk, p }) => {
      const a = TC.avgPx(t, "open"), stock = t.legs.every((l) => l.k === "stock"), next = t.struct.catalysts.filter((q) => q.d >= today()).sort((u, v) => (u.d < v.d ? -1 : 1))[0];
      const per = (px) => (px ? fmt.money(stock ? px[0] : Math.abs(TC.unitAt(t.legs, px)) / 100) : "—");
      const nm = el("div");
      nm.append(el("span", "tk", t.ticker), document.createTextNode(" "), el("span", "tk-name", t.name));
      return [nm, `${t.dir} · ${t.mode}`, structName(t), (() => { const cap = exposureOf(t, TC.openQty(t)).cap; return cap ? `${fmt.cap(cap)} ${TC.capClass(cap)}` : "—"; })(), fmt.num(TC.openQty(t), 0), per(a), { t: per(mk && mk.px), title: mk ? `${mk.src}, ${mk.date}` : "" }, { t: sgnUsd(p.total), cls: p.total > 0 ? "pos" : p.total < 0 ? "neg" : "" }, rTxt(TC.rMultiple(t, p.total)),
        num(t.stopNow) ? fmt.money(t.stopNow) : "—", num(t.targetNow) ? fmt.money(t.targetNow) : "—", plural(TC.days(TC.opened(t), today()), "day"), next ? `${next.name} ${inDays(next.d)}` : "—"];
    }), { row: (i) => ({ click: () => openTrade(list[i]), label: "Open " + list[i].ticker }) }), el("p", "tile-note", "Stock prices are from the last data update, not live ticks. Option values are model estimates unless you type your own. R is profit divided by the money you planned to risk."));
    else c.append(el("p", "meta", "None yet."));
    h.append(c);

    const queue = J.doc.trades.filter((t) => t.step === "risk");
    if (queue.length) {
      const q = card("Ready to size");
      q.append(table(["Idea", { t: "", txt: true }, ""], queue.map((t) => [t.ticker, `${t.dir} · ${structName(t)}`, btn("Size it", () => openTrade(t))])));
      h.append(q);
    }
    if (list.length) {
      const checks = TC.ruleChecks(x, r);
      const s = card("Portfolio against your rules");
      if (checks.length && modeFilter !== "all") s.append(table(["Rule", "Now", "Your limit", { t: "", txt: true }], checks.map((k) => [k.name, k.unit === "%" ? pct(k.value) : fmt.num(k.value, 0), k.limit + (k.unit || ""), { t: k.ok ? "✓ ok" : "✗ broken", cls: k.ok ? "pos" : "neg" }])));
      else s.append(el("p", "meta", modeFilter === "all" ? "Choose Real or Paper in the map above: the two portfolios are checked separately." : "No portfolio limits set."));
      const secs = Object.entries(x.sector).sort((a, b) => b[1].long + b[1].short - a[1].long - a[1].short);
      s.append(table(["Sector", "Long", "Short", "Gross, % of account"], secs.map(([n, v]) => [n, usd(v.long), usd(v.short), pct(v.grossPct)])));
      h.append(s);
    }
    existing(h);
  }
  const structName = (t) => (t.struct.kind && TC.STRUCTURES[t.struct.kind] ? TC.STRUCTURES[t.struct.kind].name : t.legs.length && t.legs[0].k === "stock" ? (t.legs[0].side > 0 ? "Buy shares" : "Short shares") : "—");

  function existing(h) {
    const c = el("details", "card wide tw-existing"), f = { date: today(), dir: "long", mode: "real" }, msg = el("div");
    c.append(el("summary", null, "Add a position you already hold (shares)"));
    const r = el("div", "tw-inline"), set = (k) => (v) => { f[k] = v; };
    r.append(field("Ticker", input("text", "", set("ticker"), { maxLength: 10, autocapitalize: "characters", autocomplete: "off" })), field("Direction", select([["long", "Long"], ["short", "Short"]], f.dir, set("dir"))), field("Money", select([["real", "Real"], ["paper", "Paper"]], f.mode, set("mode"))),
      field("Shares", input("number", null, set("qty"), { min: 1 })), field("Average price", input("number", null, set("px"), { min: 0 })), field("Bought or shorted on", input("date", f.date, set("date"), { max: today() })), field("Stop", input("number", null, set("stop"), { min: 0 })), field("Target (optional)", input("number", null, set("target"), { min: 0 })),
      btn("Add position", () => {
        const tk = trim(f.ticker).toUpperCase(), s = f.dir === "long" ? 1 : -1;
        const bad = !isTicker(tk) ? "Type a ticker." : !(f.qty > 0) ? "Enter the number of shares." : !(f.px > 0) ? "Enter the average price." : !isDate(f.date) || f.date > today() ? "Enter a date up to today." : !(f.stop > 0) || (f.px - f.stop) * s <= 0 ? `Enter a stop ${s > 0 ? "below" : "above"} your price: R is measured from it.` : num(f.target) && f.target > 0 && (f.target - f.px) * s <= 0 ? "The target is on the wrong side of your price." : "";
        if (bad) { msg.replaceChildren(banner("warning", bad)); return; }
        const t = blank(tk);
        Object.assign(t, { dir: f.dir, mode: f.mode, step: "live", imported: true, time: { entry: f.px, stop: f.stop, target: f.target || null }, struct: { catalysts: [], kind: s > 0 ? "shares" : "short" }, legs: [{ k: "stock", side: s }], fills: [{ t: "open", date: f.date, qty: f.qty, px: [f.px], fee: 0 }], stopNow: f.stop, targetNow: f.target || null, plan0: { entry: f.px, stop: f.stop, target: f.target || null } });
        setRisk(t);
        J.doc.trades.push(t);
        save();
        go("pos/" + t.id);
      }, "tw-btn"));
    c.append(el("p", "meta", "It joins the portfolio and the track record, marked as not having gone through the steps."), r, msg);
    h.append(c);
  }

  /* ------------------------------ one position ------------------------------ */

  function viewPosition(h) {
    const t = get(R.id), k = market(t.ticker), mk = marksFor(t), p = TC.profit(t, mk && mk.px), open = TC.openQty(t) > 1e-9, stock = t.legs.every((l) => l.k === "stock");
    const top = el("div", "card wide tw-idea-head"), left = el("div");
    left.append(el("div", "big", `${t.ticker}${t.name ? " — " + t.name : ""}`), el("div", "meta", [`${t.dir} · ${t.mode} · ${structName(t)}`, t.sector, `opened ${TC.opened(t)}`, open ? `${fmt.num(TC.openQty(t), 0)} open` : `closed ${TC.closed(t)}`, t.imported ? "added without the steps" : ""].filter(Boolean).join(" · ")));
    const right = el("div", "tw-inline");
    right.append(btn("← Portfolio", () => go("risk")));
    top.append(left, right);
    h.append(top);
    for (const a of open ? alerts(t) : []) h.append(banner(["", "warning", "serious", "critical"][a.sev], a.text));
    const tiles = el("div", "tw-tiles");
    tiles.append(tile(open ? "Profit so far" : "Final profit", sgnUsd(p.total, 2), num(p.total) ? rTxt(TC.rMultiple(t, p.total)) : "no price yet", p.total > 0 ? "up" : p.total < 0 ? "down" : ""), tile("Already banked", sgnUsd(p.realized, 2), "after fees"), tile("Planned risk", usd(t.risk0), "1R"));
    if (open) tiles.append(tile("Open risk now", usd(TC.openRisk(t)), stock ? "if the stop is hit" : "the most it can lose"), tile("Value used", mk ? mk.src : "none", mk ? "as of " + mk.date : "type a price below"));
    h.append(tiles);

    const row = el("div", "panel-row tw-two");
    if (open) {
      const c = card("Manage");
      const out = el("div");
      const set = (key) => (v) => { t[key] = num(v) && v > 0 ? v : null; touch(t); };
      c.append(field("Stop now", input("number", t.stopNow, set("stopNow"), { min: 0 }), t.plan0 && num(t.plan0.stop) ? `Started at ${fmt.money(t.plan0.stop)}. Moving it does not change what 1R was.` : ""), field("Target now", input("number", t.targetNow, set("targetNow"), { min: 0 })), field("Be right by", input("date", t.byNow || t.time.by, (v) => { t.byNow = v; touch(t); })));
      const own = t.mark && t.mark.px ? t.mark.px.slice() : t.legs.map(() => null);
      const mr = el("div", "tw-inline");
      t.legs.forEach((l, i) => mr.append(field(stock ? "Type a price yourself (optional)" : `${fmt.num(l.strike, 2)} ${l.k} price (optional)`, input("number", own[i], (v) => { own[i] = v; }, { min: 0 }))));
      mr.append(btn("Use this price", () => { if (own.every((x) => num(x) && x >= 0)) { t.mark = { px: own.slice(), date: today() }; touch(t); render(); } }));
      c.append(mr);
      let txtv = "";
      const nr = el("div", "tw-inline");
      nr.append(field("Review note: does the thesis still hold?", input("area", "", (v) => { txtv = v; }, { rows: 2 })), btn("Save review", () => { if (trim(txtv)) { t.notes.push({ date: today(), text: trim(txtv) }); touch(t); render(); } }));
      c.append(nr, out);
      row.append(c, exitCard(t, mk));
    } else row.append(lessonCard(t));
    h.append(row);

    const rc = raceOf(t);
    if (rc) {
      const c = card("Against its sector and the market", "PRICES ONLY, FROM THE ENTRY DAY’S CLOSE");
      lineChart(c, [{ label: t.ticker, color: "var(--series-1)", dates: rc.own.map((p) => p[0]), values: rc.own.map((p) => p[1]) }, { label: "S&P 500", color: "var(--muted)", dates: rc.market.map((p) => p[0]), values: rc.market.map((p) => p[1]) }, ...(rc.sector.length ? [{ label: rc.name, color: "var(--series-2)", dates: rc.sector.map((p) => p[0]), values: rc.sector.map((p) => p[1]) }] : [])], { height: 170, legend: true, yFmt: (v) => v.toFixed(0), ariaLabel: `${t.ticker} against its sector and the market since entry` });
      c.append(el("p", "meta", `${t.ticker} ${signed(rc.ownPct)}, S&P 500 ${signed(rc.marketPct)}${num(rc.sectorPct) ? `, ${rc.name} ${signed(rc.sectorPct)}` : ""}. ${rc.verdict ? { both: t.dir === "long" ? "Ahead of both." : "Behind both, as a short should be.", one: t.dir === "long" ? "Ahead of one of the two." : "Behind one of the two.", neither: t.dir === "long" ? "Ahead of neither." : "Behind neither." }[rc.verdict] : ""} A broad sector fund is a stand-in for the narrow group the investment philosophy means. The share price is used even when the trade is in options.`));
      h.append(c);
    }
    const why = card("The case, as written before entry");
    const f = t.fund, pl = t.plan0 || t.time;
    for (const [a, b] of [["Thesis", f.thesis], ["Why the market prices it this way", f.edge], ["What would prove it wrong", f.wrong], ["Behind the earnings drop", t.dir === "short" ? (CAUSES.find((x) => x[0] === f.cause) || [])[1] : null], ["Stage of its decline", t.dir === "short" && f.phase ? `${f.phase}. ${PHASES[f.phase - 1][1]}` : null], ["Growth profile at entry", f.snap && f.snap.profile], ["Compared with", f.snap && f.snap.yard], ["Your macro call at entry", t.regime && t.regime.call ? CALLS[t.regime.call] : null], ["Risks", f.risks], ["Catalysts", t.struct.catalysts.map((x) => `${x.name} ${x.d}`).join(", ") || t.struct.noCat], ["Timing notes", t.time.note], ["Rule override", t.size.override], ["Moved on early", t.skips.map((x) => `${STEPS[stepNo(x.step)] ? STEPS[stepNo(x.step)].name : x.step}: ${x.why}`).join("; ")]]) if (trim(b)) { const d = el("div", "tw-case"); d.append(el("div", "tile-label", a), el("div", null, b)); why.append(d); }
    why.append(el("p", "meta", `Plan: entry ${fmt.money(pl.entry)}, stop ${fmt.money(pl.stop)}, target ${num(pl.target) ? fmt.money(pl.target) : "none"}${pl.by ? ", by " + pl.by : ""}${num(f.conviction) ? `, conviction ${f.conviction} of 5` : ""}.`));
    if (k && stock && open) { const ch = el("div"); why.append(ch); priceChart(ch, k, { entry: TC.avgPx(t, "open")[0], stop: t.stopNow, target: t.targetNow }, t.ticker); }
    h.append(why);
    const log = card("Record");
    const rows = [...t.fills.map((x) => [x.date, x.t === "open" ? "Opened" : "Closed", `${fmt.num(x.qty, 0)} at ${x.px.map((y) => fmt.money(y)).join(" / ")}${x.fee ? `, fees ${usd(x.fee, 2)}` : ""}`]), ...t.notes.map((n) => [n.date, "Review", n.text])].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    log.append(table(["Date", { t: "", txt: true }, { t: "", txt: true }], rows.map((x) => [x[0], x[1], (() => { const d = el("div", "tw-wrap", x[2]); return d; })()])));
    const fix = el("div", "tw-inline");
    fix.append(btn("Undo the last entry or exit", () => ask(fix, "Remove the last recorded entry or exit?", "Remove", () => {
      t.fills.pop();
      if (!t.fills.length) { t.step = t.imported ? "dropped" : "risk"; t.dropFrom = "fund"; t.legs = []; delete t.risk0; } else { t.step = "live"; setRisk(t); }
      touch(t);
      openTrade(t);
    })), btn("Delete this trade", () => ask(fix, "Delete this trade and its whole record? Only for mistakes: deleting losers makes the track record meaningless.", "Delete", () => { remove(t); go("risk"); })));
    log.append(fix);
    h.append(log);
  }
  const SECTOR_FUND = { "Technology": "XLK", "Healthcare": "XLV", "Financial Services": "XLF", "Consumer Cyclical": "XLY", "Consumer Defensive": "XLP", "Industrials": "XLI", "Energy": "XLE", "Basic Materials": "XLB", "Utilities": "XLU", "Real Estate": "XLRE", "Communication Services": "XLC" };
  /** The share against the S&P 500 and its sector's fund over the holding period, when the prices are here. */
  function raceOf(t) {
    const k = market(t.ticker), tr = CURRENT.trade, fund = SECTOR_FUND[t.sector], b = tr && tr.bench && fund ? tr.bench[fund] : null;
    if (!k || !tr || !Array.isArray(tr.days) || !tr.spx || !Array.isArray(tr.spx.closes) || !TC.opened(t)) return null;
    const own = k.days === tr.days ? k.m.closes : (() => { const m = new Map(k.days.map((d, i) => [d, k.m.closes[i]])); return tr.days.map((d) => m.get(d) ?? null); })();
    const r = TC.race(tr.days, own, tr.spx.closes, b, TC.opened(t), TC.closed(t) || today());
    return r ? { ...r, name: `${t.sector} fund (${fund})`, verdict: TC.raceVerdict(t.dir, r.ownPct, r.marketPct, r.sectorPct) } : null;
  }
  function ask(where, text, yes, fn) { where.replaceChildren(el("span", null, text), btn(yes, fn, "ghost-btn danger"), btn("Cancel", render)); }

  const REASONS = [["target", "Target reached"], ["stop", "Stop hit"], ["catalyst", "Catalyst passed"], ["thesis", "Thesis no longer holds"], ["time", "Ran out of time"], ["better", "Better use of the money"], ["other", "Other"]];
  function exitCard(t, mk) {
    const c = card("Record an exit"), q = TC.openQty(t), f = { date: today(), qty: q, fee: 0, px: mk ? mk.px.map((x) => +x.toFixed(2)) : t.legs.map(() => null) }, msg = el("div"), r = el("div", "tw-inline");
    let reason = "", lesson = "";
    const extra = el("div");
    const drawExtra = () => {
      extra.hidden = !(f.qty >= q - 1e-9);
    };
    r.append(field("Date", input("date", f.date, (v) => { f.date = v; }, { max: today() })), field("How many", input("number", f.qty, (v) => { f.qty = v; drawExtra(); }, { min: 0, step: "1" })));
    t.legs.forEach((l, i) => r.append(field(l.k === "stock" ? "Price" : `${fmt.num(l.strike, 2)} ${l.k} price`, input("number", f.px[i], (v) => { f.px[i] = v; }, { min: 0 }))));
    r.append(field("Fees ($)", input("number", 0, (v) => { f.fee = v || 0; }, { min: 0 })));
    extra.append(field("Why are you closing?", select([["", "Choose…"], ...REASONS], "", (v) => { reason = v; })), field("What did this trade teach you?", input("area", "", (v) => { lesson = v; }, { rows: 2 }), "This is the loop back from real results to the next idea. You can also add it later."));
    c.append(el("p", "meta", "Close it with your broker, then record what you got. An option that expired worthless is an exit at 0."), r, extra, btn("Record exit", () => {
      const bad = !isDate(f.date) || f.date > today() || f.date < TC.opened(t) ? "Enter a date between the entry and today." : !(f.qty > 0) || f.qty > q + 1e-9 ? `Enter a quantity up to ${fmt.num(q, 0)}.` : !f.px.every((x) => num(x) && x >= 0) ? "Enter a price for every leg." : f.qty >= q - 1e-9 && !reason ? "Choose why you are closing." : "";
      if (bad) { msg.replaceChildren(banner("warning", bad)); return; }
      t.fills.push({ t: "close", date: f.date, qty: f.qty, px: f.px.slice(), fee: f.fee || 0 });
      if (TC.openQty(t) <= 1e-9) { t.step = "closed"; t.exit = { reason, lesson: trim(lesson) }; }
      touch(t);
      render();
    }, "tw-btn"), msg);
    drawExtra();
    return c;
  }
  function lessonCard(t) {
    const c = card("Exit and lesson");
    c.append(field("Why it was closed", select([["", "Choose…"], ...REASONS], t.exit.reason, (v) => { t.exit.reason = v; touch(t); })), field("What did this trade teach you?", input("area", t.exit.lesson, (v) => { t.exit.lesson = v; touch(t); }, { rows: 3 })), check("I followed my plan on this trade", t.exit.followed, (v) => { t.exit.followed = v; touch(t); }));
    return c;
  }

  /* ------------------------------ track record ------------------------------ */

  function closedTrades(mode) {
    return J.doc.trades.filter((t) => t.step === "closed" && TC.closed(t) && (mode === "all" || t.mode === mode))
      .map((t) => { const p = TC.profit(t, null); return { t, usd: p.realized, r: TC.rMultiple(t, p.realized), opened: TC.opened(t), closed: TC.closed(t) }; })
      .sort((a, b) => (a.closed < b.closed ? -1 : a.closed > b.closed ? 1 : a.t.u - b.t.u));
  }
  function meter(label, v, lo, hi, unit) {
    const w = el("div", "tw-meter"), bar = el("div", "bar"), f = el("div", "fill");
    f.style.width = Math.min(100, v / hi * 100) + "%";
    const tk = el("div", "tick");
    tk.style.left = lo / hi * 100 + "%";
    bar.append(f, tk);
    const s = el("div", "stress-scale");
    s.append(el("span", null, "0"), el("span", null, lo === hi ? `at least ${lo} ${unit}` : `${lo} to ${hi} ${unit}`));
    w.append(el("div", "tile-label", label), el("div", "tile-value", fmt.num(v, v < 10 && unit === "months" ? 1 : 0)), bar, s);
    return w;
  }
  function viewTrack(h) {
    const list = closedTrades(modeFilter), s = TC.trackStats(list), real = TC.trackStats(closedTrades("real")), paper = closedTrades("paper").length;
    const c0 = card("Is it meaningful yet?", "ONLY REAL POSITIONS COUNT");
    const g = el("div", "tw-two panel-row");
    g.append(meter("Finished real trades", real.n, 100, 150, "trades"), meter("Months from first real entry to last exit", real.n ? real.months : 0, 12, 12, "months"));
    c0.append(g);
    if (paper) c0.append(el("p", "meta", `${plural(paper, "paper trade")} finished as practice. Practice does not count towards a track record${modeFilter === "real" ? "" : ", though it is included in the figures below"}.`));
    if (!s.n) c0.append(el("p", "meta", "No finished trades yet. Results only start to mean something at about 100 to 150 real trades over at least a year, so the count starts with your first closed real position."));
    else {
      const rg = s.range;
      let line;
      if (!rg) line = `${plural(s.n, "finished trade")} so far. A range for the average result appears from 10 trades.`;
      else {
        line = `Average result per trade: ${rTxt(s.meanR)}. Allowing for luck, the true average is plausibly anywhere from ${rTxt(rg.lo)} to ${rTxt(rg.hi)} (95% range). `;
        line += rg.lo > 0 ? "The whole range is above zero." : rg.hi < 0 ? "The whole range is below zero." : "That range includes zero, so these results cannot yet be told apart from luck.";
        const short = [s.n < 100 ? "100 trades" : "", s.months < 12 ? "12 months" : ""].filter(Boolean);
        if (short.length) line += ` It is still short of ${short.join(" and ")}, so treat it as provisional.`;
        if (s.nR < s.n) line += ` ${plural(s.n - s.nR, "trade")} without a planned risk ${s.n - s.nR > 1 ? "are" : "is"} left out of it.`;
      }
      c0.append(banner(rg && rg.lo > 0 && s.n >= 100 && s.months >= 12 ? "good" : "", line));
    }
    h.append(c0);
    if (s.n) {
      const tiles = el("div", "tw-tiles");
      tiles.append(tile("Total profit", sgnUsd(s.usd), rTxt(s.totalR), s.usd > 0 ? "up" : "down"), tile("Win rate", pct(s.winRate, 0), `${plural(s.n, "trade")}`), tile("Average win", rTxt(s.avgWinR), ""), tile("Average loss", rTxt(s.avgLossR), ""),
        tile("Win size ÷ loss size", num(s.payoff) ? s.payoff.toFixed(2) : "—", ""), tile("Profit factor", num(s.profitFactor) ? s.profitFactor.toFixed(2) : "—", "dollars won ÷ dollars lost"), tile("Worst drawdown", num(s.maxDrawdownR) ? s.maxDrawdownR.toFixed(1) + "R" : "—", ""), tile("Longest losing run", plural(s.losingRun, "trade"), ""), tile("Average hold", plural(Math.round(s.avgDays), "day"), ""));
      h.append(tiles);
      const rs = list.filter((x) => num(x.r));
      if (rs.length >= 2) {
        const row = el("div", "panel-row tw-two"), a = card("Running total, in R"), b = card("Spread of results");
        let cum = 0;
        const vals = [0, ...rs.map((x) => +(cum += x.r).toFixed(3))];
        lineChart(a, [{ label: "Running total", color: "var(--series-1)", dates: vals.map((_, i) => (i ? `#${i} ${rs[i - 1].t.ticker}` : "Start")), values: vals }], { height: 170, areaWash: true, yFmt: (v) => fmt.num(v, 1) + "R", ariaLabel: "Running total of results in R, by trade" });
        histogram(b, rs.map((x) => x.r));
        row.append(a, b);
        h.append(row);
      }
      const c = card("What is working"), groups = [["Direction", (x) => x.t.dir], ["Structure", (x) => structName(x.t)], ["Sector", (x) => x.t.sector || "Unknown"], ["Exit", (x) => (REASONS.find((r) => r[0] === x.t.exit.reason) || [0, "Not recorded"])[1]],
        ["Process", (x) => (x.t.imported ? "Added without the steps" : x.t.skips.some((s) => s.why.indexOf(NO_CAT) !== 0) ? "Moved on early" : x.t.skips.length ? "No catalyst" : (x.t.broke || []).length ? "Overrode a rule" : "All steps done")], ["Growth profile", (x) => (x.t.fund.snap && x.t.fund.snap.profile) || "Not recorded"], ["Conviction", (x) => (num(x.t.fund.conviction) ? x.t.fund.conviction + " of 5" : "Not rated")],
        ["Your call at entry", (x) => (x.t.regime && x.t.regime.call ? CALLS[x.t.regime.call] : "Not recorded")], ["Against sector and market", (x) => { const r = raceOf(x.t), v = r && r.verdict; return !v ? "Prices no longer here" : { both: x.t.dir === "long" ? "Beat both" : "Lagged both", one: x.t.dir === "long" ? "Beat one" : "Lagged one", neither: x.t.dir === "long" ? "Beat neither" : "Lagged neither" }[v]; }], ["Theme", (x) => trim(x.t.theme) || "None written"],
        ["Dashboard tally at entry (its own ±15 lines)", (x) => { const v = x.t.regime && x.t.regime.tide; return !num(v) ? "Not recorded" : v >= 15 ? "Above" : v <= -15 ? "Below" : "Near zero"; }], ["Money", (x) => x.t.mode]];
      const rows = [];
      for (const [name, fn] of groups) {
        const by = Object.create(null);
        for (const x of list) (by[fn(x) || "—"] = by[fn(x) || "—"] || []).push(x);
        Object.entries(by).sort((a, b) => b[1].length - a[1].length).forEach(([k, xs], i) => { const z = TC.trackStats(xs); rows.push([i ? "" : name, k, String(z.n), pct(z.winRate, 0), rTxt(z.meanR), sgnUsd(z.usd)]); });
      }
      c.append(table(["", { t: "", txt: true }, "Trades", "Win rate", "Average", "Profit"], rows), el("p", "tile-note", "Small groups mislead: a handful of trades can look great or terrible by chance."));
      h.append(c);
      const l = card("Finished trades and lessons");
      const rev = list.slice().reverse();
      l.append(table(["Trade", { t: "", txt: true }, "Opened", "Closed", "Profit", "R", { t: "Exit", txt: true }, { t: "Lesson", txt: true }], rev.map((x) => [x.t.ticker, `${x.t.dir} · ${x.t.mode} · ${structName(x.t)}`, x.opened, x.closed, { t: sgnUsd(x.usd), cls: x.usd > 0 ? "pos" : x.usd < 0 ? "neg" : "" }, rTxt(x.r), (REASONS.find((r) => r[0] === x.t.exit.reason) || [0, "—"])[1], el("div", "tw-wrap", x.t.exit.lesson || "—")]), { row: (i) => ({ click: () => openTrade(rev[i].t), label: "Open " + rev[i].t.ticker }) }));
      l.append(btn("Download as spreadsheet (CSV)", () => exportCsv(list)));
      h.append(l);
    }
  }
  function exportCsv(list) {
    // a leading =, +, - or @ would run as a formula when opened in a spreadsheet
    const q = (v) => { let x = v === null || v === undefined ? "" : String(v); if (typeof v === "string" && /^[=+\-@\t\r]/.test(x)) x = "'" + x; return '"' + x.replace(/"/g, '""') + '"'; };
    const rows = [["Ticker", "Name", "Sector", "Direction", "Money", "Structure", "Opened", "Closed", "Planned risk", "Profit", "R", "Exit reason", "Thesis", "Lesson"], ...list.map((x) => [x.t.ticker, x.t.name, x.t.sector, x.t.dir, x.t.mode, structName(x.t), x.opened, x.closed, x.t.risk0, +x.usd.toFixed(2), num(x.r) ? +x.r.toFixed(3) : "", x.t.exit.reason || "", x.t.fund.thesis || "", x.t.exit.lesson || ""])];
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([rows.map((r) => r.map(q).join(",")).join("\r\n")], { type: "text/csv" }));
    a.download = `track-record-${today()}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }

  /* ------------------------------ rules ------------------------------ */

  function viewRules(h) {
    const c = card("Your rules"), r = rules();
    c.append(el("p", "meta", "Only the first two are needed to size a trade. Anything left blank is not checked. No defaults are filled in, because these limits are your decision. Percentages are of account size."),
      el("p", "meta", "Measuring results in units of planned risk (R) is this dashboard’s own bookkeeping. The investment philosophy’s own risk process is not available here; the limits are yours."));
    const grid = el("div", "tw-rules");
    for (const [k, label, hint] of [["account", "Account size ($)", "Needed for sizing"], ["riskPct", "Risk per trade (%)", "Needed for sizing: the most you lose if the plan fails"], ["posPct", "Largest position (%)", "Cash tied up in one trade"], ["heatPct", "Total open risk (%)", "If every stop were hit at once"], ["maxOpen", "Most open positions", ""], ["sectorPct", "Largest sector (%)", "Long plus short exposure in one sector"], ["grossPct", "Gross exposure (%)", "Long plus short"], ["netMin", "Net exposure, lowest (%)", "Long minus short; can be negative"], ["netMax", "Net exposure, highest (%)", ""], ["minRR", "Least made per $1 risked", "At your target, for the structure you pick. For example 2 means 2 to 1"], ["reviewDays", "Review every (days)", "Reminds you about untouched positions and ideas"]])
      grid.append(field(label, input("number", r[k], (v) => { if (num(v) && (v > 0 || k === "netMin" || k === "netMax")) r[k] = v; else delete r[k]; r.u = Math.max(Date.now(), (r.u || 0) + 1); save(); }), hint));
    c.append(grid, btn("Done", () => history.length > 1 ? history.back() : go("opp"), "tw-btn"));
    h.append(c);
  }

  /* ================================ start ================================ */

  async function init() {
    for (const b of document.querySelectorAll("[data-view]")) b.addEventListener("click", () => { location.hash = b.dataset.view === "trade" ? "#trade/opp" : ""; window.scrollTo(0, 0); });
    window.addEventListener("hashchange", () => { showView(); if (readHash()) window.scrollTo(0, 0); });
    window.addEventListener("storage", (e) => { if ((e.key === KEY || e.key === SIDEKEY) && J.where !== "mac") { install(TC.merge(TC.merge(J.doc, sane(readLocal(KEY))), side())); listChanged(); if (!typing()) render(); } });
    document.addEventListener("visibilitychange", async () => {
      if (document.visibilityState !== "visible" || J.where !== "mac" || J.state === "saving") return;
      try { const r = await fetch("/journal", { cache: "no-store" }); const j = await r.json(); if (r.ok && (j.rev !== J.rev || J.state === "error")) { adopt(j); listChanged(); if (!typing()) render(); else showStatus(); } } catch (e) { /* next time */ }
    });
    await loadJournal();
    trimLookups();
    if (typeof renderScreen === "function" && CURRENT) renderScreen(CURRENT);     // the Research screen follows your list too
    if (typeof renderCall === "function" && CURRENT) renderCall(CURRENT);
    macroChanged(true);
    showView();
  }
  const typing = () => { const a = document.activeElement; return !!a && host().contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName); };

  return { init, onData: () => { showView(); }, ui: { frame, pathOf, txt, spread, legendRow }, CALLS, call, calls, callRun, settled, today, looked, setCheck, view: () => J.doc.view, setView, survey, setSurvey, setCall, withdrawCall, callText, research, searchBox, addTicker, removeTicker, universe, groupFor, groupSet, setGroup, inList: (tk) => myList().includes(tk), loadDetail: (tk) => { LK.failed.delete(tk); lookup(tk); listChanged(); }, canLookup,
    startIdea: (tk) => { const open = J.doc.trades.find((t) => t.ticker === tk && !["closed", "dropped", "live"].includes(t.step)); if (open) openTrade(open); else newIdea(tk); window.scrollTo(0, 0); } };
})();

TW.init();
