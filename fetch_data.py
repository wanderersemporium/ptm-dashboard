#!/usr/bin/env python3
"""
PTM Quant Dashboard — data pipeline.

Pulls every input of the PTM indicator framework from free, keyless sources,
scores each leading indicator, computes the composite Tide Score / Portfolio
Bias, runs the bottom-up quant screen on the watchlist, and writes data.json
for the dashboard front-end.

Sources:
  - FRED keyless CSV endpoint (fredgraph.csv) for all US macro series
  - DBnomics (Eurostat mirror) for the Eurozone Economic Sentiment Indicator
  - config.json manualInputs for licensed series with no free feed
    (ISM PMIs, NFIB, Caixin) — automatically staleness-weighted
  - yfinance for watchlist fundamentals, statements, and price history

Usage:  python3 fetch_data.py
"""

import bisect
import json
import math
import os
import ssl
import sys
import time
import urllib.request
import urllib.parse
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

try:
    import certifi
    SSL_CTX = ssl.create_default_context(cafile=certifi.where())
except ImportError:  # fall back to system default
    SSL_CTX = ssl.create_default_context()

HERE = Path(__file__).resolve().parent
TODAY = date.today()

FRED_CSV = "https://fred.stlouisfed.org/graph/fredgraph.csv?id={sid}&cosd={cosd}"
EUROSTAT_ESI = ("https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/ei_bssi_m_r2"
                "?format=JSON&lang=EN&s_adj=SA&indic=BS-ESI-I&geo={geo}&sinceTimePeriod=2015-01")
NFIB_API = "https://api.nfib-sbet.org/rest/sbetdb/_proc/getIndicators2"

# The trade journal lives outside the folder the local server publishes (see serve.py).
JOURNAL = Path(os.environ.get("PTM_JOURNAL_DIR") or
               Path.home() / "Library/Application Support/ptm-dashboard-journal") / "journal.json"

ERRORS = []


# ---------------------------------------------------------------- utilities

def log(msg):
    print(f"[fetch] {msg}", flush=True)


def record_error(source, exc):
    msg = f"{source}: {type(exc).__name__}: {exc}"
    ERRORS.append(msg)
    log("ERROR " + msg)


def http_get(url, timeout=30, retries=2, form=None):
    body = urllib.parse.urlencode(form).encode() if form else None
    req = urllib.request.Request(url, data=body, headers={"User-Agent": "ptm-dashboard/1.0"})
    last = None
    for attempt in range(retries + 1):
        try:
            with urllib.request.urlopen(req, timeout=timeout, context=SSL_CTX) as resp:
                return resp.read().decode("utf-8", errors="replace")
        except Exception as e:  # transient slowness/timeouts — back off and retry
            last = e
            if attempt < retries:
                time.sleep(3 * (attempt + 1))
    raise last


def fred_series(sid, cosd="2015-01-01"):
    """Return list of (date, float) from FRED's keyless CSV endpoint."""
    text = http_get(FRED_CSV.format(sid=sid, cosd=cosd))
    out = []
    for line in text.strip().splitlines()[1:]:
        parts = line.split(",")
        if len(parts) != 2:
            continue
        d, v = parts[0].strip(), parts[1].strip()
        if v in (".", ""):
            continue
        try:
            out.append((d, float(v)))
        except ValueError:
            continue
    if not out:
        raise ValueError(f"FRED {sid}: no observations parsed")
    return out


def eurostat_esi():
    """Euro-area ESI. The aggregate's code changes when a country joins (EA20 ended
    2025-12, EA21 follows), so read every candidate and keep the most current."""
    best = None
    for n in range(20, 26):
        try:
            d = json.loads(http_get(EUROSTAT_ESI.format(geo=f"EA{n}"), retries=1))
            vals = d.get("value", {})
            pts = sorted((t + "-01", vals[str(i)])
                         for t, i in d["dimension"]["time"]["category"]["index"].items()
                         if isinstance(vals.get(str(i)), (int, float)))
        except Exception:
            continue
        if pts and (best is None or pts[-1][0] >= best[1][-1][0]):
            best = (f"EA{n}", pts)
    if best is None:
        raise ValueError("no euro-area ESI observations from Eurostat")
    return best


def nfib_optimism():
    """NFIB Small Business Optimism, unadjusted, from NFIB's public data service."""
    params = [("minYear", TODAY.year - 6), ("minMonth", 1), ("maxYear", TODAY.year),
              ("maxMonth", 12), ("indicator", "OPT_INDEX")]
    form = [("app_name", "sbet")]
    for k, (name, val) in enumerate(params):
        form += [(f"params[{k}][name]", name), (f"params[{k}][param_type]", "IN"), (f"params[{k}][value]", val)]
    pts = []
    for r in json.loads(http_get(NFIB_API, form=form)):
        y, m, _ = r["monthyear"].split("/")
        if r.get("OPT_INDEX") is not None:
            pts.append((f"{int(y):04d}-{int(m):02d}-01", float(r["OPT_INDEX"])))
    pts.sort()
    if len(pts) < 12 or not 60 <= pts[-1][1] <= 130:
        raise ValueError("NFIB data service returned implausible data")
    return pts


def fed_manufacturing():
    """ISM-style index from the New York and Philadelphia Fed factory surveys.

    Applies ISM's published construction (new orders, production, employment,
    deliveries, inventories, equally weighted) to each survey on the 50-centred
    scale, for months where both have reported.
    """
    parts = ("NOC", "SHC", "NEC", "DTC", "IVC")
    months = {}
    for pattern in ("{}DISA066MSFRBNY", "{}DFSA066MSFRBPHI"):
        cols = {k: dict(fred_series(pattern.format(k), "2015-01-01")) for k in parts}
        for d in set.intersection(*(set(c) for c in cols.values())):
            months.setdefault(d, []).append({k: cols[k][d] for k in parts})
    rows = sorted((d, v) for d, v in months.items() if len(v) == 2)
    mean = lambda v, keys: sum(x[k] for x in v for k in keys) / (len(v) * len(keys))
    index = [(d, 50 + mean(v, parts) / 2) for d, v in rows]
    spread = [(d, (mean(v, ("NOC",)) - mean(v, ("IVC",))) / 2) for d, v in rows]
    if len(index) < 12:
        raise ValueError("not enough overlapping Fed survey months")
    return index, spread


def private_entry(manual, key, max_age=90):
    """A hand-entered reading, if there is one and it is still current."""
    e = manual.get(key) or {}
    age = days_old(e.get("asOf"))
    return e if e.get("value") is not None and age is not None and age <= max_age else None


def weekly_downsample(series):
    """Daily (date, value) -> last observation of each ISO week."""
    out, cur_key = [], None
    for d, v in series:
        y, w, _ = date.fromisoformat(d).isocalendar()
        key = (y, w)
        if key == cur_key:
            out[-1] = (d, v)
        else:
            out.append((d, v))
            cur_key = key
    return out


def spark(series, max_points=200, digits=2):
    """Compact {dates, values} payload for the front-end sparklines."""
    pts = series[-max_points:]
    return {
        "dates": [d for d, _ in pts],
        "values": [round(v, digits) for _, v in pts],
    }


def pct_change(series, back):
    """% change vs `back` observations ago, on the latest value."""
    if len(series) <= back:
        return None
    prev = series[-1 - back][1]
    if prev == 0:
        return None
    return (series[-1][1] / prev - 1.0) * 100.0


def diff_change(series, back):
    if len(series) <= back:
        return None
    return series[-1][1] - series[-1 - back][1]


def yoy_series(monthly):
    """Monthly (date, value) -> monthly (date, YoY %) series."""
    out = []
    for i in range(12, len(monthly)):
        prev = monthly[i - 12][1]
        if prev != 0:
            out.append((monthly[i][0], (monthly[i][1] / prev - 1.0) * 100.0))
    return out


def days_old(iso_date):
    if not iso_date:
        return None
    try:
        return (TODAY - date.fromisoformat(iso_date)).days
    except ValueError:
        return None


def staleness(iso_date, fresh_days, half_days):
    """Return (multiplier, staleDays, staleLabel)."""
    age = days_old(iso_date)
    if age is None:
        return 0.0, None, "no data"
    if age <= fresh_days:
        return 1.0, age, "fresh"
    if age <= half_days:
        return 0.5, age, "aging"
    return 0.0, age, "stale"


def sig_label(signal):
    return {1: "Bullish", 0: "Neutral", -1: "Bearish", None: "No data"}[signal]


# ---------------------------------------------------------------- indicators

def build_indicator(iid, name, weight, value, as_of, signal, rationale, sparkline,
                    unit="", display=None, extra=None, source="FRED",
                    fresh_days=95, half_days=150):
    # Default freshness horizon suits live *monthly* series, judged by
    # observation date: a monthly print can legitimately be ~90 days old just
    # before the next release (e.g. M2 for May is current until late July).
    # Daily series pass fresh_days=10; manual monthly entries pass 45/90.
    mult, age, stale_label = staleness(as_of, fresh_days, half_days)
    if signal is None:
        mult = 0.0
    return {
        "id": iid,
        "name": name,
        "unit": unit,
        "value": value,
        "display": display if display is not None else (f"{value}{unit}" if value is not None else "—"),
        "asOf": as_of,
        "staleDays": age,
        "staleness": stale_label,
        "signal": signal,
        "signalLabel": sig_label(signal),
        "weight": weight,
        "effectiveWeight": round(weight * mult, 3),
        "rationale": rationale,
        "spark": sparkline,
        "extra": extra or {},
        "source": source,
        "freshDays": fresh_days,
        "halfDays": half_days,
    }


def fetch_macro(cfg):
    W = cfg["weights"]
    manual = cfg["manualInputs"]
    indicators = []
    payload = {"_raw": {}}

    # ---- 1. Yield curve ---------------------------------------------------
    try:
        t10y2y = fred_series("T10Y2Y", "2001-06-01")
        t10y3m = fred_series("T10Y3M", "2015-01-01")
        v = t10y2y[-1][1]
        v3m = t10y3m[-1][1]
        s0 = sig_yield_curve(v)
        if s0 == 1:
            s, why = 1, "Normal upward slope — healthy term compensation, supportive of a long bias."
        elif s0 == 0:
            s, why = 0, "Flat curve — neither expansion confirmation nor inversion warning."
        else:
            s, why = -1, "Inverted 2s10s — bond market pricing a policy-induced slowdown; historically the most reliable recession lead."
        if v >= 0 > v3m:
            why += " Caution: the 3M–10Y leg is still inverted."
        payload["_raw"]["t10y2y"] = t10y2y
        indicators.append(build_indicator(
            "yield_curve", "Treasury Yield Curve (10Y–2Y)", W["yield_curve"],
            round(v, 2), t10y2y[-1][0], s, why,
            spark(weekly_downsample(t10y2y), max_points=470), unit=" pp",
            display=f"{v:+.2f} pp",
            extra={"t10y3m": round(v3m, 2), "t10y3mDate": t10y3m[-1][0]},
            fresh_days=10, half_days=30))
    except Exception as e:
        record_error("yield_curve", e)

    # Curve snapshot (today vs 6m vs 1y ago) for the curve-shape panel
    try:
        snap = {"maturities": ["3M", "2Y", "5Y", "10Y", "30Y"], "series": []}
        curves = {}
        for sid in ["DGS3MO", "DGS2", "DGS5", "DGS10", "DGS30"]:
            curves[sid] = fred_series(sid, "2001-06-01")
        payload["_raw"]["dgs"] = curves
        labels = [("Today", 0), ("6 months ago", 126), ("1 year ago", 252)]
        for label, back in labels:
            pts = []
            for sid in ["DGS3MO", "DGS2", "DGS5", "DGS10", "DGS30"]:
                ser = curves[sid]
                idx = len(ser) - 1 - back
                pts.append(round(ser[idx][1], 2) if idx >= 0 else None)
            snap["series"].append({"label": label, "yields": pts})
        snap["asOf"] = curves["DGS10"][-1][0]
        payload["yieldCurveSnapshot"] = snap
    except Exception as e:
        record_error("yield_curve_snapshot", e)

    # ---- 2. Real rates (10Y TIPS) ----------------------------------------
    try:
        dfii = fred_series("DFII10", "2002-06-01")
        v = dfii[-1][1]
        chg6m = diff_change(dfii, 126)
        s0 = sig_real_rate(v)
        if s0 == 1:
            s, why = 1, "Low real yields — cheap real borrowing costs and abundant system liquidity."
        elif s0 == 0:
            s, why = 0, "Mid-range real yields — liquidity neither a tailwind nor a brake."
        else:
            s, why = -1, "High real yields — restrictive financing conditions draining liquidity from risk assets."
        if chg6m is not None:
            why += f" 6-month change: {chg6m:+.2f} pp."
        payload["_raw"]["dfii10"] = dfii
        indicators.append(build_indicator(
            "real_rates", "Real Interest Rate (10Y TIPS)", W["real_rates"],
            round(v, 2), dfii[-1][0], s, why,
            spark(weekly_downsample(dfii), max_points=470), unit="%",
            display=f"{v:.2f}%",
            extra={"sixMonthChange": round(chg6m, 2) if chg6m is not None else None},
            fresh_days=10, half_days=30))
    except Exception as e:
        record_error("real_rates", e)

    # ---- 3. M2 money supply -----------------------------------------------
    try:
        m2 = fred_series("M2SL", "2000-01-01")
        yy = yoy_series(m2)
        v = yy[-1][1]
        mom = pct_change(m2, 1)
        s0 = sig_m2(v)
        if s0 == 1:
            s, why = 1, "M2 expanding briskly — liquidity flowing downstream into credit and equities."
        elif s0 == 0:
            s, why = 0, "Modest M2 growth — liquidity stable, neither injection nor drain."
        else:
            s, why = -1, "M2 contracting — liquidity draining, a headwind for CapEx and equity flows."
        payload["_raw"]["m2"] = m2
        indicators.append(build_indicator(
            "m2", "M2 Money Supply (YoY)", W["m2"],
            round(v, 2), yy[-1][0], s, why,
            spark(yy, max_points=130), unit="%",
            display=f"{v:+.2f}% YoY",
            extra={"momPct": round(mom, 2) if mom is not None else None}))
    except Exception as e:
        record_error("m2", e)

    # ---- 4. Credit spreads --------------------------------------------------
    try:
        hy = fred_series("BAMLH0A0HYM2", "2015-01-01")
        ig = fred_series("BAMLC0A0CM", "2015-01-01")
        v = hy[-1][1]
        chg3m = diff_change(hy, 63)
        s0 = sig_credit(v, chg3m)
        if s0 == -1:
            s, why = -1, "High-yield spreads blowing out — institutions dumping corporate credit; credit crunch / earnings-downgrade signal."
        elif s0 == 1:
            s, why = 1, "Tight HY spreads — low perceived default risk; credit leads equity rallies."
        else:
            s, why = 0, "Spreads mid-range or widening off tight levels — watch the direction of travel."
        payload["_raw"]["hy"] = hy
        indicators.append(build_indicator(
            "credit_spreads", "HY Credit Spread (OAS)", W["credit_spreads"],
            round(v, 2), hy[-1][0], s, why,
            spark(weekly_downsample(hy), max_points=470), unit=" pp",
            display=f"{v:.2f} pp",
            extra={"igOas": round(ig[-1][1], 2), "threeMonthChange": round(chg3m, 2) if chg3m is not None else None},
            fresh_days=10, half_days=30))
    except Exception as e:
        record_error("credit_spreads", e)

    # ---- 5. VIX -------------------------------------------------------------
    try:
        vix = fred_series("VIXCLS", "2001-06-01")
        v = vix[-1][1]
        avg10 = sum(x[1] for x in vix[-10:]) / min(10, len(vix))
        basis = avg10
        s0 = sig_vix(basis)
        if s0 == 1:
            s, why = 1, "Low implied volatility — cheap downside protection, smooth market liquidity, risk-on."
        elif s0 == 0:
            s, why = 0, "Elevated but not panicked volatility."
        else:
            s, why = -1, "Volatility spike — deleveraging and market-maker liquidity withdrawal."
        payload["_raw"]["vix"] = vix
        indicators.append(build_indicator(
            "vix", "VIX (30-day implied vol)", W["vix"],
            round(v, 2), vix[-1][0], s, why,
            spark(weekly_downsample(vix), max_points=470),
            display=f"{v:.1f}",
            extra={"tenDayAvg": round(avg10, 1)},
            fresh_days=10, half_days=30))
    except Exception as e:
        record_error("vix", e)

    # ---- 6/7. ISM PMIs (manual) ----------------------------------------------
    def ism_signal(value, prev):
        if value is None:
            return None, "No data — update config.json from ismworld.org."
        if value < 50:
            return -1, "Sub-50 PMI — contraction; earnings growth typically rolls over 1–2 quarters later."
        if prev is None:
            return 0, "Above 50, but no previous month provided — add it to config.json to score acceleration."
        if value <= prev:
            return 0, "Above 50 but not accelerating — expansion intact, momentum flat-to-fading."
        return 1, "Above 50 and accelerating — forward expansion; favors cyclicals, industrials, tech."

    try:
        mi = private_entry(manual, "ism_manufacturing")
        if mi:
            name, v, prev, as_of, sparkline = "ISM Manufacturing PMI", mi["value"], mi.get("previous"), mi["asOf"], None
            no_inv = (round(mi["newOrders"] - mi["inventories"], 1)
                      if mi.get("newOrders") is not None and mi.get("inventories") is not None else None)
            src, fresh = "manual (private entry)", {"fresh_days": 45, "half_days": 90}
        else:
            idx, spread = fed_manufacturing()
            name, v, prev, as_of = "Manufacturing (NY + Philly Fed)", round(idx[-1][1], 1), round(idx[-2][1], 1), idx[-1][0]
            no_inv, sparkline = round(spread[-1][1], 1), spark(idx, max_points=130, digits=1)
            src, fresh = "Federal Reserve surveys via FRED (stand-in for ISM)", {}
        s, why = ism_signal(v, prev)
        if no_inv is not None:
            why += f" New Orders − Inventories spread: {no_inv:+.1f} ({'production ramp ahead' if no_inv > 0 else 'destocking risk'})."
        if not mi:
            why += " Stand-in for ISM, whose licence does not allow automated publishing; month to month the two often differ."
        indicators.append(build_indicator(
            "ism_manufacturing", name, W["ism_manufacturing"], v, as_of, s, why, sparkline,
            display=f"{v}", extra={"noMinusInv": no_inv, "previous": prev}, source=src, **fresh))
    except Exception as e:
        record_error("ism_manufacturing", e)

    ms = private_entry(manual, "ism_services") or {}
    s, why = ism_signal(ms.get("value"), ms.get("previous"))
    if not ms:
        why = ("ISM Services is licensed for private viewing, and no free survey tracks it closely enough "
               "to stand in, so it is left out of the score here.")
    ind = build_indicator(
        "ism_services", "ISM Services PMI", W["ism_services"],
        ms.get("value"), ms.get("asOf"), s, why, None,
        display=f"{ms.get('value')}" if ms else "—",
        extra={"previous": ms.get("previous")},
        source="manual (private entry)", fresh_days=45, half_days=90)
    ind["licensed"] = not ms
    indicators.append(ind)

    # ---- 8. Consumer expectations (ICE manual, else UMCSENT proxy) -----------
    try:
        ice = manual.get("umich_ice", {})
        manual_ice = ice.get("value") is not None
        if manual_ice:
            # Manual entries only carry the prior month, so score the 1-month
            # change against a monthly band (±1.5 ≈ the ±4 six-month band).
            v, prev, as_of = ice["value"], ice.get("previous"), ice.get("asOf")
            sparkline, src = None, "manual (sca.isr.umich.edu)"
            chg = (v - prev) if prev is not None else None
            up_thr, dn_thr, chg_key, chg_label = 1.5, -1.5, "oneMonthChange", "1-month change"
        else:
            um = fred_series("UMCSENT", "2001-06-01")
            payload["_raw"]["umcsent"] = um
            v, as_of = um[-1][1], um[-1][0]
            chg = diff_change(um, 6)
            sparkline, src = spark(um, max_points=130), "FRED UMCSENT (proxy for ICE)"
            up_thr, dn_thr, chg_key, chg_label = 4.0, -4.0, "sixMonthChange", "6-month change"
        if chg is None:
            s = 0
            why = "Level only — no trend basis yet (provide the previous month in config.json)."
        elif chg >= up_thr:
            s, why = 1, "Consumers expect better finances — discretionary spending and big-ticket purchases lead GDP up."
        elif chg <= dn_thr:
            s, why = -1, "Expectations rolling over — precautionary saving rises; consumer-facing revenue at risk (~70% of GDP)."
        else:
            s, why = 0, "Expectations moving sideways."
        if chg is not None:
            why += f" ({chg_label}: {chg:+.1f}.)"
        indicators.append(build_indicator(
            "consumer_expectations", "Consumer Expectations (UMich)", W["consumer_expectations"],
            round(v, 1), as_of, s, why, sparkline,
            display=f"{v:.1f}",
            extra={chg_key: round(chg, 1) if chg is not None else None},
            source=src,
            **({"fresh_days": 45, "half_days": 90} if manual_ice else {})))
    except Exception as e:
        record_error("consumer_expectations", e)

    # ---- 9. Building permits ---------------------------------------------------
    try:
        permit = fred_series("PERMIT", "2001-06-01")
        v = permit[-1][1]
        chg6 = pct_change(permit, 6)
        yoy = pct_change(permit, 12)
        s0 = sig_permits(chg6)
        if s0 == 1:
            s, why = 1, "Permits trending up — leads commodities, construction labor, appliances, and mortgage volumes."
        elif s0 == -1:
            s, why = -1, "Permits rolling over — developers pulling back; housing-adjacent slowdown ahead."
        else:
            s, why = 0, "Permits flat — no directional housing impulse."
        payload["_raw"]["permit"] = permit
        indicators.append(build_indicator(
            "building_permits", "Building Permits (SAAR)", W["building_permits"],
            int(v), permit[-1][0], s, why,
            spark(permit, max_points=130, digits=0), unit="k",
            display=f"{int(v):,}k",
            extra={"sixMonthPct": round(chg6, 1) if chg6 is not None else None,
                   "yoyPct": round(yoy, 1) if yoy is not None else None}))
        payload["_permit_series"] = permit  # reused by coincident stage
    except Exception as e:
        record_error("building_permits", e)

    # ---- 10. NFIB ---------------------------------------------------------------
    try:
        nf = private_entry(manual, "nfib")
        if nf:
            v, prev, as_of, sparkline = nf["value"], nf.get("previous"), nf["asOf"], None
            src, fresh = "manual (private entry)", {"fresh_days": 45, "half_days": 90}
        else:
            pts = nfib_optimism()
            v, prev, as_of = round(pts[-1][1], 1), round(pts[-2][1], 1), pts[-1][0]
            sparkline = spark(pts, max_points=130, digits=1)
            src, fresh = f"NFIB Research Center, Small Business Economic Trends, {as_of[:7]} (unadjusted)", {}
        if v >= 100:
            s, why = 1, "Small-business optimism above 100 — hiring and CapEx plans expanding; leads national employment."
        elif v >= 95:
            s, why = 0, "Optimism near its long-run average (~98) — neither expansion nor retrenchment."
        else:
            s, why = -1, "Optimism depressed — hiring freezes and CapEx cuts signal broad slowdown."
        if not nf:
            why += " Unadjusted figure, so it can differ from the headline by up to about 0.9."
        indicators.append(build_indicator(
            "nfib", "NFIB Small Business Optimism", W["nfib"], v, as_of, s, why, sparkline,
            display=f"{v}", extra={"previous": prev}, source=src, **fresh))
    except Exception as e:
        record_error("nfib", e)

    # ---- 11. China manufacturing PMI --------------------------------------------
    try:
        cx = private_entry(manual, "caixin_pmi")
        if cx:
            name, v, prev, as_of, sparkline = "China Caixin Manufacturing PMI", cx["value"], cx.get("previous"), cx["asOf"], None
            src, fresh = "manual (private entry)", {"fresh_days": 45, "half_days": 90}
        else:
            # OECD's China balance is the official NBS PMI rescaled: 2 x (PMI - 50)
            pts = [(d, 50 + x / 2) for d, x in fred_series("CHNBSCICP02STSAM", "2010-01-01")]
            name, v, prev, as_of = "China Manufacturing PMI (official)", round(pts[-1][1], 1), round(pts[-2][1], 1), pts[-1][0]
            sparkline = spark(pts, max_points=130, digits=1)
            src, fresh = "China NBS PMI via OECD/FRED", {}
        if v >= 50.5:
            s, why = 1, "China factory activity expanding — leads industrial-metal demand and US multinational/semis revenue."
        elif v >= 49.5:
            s, why = 0, "China manufacturing flat."
        else:
            s, why = -1, "China factory contraction — global goods demand headwind."
        if not cx:
            why += " Official government PMI (large, state-linked firms); the private Caixin/RatingDog survey can read differently."
        indicators.append(build_indicator(
            "caixin_pmi", name, W["caixin_pmi"], v, as_of, s, why, sparkline,
            display=f"{v}", extra={"previous": prev}, source=src, **fresh))
    except Exception as e:
        record_error("caixin_pmi", e)

    # ---- 12. Eurozone ESI --------------------------------------------------------
    try:
        ov = private_entry(manual, "esi_override") or {}
        manual_esi = bool(ov)
        if manual_esi:
            v, as_of, sparkline, src = ov["value"], ov.get("asOf"), None, "manual (private entry)"
        else:
            geo, pairs = eurostat_esi()
            v, as_of = pairs[-1][1], pairs[-1][0]
            sparkline, src = spark(pairs, max_points=130, digits=1), f"Eurostat ({geo})"
        if v >= 100:
            s, why = 1, "Eurozone sentiment above long-run average — favorable for US companies with EU revenue exposure."
        elif v >= 95:
            s, why = 0, "Eurozone sentiment below average but not depressed."
        else:
            s, why = -1, "Eurozone sentiment depressed — weak demand backdrop for EU-exposed revenue."
        indicators.append(build_indicator(
            "esi", "Eurozone Economic Sentiment (ESI)", W["esi"],
            round(v, 1), as_of, s, why, sparkline,
            display=f"{v:.1f}",
            source=src,
            **({"fresh_days": 45, "half_days": 90} if manual_esi else {})))
    except Exception as e:
        record_error("esi", e)

    # One failed download must not silently change the score: carry the last good
    # reading forward, aged by its own date.
    have = {x["id"] for x in indicators}
    missing = [k for k in W if not k.startswith("_") and k not in have]
    if missing:
        try:
            prev = {x["id"]: x for x in json.loads((HERE / "data.json").read_text())["indicators"]}
        except Exception:
            prev = {}
        for k in missing:
            old = prev.get(k)
            if not old or str(old.get("source", "")).startswith("manual"):
                continue
            old = dict(old)
            mult, age, label = staleness(old["asOf"], old.get("freshDays", 95), old.get("halfDays", 150))
            old.update(staleDays=age, staleness=label, weight=W[k],
                       effectiveWeight=round(W[k] * (mult if old["signal"] is not None else 0), 3))
            indicators.append(old)
            ERRORS.append(f"{k}: today's download failed, showing the last good reading from {old['asOf']}")
    order = list(W)
    indicators.sort(key=lambda x: order.index(x["id"]))

    for ind in indicators:
        live = not str(ind.get("source", "")).startswith("manual")
        if live and ind["staleness"] == "stale":
            ERRORS.append(f"{ind['id']}: latest observation {ind['asOf']} is {ind['staleDays']} days old, "
                          "so it is excluded from the score — the source may have moved or stopped")

    payload["indicators"] = indicators
    return payload


# ------------------------------------------------------- market vs fundamentals

SPX_START = "2001-06-01"   # what the charts and the backtest use


def spx_long_history(start="1996-06-01"):
    """Daily S&P 500 closes from Yahoo (^GSPC) — FRED's SP500 is capped at 10 years."""
    import yfinance as yf
    h = yf.Ticker("^GSPC").history(start=start, interval="1d", auto_adjust=False)
    out = [(d.strftime("%Y-%m-%d"), float(v)) for d, v in h["Close"].dropna().items()]
    if len(out) < 1000:
        raise ValueError(f"only {len(out)} S&P observations from Yahoo")
    return out


def fetch_spx():
    try:
        # a longer run feeds the market stress card, which ranks against 5 past years
        spx_all = spx_long_history()
        spx_daily = [p for p in spx_all if p[0] >= SPX_START]
    except Exception as e:
        # fall back to FRED (trailing 10 years) — backtest history gets shorter
        ERRORS.append(f"spx: Yahoo long history unavailable ({type(e).__name__}) — "
                      "using FRED's 10-year S&P series, so the backtest starts later")
        spx_all = spx_daily = fred_series("SP500", "2015-01-01")
    values = [v for _, v in spx_daily]
    price = values[-1]
    ma200 = sum(values[-200:]) / min(200, len(values))
    ret6m = pct_change(spx_daily, 126)
    above = price > ma200
    if above and (ret6m or 0) > 0:
        signal = 1
        note = "Uptrend: above the 200-day average with positive 6-month momentum — equities discounting GDP/earnings expansion ~6 months out."
    elif not above and (ret6m or 0) < 0:
        signal = -1
        note = "Downtrend: below the 200-day average with negative 6-month momentum — equities discounting contraction."
    else:
        signal = 0
        note = "Mixed trend — price and momentum disagree."
    weekly = weekly_downsample(spx_daily)
    ma_series = []
    for i in range(len(spx_daily)):
        if i >= 199:
            window = values[i - 199:i + 1]
            ma_series.append((spx_daily[i][0], sum(window) / 200.0))
    ma_weekly = weekly_downsample(ma_series)
    return {
        "price": round(price, 2),
        "asOf": spx_daily[-1][0],
        "ma200": round(ma200, 2),
        "sixMonthReturnPct": round(ret6m, 2) if ret6m is not None else None,
        "aboveMa200": above,
        "signal": signal,
        "signalLabel": sig_label(signal),
        "note": note,
        "spark": spark(weekly, max_points=520),
        "sparkMa": spark(ma_weekly, max_points=520),
        "_series": spx_daily,
        "_series_all": spx_all,
    }


# ------------------------------------------------------------ coincident/lagging

def fetch_coincident_lagging(permit_series):
    out = {"coincident": {}, "lagging": {}}

    try:
        houst = fred_series("HOUST", "2001-06-01")
        starts_chg3 = pct_change(houst, 3)
        starts_yoy = pct_change(houst, 12)
        permits_6m_ago_trend = None
        if permit_series and len(permit_series) > 12:
            older = permit_series[:-6]
            permits_6m_ago_trend = pct_change(older, 6)
        if starts_chg3 is None or permits_6m_ago_trend is None:
            status, verdict = "Insufficient data", "neutral"
        elif permits_6m_ago_trend > 0 and starts_chg3 > 0:
            status = ("Permits rose 6 months ago and starts are rising now — the leading signal is translating "
                      "into physical activity. Expansion phase confirmed.")
            verdict = "confirming"
        elif permits_6m_ago_trend < 0 and starts_chg3 < 0:
            status = "Permits fell earlier and starts are falling now — contraction confirmed in real activity."
            verdict = "contracting"
        elif permits_6m_ago_trend > 0 and starts_chg3 <= 0:
            status = "Permits rose earlier but starts have not followed yet — leading signal not yet confirmed."
            verdict = "unconfirmed"
        else:
            status = "Permits fell earlier while starts still rising — momentum likely exhausting."
            verdict = "exhausting"
        out["coincident"] = {
            "housingStarts": {
                "value": int(houst[-1][1]),
                "display": f"{int(houst[-1][1]):,}k",
                "asOf": houst[-1][0],
                "threeMonthPct": round(starts_chg3, 1) if starts_chg3 is not None else None,
                "yoyPct": round(starts_yoy, 1) if starts_yoy is not None else None,
                "spark": spark(houst, max_points=310, digits=0),
            },
            "permitsSpark": spark(permit_series, max_points=310, digits=0) if permit_series else None,
            "confirmation": status,
            "verdict": verdict,
        }
    except Exception as e:
        record_error("housing_starts", e)

    try:
        gdp = fred_series("A191RL1Q225SBEA", "2018-01-01")
        out["lagging"]["gdp"] = {
            "value": gdp[-1][1],
            "display": f"{gdp[-1][1]:+.1f}%",
            "asOf": gdp[-1][0],
            "recent": [{"q": d, "v": v} for d, v in gdp[-8:]],
            "note": "Real GDP, QoQ SAAR. Historical context only — never traded on directly.",
        }
    except Exception as e:
        record_error("gdp", e)

    try:
        cp = fred_series("CP", "2014-01-01")
        cp_yoy = yoy_series(cp) if len(cp) > 12 else []
        # CP is quarterly: YoY = 4 quarters back
        cp_yoy_val = pct_change(cp, 4)
        out["lagging"]["profits"] = {
            "value": round(cp_yoy_val, 1) if cp_yoy_val is not None else None,
            "display": f"{cp_yoy_val:+.1f}% YoY" if cp_yoy_val is not None else "—",
            "asOf": cp[-1][0],
            "note": "Corporate profits (BEA), trailing. Confirms what leading indicators forecast last year.",
        }
    except Exception as e:
        record_error("corporate_profits", e)

    try:
        comp = fred_series("COMPUTSA", "2014-01-01")
        comp_yoy = pct_change(comp, 12)
        exhaustion = None
        if permit_series:
            permits_6m = pct_change(permit_series, 6)
            if permits_6m is not None and comp_yoy is not None:
                if comp_yoy > 0 and permits_6m < -3:
                    exhaustion = ("Completions still high while permits roll over — the build-out cycle is "
                                  "exhaustion-bound; end of the housing pipeline.")
                elif comp_yoy < 0 and permits_6m > 3:
                    exhaustion = "Completions falling while new permits rise — a fresh build-out cycle is starting."
                else:
                    exhaustion = "Pipeline balanced — no cycle-end signal from completions vs permits."
        out["lagging"]["completions"] = {
            "value": int(comp[-1][1]),
            "display": f"{int(comp[-1][1]):,}k",
            "asOf": comp[-1][0],
            "yoyPct": round(comp_yoy, 1) if comp_yoy is not None else None,
            "spark": spark(comp, max_points=60, digits=0),
            "cycleNote": exhaustion,
        }
    except Exception as e:
        record_error("housing_completions", e)

    return out


# ----------------------------------------------------------- history engine

BIAS_BANDS = ["LONG / RISK-ON", "LEAN LONG", "NEUTRAL / SELECTIVE",
              "DEFENSIVE / LEAN SHORT", "SHORT / RISK-OFF"]
DIV_TYPES = ["none", "bearish_divergence", "bullish_divergence",
             "aligned_bullish", "aligned_bearish"]
HISTORY_IDS = ["yield_curve", "real_rates", "m2", "credit_spreads",
               "vix", "consumer_expectations", "building_permits"]


def bias_index(score):
    if score >= 40:
        return 0
    if score >= 15:
        return 1
    if score > -15:
        return 2
    if score > -40:
        return 3
    return 4


def div_index(market_sig, score):
    if market_sig == 1 and score <= -15:
        return 1
    if market_sig == -1 and score >= 15:
        return 2
    if market_sig == 1 and score >= 15:
        return 3
    if market_sig == -1 and score <= -15:
        return 4
    return 0


# Pure scorers — same thresholds as the live indicator builders above. The
# consistency check in main() compares the two paths on every run, so a change
# to one without the other surfaces as a visible warning in the dashboard.
def sig_yield_curve(v):
    return 1 if v >= 0.5 else (0 if v >= 0 else -1)


def sig_real_rate(v):
    return 1 if v < 1.0 else (0 if v <= 2.0 else -1)


def sig_m2(yoy):
    return 1 if yoy >= 5.0 else (0 if yoy >= 0.0 else -1)


def sig_credit(v, chg3m):
    widening = chg3m is not None and chg3m >= 0.75
    blowout = chg3m is not None and chg3m >= 1.0
    if blowout or v > 5.0:
        return -1
    if v < 3.5 and not widening:
        return 1
    return 0


def sig_vix(avg10):
    return 1 if avg10 < 20 else (0 if avg10 <= 25 else -1)


def sig_ice(chg6):
    if chg6 is None:
        return 0
    return 1 if chg6 >= 4 else (-1 if chg6 <= -4 else 0)


def sig_permits(chg6pct):
    if chg6pct is None:
        return 0
    return 1 if chg6pct >= 3 else (-1 if chg6pct <= -3 else 0)


def sig_spx(above, ret6m):
    if above and (ret6m or 0) > 0:
        return 1
    if not above and (ret6m or 0) < 0:
        return -1
    return 0


HISTORY_START = date(2003, 1, 3)  # first Friday with 10Y TIPS (real-rate) data

# Typical delay, in days after the observation date, before a monthly print is
# public. Snapshots only see observations released by their date (no look-ahead).
PUB_LAG_DAYS = {"m2": 60, "umcsent": 30, "permit": 50}
DAILY_MAX_AGE = 10  # a daily series older than this at a snapshot counts as missing


class SIdx:
    """As-of lookup over a sorted (iso_date, value) series."""

    def __init__(self, series):
        self.dates = [d for d, _ in series]
        self.vals = [v for _, v in series]

    def pos(self, d):
        return bisect.bisect_right(self.dates, d) - 1

    def age(self, i, d):
        return (date.fromisoformat(d) - date.fromisoformat(self.dates[i])).days

    def at(self, d, max_age_days=None):
        i = self.pos(d)
        if i < 0 or (max_age_days is not None and self.age(i, d) > max_age_days):
            return None
        return self.vals[i]


def fit_credit_proxy(hy, baa):
    """Map Moody's Baa-10Y spread onto the HY OAS scale for pre-coverage history.

    FRED serves only ~3 trailing years of the licensed ICE BofA HY series.
    Calm-period day-to-day correlation is weak, which collapses an OLS slope
    toward zero and hides crises; matching the two series' volatility over the
    overlap (a reduced-major-axis fit) preserves crisis amplitude. Weakly
    validated: real HY was bullish in ~95% of overlap weeks, so agreement there
    (~91%) is no better than always answering bullish, and the fit was chosen
    using known 2007-2022 episodes. The window rolls, so past values can shift.
    """
    if not hy or not baa:
        return None
    bd = dict(baa)
    pairs = [(bd[d], v) for d, v in hy if d in bd]
    if len(pairs) < 250:
        return None
    xs = [p[0] for p in pairs]
    ys = [p[1] for p in pairs]
    n = len(xs)
    mx, my = sum(xs) / n, sum(ys) / n
    sx = math.sqrt(sum((x - mx) ** 2 for x in xs) / n)
    sy = math.sqrt(sum((y - my) ** 2 for y in ys) / n)
    if not sx or not sy:
        return None
    r = sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / (n * sx * sy)
    if r <= 0:
        return None
    b = sy / sx
    return {"a": round(my - b * mx, 4), "b": round(b, 4), "r": round(r, 3),
            "n": n, "hyStart": hy[0][0]}


def compute_history(raw, spx_series, weights):
    """Weekly as-of reconstruction of the live-indicator composite.

    Uses today's (revised) series, truncated at each date — not true
    point-in-time vintages. Market-price series (curve, spreads, VIX, S&P)
    don't revise; M2/permits/sentiment revise modestly.
    """
    if not spx_series or len(spx_series) < 330:
        return None
    raw = dict(raw)
    proxy = fit_credit_proxy(raw.get("hy"), raw.get("baa10y"))
    if proxy:
        raw["credit"] = ([(d, proxy["a"] + proxy["b"] * v)
                          for d, v in raw["baa10y"] if d < proxy["hyStart"]] + list(raw["hy"]))
    elif raw.get("hy"):
        raw["credit"] = list(raw["hy"])
    idx = {k: SIdx(v) for k, v in raw.items() if k != "dgs" and v}
    spx = SIdx(spx_series)
    dgs = {k: SIdx(v) for k, v in raw.get("dgs", {}).items()}

    def published(key, day):
        """Latest index of a monthly series that was public on `day`."""
        cutoff = (date.fromisoformat(day) - timedelta(days=PUB_LAG_DAYS[key])).isoformat()
        return idx[key].pos(cutoff)

    def daily_pos(key, day):
        i = idx[key].pos(day)
        return i if i >= 0 and idx[key].age(i, day) <= DAILY_MAX_AGE else -1

    # first date where the S&P signal is computable (200d MA + 6m return)
    first_valid = max(date.fromisoformat(spx.dates[325]), HISTORY_START)
    # first Friday on/after first_valid
    d = first_valid + timedelta(days=(4 - first_valid.weekday()) % 7)
    last = date.fromisoformat(spx.dates[-1])

    grid = []
    while d <= last:
        grid.append(d.isoformat())
        d += timedelta(days=7)
    if grid and grid[-1] != spx.dates[-1]:
        grid.append(spx.dates[-1])

    def curve_at(day_iso):
        out = []
        day = date.fromisoformat(day_iso)
        for back in (0, 182, 365):
            ref = (day - timedelta(days=back)).isoformat()
            pts = []
            for sid in ("DGS3MO", "DGS2", "DGS5", "DGS10", "DGS30"):
                v = dgs[sid].at(ref, DAILY_MAX_AGE) if sid in dgs else None
                pts.append(round(v, 2) if v is not None else None)
            out.append(pts)
        return out

    rows = []
    for day in grid:
        vals, sigs = {}, {}

        cp = False

        v = idx["t10y2y"].at(day, DAILY_MAX_AGE) if "t10y2y" in idx else None
        if v is not None:
            vals["yield_curve"], sigs["yield_curve"] = round(v, 2), sig_yield_curve(v)

        v = idx["dfii10"].at(day, DAILY_MAX_AGE) if "dfii10" in idx else None
        if v is not None:
            vals["real_rates"], sigs["real_rates"] = round(v, 2), sig_real_rate(v)

        if "m2" in idx:
            i = published("m2", day)
            if i >= 12 and idx["m2"].vals[i - 12] != 0:
                yoy = (idx["m2"].vals[i] / idx["m2"].vals[i - 12] - 1.0) * 100.0
                vals["m2"], sigs["m2"] = round(yoy, 2), sig_m2(yoy)

        if "credit" in idx:
            i = daily_pos("credit", day)
            if i >= 0:
                v = idx["credit"].vals[i]
                chg3m = v - idx["credit"].vals[i - 63] if i >= 63 else None
                vals["credit_spreads"], sigs["credit_spreads"] = round(v, 2), sig_credit(v, chg3m)
                cp = bool(proxy) and day < proxy["hyStart"]

        if "vix" in idx:
            i = daily_pos("vix", day)
            if i >= 9:
                avg10 = sum(idx["vix"].vals[i - 9:i + 1]) / 10.0
                vals["vix"], sigs["vix"] = round(idx["vix"].vals[i], 2), sig_vix(avg10)

        if "umcsent" in idx:
            i = published("umcsent", day)
            if i >= 6:
                chg6 = idx["umcsent"].vals[i] - idx["umcsent"].vals[i - 6]
                vals["consumer_expectations"] = round(idx["umcsent"].vals[i], 1)
                sigs["consumer_expectations"] = sig_ice(chg6)

        if "permit" in idx:
            i = published("permit", day)
            if i >= 6 and idx["permit"].vals[i - 6] != 0:
                chg6 = (idx["permit"].vals[i] / idx["permit"].vals[i - 6] - 1.0) * 100.0
                vals["building_permits"] = round(idx["permit"].vals[i])
                sigs["building_permits"] = sig_permits(chg6)

        total_w = sum(weights[k] for k in sigs)
        if not total_w:
            continue
        score = round(100.0 * sum(weights[k] * sigs[k] for k in sigs) / total_w, 1)

        si = spx.pos(day)
        price = spx.vals[si]
        ma200 = sum(spx.vals[si - 199:si + 1]) / 200.0
        ret6m = (price / spx.vals[si - 126] - 1.0) * 100.0 if si >= 126 else None
        ms = sig_spx(price > ma200, ret6m)

        def fwd(k):
            j = si + k
            return round((spx.vals[j] / price - 1.0) * 100.0, 1) if j < len(spx.vals) else None

        row = {
            "d": day,
            "s": score,
            "b": bias_index(score),
            "dv": div_index(ms, score),
            "v": {k: vals[k] for k in HISTORY_IDS if k in vals},
            "g": {k: sigs[k] for k in HISTORY_IDS if k in sigs},
            "x": [round(price, 2), round(ma200, 2),
                  round(ret6m, 2) if ret6m is not None else None, ms],
            "f": [fwd(21), fwd(63), fwd(126), fwd(252)],
            "c": curve_at(day),
        }
        if cp:
            row["cp"] = 1
        rows.append(row)

    start = rows[0]["d"] if rows else None
    note = (f"Weekly reconstruction since {start} from today's (revised) data truncated at each "
            "date, not point-in-time vintages. Monthly releases (M2, permits, sentiment) are lagged "
            "by a typical publication delay, which can be too short when a release was late. "
            "ISM, NFIB, China PMI and ESI are not part of the reconstruction. ")
    if proxy:
        note += (f"Credit spreads before {proxy['hyStart']} are a stand-in: Moody's Baa–10Y spread "
                 "rescaled to high-yield units, because FRED serves only 3 trailing years of the "
                 "licensed ICE BofA high-yield series. The stand-in reads bearish in about half "
                 "of all weeks, far more often than the real series since, so treat older scores as rough. ")
    else:
        note += "Credit spreads appear only where real high-yield data exists (last 3 years). "
    note += "Weights renormalize over whatever is available at each date."

    return {
        "biasLabels": BIAS_BANDS,
        "divTypes": DIV_TYPES,
        "ids": HISTORY_IDS,
        "start": start,
        "creditProxy": proxy,
        "pubLagDays": PUB_LAG_DAYS,
        "note": note,
        "rows": rows,
    }


# --------------------------------------------------------------- market stress

# Frozen from a one-off study of weekly S&P data, 1962-2025. The scale was set on
# 1979-2025 and tested on 1962-78, which had been held back. Context only: it is
# never part of the Tide Score.
STRESS_SCALE = {"volMean": 0.501400, "volSd": 0.317931, "gapMean": 3.696872, "gapSd": 7.752028}
STRESS_Q = [  # 0th..100th percentile of the combined reading, 1979-2025
    -1.4234, -1.2323, -1.1686, -1.1114, -1.0621, -1.0211, -0.9952, -0.9728, -0.947, -0.9235,
    -0.9002, -0.8818, -0.8592, -0.8364, -0.824, -0.807, -0.7905, -0.7779, -0.7543, -0.7372,
    -0.718, -0.7052, -0.6868, -0.6734, -0.6571, -0.6355, -0.6231, -0.6088, -0.5888, -0.5693,
    -0.5518, -0.5293, -0.51, -0.4941, -0.481, -0.4552, -0.4401, -0.4231, -0.401, -0.3824,
    -0.362, -0.3455, -0.3242, -0.2869, -0.2624, -0.2351, -0.2143, -0.1931, -0.1675, -0.148,
    -0.1298, -0.1068, -0.0807, -0.0633, -0.0415, -0.0168, 0.0103, 0.0286, 0.0429, 0.0677,
    0.0893, 0.1108, 0.1332, 0.1605, 0.1829, 0.2026, 0.2258, 0.2456, 0.2661, 0.293,
    0.3287, 0.3471, 0.3798, 0.4071, 0.4378, 0.4751, 0.5087, 0.5425, 0.5832, 0.6186,
    0.6718, 0.7037, 0.7509, 0.8088, 0.8455, 0.883, 0.9274, 0.9753, 1.022, 1.0825,
    1.1446, 1.2084, 1.2697, 1.3415, 1.4077, 1.4818, 1.5838, 1.7246, 1.9786, 2.3929,
    3.3005,
]
# First week of each separate episode at the 95th percentile or higher:
# (week, S&P % a year later, deepest further % fall within that year)
STRESS_RECORD = [
    ("1966-08-19", 18.4, -8.1),
    ("1969-08-01", -16.5, -25.9),
    ("1970-05-01", 28.5, -14.9),
    ("1973-11-30", -27.1, -35.1),
    ("1981-09-18", 5.4, -11.9),
    ("1987-10-23", 14.3, -9.8),
    ("1990-10-12", 27.1, -0.4),
    ("1998-09-04", 38.7, -1.5),
    ("2000-12-22", -12.1, -26.0),
    ("2002-07-12", 9.0, -15.7),
    ("2008-01-18", -39.2, -43.2),
    ("2011-08-19", 26.2, -2.2),
    ("2018-12-21", 33.4, -2.7),
    ("2020-03-13", 46.4, -17.5),
    ("2022-05-13", 2.1, -11.1),
    ("2025-04-04", 33.7, -1.8),
]
STRESS_WEEKS = 260       # volatility is ranked against its own past 5 years
STRESS_MIN_WEEKS = 104
STRESS_CUT = 95
STRESS_HITS_FROM = "2002-01-01"   # every day from here has a full 5-year window


class Stress:
    """Volatility (ranked against its past 5 years) plus distance below the 200-day average."""

    def __init__(self, series):
        self.idx = SIdx(series)
        self.rets = [None] + [math.log(b / a) for (_, a), (_, b) in zip(series, series[1:])]
        self.vols = {}

    def vol(self, day):
        i = self.idx.pos(day)
        if i < 21 or self.idx.age(i, day) > DAILY_MAX_AGE:
            return None
        if i not in self.vols:
            w = self.rets[i - 20:i + 1]
            m = sum(w) / 21
            self.vols[i] = math.sqrt(sum((x - m) ** 2 for x in w) / 20) * math.sqrt(252) * 100
        return self.vols[i]

    def at(self, day):
        i = self.idx.pos(day)
        now = self.vol(day)
        if now is None or i < 199:
            return None
        d = date.fromisoformat(day)
        back = (d.weekday() - 4) % 7 or 7     # previous Friday, never the same day
        past = [self.vol((d - timedelta(days=back + 7 * k)).isoformat()) for k in range(STRESS_WEEKS - 1)]
        past = [v for v in past if v is not None] + [now]
        if len(past) < STRESS_MIN_WEEKS:
            return None
        vol_rank = sum(v <= now for v in past) / len(past)
        gap = (self.idx.vals[i] / (sum(self.idx.vals[i - 199:i + 1]) / 200) - 1) * 100
        s = STRESS_SCALE
        mix = ((vol_rank - s["volMean"]) / s["volSd"] - (gap - s["gapMean"]) / s["gapSd"]) / 2
        j = bisect.bisect_right(STRESS_Q, mix)
        if j == 0:
            pct = 0.0
        elif j == len(STRESS_Q):
            pct = 100.0
        else:
            lo, hi = STRESS_Q[j - 1], STRESS_Q[j]
            pct = j - 1 + (mix - lo) / (hi - lo)
        return {"pct": math.floor(pct * 10) / 10, "vol": round(now, 1), "volRank": round(vol_rank * 100), "gap": round(gap, 1)}


def compute_stress(series, history):
    """Today's reading, plus one per weekly history row so the history lever can show it."""
    st = Stress(series)
    today = st.at(series[-1][0])
    if today is None:
        return None
    for row in (history or {}).get("rows", []):
        r = st.at(row["d"])
        if r:
            row["st"] = [r["pct"], r["vol"], r["volRank"], r["gap"]]
    # every day at the marked level, so the card can say when it last happened
    # (as of any date on the history lever, without looking ahead)
    days = [d for d, _ in series if d >= STRESS_HITS_FROM]
    readings = [(d, st.at(d)) for d in days]
    first = next((d for d, r in readings if r), None)
    hits = [[d, r["pct"]] for d, r in readings if r and r["pct"] >= STRESS_CUT]
    return {**today, "asOf": series[-1][0], "cut": STRESS_CUT, "hits": hits, "hitsFrom": first,
            "scale": STRESS_SCALE, "q": STRESS_Q,
            "record": [list(r) for r in STRESS_RECORD]}


# ----------------------------------------------------------------- composite

def compute_tide(indicators, spx):
    scored = [i for i in indicators if i["signal"] is not None and i["effectiveWeight"] > 0]
    total_w = sum(i["effectiveWeight"] for i in scored)
    raw = sum(i["effectiveWeight"] * i["signal"] for i in scored)

    # A composite computed over nothing is not a neutral call — say so.
    if not total_w:
        return {
            "score": None,
            "bias": "NO DATA",
            "guidance": ("No usable leading indicators — every input is stale, missing, or failed to fetch. "
                         "The tide cannot be assessed. Re-run fetch_data.py and update the manual entries "
                         "in config.json before drawing any conclusion."),
            "divergence": {"type": "no_data", "severity": "serious",
                           "message": "Divergence check unavailable — no fundamental composite to compare the market against."},
            "componentsUsed": 0,
            "componentsTotal": len(indicators),
            "excluded": [i["id"] for i in indicators],
            "weightUsed": 0,
        }

    score = round(100.0 * raw / total_w, 1)

    if score >= 40:
        bias, guidance = "LONG / RISK-ON", ("Leading indicators broadly bullish. Long portfolio bias; favor cyclicals, "
                                            "industrials, tech, consumer discretionary; full equity exposure.")
    elif score >= 15:
        bias, guidance = "LEAN LONG", ("Net-positive tide with some cross-currents. Long bias with position sizing "
                                       "discipline; keep some defensive ballast.")
    elif score > -15:
        bias, guidance = "NEUTRAL / SELECTIVE", ("Mixed signals — no edge from the macro tide. Market-neutral or "
                                                 "stock-specific exposure; let the bottom-up screen drive selection.")
    elif score > -40:
        bias, guidance = "DEFENSIVE / LEAN SHORT", ("Tide going out. Reduce high-beta and economically sensitive "
                                                    "exposure; rotate toward staples, utilities; consider hedges.")
    else:
        bias, guidance = "SHORT / RISK-OFF", ("Leading indicators broadly bearish. Short bias or heavy hedging; "
                                              "defensive sectors and cash.")

    div = {"type": "none", "severity": "info", "message": "No strong market-vs-fundamentals divergence."}
    ms = spx.get("signal") if spx else None
    if ms == 1 and score <= -15:
        div = {"type": "bearish_divergence", "severity": "critical",
               "message": ("SEVERE MACRO DIVERGENCE — the S&P 500 is trending up while fundamental leading indicators "
                           "deteriorate. Equity valuations are overextended and vulnerable to earnings downgrades.")}
    elif ms == -1 and score >= 15:
        div = {"type": "bullish_divergence", "severity": "warning",
               "message": ("BULLISH DIVERGENCE — equities are selling off while fundamental leading indicators improve. "
                           "Watch for a re-rating higher.")}
    elif ms == 1 and score >= 15:
        div = {"type": "aligned_bullish", "severity": "good",
               "message": "ALIGNED — market trend and fundamental leading indicators both bullish; long bias validated."}
    elif ms == -1 and score <= -15:
        div = {"type": "aligned_bearish", "severity": "serious",
               "message": "ALIGNED — market trend and fundamentals both bearish; defensive/short bias validated."}

    excluded = [i["id"] for i in indicators if i["signal"] is None or i["effectiveWeight"] == 0]
    return {
        "score": score,
        "bias": bias,
        "guidance": guidance,
        "divergence": div,
        "componentsUsed": len(scored),
        "componentsTotal": len(indicators),
        "excluded": excluded,
        "weightUsed": round(total_w, 2),
    }


# -------------------------------------------------------------------- stocks

def fetch_stocks(cfg):
    import yfinance as yf

    peg_default = cfg.get("pegBaseline", 1.15)
    peg_by_sector = cfg.get("pegBaselineBySector", {})
    stocks = []

    for ticker in cfg["watchlist"]:
        try:
            t = yf.Ticker(ticker)
            info = t.info or {}

            # Interest coverage from the income statement (EBIT / |interest expense|)
            interest_coverage = None
            try:
                fin = t.financials
                if fin is not None and not fin.empty:
                    col = fin.columns[0]
                    ebit = fin.at["EBIT", col] if "EBIT" in fin.index else None
                    ie = fin.at["Interest Expense", col] if "Interest Expense" in fin.index else None
                    if ebit is not None and ie is not None and not (isinstance(ie, float) and math.isnan(ie)) and ie != 0:
                        interest_coverage = round(float(ebit) / abs(float(ie)), 1)
            except Exception:
                pass

            hist_spark = None
            try:
                h = t.history(period="1y", interval="1wk")
                if h is not None and not h.empty:
                    closes = [(d.strftime("%Y-%m-%d"), round(float(v), 2))
                              for d, v in h["Close"].dropna().items()]
                    hist_spark = spark(closes, max_points=60)
            except Exception:
                pass

            price = info.get("currentPrice") or info.get("regularMarketPrice")
            trailing_eps = info.get("trailingEps")
            forward_eps = info.get("forwardEps")
            earnings_growth = info.get("earningsGrowth")

            # ---- Forward-year analyst estimates (mirrors the quant-comps sheet) ----
            # FY1/FY2 = Yahoo consensus for current/next fiscal year; FY3 = FY2 grown
            # at analyst long-term growth (falls back to F2 growth when LTG is n/a,
            # which is the sheet's observed behavior). EG uses |base| so improvement
            # off a loss reads as positive. PEG = PE / EG-in-percent, as in the sheet.
            def _fin(x):
                try:
                    x = float(x)
                    return x if math.isfinite(x) else None
                except (TypeError, ValueError):
                    return None

            eps_fy1 = eps_fy2 = fy_analysts = None
            try:
                ee = t.earnings_estimate
                if ee is not None and not ee.empty:
                    if "0y" in ee.index:
                        eps_fy1 = _fin(ee.at["0y", "avg"])
                        n = _fin(ee.at["0y", "numberOfAnalysts"])
                        fy_analysts = int(n) if n else None
                    if "+1y" in ee.index:
                        eps_fy2 = _fin(ee.at["+1y", "avg"])
            except Exception:
                pass
            ltg = None
            try:
                ge = t.growth_estimates
                if ge is not None and "LTG" in ge.index:
                    ltg = _fin(ge.at["LTG", "stockTrend"])
            except Exception:
                pass

            def _eg(new, base):
                if new is None or base is None or base == 0:
                    return None
                return (new - base) / abs(base)

            eg_f1 = _eg(eps_fy1, trailing_eps if isinstance(trailing_eps, (int, float)) else None)
            eg_f2 = _eg(eps_fy2, eps_fy1)
            eg_f3 = ltg if ltg is not None else eg_f2
            eg_f3_source = "analyst LTG" if ltg is not None else "F2 growth (LTG n/a)"
            eps_fy3 = eps_fy2 * (1.0 + eg_f3) if (eps_fy2 is not None and eg_f3 is not None) else None

            def _pe(p, e):
                return round(p / e, 2) if (isinstance(p, (int, float)) and e not in (None, 0)) else None

            def _peg(pe, eg):
                if pe is None or eg is None or eg == 0:
                    return None
                return round(pe / (eg * 100.0), 2)

            pe_f1, pe_f2, pe_f3 = _pe(price, eps_fy1), _pe(price, eps_fy2), _pe(price, eps_fy3)
            fwd = {
                "epsFy0": round(trailing_eps, 2) if isinstance(trailing_eps, (int, float)) else None,
                "epsFy1": round(eps_fy1, 2) if eps_fy1 is not None else None,
                "epsFy2": round(eps_fy2, 2) if eps_fy2 is not None else None,
                "epsFy3": round(eps_fy3, 2) if eps_fy3 is not None else None,
                "egF1Pct": round(eg_f1 * 100.0, 2) if eg_f1 is not None else None,
                "egF2Pct": round(eg_f2 * 100.0, 2) if eg_f2 is not None else None,
                "egF3Pct": round(eg_f3 * 100.0, 2) if eg_f3 is not None else None,
                "peF1": pe_f1, "peF2": pe_f2, "peF3": pe_f3,
                "pegF1": _peg(pe_f1, eg_f1), "pegF2": _peg(pe_f2, eg_f2), "pegF3": _peg(pe_f3, eg_f3),
                "egF3Source": eg_f3_source,
                "analysts": fy_analysts,
            }

            # Growth candidates for the PEG target-price formula (percent units)
            g_eps_implied = None
            if trailing_eps and forward_eps and trailing_eps > 0 and forward_eps > 0:
                g_eps_implied = round((forward_eps / trailing_eps - 1.0) * 100.0, 1)
            g_reported = round(earnings_growth * 100.0, 1) if isinstance(earnings_growth, (int, float)) else None

            # Default G for the PEG target: the TRUE conservative min of the
            # candidates (negatives included), capped at 40% — PEG linearity
            # breaks at hypergrowth and is meaningless at non-positive growth.
            peg_notes = []
            cands = [g for g in (g_eps_implied, g_reported) if g is not None]
            g_raw = min(cands) if cands else None
            g_default = None
            if g_raw is None:
                peg_notes.append("No growth estimate available — PEG pricing not applicable.")
            elif g_raw <= 0:
                neg = "reported EPS growth" if g_reported is not None and g_reported <= 0 else "implied EPS growth"
                peg_notes.append(f"Conservative growth candidate is negative ({neg} {g_raw:+.1f}%) — "
                                 "no default PEG target; if you believe this is a cycle trough, set G "
                                 "judgmentally in the calculator.")
            else:
                g_default = round(min(g_raw, 40.0), 1)
                if g_raw > 40:
                    peg_notes.append(f"Growth capped at 40% for the default target (raw {g_raw:.0f}%) — "
                                     "PEG linearity breaks down at hypergrowth; set G judgmentally.")
            if g_eps_implied is not None and g_reported is not None:
                sign_flip = (g_eps_implied > 0) != (g_reported > 0)
                big_ratio = (g_eps_implied > 0 and g_reported > 0
                             and max(g_eps_implied, g_reported) / min(g_eps_implied, g_reported) > 3)
                if sign_flip or big_ratio:
                    peg_notes.append(f"Growth candidates disagree sharply (implied {g_eps_implied:+.1f}% vs "
                                     f"reported {g_reported:+.1f}%) — trailing EPS likely distorted "
                                     "(one-offs / cycle trough); set G manually.")
            if g_default is not None and g_default < 8:
                peg_notes.append("Low growth — PEG systematically penalizes mature compounders; "
                                 "cross-check EV/EBITDA and cash yield before acting.")

            sector = info.get("sector") or "Unknown"
            peg_baseline = peg_by_sector.get(sector, peg_default)

            implied_target = None
            implied_upside = None
            if g_default is not None and forward_eps and forward_eps > 0:
                implied_target = round(peg_baseline * g_default * forward_eps, 2)
                if price:
                    implied_upside = round((implied_target / price - 1.0) * 100.0, 1)

            d2e = info.get("debtToEquity")
            cur = info.get("currentRatio")
            flags = []
            if interest_coverage is not None and interest_coverage < 3:
                flags.append(f"Interest coverage {interest_coverage}× — solvency risk")
            if isinstance(d2e, (int, float)) and d2e > 200:
                flags.append(f"Debt/Equity {d2e:.0f}% — heavy leverage")
            if isinstance(cur, (int, float)) and cur < 1:
                flags.append(f"Current ratio {cur:.2f} — thin near-term liquidity")

            stocks.append({
                "ticker": ticker,
                "name": info.get("shortName") or ticker,
                "sector": sector,
                "industry": info.get("industry"),
                "price": price,
                "marketCap": info.get("marketCap"),
                "beta": info.get("beta"),
                "trailingPE": info.get("trailingPE"),
                "forwardPE": info.get("forwardPE"),
                "pegRatio": info.get("trailingPegRatio") or info.get("pegRatio"),
                "evToEbitda": info.get("enterpriseToEbitda"),
                "trailingEps": trailing_eps,
                "forwardEps": forward_eps,
                "growthEpsImpliedPct": g_eps_implied,
                "growthReportedPct": g_reported,
                "growthDefaultPct": g_default,
                "revenueGrowthPct": round(info["revenueGrowth"] * 100.0, 1) if isinstance(info.get("revenueGrowth"), (int, float)) else None,
                "debtToEquity": d2e,
                "currentRatio": cur,
                "interestCoverage": interest_coverage,
                "grossMarginPct": round(info["grossMargins"] * 100.0, 1) if isinstance(info.get("grossMargins"), (int, float)) else None,
                "operatingMarginPct": round(info["operatingMargins"] * 100.0, 1) if isinstance(info.get("operatingMargins"), (int, float)) else None,
                "roePct": round(info["returnOnEquity"] * 100.0, 1) if isinstance(info.get("returnOnEquity"), (int, float)) else None,
                "fcf": info.get("freeCashflow"),
                "analystTarget": info.get("targetMeanPrice"),
                "analystCount": info.get("numberOfAnalystOpinions"),
                "recommendation": info.get("recommendationKey"),
                "pegBaseline": peg_baseline,
                "pegNotes": peg_notes,
                "impliedTarget": implied_target,
                "impliedUpsidePct": implied_upside,
                "fwd": fwd,
                "peF1": fwd["peF1"], "pegF1": fwd["pegF1"], "pegF2": fwd["pegF2"],
                "balanceSheetFlags": flags,
                "spark": hist_spark,
            })
            log(f"fetched {ticker}")
            time.sleep(0.35)
        except Exception as e:
            record_error(f"stock:{ticker}", e)

    # Sector aggregates + peer ranking (within the watchlist)
    sectors = {}
    for s in stocks:
        sectors.setdefault(s["sector"], []).append(s)

    def median(vals):
        vals = sorted(v for v in vals if isinstance(v, (int, float)))
        if not vals:
            return None
        n = len(vals)
        return round(vals[n // 2] if n % 2 else (vals[n // 2 - 1] + vals[n // 2]) / 2, 2)

    sector_meta = {}
    for sec, members in sectors.items():
        sector_meta[sec] = {
            "count": len(members),
            "medianForwardPE": median([m["forwardPE"] for m in members]),
            "medianPeg": median([m["pegRatio"] for m in members]),
            "medianEvEbitda": median([m["evToEbitda"] for m in members]),
        }
        for m in members:
            med = sector_meta[sec]["medianForwardPE"]
            if med and isinstance(m["forwardPE"], (int, float)):
                m["fwdPeVsSectorPct"] = round((m["forwardPE"] / med - 1.0) * 100.0, 1)
            else:
                m["fwdPeVsSectorPct"] = None
            # Value-trap screen: cheap vs sector + weak balance sheet
            cheap = m["fwdPeVsSectorPct"] is not None and m["fwdPeVsSectorPct"] < -30
            m["valueTrapRisk"] = bool(cheap and m["balanceSheetFlags"])

    return stocks, sector_meta


# ----------------------------------------------------------------------- main

def clean(obj):
    """Recursively coerce to JSON-safe plain types; NaN/Inf -> None."""
    if isinstance(obj, dict):
        return {str(k): clean(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [clean(v) for v in obj]
    if isinstance(obj, bool) or obj is None or isinstance(obj, (int, str)):
        return obj
    if isinstance(obj, float):
        return obj if math.isfinite(obj) else None
    # numpy scalars and anything else numeric-like
    try:
        f = float(obj)
        if math.isfinite(f):
            return int(f) if f.is_integer() and abs(f) < 1e15 else f
        return None
    except (TypeError, ValueError):
        return str(obj)


def read_config():
    """Read config.json, materializing it first if iCloud evicted it.

    Documents lives in iCloud with Optimize Mac Storage: quiet files get the
    'dataless' flag, and reading them from a launchd context can fail with
    EDEADLK. `brctl download` forces materialization; then retry.
    """
    import subprocess
    path = HERE / "config.json"
    last = None
    for attempt in range(5):
        try:
            return json.loads(path.read_text())
        except OSError as e:
            last = e
            if attempt == 0:
                try:
                    subprocess.run(["brctl", "download", str(path)],
                                   capture_output=True, timeout=30)
                except Exception:
                    pass
            time.sleep(2)
    raise last


def merge_private(cfg):
    """Overlay config.local.json (git-ignored licensed readings) outside public builds."""
    path = HERE / "config.local.json"
    if os.environ.get("PTM_PUBLIC") or not path.exists():
        return cfg
    try:
        cfg["manualInputs"].update(json.loads(path.read_text()).get("manualInputs", {}))
    except Exception as e:
        record_error("config.local.json", e)
    return cfg


def main():
    cfg = merge_private(read_config())

    log("fetching macro indicators…")
    payload = fetch_macro(cfg)
    permit_series = payload.pop("_permit_series", None)

    log("fetching S&P 500 trend…")
    spx = None
    try:
        spx = fetch_spx()
    except Exception as e:
        record_error("spx", e)

    log("fetching coincident / lagging…")
    cl = fetch_coincident_lagging(permit_series)

    log("computing tide score…")
    tide = compute_tide(payload["indicators"], spx or {})

    log("computing history snapshots…")
    history = None
    raw = payload.pop("_raw", {})
    spx_series = (spx or {}).pop("_series", None)
    spx_all = (spx or {}).pop("_series_all", None)
    try:
        if permit_series:
            raw.setdefault("permit", permit_series)
        try:
            raw["baa10y"] = fred_series("BAA10Y", "2001-06-01")  # credit stand-in pre-HY coverage
        except Exception as e:
            record_error("history: BAA10Y credit proxy", e)
        w = {k: v for k, v in cfg["weights"].items() if not k.startswith("_")}
        history = compute_history(raw, spx_series, w)
        if history and history["rows"]:
            px = history.get("creditProxy")
            log(f"history: {len(history['rows'])} weekly snapshots from {history['start']}"
                + (f"; credit proxy HY ≈ {px['a']:+.2f} + {px['b']:.2f}×BAA10Y (r={px['r']})" if px else ""))
    except Exception as e:
        record_error("history", e)

    stress = None
    if spx_all:
        try:
            stress = compute_stress(spx_all, history)
        except Exception as e:
            record_error("market stress", e)

    if os.environ.get("PTM_SKIP_STOCKS"):
        log("PTM_SKIP_STOCKS set — reusing previous stock data")
        try:
            prev = json.loads((HERE / "data.json").read_text())
            stocks, sector_meta = prev.get("stocks", []), prev.get("sectorMeta", {})
        except Exception:
            stocks, sector_meta = [], {}
    else:
        log("fetching watchlist fundamentals…")
        stocks, sector_meta = fetch_stocks(cfg)
        if not stocks:
            # Yahoo rate-limits some datacenter IPs (e.g. CI runners) — keep the
            # previous screen rather than shipping an empty stage 4
            try:
                prev = json.loads((HERE / "data.json").read_text())
                if prev.get("stocks"):
                    stocks, sector_meta = prev["stocks"], prev.get("sectorMeta", {})
                    ERRORS.append("stocks: live fundamentals fetch returned nothing "
                                  "(rate limit?) — stage 4 reuses the previous run's data")
            except Exception:
                pass

    log("fetching trade workflow inputs…")
    trade, extra_stocks = None, []
    try:
        import trade_data
        try:
            prev_trade = json.loads((HERE / "data.json").read_text()).get("trade")
        except Exception:
            prev_trade = None
        if os.environ.get("PTM_SKIP_STOCKS"):
            trade = prev_trade
        else:
            # names from the Mac's own trade journal; public builds never look at it
            extra = [] if os.environ.get("PTM_PUBLIC") else [
                t for t in trade_data.journal_tickers(JOURNAL) if t not in cfg["watchlist"]]
            rate = trade_data.short_rate(payload.get("yieldCurveSnapshot"))
            trade = trade_data.fetch_trade(list(cfg["watchlist"]) + extra, rate, prev_trade)
            if extra:
                extra_stocks, _ = fetch_stocks({**cfg, "watchlist": extra})
    except Exception as e:
        record_error("trade workflow inputs", e)

    data = {
        "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "generatedAtLocal": datetime.now().astimezone().strftime("%Y-%m-%d %H:%M %Z"),
        "tide": tide,
        "spx": spx,
        "stress": stress,
        "indicators": payload["indicators"],
        "yieldCurveSnapshot": payload.get("yieldCurveSnapshot"),
        "coincident": cl["coincident"],
        "lagging": cl["lagging"],
        "stocks": stocks,
        "sectorMeta": sector_meta,
        "trade": trade,
        "extraStocks": extra_stocks,
        "history": history,
        "config": {
            "pegBaseline": cfg.get("pegBaseline"),
            "pegBaselineBySector": cfg.get("pegBaselineBySector", {}),
            "weights": {k: v for k, v in cfg["weights"].items() if not k.startswith("_")},
        },
        "errors": ERRORS,
    }

    cleaned = clean(data)

    def atomic_write(path, text):
        tmp = path.with_suffix(path.suffix + ".tmp")
        tmp.write_text(text)
        tmp.replace(path)  # atomic on POSIX — readers never see a partial file

    out = HERE / "data.json"
    atomic_write(out, json.dumps(cleaned, separators=(",", ":"), allow_nan=False))
    # data.js mirror lets index.html work from file:// (no server needed)
    atomic_write(HERE / "data.js", "window.PTM_DATA = " + json.dumps(cleaned, allow_nan=False) + ";\n")
    log(f"wrote {out} ({out.stat().st_size / 1024:.0f} KB) + data.js, {len(ERRORS)} error(s)")
    if ERRORS:
        for e in ERRORS:
            log("  ! " + e)


if __name__ == "__main__":
    sys.exit(main())
