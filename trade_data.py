#!/usr/bin/env python3
"""
Market inputs for the trade workflow (trade.js).

Per ticker: daily closes, volatility, trend levels, next and past earnings dates with
the price reaction, and an implied-volatility surface derived from option quotes.
Plus one macro calendar (Fed, jobs, CPI, retail sales, GDP, PCE).

Only derived volatilities are stored, never raw option quotes. Slow-moving parts
(earnings dates, the surface) are carried over from the previous run when still fresh
or when a source fails, each with its own as-of time.

Usage:  python3 trade_data.py TICKER   (one ticker as JSON, used by the Mac server)
"""

import json
import math
import re
import sys
import time
from datetime import date, datetime, timedelta, timezone
from html import unescape
from pathlib import Path
from zoneinfo import ZoneInfo

import fetch_data as F
import fund_data

NY = ZoneInfo("America/New_York")
CLOSES_KEPT = 330                       # 6 months of chart plus a 200-day average
MONEYNESS = [0.6, 0.7, 0.8, 0.85, 0.9, 0.95, 1.0, 1.05, 1.1, 1.15, 1.2, 1.3, 1.4]
MAX_EXPIRIES = 8
SURFACE_MAX_AGE_H = 3
EARNINGS_MAX_AGE_H = 20
MONTHS = {m: i + 1 for i, m in enumerate(
    "January February March April May June July August September October November December".split())}


def now_utc():
    return datetime.now(timezone.utc)


def age_hours(iso):
    try:
        return (now_utc() - datetime.fromisoformat(iso)).total_seconds() / 3600
    except (TypeError, ValueError):
        return 1e9


# ------------------------------------------------------------ price statistics

def realized_vol(closes, end, n):
    """Annualized volatility of the n daily returns ending at index `end`, in percent."""
    if end < n:
        return None
    r = [math.log(closes[i] / closes[i - 1]) for i in range(end - n + 1, end + 1)]
    m = sum(r) / n
    return math.sqrt(sum((x - m) ** 2 for x in r) / (n - 1)) * math.sqrt(252) * 100


def rsi(closes, n=14):
    """Wilder's RSI over the whole series."""
    if len(closes) <= n:
        return None
    ch = [b - a for a, b in zip(closes, closes[1:])]
    up = sum(max(c, 0) for c in ch[:n]) / n
    dn = sum(max(-c, 0) for c in ch[:n]) / n
    for c in ch[n:]:
        up = (up * (n - 1) + max(c, 0)) / n
        dn = (dn * (n - 1) + max(-c, 0)) / n
    if up + dn == 0:
        return 50.0
    return 100 * up / (up + dn)


def atr(bars, n=14):
    """Wilder's average true range. bars: (date, high, low, close)."""
    if len(bars) <= n:
        return None
    tr = [max(h, pc) - min(l, pc) for (_, _, _, pc), (_, h, l, _) in zip(bars, bars[1:])]
    a = sum(tr[:n]) / n
    for x in tr[n:]:
        a = (a * (n - 1) + x) / n
    return a


def mean_tail(v, n):
    return sum(v[-n:]) / n if len(v) >= n else None


def beta_corr(a, b, n=252):
    """Beta and correlation of daily returns; a and b are {date: close}."""
    days = [d for d in sorted(a) if d in b][-(n + 1):]
    if len(days) < 120:
        return None, None
    ra = [a[y] / a[x] - 1 for x, y in zip(days, days[1:])]
    rb = [b[y] / b[x] - 1 for x, y in zip(days, days[1:])]
    ma, mb = sum(ra) / len(ra), sum(rb) / len(rb)
    cov = sum((x - ma) * (y - mb) for x, y in zip(ra, rb))
    va = sum((x - ma) ** 2 for x in ra)
    vb = sum((y - mb) ** 2 for y in rb)
    if not va or not vb:
        return None, None
    return cov / vb, cov / math.sqrt(va * vb)


def fetch_bars(t, period="2y"):
    """[(iso date, open, high, low, close, volume)], split-adjusted but not dividend-adjusted."""
    h = t.history(period=period, interval="1d", auto_adjust=False)
    out = []
    for d, r in h.iterrows():
        o, hi, lo, c = float(r["Open"]), float(r["High"]), float(r["Low"]), float(r["Close"])
        if all(math.isfinite(x) and x > 0 for x in (o, hi, lo, c)):
            v = float(r["Volume"])
            out.append((d.strftime("%Y-%m-%d"), o, hi, lo, c, v if math.isfinite(v) else 0.0))
    divs = [(d.strftime("%Y-%m-%d"), float(x)) for d, x in h["Dividends"].items() if x > 0] if "Dividends" in h else []
    return out, divs


def price_stats(bars, divs, spx):
    """spx: {date: close}. Levels exclude the latest bar, so price can be above a 20-day high."""
    closes = [b[4] for b in bars]
    n = len(bars)
    px = closes[-1]
    rv = [realized_vol(closes, i, 21) for i in range(max(21, n - 252), n)]
    rv = [x for x in rv if x is not None]
    rv20 = rv[-1] if rv else None
    prior = bars[:-1]

    def hi(k):
        return max(b[2] for b in prior[-k:]) if len(prior) >= k else None

    def lo(k):
        return min(b[3] for b in prior[-k:]) if len(prior) >= k else None

    def ret(k):
        return (px / closes[-1 - k] - 1) * 100 if n > k else None

    by_day = {b[0]: b[4] for b in bars}
    spx_days = [d for d in sorted(spx) if d <= bars[-1][0]]

    def rel(k):
        if n <= k or len(spx_days) <= k:
            return None
        d0 = bars[-1 - k][0]
        s0 = spx.get(d0)
        return (px / closes[-1 - k] - spx[spx_days[-1]] / s0) * 100 if s0 else None

    beta, corr = beta_corr(by_day, spx)
    year_ago = (date.fromisoformat(bars[-1][0]) - timedelta(days=365)).isoformat()
    a = atr([(b[0], b[2], b[3], b[4]) for b in bars])
    return {
        "price": px, "asOf": bars[-1][0], "prevClose": closes[-2] if n > 1 else None,
        "rv20": rv20, "rv60": realized_vol(closes, n - 1, 63),
        "rvRank": 100 * sum(x <= rv20 for x in rv) / len(rv) if rv20 is not None and len(rv) >= 120 else None,
        "atr": a, "atrPct": a / px * 100 if a else None,
        "sma20": mean_tail(closes, 20), "sma50": mean_tail(closes, 50), "sma200": mean_tail(closes, 200),
        "rsi": rsi(closes),
        "hi20": hi(20), "lo20": lo(20), "hi55": hi(55), "lo55": lo(55), "hi252": hi(250), "lo252": lo(250),
        "ret1m": ret(21), "ret3m": ret(63), "ret6m": ret(126), "ret12m": ret(252),
        "rel3m": rel(63), "rel6m": rel(126),
        "beta": beta, "corr": corr,
        "dollarVol": mean_tail([b[4] * b[5] for b in bars], 20),
        "divYield": sum(x for d, x in divs if d > year_ago) / px,
    }


# ------------------------------------------------------------------- earnings

def earnings_rows(html_text):
    """Rows of Yahoo's per-symbol earnings page: (date, 'before'|'after'|'during'|None, reported EPS or None, surprise %)."""
    out = []
    for row in re.findall(r"<tr[^>]*>(.*?)</tr>", html_text, re.S):
        c = [unescape(re.sub(r"\s+", " ", re.sub("<[^>]+>", "", x))).strip()
             for x in re.findall(r"<td[^>]*>(.*?)</td>", row, re.S)]
        if len(c) < 6:
            continue
        m = re.match(r"(\w+) (\d{1,2}), (\d{4})(?: at (\d{1,2})(?::(\d\d))? (AM|PM))?", c[2])
        if not m or m.group(1) not in MONTHS:
            continue
        d = f"{m.group(3)}-{MONTHS[m.group(1)]:02d}-{int(m.group(2)):02d}"
        when = None
        if m.group(4):
            minutes = (int(m.group(4)) % 12 + (12 if m.group(6) == "PM" else 0)) * 60 + int(m.group(5) or 0)
            when = "before" if minutes < 570 else "after" if minutes >= 960 else "during"
        def number(x):
            try:
                return float(x.replace("+", "").replace(",", ""))
            except ValueError:
                return None
        out.append((d, when, number(c[4]), number(c[5])))
    return out


def reaction(bars, d, when):
    """Percent move of the first close that could reflect a report on date d."""
    days = [b[0] for b in bars]
    if d < days[0] or d > days[-1]:
        return None
    i = next(k for k, x in enumerate(days) if x >= d)
    if days[i] == d and when == "after":
        i += 1
    if i < 1 or i >= len(bars) - (0 if bars[-1][0] < date.today().isoformat() else 1):
        return None   # today's bar is still moving
    return (bars[i][4] / bars[i - 1][4] - 1) * 100


def fetch_earnings(t, ticker, bars, prev):
    old = (prev or {}).get("earnings")
    today = date.today().isoformat()
    if old and "quarters" in old and age_hours(old.get("fetchedAt")) < EARNINGS_MAX_AGE_H and (not old.get("next") or old["next"] >= today):
        return old
    try:
        from yfinance.data import YfData
        r = YfData().get("https://finance.yahoo.com/calendar/earnings", params={"symbol": ticker, "offset": 0, "size": 25})
        rows = earnings_rows(r.text)
        if not rows:
            raise ValueError("no rows")
    except Exception:
        return old
    out = {"fetchedAt": now_utc().isoformat(timespec="seconds"), "next": None, "nextWhen": None, "past": []}
    out["quarters"] = [[d, eps] for d, _, eps, _ in sorted(rows, key=lambda r: r[0]) if eps is not None][-24:]
    for d, when, eps, surprise in sorted(rows, key=lambda r: r[0]):
        if d >= today and eps is None:
            if out["next"] is None:
                out["next"], out["nextWhen"] = d, when
        elif eps is not None:
            mv = reaction(bars, d, when)
            if mv is not None:
                out["past"].append({"d": d, "when": when, "surprise": surprise, "move": round(mv, 2)})
    out["past"] = out["past"][-8:]
    return out


# ------------------------------------------------------------ option volatility

def cdf(x):
    return 0.5 * math.erfc(-x / math.sqrt(2))


def black(kind, fwd, k, t, v, df):
    if t <= 0 or v <= 0:
        return df * max(0.0, fwd - k if kind == "call" else k - fwd)
    s = v * math.sqrt(t)
    d1 = math.log(fwd / k) / s + s / 2
    if kind == "call":
        return df * (fwd * cdf(d1) - k * cdf(d1 - s))
    return df * (k * cdf(s - d1) - fwd * cdf(-d1))


def implied_vol(kind, px, fwd, k, t, df):
    lo, hi = 0.01, 4.0
    if not (black(kind, fwd, k, t, lo, df) < px < black(kind, fwd, k, t, hi, df)):
        return None
    for _ in range(70):
        mid = (lo + hi) / 2
        if black(kind, fwd, k, t, mid, df) < px:
            lo = mid
        else:
            hi = mid
    return (lo + hi) / 2


def quotes(df, max_spread=0.4):
    """{strike: mid} for two-sided quotes that are not absurdly wide."""
    out = {}
    for _, r in df.iterrows():
        b, a = float(r["bid"]), float(r["ask"])
        if math.isfinite(b) and math.isfinite(a) and b > 0 and a >= b:
            m = (a + b) / 2
            if a - b <= max(max_spread * m, 0.10):
                out[float(r["strike"])] = m
    return out


def median(v):
    v = sorted(v)
    return (v[(len(v) - 1) // 2] + v[len(v) // 2]) / 2


def parity_forward(calls, puts, spot, t, rate):
    """The forward price implied by put-call parity at the strikes nearest spot."""
    both = sorted((k for k in calls if k in puts), key=lambda k: abs(k - spot))[:4]
    if len(both) < 2:
        return None
    fwd = median([k + (calls[k] - puts[k]) * math.exp(rate * t) for k in both])
    return fwd if 0.8 < fwd / spot < 1.25 else None


def expiry_slice(calls, puts, fwd, spot, t, rate):
    """One expiry: forward/spot ratio, and implied volatility by strike/spot."""
    df = math.exp(-rate * t)
    pts = []
    for k, px in puts.items():
        if k < fwd:
            v = implied_vol("put", px, fwd, k, t, df)
            if v:
                pts.append((k / spot, v))
    for k, px in calls.items():
        if k >= fwd:
            v = implied_vol("call", px, fwd, k, t, df)
            if v:
                pts.append((k / spot, v))
    pts.sort()
    if len(pts) < 4 or pts[0][0] > 0.99 or pts[-1][0] < 1.01:
        return None
    ms, vs = [], []
    for m in MONEYNESS:
        if pts[0][0] - 0.03 <= m <= pts[-1][0] + 0.03:
            ms.append(m)
            vs.append(round(interp(pts, m), 4))
    return {"fr": round(fwd / spot, 5), "m": ms, "v": vs}


def interp(pts, x):
    if x <= pts[0][0]:
        return pts[0][1]
    for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
        if x <= x1:
            return y0 + (y1 - y0) * (x - x0) / (x1 - x0) if x1 > x0 else y1
    return pts[-1][1]


def is_monthly(d):
    """Standard monthly: third Friday, or the Thursday before it on an exchange holiday."""
    x = date.fromisoformat(d)
    return (x.weekday() == 4 and 15 <= x.day <= 21) or (x.weekday() == 3 and 14 <= x.day <= 20)


def market_hours(now=None):
    n = (now or now_utc()).astimezone(NY)
    return n.weekday() < 5 and (9, 50) <= (n.hour, n.minute) <= (16, 15)


def fetch_surface(t, spot, rate, div_yield, prev):
    old = (prev or {}).get("vol")
    if old and (age_hours(old.get("fetchedAt")) < SURFACE_MAX_AGE_H or not market_hours()):
        return old
    today = date.today()
    raw = []
    for e in [e for e in t.options if is_monthly(e) and 10 <= (date.fromisoformat(e) - today).days <= 430][:MAX_EXPIRIES]:
        try:
            ch = t.option_chain(e)
            yrs = (date.fromisoformat(e) - today).days / 365
            c, p = quotes(ch.calls), quotes(ch.puts)
            fwd = parity_forward(c, p, spot, yrs, rate)
            if fwd:
                ks = sorted({float(k) for k in ch.calls["strike"]} & {float(k) for k in ch.puts["strike"]})
                raw.append((e, yrs, c, p, fwd, ks))
        except Exception:
            continue
        time.sleep(0.1)
    if len(raw) < 2:
        return old   # closed market or thin quotes: keep the last good surface
    # Option quotes run about 15 minutes behind the stock price. The stock price they were
    # made at is whatever the forwards imply, so strikes are measured against that.
    s = spot * math.exp(median([math.log(f / spot) - (rate - div_yield) * y for _, y, _, _, f, _ in raw]))
    exps = []
    for e, yrs, c, p, fwd, ks in raw:
        sl = expiry_slice(c, p, fwd, s, yrs, rate)
        if sl:
            exps.append({"d": e, **sl, "k": [int(k) if k == int(k) else k for k in ks if 0.6 <= k / s <= 1.45]})
    if len(exps) < 2:
        return old
    return {"fetchedAt": now_utc().isoformat(timespec="seconds"), "spot": round(s, 4), "exps": exps}


# ------------------------------------------------------------- macro calendar

FRED_RELEASES = [(50, "Jobs report"), (10, "CPI inflation"), (9, "Retail sales")]
BEA_RELEASES = [("Gross Domestic Product", "GDP"), ("Personal Income and Outlays", "PCE inflation")]


def fomc_meetings(html_text):
    """Decision days from the Fed's calendar page (the last day of each scheduled meeting)."""
    out = []
    parts = re.split(r"(\d{4}) FOMC Meetings", html_text)
    for year, body in zip(parts[1::2], parts[2::2]):
        for mon, days in re.findall(r'fomc-meeting__month[^>]*>\s*<strong>([^<]+)</strong>.*?fomc-meeting__date[^>]*>([^<]+)<',
                                    body, re.S):
            if "unscheduled" in days or "notation" in days or "cancelled" in days:
                continue
            m = re.match(r"\s*(\d{1,2})(?:\s*-\s*(\d{1,2}))?", days)
            if not m:
                continue
            first, last = int(m.group(1)), int(m.group(2) or m.group(1))
            names = re.split(r"[/ ]+", mon.strip())
            name = names[-1] if last < first or len(names) == 1 else names[0]
            num = next((v for k, v in MONTHS.items() if k.startswith(name[:3])), None)
            if num:
                out.append(f"{year}-{num:02d}-{last:02d}")
    return out


def macro_calendar(prev):
    """Upcoming scheduled releases. A source that fails keeps its previous entries."""
    today = date.today().isoformat()
    end = (date.today() + timedelta(days=400)).isoformat()
    old = [e for e in (prev or []) if e["d"] >= today]
    out, failed = [], set()

    def add(src, name, days):
        out.extend({"d": d, "name": name, "src": src} for d in sorted(set(days)) if today <= d <= end)

    try:
        days = fomc_meetings(F.http_get("https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm"))
        if not days:
            raise ValueError("no meetings parsed")
        add("Federal Reserve", "Fed rate decision", days)
    except Exception as e:
        failed.add("Federal Reserve")
        F.log(f"trade calendar: Fed: {e}")
    for rid, name in FRED_RELEASES:
        try:
            h = F.http_get(f"https://fred.stlouisfed.org/releases/calendar?rid={rid}&vs={today}&ve={end}", retries=1)
            days = [f"{y}-{MONTHS[m]:02d}-{int(d):02d}" for m, d, y in
                    re.findall(r"(?:Mon|Tues|Wednes|Thurs|Fri)day (\w+) (\d{1,2}), (\d{4})", h) if m in MONTHS]
            add("FRED " + str(rid), name, days)
        except Exception as e:
            failed.add("FRED " + str(rid))
            F.log(f"trade calendar: FRED {rid}: {e}")
    try:
        bea = json.loads(F.http_get("https://apps.bea.gov/API/signup/release_dates.json"))
        for key, name in BEA_RELEASES:
            add("BEA", name, [datetime.fromisoformat(x).astimezone(NY).date().isoformat()
                              for x in bea.get(key, {}).get("release_dates", [])])
    except Exception as e:
        failed.add("BEA")
        F.log(f"trade calendar: BEA: {e}")
    out.extend(e for e in old if e["src"] in failed)
    return sorted(out, key=lambda e: (e["d"], e["name"]))


# ------------------------------------------------------------------- assembly

def spx_daily():
    import yfinance as yf
    bars, _ = fetch_bars(yf.Ticker("^GSPC"))
    return bars


def r2(x, n=4):
    return round(x, n) if isinstance(x, float) else x


def ticker_data(ticker, spx, rate, prev=None):
    import yfinance as yf
    t = yf.Ticker(ticker)
    bars, divs = fetch_bars(t)
    if len(bars) < 30:
        raise ValueError("not enough price history")
    out = {k: r2(v) for k, v in price_stats(bars, divs, spx).items()}
    out["earnings"] = fetch_earnings(t, ticker, bars, prev)
    try:
        out["vol"] = fetch_surface(t, bars[-1][4], rate, out["divYield"], prev)
    except Exception:
        out["vol"] = (prev or {}).get("vol")
    try:
        out["fund"] = fund_data.fetch_fund(t, bars, divs, (out["earnings"] or {}).get("quarters") or [], (prev or {}).get("fund"))
    except Exception as e:
        F.log(f"fundamentals {ticker}: {type(e).__name__}: {e}")
        out["fund"] = (prev or {}).get("fund")
    x = (out["fund"] or {}).get("exDiv")
    out["exDiv"] = x if x and x >= date.today().isoformat() else None
    keep = bars[-CLOSES_KEPT:]
    out["days"] = [b[0] for b in keep]
    out["closes"] = [round(b[4], 2) for b in keep]
    out["refreshedAt"] = now_utc().isoformat(timespec="seconds")
    return out


def short_rate(yield_curve):
    """Latest 3-month Treasury yield from the dashboard's own curve, as a decimal."""
    try:
        return yield_curve["series"][0]["yields"][yield_curve["maturities"].index("3M")] / 100
    except Exception:
        return 0.04


# Broad sector funds, shown beside a position as a stand-in for "its sector".
SECTOR_FUNDS = ("XLK", "XLV", "XLF", "XLY", "XLP", "XLI", "XLE", "XLB", "XLU", "XLRE", "XLC")


def fetch_bench(axis, prev):
    """Daily closes of the sector funds on the shared dates. A fund that fails keeps its earlier prices, lined up by date."""
    import yfinance as yf
    old, old_days, out = (prev or {}).get("bench") or {}, (prev or {}).get("days") or [], {}
    for sym in SECTOR_FUNDS:
        try:
            bars, _ = fetch_bars(yf.Ticker(sym))
            m = {b[0]: round(b[4], 2) for b in bars}
            if len(m) < 30:
                raise ValueError("not enough price history")
        except Exception as e:
            F.log(f"sector fund {sym}: {type(e).__name__}: {e}")
            m = dict(zip(old_days, old.get(sym) or []))
        closes = [m.get(d) for d in axis]
        if sum(c is not None for c in closes) > 20:
            out[sym] = closes
        time.sleep(0.1)
    return out


def fetch_trade(tickers, rate, prev, peers=True, reuse=(), bench=True):
    """prev: the previous payload's `trade` block (or None). peers=False when the whole-market
    file already holds every industry group. reuse: tickers that keep their previous block this run."""
    prev = prev or {}
    old = prev.get("tickers", {})
    spx_bars = spx_daily()
    if len(spx_bars) < 300:        # an empty answer must stop here, before every company is lined up against it
        raise ValueError("no S&P 500 history came back")
    spx = {b[0]: b[4] for b in spx_bars}
    out, failed = {}, []
    for tk in tickers:
        if tk in reuse:            # waits this hour: keeps its earlier block, or waits without one
            if old.get(tk):
                out[tk] = old[tk]
            continue
        try:
            out[tk] = ticker_data(tk, spx, rate, old.get(tk))
        except Exception as e:
            failed.append(tk)
            F.log(f"trade data {tk}: {type(e).__name__}: {e}")
            if old.get(tk):
                out[tk] = old[tk]
        time.sleep(0.2)
    # one shared date axis; a ticker that traded on other days gets nulls
    axis = [b[0] for b in spx_bars[-CLOSES_KEPT:]]
    for v in out.values():
        if "days" in v:
            m = dict(zip(v.pop("days"), v["closes"]))
            v["closes"] = [m.get(d) for d in axis]
        elif prev.get("days") and prev["days"] != axis:
            m = dict(zip(prev["days"], v["closes"]))
            v["closes"] = [m.get(d) for d in axis]
    s = price_stats(spx_bars, [], spx)
    peers, peers_failed = fund_data.fetch_peers([v.get("fund") for v in out.values()], prev.get("peers")) if peers else ({}, [])
    return {
        "fetchedAt": now_utc().isoformat(timespec="seconds"),
        "rate": round(rate, 5),
        "days": axis,
        "spx": {**{k: r2(v) for k, v in s.items()}, "closes": [round(spx[d], 2) for d in axis]},
        "tickers": out,
        "bench": fetch_bench(axis, prev) if bench else {},
        "peers": peers,
        "calendar": macro_calendar(prev.get("calendar")),
        "failed": failed,
        "peersFailed": peers_failed,
    }


def journal_tickers(path):
    """Tickers in the Mac's own trade journal that are not finished (never read in public builds)."""
    try:
        doc = json.loads(Path(path).read_text()).get("doc", {})
        return sorted({t["ticker"] for t in doc.get("trades", [])
                       if t.get("step") not in ("closed", "dropped") and valid_ticker(t.get("ticker", ""))})
    except Exception:
        return []


def journal_watch(path):
    """The list of tickers kept on this Mac, oldest first, or None while it is still the starting
    list (never read in public builds)."""
    try:
        w = json.loads(Path(path).read_text()).get("doc", {}).get("watch") or {}
        rows = sorted((float(v.get("u") or 0), k) for k, v in w.items() if isinstance(v, dict) and valid_ticker(k) and v.get("on"))
        return [k for _, k in rows] if w else None
    except Exception:
        return None


def valid_ticker(s):
    return bool(re.fullmatch(r"[A-Z0-9][A-Z0-9.\-]{0,9}", s or ""))


def one_ticker(ticker):
    """Everything the workflow needs for a name that is not on the watchlist."""
    cfg = F.read_config()
    here = Path(__file__).resolve().parent
    try:
        prev = json.loads((here / "data.json").read_text())
    except Exception:
        prev = {}
    tr = prev.get("trade") or {}
    have_market = bool((prev.get("universe") or {}).get("rows"))
    block = fetch_trade([ticker], tr.get("rate") or short_rate(prev.get("yieldCurveSnapshot")),
                        {"tickers": {}, "calendar": tr.get("calendar") or [], "peers": tr.get("peers")}, peers=not have_market, bench=False)
    if ticker not in block["tickers"]:
        raise ValueError("Yahoo has no usable price history for " + ticker)
    try:
        stocks, _ = F.fetch_stocks({**cfg, "watchlist": [ticker]})
    except Exception:
        stocks = []
    return F.clean({"ticker": ticker, "days": block["days"], "trade": block["tickers"][ticker], "peers": block["peers"],
                    "stock": stocks[0] if stocks else None})


if __name__ == "__main__":
    tk = sys.argv[1].upper() if len(sys.argv) > 1 else ""
    if not valid_ticker(tk):
        sys.exit("usage: trade_data.py TICKER")
    real_out, sys.stdout = sys.stdout, sys.stderr   # progress goes to stderr, JSON alone to stdout
    res = one_ticker(tk)
    print(json.dumps(res, allow_nan=False), file=real_out)
