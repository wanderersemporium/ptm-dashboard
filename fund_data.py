#!/usr/bin/env python3
"""
Company fundamentals behind the trade builder's long and short setups.

Per ticker: fiscal-year EPS (reported, current-year and next-year consensus), how those
estimates have moved, revenue and operating income, short interest, dividends, analyst
targets and five years of weekly prices. Per industry: every US-listed company above $3B
with the EPS needed to compute average growth and P/E.

Growth is measured from the last reported fiscal year, on the analysts' own (adjusted)
basis, not from the trailing twelve months used by the Research screen.

Everything here changes slowly, so it is refreshed about once a day and otherwise carried
over from the previous run with its own timestamp.
"""

import math
import re
import time
from datetime import date, datetime, timedelta, timezone

import fetch_data as F

MAX_AGE_H = 20
VERSION = 3              # raise when the stored shape changes, so old copies are refetched
MIN_CAP = 3e9
MIN_PEERS = 5            # fewer than this is not an average: use the whole sector
MAX_SECTOR_PEERS = 120
PEER_BUDGET_S = 240
EXCHANGES = ["NMS", "NYQ", "NGM", "NCM", "ASE"]


def fin(x):
    try:
        x = float(x)
        return x if math.isfinite(x) else None
    except (TypeError, ValueError):
        return None


def stamp():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def age_hours(iso):
    try:
        return (datetime.now(timezone.utc) - datetime.fromisoformat(iso)).total_seconds() / 3600
    except (TypeError, ValueError):
        return 1e9


def iso_day(epoch):
    v = fin(epoch)
    return datetime.fromtimestamp(v, timezone.utc).date().isoformat() if v else None


# ------------------------------------------------------------- fiscal-year EPS

def year_groups(quarters, last):
    """Sums of four consecutive quarterly reports, walking back from index `last`.
    Stops at a gap, so a missing report cannot silently shift every earlier year."""
    out = []
    i = last
    while i >= 3:
        g = quarters[i - 3:i + 1]
        gaps = [(date.fromisoformat(b[0]) - date.fromisoformat(a[0])).days for a, b in zip(g, g[1:])]
        if not all(55 <= x <= 130 for x in gaps):
            break
        if out:
            join = (date.fromisoformat(out[-1]["first"]) - date.fromisoformat(g[-1][0])).days
            if not 55 <= join <= 130:
                break
        out.append({"first": g[0][0], "last": g[-1][0], "v": round(sum(q[1] for q in g), 4), "q": [q[1] for q in g]})
        i -= 4
    return out


def close_to(a, b):
    return abs(a - b) <= max(0.03 * abs(b), 0.03)


def fiscal_years(quarters, fye, eps0):
    """(index of the report that closed the last fiscal year, year groups newest first), or None.

    The year end says which report that is; the analysts' own base figure confirms it. If
    they disagree, a single other alignment that matches the base is accepted, else None."""
    if eps0 is None or len(quarters) < 4:
        return None
    first_after = next((i for i, (d, _) in enumerate(quarters) if fye and d > fye), None)
    tries = [first_after] if first_after is not None and first_after >= 3 else []
    n = len(quarters)
    others = [i for i in range(n - 1, max(2, n - 7), -1) if i not in tries]
    for group in (tries, others):
        hits = [i for i in group if close_to(sum(q[1] for q in quarters[i - 3:i + 1]), eps0)]
        if len(hits) == 1:
            g = year_groups(quarters, hits[0])
            if g:
                return hits[0], g
    return None


def eps_block(quarters, fye, est, gaap, est_cur=None, acct=None):
    """est: rows 0y/+1y of Yahoo's earnings estimate. gaap: {period end: diluted EPS}."""
    e0 = fin(est["0y"].get("yearAgoEps"))
    out = {"eps0": e0, "fye": fye, "hist": [], "src": None, "soFar": None}
    fy = fiscal_years(quarters, fye, e0)
    base = date.fromisoformat(fye) if fye else None
    if fy:
        idx, groups = fy
        out["src"] = "adjusted"
        # the year end that belongs to the matched report: the latest one before it
        end = base
        rep = date.fromisoformat(quarters[idx][0])
        while end and end > rep:
            end = back_years(end, 1)
        while end and (rep - end).days > 300:
            end = back_years(end, -1)
        for k, g in enumerate(groups[:5]):
            out["hist"].append({"end": back_years(end, k).isoformat() if end else None, "v": g["v"]})
        out["hist"].reverse()
        done = [q[1] for q in quarters[idx + 1:idx + 4]]
        out["soFar"] = {"n": len(done), "v": round(sum(done), 4)} if done else None
        out["fye"] = end.isoformat() if end else fye
    elif gaap and est_cur == acct:        # reported EPS is in the company's own currency: never mixed with estimates in another
        out["src"] = "GAAP"
        for d in sorted(gaap)[-5:]:
            out["hist"].append({"end": d, "v": round(gaap[d], 4)})
        if e0 is not None and out["hist"] and fye and out["hist"][-1]["end"][:7] == fye[:7]:
            out["hist"][-1]["v"] = round(e0, 4)      # the base growth is measured from
    out["quarters"] = [[d, v] for d, v in quarters[-12:]]
    for key, name in (("0y", "fy1"), ("+1y", "fy2")):
        r = est.get(key, {})
        out[name] = {"avg": fin(r.get("avg")), "low": fin(r.get("low")), "high": fin(r.get("high")),
                     "n": int(fin(r.get("numberOfAnalysts")) or 0)}
    return out


def back_years(d, k):
    y = d.year - k
    try:
        return d.replace(year=y)
    except ValueError:            # 29 February
        return d.replace(year=y, day=28)


def statement(df, rows, n):
    """[[period end, value for each row], ...] oldest first; a period without the first row is skipped."""
    if df is None or getattr(df, "empty", True):
        return []
    out = []
    for col in sorted(df.columns)[-n:]:
        vals = [fin(df.at[r, col]) if r in df.index else None for r in rows]
        if vals[0] is not None:
            out.append([str(col)[:10]] + vals)
    return out


def est_dict(df):
    try:
        return {k: {c: df.at[k, c] for c in df.columns} for k in ("0y", "+1y") if k in df.index}
    except Exception:
        return {}


def estimate_currency(t, fallback):
    """The currency analysts' EPS figures are in. For a foreign company listed in the US it can be
    dollars or the home currency, whatever its accounts use, and a P/E only makes sense in dollars."""
    try:
        for r in t._analysis._earnings_trend or []:
            if r.get("period") == "0y":
                return (r.get("earningsEstimate") or {}).get("earningsCurrency") or fallback
    except Exception:
        pass
    return fallback


def quarter_estimates(t):
    """Analysts' figures for the quarter in progress and the next one, with each quarter's end date:
    [{"end", "eps": {avg, low, high}, "rev": {avg, low, high}}]. Company guidance for a quarter is set beside these."""
    def raw(x):
        return fin(x.get("raw") if isinstance(x, dict) else x)

    out = []
    try:
        for r in t._analysis._earnings_trend or []:
            end = str(r.get("endDate") or "")[:10]
            if r.get("period") in ("0q", "+1q") and re.fullmatch(r"\d{4}-\d\d-\d\d", end):
                ee, rv = r.get("earningsEstimate") or {}, r.get("revenueEstimate") or {}
                out.append({"end": end, "eps": {k: raw(ee.get(k)) for k in ("avg", "low", "high")},
                            "rev": {k: raw(rv.get(k)) for k in ("avg", "low", "high")}})
    except Exception:
        pass
    return out


def trend_rows(df):
    """How each year's consensus moved: [90 days ago, 60, 30, 7, now]."""
    out = {}
    for key, name in (("0y", "fy1"), ("+1y", "fy2")):
        try:
            r = [fin(df.at[key, c]) for c in ("90daysAgo", "60daysAgo", "30daysAgo", "7daysAgo", "current")]
            if all(x is not None for x in r):
                out[name] = [round(x, 4) for x in r]
        except Exception:
            pass
    return out


RETRY_H = 3              # a block with no estimates may be a bad answer: ask again soon
GONE_H = 72              # estimates missing this long are accepted as really gone


def fresh(prev):
    return bool(prev) and prev.get("v") == VERSION and age_hours(prev.get("fetchedAt")) < (
        MAX_AGE_H if prev.get("eps") or prev.get("equity") is False else RETRY_H)


def fetch_fund(t, bars, divs, quarters, prev):
    """Fundamentals for one ticker. Raises if the essentials are missing."""
    if fresh(prev):
        return retry_guidance(getattr(t, "ticker", None), prev)
    info = t.info or {}
    # yfinance hides most HTTP errors and hands back empty answers: never store one as "this company has no data"
    if not info.get("quoteType") and not info.get("marketCap"):
        raise ValueError("an empty company page came back")
    if info.get("quoteType") not in (None, "EQUITY"):
        return {"fetchedAt": stamp(), "v": VERSION, "equity": False}
    est = est_dict(t.earnings_estimate)
    if not est.get("0y") and (prev or {}).get("eps") and age_hours(prev.get("fetchedAt")) < GONE_H:
        raise ValueError("analyst estimates came back empty where there were some")
    ann = statement(t.income_stmt, ["Total Revenue", "Operating Income", "Diluted EPS"], 5)
    qtr = statement(t.quarterly_income_stmt, ["Total Revenue", "Operating Income"], 6)
    gaap = {r[0]: r[3] for r in ann if r[3] is not None}
    out = {"fetchedAt": stamp(), "v": VERSION, "equity": True, "name": info.get("shortName"), "cur": info.get("financialCurrency"),
           "sector": info.get("sector"), "industry": info.get("industry"), "mcap": fin(info.get("marketCap"))}
    if est.get("0y"):
        est_cur = estimate_currency(t, info.get("financialCurrency"))
        out["eps"] = eps_block(quarters, iso_day(info.get("lastFiscalYearEnd")), est, gaap, est_cur, info.get("financialCurrency"))
        out["eps"]["cur"] = est_cur
        out["eps"]["trend"] = trend_rows(t.eps_trend)
        out["qEst"] = quarter_estimates(t)
        try:
            r = t.eps_revisions
            out["eps"]["revisions"] = {name: [int(fin(r.at[k, "upLast30days"]) or 0), int(fin(r.at[k, "downLast30days"]) or 0)]
                                       for k, name in (("0y", "fy1"), ("+1y", "fy2")) if k in r.index}
        except Exception:
            pass
        try:
            out["eps"]["ltg"] = fin(t.growth_estimates.at["LTG", "stockTrend"])
        except Exception:
            pass
    out["annual"] = [r[:3] for r in ann]
    out["quarterly"] = qtr
    try:
        re_ = t.revenue_estimate
        out["revEst"] = {n: {"avg": fin(re_.at[k, "avg"]), "low": fin(re_.at[k, "low"]), "high": fin(re_.at[k, "high"])}
                         for k, n in (("0y", "fy1"), ("+1y", "fy2")) if k in re_.index}
    except Exception:
        pass
    adv30 = sum(b[5] for b in bars[-30:]) / 30 if len(bars) >= 30 else None
    sh = fin(info.get("sharesShort"))
    if sh:
        out["short"] = {"shares": sh, "prior": fin(info.get("sharesShortPriorMonth")), "asOf": iso_day(info.get("dateShortInterest")),
                        "pctFloat": fin(info.get("shortPercentOfFloat")), "adv30": adv30, "days": sh / adv30 if adv30 else None}
    out["div"] = {"rate": fin(info.get("dividendRate")), "yieldPct": fin(info.get("dividendYield")),
                  "payout": fin(info.get("payoutRatio")), "fcf": fin(info.get("freeCashflow")), "shares": fin(info.get("sharesOutstanding")),
                  "recent": [[d, round(v, 4)] for d, v in divs[-9:]]}
    out["exDiv"] = iso_day(info.get("exDividendDate"))
    out["target"] = {"low": fin(info.get("targetLowPrice")), "mean": fin(info.get("targetMeanPrice")),
                     "median": fin(info.get("targetMedianPrice")), "high": fin(info.get("targetHighPrice")),
                     "n": int(fin(info.get("numberOfAnalystOpinions")) or 0)}
    h = t.history(period="5y", interval="1wk", auto_adjust=False)
    wk = [(d.strftime("%Y-%m-%d"), float(v)) for d, v in h["Close"].items() if math.isfinite(float(v)) and float(v) > 0]
    out["weekly"] = {"start": wk[0][0], "v": [round(v, 2) for _, v in wk]} if len(wk) > 60 else None
    out["guidance"] = company_guidance(getattr(t, "ticker", None), out, prev)
    out["guideTry"] = stamp()
    return out


GUIDE_KEYS = ("metric", "basis", "horizon", "period", "periodEnd", "form", "unit", "low", "high", "currency", "action",
              "prevLow", "prevHigh", "confidence")


def has_reader():
    """The release reader is an optional part, and the SEC serves filings only to a tool that declares who runs it.
    Without the reader, or without that declaration (set privately by the owner), there is no guidance at all,
    including any stored earlier."""
    try:
        import guidance_data
        guidance_data.sec_user_agent()
        return True
    except Exception:
        return False


def reader_version():
    """A short fingerprint of the release reader. Guidance stored by an earlier reader is read again,
    so a fix to the reader reaches every company at once instead of waiting for its next report."""
    try:
        import hashlib
        import guidance_data
        from pathlib import Path
        return hashlib.sha1(Path(guidance_data.__file__).read_bytes()).hexdigest()[:10]
    except Exception:
        return None


GUIDE_LIMIT_S = 25           # one company's filings may not hold up the rest for longer than this
GUIDE = {"fails": 0}         # after two failures in a row the SEC step is skipped for the rest of the run


def within(seconds, fn, *args, **kw):
    """fn(*args) or TimeoutError. The work carries on in a background thread that is simply abandoned."""
    import threading
    box = {}

    def run():
        try:
            box["v"] = fn(*args, **kw)
        except Exception as e:
            box["e"] = e

    th = threading.Thread(target=run, daemon=True)
    th.start()
    th.join(seconds)
    if "e" in box:
        raise box["e"]
    if "v" not in box:
        raise TimeoutError(f"no answer in {seconds} s")
    return box["v"]


GUIDE_RETRY_H = 2


def retry_guidance(ticker, block):
    """A fundamentals block still young enough to keep, with its guidance read again if the last read
    failed, came from an older reader or never happened, and was not tried in the last couple of hours."""
    if not has_reader():
        return {**block, "guidance": None} if block.get("guidance") else block
    g = block.get("guidance") or {}
    good = g.get("status") in ("found", "none_found", "no_release") and g.get("reader") == reader_version()
    if good or not block.get("eps") or age_hours(block.get("guideTry")) < GUIDE_RETRY_H or GUIDE["fails"] >= 2:
        return block
    return {**block, "guidance": company_guidance(ticker, block, block), "guideTry": stamp()}


def company_guidance(ticker, fund, prev):
    """What the company itself forecast in its latest earnings release, read from the filing at the SEC
    (guidance_data.py). The release is only read again when a newer one has been filed. When this run
    cannot tell (network, no filing list), the previous answer stands."""
    if not has_reader():
        return None
    old = (prev or {}).get("guidance")
    if not ticker or not fund.get("eps") or GUIDE["fails"] >= 2:
        return old
    rv = reader_version()
    same_reader = old if old and old.get("reader") == rv else None       # only then may an unchanged release be reused unread
    try:
        import guidance_data
        e, rev = fund["eps"], fund.get("revEst") or {}
        hints = {"fyEnd": e.get("fye"), "eps0": e.get("eps0"), "eps1": (e.get("fy1") or {}).get("avg"), "eps2": (e.get("fy2") or {}).get("avg"),
                 "rev1": (rev.get("fy1") or {}).get("avg"), "rev2": (rev.get("fy2") or {}).get("avg")}
        last = [r for r in fund.get("annual") or [] if e.get("fye") and r[0][:7] == e["fye"][:7]]
        if last:
            hints["rev0"] = last[-1][1]
        g = within(GUIDE_LIMIT_S, guidance_data.guidance_for, ticker, hints={k: v for k, v in hints.items() if v is not None}, prev=same_reader)
    except Exception as ex:
        GUIDE["fails"] += 1
        F.log(f"guidance {ticker}: {type(ex).__name__}: {ex}" + ("; skipping it for the rest of this run" if GUIDE["fails"] >= 2 else ""))
        return old
    if same_reader is not None and g is same_reader:
        GUIDE["fails"] = 0
        return old
    if g.get("status") not in ("found", "none_found"):
        if g.get("status") == "error":
            GUIDE["fails"] += 1
            F.log(f"guidance {ticker}: {g.get('error')}")
        return old or {"status": g.get("status") or "error", "fetchedAt": g.get("fetchedAt"), "reader": rv}
    GUIDE["fails"] = 0
    rel = g.get("release") or {}
    items = [{**{k: it.get(k) for k in GUIDE_KEYS}, "sentence": " ".join(str(it.get("sentence") or "").split())[:240]} for it in g.get("items") or []]
    return {"status": g["status"], "fetchedAt": g.get("fetchedAt"), "reader": rv, "release": {k: rel.get(k) for k in ("filed", "accession", "url")}, "items": items[:12]}


# ----------------------------------------------------------------------- peers

def screen(field, value):
    import yfinance as yf
    from yfinance import EquityQuery as Q
    out, offset = [], 0
    while True:
        r = yf.screen(Q("and", [Q("eq", ["region", "us"]), Q("eq", [field, value]), Q("gte", ["intradaymarketcap", MIN_CAP]),
                                Q("is-in", ["exchange", *EXCHANGES])]), size=250, offset=offset,
                      sortField="intradaymarketcap", sortAsc=False)
        q = r.get("quotes") or []
        out += q
        offset += len(q)
        if len(q) < 250 or offset >= MAX_SECTOR_PEERS * 3:
            return out


def company_rows(quotes):
    """One common-stock row per company: drops preferred shares, notes and extra share classes."""
    seen, out = set(), []
    for q in quotes:
        sym, name = q.get("symbol") or "", (q.get("longName") or q.get("shortName") or "").strip()
        key = re.sub(r"[^a-z0-9]", "", re.sub(r"\b(class [a-z]|inc|corp|corporation|plc|ltd|co|company|the|s\.?a\.?|n\.?v\.?)\b", "", name.lower()))
        if not sym or not name or re.search(r"-P[A-Z]?$", sym) or q.get("quoteType") not in (None, "EQUITY") \
                or re.search(r"preferred|depositary shares|% notes|debenture|warrant", name, re.I) or key in seen:
            continue
        price, cap = fin(q.get("regularMarketPrice")), fin(q.get("marketCap"))
        if not price or not cap or cap < MIN_CAP:
            continue
        seen.add(key)
        out.append({"sym": sym, "name": name[:34], "cap": cap, "price": price, "cur": q.get("financialCurrency") or "USD"})
    return out


def yahoo_label(s):
    """The screener writes 'Banks—Diversified' where the company page writes 'Banks - Diversified'."""
    return s.replace(" - ", "—")


def peer_eps(rows, deadline):
    """Adds [eps0, eps1, eps2] to each row. Returns how many were filled."""
    import yfinance as yf
    ok = fails = 0
    for r in rows:
        if time.time() > deadline or fails >= 6:
            break
        try:
            t = yf.Ticker(r["sym"])
            e = est_dict(t.earnings_estimate)
            r["cur"] = estimate_currency(t, r["cur"])
            r["eps"] = [fin(e["0y"].get("yearAgoEps")), fin(e["0y"].get("avg")), fin(e["+1y"].get("avg"))]
            ok, fails = ok + 1, 0
        except Exception as ex:
            r["eps"] = None
            if "ratelimit" in type(ex).__name__.lower():
                fails += 3
            elif not isinstance(ex, KeyError):
                fails += 1
        time.sleep(0.04)
    return ok


def peer_group(industry, sector, deadline):
    rows = company_rows(screen("industry", yahoo_label(industry)))
    kind, label = "industry", industry
    if len(rows) < MIN_PEERS and sector:
        rows = company_rows(screen("sector", sector))[:MAX_SECTOR_PEERS]
        kind, label = "sector", sector
    n = peer_eps(rows, deadline)
    have = [r for r in rows if r.get("eps") and r["eps"][1] is not None]
    if len(have) < 3 or n < 0.6 * len(rows):
        raise ValueError(f"only {len(have)} of {len(rows)} peers loaded")
    return {"fetchedAt": stamp(), "v": VERSION, "kind": kind, "label": label, "minCap": MIN_CAP,
            "rows": [[r["sym"], r["name"], round(r["cap"] / 1e9, 2), round(r["price"], 2), r["cur"],
                      *[None if x is None else round(x, 4) for x in r["eps"]]] for r in have]}


def fetch_peers(funds, prev):
    """{industry: group} for every industry in `funds`. Keeps the previous group when a refresh fails."""
    prev = prev or {}
    out, failed = {}, []
    deadline = time.time() + PEER_BUDGET_S
    wanted = {}
    for f in funds:
        if f and f.get("industry"):
            wanted.setdefault(f["industry"], f.get("sector"))
    for ind, sec in sorted(wanted.items(), key=lambda x: (prev.get(x[0], {}).get("fetchedAt") or "", x[0])):
        old = prev.get(ind)
        if old and old.get("v") == VERSION and age_hours(old.get("fetchedAt")) < MAX_AGE_H:
            out[ind] = old
            continue
        try:
            if time.time() > deadline:
                raise TimeoutError("time budget used")
            out[ind] = peer_group(ind, sec, deadline)
            F.log(f"peers {ind}: {len(out[ind]['rows'])} companies ({out[ind]['kind']})")
        except Exception as e:
            F.log(f"peers {ind}: {type(e).__name__}: {e}")
            failed.append(ind)
            if old:
                out[ind] = old
    return out, failed
