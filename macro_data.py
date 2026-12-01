"""Long histories behind the macro checklist: the curve, real yield, credit, M2, sentiment, the Fed, households.

Everything is keyless (FRED, plus Yahoo for the S&P 500 and the two Fed factory surveys). Series are shipped as
plain levels and cut by date on the page, so the history lever shows what was public at that date. Nothing here
scores anything. A series that cannot be downloaded keeps its previous copy; nothing is ever invented."""

import time
from datetime import date, datetime, timedelta, timezone

MATS = [("FF", "DFF"), ("1M", "DGS1MO"), ("3M", "DGS3MO"), ("6M", "DGS6MO"), ("1Y", "DGS1"), ("2Y", "DGS2"),
        ("3Y", "DGS3"), ("5Y", "DGS5"), ("7Y", "DGS7"), ("10Y", "DGS10"), ("20Y", "DGS20")]
CURVE_START = date(2001, 8, 3)       # first Friday with a 1-month yield
SLOW_H = 20                          # monthly and quarterly series are asked for about once a day
MAX_AGE = 10                         # a daily series older than this on a Friday counts as missing

# name: (FRED id, first date, months per step, decimals)
SLOW = {
    "gs10": ("GS10", "1961-01-01", 1, 2), "cpi": ("CPIAUCSL", "1960-01-01", 1, 3), "pce": ("PCEPI", "1960-01-01", 1, 3),
    "m2": ("M2SL", "1959-01-01", 1, 1), "umcsent": ("UMCSENT", "1978-01-01", 1, 1),
    "gdp": ("A191RL1Q225SBEA", "1947-04-01", 3, 1), "tdsp": ("TDSP", "1980-01-01", 3, 4),
    "mortgages": ("HHMSDODNS", "1990-01-01", 3, 0), "hhdebt": ("HDTGPDUSQ163N", "1990-01-01", 3, 1),
}
PARTS = ("NOC", "SHC", "NEC", "DTC", "IVC")     # new orders, shipments, employment, delivery time, inventories


def month_key(iso):
    return int(iso[:4]) * 12 + int(iso[5:7]) - 1


def month_iso(k):
    return f"{k // 12:04d}-{k % 12 + 1:02d}"


def by_month(series, step=1, digits=2):
    """(date, value) pairs to {"m0": first month, "step": months, "v": [...]}; a month that was never published is a gap, not skipped."""
    pts = {month_key(d): v for d, v in series}
    lo, hi = min(pts), max(pts)
    return {"m0": month_iso(lo), "step": step,
            "v": [round(pts[k], digits) if k in pts else None for k in range(lo, hi + 1, step)]}


def fridays(start, today):
    start += timedelta(days=(4 - start.weekday()) % 7)
    out = []
    while start <= today:
        out.append(start.isoformat())
        start += timedelta(days=7)
    return out


def as_of(series, days, digits=2, max_age=MAX_AGE, how="last"):
    """One value per date in `days`: the latest observation on or before it ("last"), or the lowest since the date before ("low")."""
    out, i, prev = [], 0, None
    for d in days:
        lo, seen = None, False
        while i < len(series) and series[i][0] <= d:
            prev = series[i]
            lo, seen = (prev[1] if lo is None else min(lo, prev[1])), True
            i += 1
        ok = prev and (date.fromisoformat(d) - date.fromisoformat(prev[0])).days <= max_age
        v = (lo if how == "low" and seen else prev[1]) if ok else None
        out.append(round(v, digits) if v is not None else None)
    return out


def held_dates(series, days):
    """For each day, the date its latest observation is really from (None before the first one)."""
    out, i, cur = [], 0, None
    for d in days:
        while i < len(series) and series[i][0] <= d:
            cur = series[i][0]
            i += 1
        out.append(cur)
    return out


def late_map(real, days):
    return {str(i): r for i, (r, d) in enumerate(zip(real, days)) if r and r != d}


def weekly(series, start, today, digits=2, **kw):
    # never a Friday the series has not reached: an older close must not be labelled as that Friday's
    days = [d for d in fridays(max(date.fromisoformat(start), date.fromisoformat(series[0][0])), today) if d <= series[-1][0]]
    if not days:
        raise ValueError("no full week in the series")
    return {"w0": days[0], "v": as_of(series, days, digits, **kw), "late": late_map(held_dates(series, days), days),
            "last": [series[-1][0], round(series[-1][1], digits)]}


def every_week(series, digits=0):
    """A series that is itself published once a week, on the same weekday."""
    d = [date.fromisoformat(x) for x, _ in series]
    if any((b - a).days != 7 for a, b in zip(d, d[1:])):
        raise ValueError("not a weekly series")
    return {"w0": series[0][0], "v": [round(v, digits) for _, v in series], "last": [series[-1][0], round(series[-1][1], digits)]}


def curve(load, today):
    ser = {label: load(sid, "2001-06-01") for label, sid in MATS}
    now = min(ser[label][-1][0] for label, _ in MATS if label != "FF")
    days = [d for d in fridays(CURVE_START, today) if d <= now]
    # a Friday with no Treasury quotes (a holiday) takes the last trading day's for every maturity alike, and says so
    real = held_dates(ser["10Y"], days)
    cols = [as_of(ser[label], real) for label, _ in MATS]
    return {"mats": [label for label, _ in MATS], "w0": days[0], "y": [list(r) for r in zip(*cols)], "late": late_map(real, days),
            "now": [now, [as_of(ser[label], [now])[0] for label, _ in MATS]]}


def standin(load):
    """The two Fed factory surveys in the survey's own shape: each part on the 50-centred scale, plus their average."""
    months = {}
    for pattern in ("{}DISA066MSFRBNY", "{}DFSA066MSFRBPHI"):
        cols = {k: dict(load(pattern.format(k), "2004-01-01")) for k in PARTS}
        for d in set.intersection(*(set(c) for c in cols.values())):
            months.setdefault(d, []).append({k: cols[k][d] for k in PARTS})
    rows = sorted((d, v) for d, v in months.items() if len(v) == 2)
    if len(rows) < 12:
        raise ValueError("not enough overlapping Fed survey months")
    part = {k: [(d, 50 + sum(x[k] for x in v) / len(v) / 2) for d, v in rows] for k in PARTS}
    index = [(d, sum(part[k][i][1] for k in PARTS) / len(PARTS)) for i, (d, _) in enumerate(rows)]
    names = dict(zip(PARTS, ("no", "prod", "emp", "sd", "inv")))
    return {"pmi": by_month(index, digits=1), **{names[k]: by_month(part[k], digits=1) for k in PARTS}}


def spx_months(load_spx):
    """Month-end S&P 500 closes; the month in progress carries its latest close."""
    last = {}
    for d, v in load_spx():
        last[d[:7] + "-01"] = v
    return by_month(sorted(last.items()), digits=2)


def credit(load, today):
    """Option-adjusted spreads and yields by rating. Licensed, so never part of a public build."""
    out = {}
    for key, sid in (("aa", "BAMLC0A2CAA"), ("bbb", "BAMLC0A4CBBB"), ("ccc", "BAMLH0A3HYC")):
        out[key] = weekly(load(sid, "2015-01-01"), "2015-01-02", today)
        out[key + "Y"] = weekly(load(sid + "EY", "2015-01-01"), "2015-01-02", today)
    return out


def size(block):
    """How many figures a block holds, at any depth."""
    if isinstance(block, dict):
        return sum(size(v) for v in block.values())
    if isinstance(block, list):
        return sum(size(v) for v in block)
    return 1 if isinstance(block, (int, float)) and not isinstance(block, bool) else 0


def build(load, load_spx, prev=None, public=False, today=None, now=None, log=lambda m: None):
    """The whole block. `load(id, first date)` returns (date, value) pairs; `prev` is the previous block."""
    today, now = today or date.today(), now or datetime.now(timezone.utc)
    prev = prev if isinstance(prev, dict) else {}
    out, errors = {"v": 1, "fetchedAt": now.isoformat(timespec="seconds"), "slowAt": prev.get("slowAt")}, []
    try:
        slow_due = (now - datetime.fromisoformat(prev["slowAt"])).total_seconds() > SLOW_H * 3600
    except (KeyError, TypeError, ValueError):
        slow_due = True

    def put(key, make):
        for attempt in (0, 1):
            try:
                got = make()
                # an answer much shorter than what is already held is a truncated download, not news
                n, old = size(got), size(prev.get(key))
                if n < 0.9 * old:
                    raise ValueError(f"only {n} of {old} points came back")
                out[key] = got
                return True
            except Exception as e:
                if attempt == 0:
                    time.sleep(1)
                    continue
                if key in prev:
                    out[key] = prev[key]
                errors.append(f"macro checklist, {key}: {type(e).__name__}: {e}" + (" (earlier figures kept)" if key in prev else ""))
        return False

    def t102():
        s = load("T10Y2Y", "1976-01-01")
        w = weekly(s, "1976-06-04", today)
        return {**w, "low": as_of(s, fridays(date.fromisoformat(w["w0"]), today), how="low")}

    def fed():
        hi, lo = load("DFEDTARU", "2008-12-01"), load("DFEDTARL", "2008-12-01")
        moves = [(d, v) for i, (d, v) in enumerate(hi) if i == 0 or v != hi[i - 1][1]]
        return {"range": [lo[-1][1], hi[-1][1]], "asOf": hi[-1][0], "moves": [[d, v] for d, v in moves],
                "dff": weekly(load("DFF", "1990-01-01"), "1990-01-05", today), "assets": every_week(load("WALCL", "2002-12-01"))}

    daily = [put("curve", lambda: curve(load, today)), put("t102", t102),
             put("vix", lambda: weekly(load("VIXCLS", "1990-01-01"), "1990-01-05", today)), put("fed", fed)]
    if not all(daily) and prev.get("fetchedAt"):
        out["fetchedAt"] = prev["fetchedAt"]          # the page says how old the figures are, not how recent the attempt
    put("moodys", lambda: {"aaa": weekly(load("AAA10Y", "1983-01-01"), "1983-01-07", today), "baa": weekly(load("BAA10Y", "1986-01-01"), "1986-01-03", today)})
    if not public:
        put("credit", lambda: credit(load, today))
    done = True
    for key, (sid, first, step, digits) in SLOW.items():
        if slow_due or key not in prev:
            done = put(key, lambda: by_month(load(sid, first), step, digits)) and done
        else:
            out[key] = prev[key]
    for key, make in (("fedGdp", lambda: [[d[:4], v] for d, v in load("GDPC1MD", "2012-01-01")]),
                      ("standin", lambda: standin(load)), ("spx", lambda: spx_months(load_spx))):
        if slow_due or key not in prev or key == "spx":
            done = put(key, make) and done
        else:
            out[key] = prev[key]
    if slow_due and done:
        out["slowAt"] = now.isoformat(timespec="seconds")
    out["errors"] = errors
    log(f"macro checklist: {sum(1 for k in out if k not in ('v', 'fetchedAt', 'slowAt', 'errors'))} blocks, {len(errors)} not refreshed")
    return out
