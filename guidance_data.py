#!/usr/bin/env python3
"""Company guidance (EPS and revenue) read out of earnings press releases. Deterministic, no LLM.

Public API
    earnings_releases(ticker)                  -> list of release dicts, newest first
    extract(text, hints=None)                  -> list of guidance items found in one release text
    guidance_for(ticker, hints=None, prev=None)-> {"ticker","fetchedAt","status","release","items","error"}
    hints_from_yahoo(ticker)                   -> optional hints dict (analyst consensus) for extract()

Design in one paragraph: the release text (table cells tab-separated, one block per line) is read twice.
The PROSE reader walks sentence by sentence: it finds a metric mention (EPS / total-company revenue),
the first money or percent value that follows it through a short gap made only of "connector" words,
a forward-looking cue that governs it (expects, guidance, outlook, ... or a bullet under a guidance
heading) and the fiscal period it refers to.  The TABLE reader walks guidance blocks row by row: a clean
metric label followed by value cells, with column headers telling GAAP from non-GAAP, previous from
updated, quarter from year.  Everything is then validated against the release's own fiscal calendar
(guidance must be for a period that has not been reported yet), optionally against analyst consensus
passed in `hints`, de-duplicated and scored; items under MIN_CONFIDENCE are dropped.

A wrong number shown as "company guidance" is worse than a missing one, so every rule prefers silence:
unknown words between metric and value, segment qualifiers before or after it ("product revenue", "... in its
Cloud segment"), sequential growth, long-term targets, the low end or the midpoint of a range, somebody's earlier
or conditional expectation, vague quantities ("slightly above 12%", "high-single digits"), lists with
"respectively" longer than two, ambiguous periods, tables whose columns cannot be told apart, tables of results,
figures the release also prints as results, and two levels that contradict each other are all skipped.
So are, since a round of adversarial testing: guidance given or replaced earlier (headings, dates, "last quarter we
expected"), withdrawn or missed guidance, figures somebody else expects (another company, a segment, the industry,
a combined or spun-off company: the speaker must be the company itself, whose name is read off the release), steps and
effects ("expected to lower EPS $0.05"), growth measured against another quarter or year, part-year spans, values
followed by words that narrow them ("... overseas", "... in Cloud"), table cells with such words, sections and columns
that name a part of the company or an earlier vintage, other exhibits about another quarter or company, and amounts
in other countries' dollars (a plain "$" in a release that says its amounts are Canadian dollars is reported as CAD).

Item fields: metric eps|revenue, basis gaap|adjusted|unspecified, horizon year|quarter, period "FY2026", "Q4 FY2026"
or "CY2026" (a calendar year guided by a company with another, or a just changed, fiscal year), periodEnd (read
from the release's own dates where it prints them, else counted), form range|point|floor|ceiling, unit
per_share|millions|pct_growth, low/high, growthBase (None, or "constant currency"), currency, action, prevLow/prevHigh,
sentence (verbatim, at most 300 characters), confidence.

Only stdlib + yfinance + certifi are used (yfinance only inside the network functions).
"""
import datetime as _dt
import json
import re
import ssl
import sys
import time
import urllib.request
from html import unescape

try:
    import certifi
    _CTX = ssl.create_default_context(cafile=certifi.where())
except Exception:  # pragma: no cover
    _CTX = ssl.create_default_context()

UA_FILE = "~/.config/quant-dashboard/sec-user-agent"


def sec_user_agent():
    """The SEC serves filings only to automated tools that declare who runs them (a name and a contact email).
    The owner sets that themselves, in the SEC_USER_AGENT environment variable or the one-line file UA_FILE; it is
    never written into this code or the published site. Without it no request is sent to the SEC."""
    import os
    v = (os.environ.get("SEC_USER_AGENT") or "").strip()
    if not v:
        try:
            with open(os.path.expanduser(UA_FILE)) as f:
                v = f.readline().strip()
        except OSError:
            v = ""
    if not v or "@" not in v:
        raise RuntimeError("the SEC asks automated tools to declare a name and contact email; none is set (" + UA_FILE + ")")
    return v
# Items below this are dropped.  A score is 0.50 plus what backs the item up:
#   forward-looking cue   explicit in its own sentence ("expects", "guidance of", "is expected to be") +0.16,
#                         raise/maintain verb with a guidance object +0.14, guidance table with recognised columns
#                         +0.12, single-value table row +0.10, cue-less bullet under "..., we expect:" +0.10,
#                         cue-less bullet under a plain guidance heading +0.06
#   fiscal period         named with its year in the same sentence +0.12 / in the table header +0.10 / in the heading
#                         above +0.08; bare year in the heading +0.05; no year printed (resolved from the release's
#                         calendar) +0.06 same sentence, +0.03 heading
#   shape                 range or plus-or-minus +0.03, previous value printed +0.04, seen a second time +0.04
#   analyst consensus     (only with hints) level within band +0.04, far outside -0.35 / -0.40
# 0.62 therefore keeps every item that has an explicit cue or sits in a guidance table, and keeps a cue-less bullet
# under a plain heading only when that heading names the fiscal period with its year, or the value is a range, or
# the same value is found a second time in the release.  The one class it removes - a single figure in a bullet
# under a heading that merely contains a year (0.50 + 0.06 + 0.05 = 0.61) - is what a results summary under a
# "... and provides 2026 guidance" headline looks like.  On the development releases no correct item scores below
# 0.64, so the threshold costs no recall there.  See README.md.
MIN_CONFIDENCE = 0.62

# =====================================================================================================
# 1. Network: finding the earnings release (8-K item 2.02) and turning its exhibits into text
# =====================================================================================================
_LAST_SEC = [0.0]
_CIK_CACHE = {}


def get(url, tries=3):
    """GET with a generic client name; SEC requests are spaced out (about 3 a second at most)."""
    last = None
    for i in range(tries):
        try:
            if "sec.gov" in url:
                wait = 0.34 - (time.time() - _LAST_SEC[0])
                if wait > 0:
                    time.sleep(wait)
                _LAST_SEC[0] = time.time()
            req = urllib.request.Request(url, headers={"User-Agent": sec_user_agent(), "Accept-Encoding": "identity"})
            with urllib.request.urlopen(req, timeout=40, context=_CTX) as r:
                return r.read()
        except Exception as e:  # network errors are retried, then raised
            last = e
            time.sleep(1.5 * (i + 1))
    raise last


def html_text(html):
    """Plain text; table cells become tab-separated, rows and blocks become lines. (Same as tools/release.py.)"""
    h = re.sub(r"(?is)<(script|style|head)\b.*?</\1>", " ", html)
    h = re.sub(r"(?is)<ix:header\b.*?</ix:header>", " ", h)
    h = re.sub(r"(?i)</t[dh]\s*>", "\t", h)
    h = re.sub(r"(?i)<br\s*/?>|</p\s*>|</div\s*>|</tr\s*>|</h\d\s*>|</li\s*>|</table\s*>", "\n", h)
    t = unescape(re.sub(r"<[^>]+>", "", h)).replace("\xa0", " ").replace("\u200b", "")
    t = re.sub(r"[ \f\v]+", " ", t)
    t = re.sub(r" ?\t ?", "\t", t)
    t = re.sub(r"\t+(?=\n)|(?<=\n)\t+", "", t)
    lines = [re.sub(r"\t{2,}", "\t", ln).strip() for ln in t.split("\n")]
    return re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()


def yahoo_filings(ticker):
    """Yahoo's filing list (exhibit types and links, mirrored from SEC). May lag SEC by weeks."""
    import yfinance as yf
    out = []
    for f in yf.Ticker(ticker).get_sec_filings() or []:
        ex = f.get("exhibits") or {}
        m = next((re.search(r"/sec-filings/(\d{10})/(\d{18})/", u) for u in ex.values() if "/sec-filings/" in u), None)
        if m:
            out.append({"date": str(f.get("date")), "type": f.get("type"), "cik": m.group(1), "acc": m.group(2), "exhibits": ex})
    return out


def sec_cik(ticker):
    """10-digit CIK from SEC's own ticker list (None when the ticker is not listed there)."""
    if not _CIK_CACHE:
        j = json.loads(get("https://www.sec.gov/files/company_tickers.json"))
        for row in j.values():
            _CIK_CACHE.setdefault(str(row["ticker"]).upper(), "%010d" % int(row["cik_str"]))
    tk = ticker.upper()
    return _CIK_CACHE.get(tk) or _CIK_CACHE.get(tk.replace(".", "-")) or _CIK_CACHE.get(tk.replace("-", ""))


def sec_items(cik):
    """{accession without dashes: (filing date, form, items)} from SEC's submissions feed."""
    j = json.loads(get(f"https://data.sec.gov/submissions/CIK{cik}.json"))["filings"]["recent"]
    return {a.replace("-", ""): (d, f, i) for a, d, f, i in zip(j["accessionNumber"], j["filingDate"], j["form"], j["items"])}


def sec_exhibits(cik, acc):
    """EX-99 exhibits of one filing, read from SEC's filing index page: {"EX-99.1": url, ...}."""
    base = f"https://www.sec.gov/Archives/edgar/data/{int(cik)}/{acc}/"
    dash = f"{acc[:10]}-{acc[10:12]}-{acc[12:]}"
    idx = get(base + dash + "-index.htm").decode("utf-8", "replace")
    ex = {}
    for r in re.findall(r"(?is)<tr[^>]*>(.*?)</tr>", idx):
        cells = [re.sub(r"<[^>]+>", "", c).strip() for c in re.findall(r"(?is)<td[^>]*>(.*?)</td>", r)]
        href = re.search(r'href="([^"]+)"', r)
        if len(cells) >= 4 and href:
            typ = cells[3].upper()
            url = re.sub(r"^/ix\?doc=", "", href.group(1))
            if typ.startswith("EX-99") and re.search(r"\.(htm|html|txt)$", url, re.I):
                ex.setdefault(typ, "https://www.sec.gov" + url)
    return ex


def _release_candidates(ticker):
    """8-Ks reporting results (item 2.02), newest first, from SEC's feed joined with Yahoo's exhibit list.
    Entries that Yahoo does not know yet have "exhibits": None (resolved later from SEC's filing index)."""
    tk = ticker.upper()
    try:
        ys = yahoo_filings(tk)
    except Exception:
        ys = []
    cik = None
    try:
        cik = sec_cik(tk)
    except Exception:
        cik = None
    if cik is None and ys:
        ciks = [f["cik"] for f in ys]
        cik = max(set(ciks), key=ciks.count)
    if cik is None:
        return []
    try:
        items = sec_items(cik)
    except Exception:
        if not ys:
            raise
        # SEC's feed is unreachable: fall back to Yahoo's list alone. It does not say which 8-Ks report results,
        # so these candidates carry items "" and guidance_for() checks that the text reads like an earnings release.
        out = []
        for f in ys:
            ex = {k: v for k, v in f["exhibits"].items() if k.upper().startswith("EX-99")}
            if f["cik"] == cik and str(f["type"]).startswith("8-K") and ex:
                out.append({"ticker": tk, "cik": cik, "accession": f["acc"], "filed": f["date"][:10], "items": "", "exhibits": ex,
                            "secIndex": f"https://www.sec.gov/Archives/edgar/data/{int(cik)}/{f['acc']}/"})
        return sorted(out, key=lambda x: (x["filed"], x["accession"]), reverse=True)
    ymap = {f["acc"]: f for f in ys if f["cik"] == cik}
    out = []
    for acc, (d, form, it) in items.items():
        if not str(form).startswith("8-K") or "2.02" not in (it or ""):
            continue
        ex = None
        if acc in ymap:
            ex = {k: v for k, v in ymap[acc]["exhibits"].items() if k.upper().startswith("EX-99")}
        out.append({"ticker": tk, "cik": cik, "accession": acc, "filed": d, "items": it, "exhibits": ex,
                    "secIndex": f"https://www.sec.gov/Archives/edgar/data/{int(cik)}/{acc}/"})
    return sorted(out, key=lambda x: (x["filed"], x["accession"]), reverse=True)


def _resolve(rel):
    if rel.get("exhibits") is None:
        try:
            rel["exhibits"] = sec_exhibits(rel["cik"], rel["accession"])
        except Exception:
            rel["exhibits"] = {}
    return rel


def earnings_releases(ticker, limit=3):
    """8-Ks reporting results (item 2.02) that carry a press-release exhibit, newest first.
    Same dict shape as tools/release.py. Unlike that helper this starts from SEC's own feed, so releases
    Yahoo has not mirrored yet are found too; at most `limit` of those are looked up on SEC's index pages."""
    out, looked = [], 0
    for rel in _release_candidates(ticker):
        if rel["exhibits"] is None:
            if looked >= limit:
                continue
            looked += 1
            _resolve(rel)
        if rel["exhibits"]:
            out.append(rel)
    return out


def _sec_equivalent(rel, url):
    name = url.rsplit("/", 1)[-1]
    return rel["secIndex"] + name


def release_text(rel):
    """All EX-99 exhibits of one release, EX-99.1 first, as one text with exhibit markers."""
    parts = []
    for k in sorted(rel["exhibits"]):
        u = rel["exhibits"][k]
        if not re.search(r"\.(htm|html|txt)$", u, re.I):
            continue
        try:
            raw = get(u)
        except Exception:
            alt = _sec_equivalent(rel, u)
            if alt == u:
                raise
            raw = get(alt)
        parts.append(f"===== {k} | {u} =====\n" + html_text(raw.decode("utf-8", "replace")))
        time.sleep(0.25)
    return "\n\n".join(parts)


def hints_from_yahoo(ticker):
    """Optional hints for extract(): last fiscal year end and analyst consensus, from Yahoo via yfinance."""
    import yfinance as yf
    t = yf.Ticker(ticker)
    h = {}
    try:
        info = t.info or {}
        if info.get("lastFiscalYearEnd"):
            h["fyEnd"] = _dt.datetime.fromtimestamp(int(info["lastFiscalYearEnd"]), _dt.timezone.utc).strftime("%Y-%m-%d")
    except Exception:
        pass

    def num(x):
        try:
            x = float(x)
            return x if x == x else None
        except Exception:
            return None

    try:
        ee = t.earnings_estimate
        if ee is not None and len(ee):
            if "0y" in ee.index:
                h["eps1"], h["eps0"] = num(ee.loc["0y", "avg"]), num(ee.loc["0y", "yearAgoEps"])
            if "+1y" in ee.index:
                h["eps2"] = num(ee.loc["+1y", "avg"])
    except Exception:
        pass
    try:
        re_ = t.revenue_estimate
        if re_ is not None and len(re_):
            if "0y" in re_.index:
                h["rev1"], h["rev0"] = num(re_.loc["0y", "avg"]), num(re_.loc["0y", "yearAgoRevenue"])
            if "+1y" in re_.index:
                h["rev2"] = num(re_.loc["+1y", "avg"])
    except Exception:
        pass
    return {k: v for k, v in h.items() if v is not None}


# =====================================================================================================
# 2. Text normalisation (always 1 character -> 1 character, so offsets stay valid for excerpts)
# =====================================================================================================
_TRANS = {ord(c): "-" for c in "\u2010\u2011\u2012\u2013\u2014\u2015\u2212\ufe58\ufe63\uff0d"}
_TRANS.update({0x2018: "'", 0x2019: "'", 0x201A: "'", 0x201B: "'", 0x201C: '"', 0x201D: '"', 0x201E: '"',
               0xA0: " ", 0x2009: " ", 0x202F: " ", 0x2007: " ", 0x2002: " ", 0x2003: " ", 0xFF05: "%", 0xFF04: "$",
               0x223C: "~", 0x2248: "~"})
_BULLET_RE = re.compile(r"^\s*(?:[\u2022\u25e6\u25aa\u25cf\u25cb\u25a0\u00b7\u2023\u2043\u27a2\u2666\u25ab\u2219\uf0b7]|[-*o](?=\s))\s*")


def _norm(text):
    return text.translate(_TRANS)


def _mask_footnotes(s):
    """Blank out footnote markers glued to words ("EPS1", "organic1", "Adjusted(1)", "Sales*") with spaces."""
    def blank(m):
        return " " * len(m.group(0))
    s = re.sub(r"(?<=[A-Za-z]{3})\d{1,2}(?:,\d{1,2})*(?=[\s:;,.)/*]|$)", blank, s)
    s = re.sub(r"(?<=[A-Za-z)])\((?:\d{1,2}|[a-z])\)", blank, s)
    s = re.sub(r"(?<=[A-Za-z)])[*\u2020\u2021]+", blank, s)
    return s


# =====================================================================================================
# 3. Values: money and percentages, ranges, points, floors, plus-or-minus
# =====================================================================================================
_N = r"(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+"
_NWORDS = {"zero": 0, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "nine": 9,
           "ten": 10, "eleven": 11, "twelve": 12, "thirteen": 13, "fourteen": 14, "fifteen": 15, "sixteen": 16,
           "seventeen": 17, "eighteen": 18, "nineteen": 19, "twenty": 20}
_NW = r"(?:" + "|".join(_NWORDS) + r")"
_PN = rf"(?:(?:{_N})|\b{_NW}(?:\s+and\s+a\s+half)?)"
_SC = r"(?:\s?(?:billions?|millions?|trillions?|thousands?|bn|mm|mn)\b|[BMK]\b)"
_CUR = r"(?:US\$|C\$|A\$|\$|\u20ac|\u00a3)"
_PCT = r"(?:\s?%|[\s-]+percent\b|\s+per\s+cent\b)"
# the word(s) between the two ends of a range: "4 to 5", "4-to-5", "4- to 5", "4 to approximately 5"
_TO = r"(?:-\s?to-|-\s?to\b|\bto\b|\bthrough\b)"
_AP = r"(?:(?:approximately|approx\.?|about|around|roughly|circa)\s+|~\s?)?"

_M_PM = re.compile(rf"(?P<c>{_CUR})\s?(?P<a>{_N})(?P<s1>{_SC})?\s*,?\s*\(?\s*(?:\+\s?/\s?-|\u00b1|plus\s+or\s+minus)\s*"
                   rf"(?:(?:{_CUR})\s?(?P<d>{_N})(?P<s2>{_SC})?|(?P<dp>{_N}){_PCT})", re.I)
_M_RANGE = re.compile(rf"(?P<c>{_CUR})\s?(?P<a>{_N})(?P<s1>{_SC})?\s*(?:(?P<sep>{_TO}|and)\s*{_AP}(?:{_CUR})\s?|(?P<hy>-)\s*{_AP}(?:{_CUR})?\s?)"
                      rf"(?P<b>{_N})(?P<s2>{_SC})?(?!\d)(?!{_PCT})", re.I)
# amounts printed in parentheses are negative: "$(0.42) to $(0.32)", "($0.42) - ($0.32)", "($0.05) to $0.05"
_M_NEG = rf"(?:\(\s?{_CUR}\s?(?:{_N})\s?\)|{_CUR}\s?\(\s?(?:{_N})\s?\))"
_M_PAREN_RANGE = re.compile(rf"(?P<a>{_M_NEG})(?P<s1>{_SC})?\s*(?:{_TO}|and|-)\s*{_AP}(?:(?P<b>{_M_NEG})|(?P<p>{_CUR}\s?(?:{_N})))(?P<s2>{_SC})?(?![\d%])", re.I)
_M_POINT = re.compile(rf"(?P<c>{_CUR})\s?(?P<neg>\()?(?P<a>{_N})(?(neg)\))(?P<s1>{_SC})?", re.I)
# amounts with a printed minus sign: "-$0.10 to -$0.05", "between -$0.05 and $0.05"
_M_MINUS_RANGE = re.compile(rf"-{_CUR}\s?(?P<a>{_N})(?P<s1>{_SC})?\s*(?:{_TO}|and|-)\s*{_AP}(?P<sb>-)?{_CUR}\s?(?P<b>{_N})(?P<s2>{_SC})?(?![\d%])", re.I)
_P_SAMEDIR = re.compile(rf"\b(?P<d1>up|down)\s+(?:approximately\s+|about\s+)?(?P<a>{_PN})(?:{_PCT})?\s+to\s+(?P<d2>up|down)\s+(?:approximately\s+|about\s+)?(?P<b>{_PN}){_PCT}", re.I)
_P_FLAT = re.compile(rf"\b(?:flat|in-line|in\s+line|unchanged)\s+to\s+(?:(?P<dir>up|down)\s+)?(?P<b>{_PN}){_PCT}", re.I)
_P_DOWNUP = re.compile(rf"\b(?:down|declines?(?:\s+of)?|decreases?(?:\s+of)?)\s+(?:approximately\s+|about\s+)?(?P<a>{_PN})(?:{_PCT})?\s+to\s+"
                       rf"(?:up|an?\s+increase\s+of|growth\s+of)\s+(?:approximately\s+|about\s+)?(?P<b>{_PN}){_PCT}", re.I)
_P_RANGE = re.compile(rf"(?:(?<![\w.,$%)+-])(?P<sa>[+-])\s?)?(?<![\d.,$])(?P<a>{_PN})(?:{_PCT})?\s*(?P<sep>{_TO}|-|and)\s*{_AP}(?P<sb>(?:(?<=[\s~])[+-])?)(?P<b>{_PN}){_PCT}", re.I)
# "(2)% to 0%", "(4%) - (2%)": percentages printed in parentheses are negative
_P_PAREN_RANGE = re.compile(rf"\(\s?-?(?P<a>{_N})\s?(?P<p1>%)?\s?\)\s?(?P<p2>%)?\s*(?:{_TO}|-|and)\s*"
                            rf"(?:\(\s?-?(?P<b>{_N})\s?(?P<p3>%)?\s?\)\s?(?P<p4>%)?|(?P<c>[+-]?(?:{_N}))\s?%)", re.I)
# a percent point followed by the other end of a range that could not be read as one ("5% to at least 7%")
_P_OPEN = re.compile(rf"\s*(?:{_TO}|-)\s*(?:(?!between\b)[a-z~]+\s+){{0,3}}[+-]?\(?(?:{_PN})\)?{_PCT}", re.I)
# after "from A to B": the value it was changed to ("from A to B to C to D" goes from the range A-B to the range C-D)
_TO_NEW = re.compile(rf"\s*(?:per\s+(?:diluted\s+)?share\s*)?,?\s*to\s+(?:now\s+)?(?:be\s+)?(?:(?:a|the)\s+)?(?:(?:new|revised|updated)\s+)?(?:range\s+of\s+|between\s+|approximately\s+|about\s+|at\s+least\s+)*(?:{_CUR}\s?\.?\d|[+-]?(?:{_PN})(?:{_PCT}|\s*(?:-|to)\s*(?:{_PN}){_PCT}))", re.I)
_M_OPEN = re.compile(rf"(?:{_SC})?\s*(?:{_TO}|-)\s*(?:(?!be\b|between\b|range\b|from\b|a\b|the\b)[a-z~]+\s+){{0,3}}\(?{_CUR}\s?\(?\.?\d", re.I)
_P_POINT = re.compile(rf"(?<![\d.,$])(?P<a>{_PN}){_PCT}", re.I)

_SCALE = {"b": 1e9, "bn": 1e9, "billion": 1e9, "billions": 1e9, "m": 1e6, "mm": 1e6, "mn": 1e6, "million": 1e6, "millions": 1e6,
          "k": 1e3, "thousand": 1e3, "thousands": 1e3, "trillion": 1e12, "trillions": 1e12}
_CURRENCY = {"$": "USD", "US$": "USD", "C$": "CAD", "A$": "AUD", "\u20ac": "EUR", "\u00a3": "GBP"}

_FLOOR_RE = re.compile(r"(?:at\s+least|in\s+excess\s+of|more\s+than|greater\s+than|no\s+less\s+than|not\s+less\s+than|(?:a\s+)?minimum\s+of|"
                       r"exceed(?:s|ing)?|above|over|>\s?=?|\u2265)\s*['\"]?\s*$", re.I)
_CEIL_RE = re.compile(r"(?:up\s+to|no\s+more\s+than|not\s+more\s+than|less\s+than|at\s+most|(?:a\s+)?maximum\s+of|below|under|not\s+to\s+exceed|"
                      r"<\s?=?|\u2264)\s*['\"]?\s*$", re.I)
_VAGUE_RE = re.compile(r"(?:slightly|just|well|significantly|modestly|somewhat|meaningfully|materially|nearly|almost|close\s+to)\s+"
                       r"(?:above|below|over|under|more\s+than|less\s+than|higher\s+than|lower\s+than)?\s*['\"]?\s*$", re.I)
_APPROX_RE = re.compile(r"(?:approximately|approx\.?|about|around|roughly|~|circa)\s*['\"]?\s*$", re.I)


class Val:
    __slots__ = ("kind", "form", "low", "high", "scale", "start", "end", "per_share", "approx", "between", "mid", "ratio",
                 "vague", "lead", "currency", "transition", "decimals", "pm", "desc", "signed", "us")

    def __init__(self, kind, form, low, high, scale, start, end, currency="USD"):
        self.kind, self.form, self.low, self.high, self.scale = kind, form, low, high, scale
        self.start, self.end, self.currency = start, end, currency
        self.per_share = self.approx = self.between = self.mid = self.ratio = self.vague = self.pm = self.desc = self.signed = False
        self.lead, self.transition, self.decimals = start, None, False
        self.us = False  # printed as "US$"

    def __repr__(self):  # pragma: no cover
        return f"Val({self.kind},{self.form},{self.low},{self.high},sc={self.scale},{self.start}-{self.end})"


def _negate(v):
    """Copy of a money value with its sign flipped ("loss per share of $0.10 to $0.15" -> -0.15 .. -0.10)."""
    n = Val(v.kind, v.form, None if v.high is None else -v.high, None if v.low is None else -v.low, v.scale, v.start, v.end, v.currency)
    if v.form == "floor":
        n.form = "ceiling"
    elif v.form == "ceiling":
        n.form = "floor"
    for k in ("per_share", "approx", "between", "mid", "ratio", "vague", "lead", "transition", "decimals", "pm", "us"):
        setattr(n, k, getattr(v, k))
    n.desc = False
    return n


def _num(s):
    s = s.strip().lower()
    half = 0.0
    if "half" in s:
        half = 0.5
        s = s.split()[0]
    if s in _NWORDS:
        return _NWORDS[s] + half
    return float(s.replace(",", ""))


def _sc(s):
    return _SCALE.get((s or "").strip().lower()) if s else None


def find_values(s):
    """All money / percent values in s, left to right. s must already be normalised (_norm)."""
    out, taken = [], []

    def free(a, b):
        return all(b <= x or a >= y for x, y in taken)

    # ---- money ----
    pos = 0
    for m0 in re.finditer(_CUR + r"\s?\(?\s?\.?\d", s):
        p = m0.start()
        if p < pos:
            continue
        cur = _CURRENCY.get(re.match(_CUR, s[p:]).group(0).upper(), "USD")
        v = None
        range_bad = False
        mp = _M_PAREN_RANGE.match(s, p - 1) if p > 0 and s[p - 1] == "(" else _M_PAREN_RANGE.match(s, p)
        if mp:
            a = -_num(re.search(_N, mp.group("a")).group(0))
            b = -_num(re.search(_N, mp.group("b")).group(0)) if mp.group("b") else _num(re.search(_N, mp.group("p")).group(0))
            sa, sb = _sc(mp.group("s1")), _sc(mp.group("s2"))
            sa, sb = (sa if sa is not None else sb), (sb if sb is not None else sa)
            if sa == sb and a != b:
                v = Val("money", "range", min(a, b), max(a, b), sa, mp.start(), mp.end(), cur)
                v.decimals = "." in mp.group("a")
        minus = p > 0 and s[p - 1] == "-" and (p < 2 or s[p - 2] in " (\t~'\"\u2022")
        if v is None and minus:
            mm = _M_MINUS_RANGE.match(s, p - 1)
            if mm:
                a, b = -_num(mm.group("a")), _num(mm.group("b")) * (-1 if mm.group("sb") else 1)
                sa, sb = _sc(mm.group("s1")), _sc(mm.group("s2"))
                sa, sb = (sa if sa is not None else sb), (sb if sb is not None else sa)
                if sa == sb and a != b:
                    v = Val("money", "range", min(a, b), max(a, b), sa, p - 1, mm.end(), cur)
                    v.decimals = "." in mm.group("a")
        m = _M_PM.match(s, p) if v is None else None
        if m:
            a, sa = _num(m.group("a")), _sc(m.group("s1"))
            if m.group("dp"):
                d = a * _num(m.group("dp")) / 100.0
                sd = sa
            else:
                d, sd = _num(m.group("d")), _sc(m.group("s2"))
                if sd is None:
                    sd = sa
                elif sa is None:
                    sa = sd
            if sa == sd:
                v = Val("money", "range", a - d, a + d, sa, p, m.end(), cur)
            else:
                d2 = d * (sd or 1) / (sa or 1)
                v = Val("money", "range", a - d2, a + d2, sa, p, m.end(), cur)
            v.pm = True
            v.decimals = "." in m.group("a")
        if v is None:
            m = _M_RANGE.match(s, p)
            if m:
                a, b = _num(m.group("a")), _num(m.group("b"))
                sa, sb = _sc(m.group("s1")), _sc(m.group("s2"))
                sep = (m.group("sep") or "-").lower()
                sep = "to" if sep.startswith("-") and sep.strip("- ") == "to" else sep
                lead = s[max(0, p - 22):p].lower()
                ok = True
                if sep == "and" and not re.search(r"(?:between|range\s+of|range\s+from)\s*['\"]?\s*$", lead):
                    ok = False
                if sa is None and sb is not None:
                    sa = sb
                elif sb is None and sa is not None:
                    sb = sa
                ra, rb = a * (sa or 1), b * (sb or 1)
                a0, b0 = a, b
                desc = False
                if ok and sa == sb and ra > rb > 0 and ra / rb <= 4.0 and sep in ("to", "-"):
                    a, b, ra, rb, desc = b, a, rb, ra, True  # written high-to-low: only meaningful for a loss
                if ok and not (ra < rb and (ra <= 0 or rb / ra <= 4.0 or rb - ra <= 0.75)):
                    ok = False
                    range_bad = sep in ("to", "through", "and")  # written as a range but not a believable one
                if ok:
                    if sa == sb:
                        v = Val("money", "range", a, b, sa, p, m.end(), cur)
                    else:
                        v = Val("money", "range", a, rb / (sa or 1), sa, p, m.end(), cur)
                    v.desc = desc
                    v.decimals = "." in m.group("a") and "." in m.group("b")
                    # "from $9.00 to $9.50" is a change (previous -> new), not a range
                    if sep == "to" and re.search(r"(?<!range\s)(?<!ranging\s)(?<!anywhere\s)\bfrom\s*['\"]?\s*$", s[max(0, p - 20):p], re.I):
                        # unless the new value is still to come: "from $9.00 to $9.50 to $9.60 to $9.90"
                        if not _TO_NEW.match(s, m.end()):
                            v.transition = (a0, b0)
        if v is None:
            m = _M_POINT.match(s, p)
            if not m:
                continue
            a = _num(m.group("a"))
            if m.group("neg"):
                a = -a
            v = Val("money", "point", a, a, _sc(m.group("s1")), p, m.end(), cur)
            v.decimals = "." in m.group("a")
            m2 = re.match(rf"\s*(?:to|through)\s+(?P<b>{_N})(?P<s2>{_SC})?(?!\d)(?!{_PCT})", s[m.end():], re.I) if not m.group("neg") else None
            if m2:
                # "$1.20 to 1.30", "$4,150 to 4,250 million": a range whose second amount has no currency sign.
                # Accept it only when the two numbers are written alike; otherwise the value is unreadable.
                b = _num(m2.group("b"))
                sa, sb = _sc(m.group("s1")), _sc(m2.group("s2"))
                da = len(m.group("a").split(".")[1]) if "." in m.group("a") else 0
                db = len(m2.group("b").split(".")[1]) if "." in m2.group("b") else 0
                if sa is None and sb is not None:
                    sa = sb
                elif sb is None and sa is not None:
                    sb = sa
                if da == db and sa == sb and a < b and (a <= 0 or b / a <= 4.0) and not re.search(r"\bfrom\s*$", s[max(0, p - 8):p], re.I):
                    v = Val("money", "range", a, b, sa, p, m.end() + m2.end(), cur)
                    v.decimals = da > 0
                else:
                    v.vague = True
            if p > 0 and s[p - 1] == "(" and s[m.end():m.end() + 1] == ")" and not m.group("neg"):
                v.low = v.high = -a
                v.end = m.end() + 1
            elif minus:
                if v.form == "point" and not m.group("neg") and not re.match(r"\s*(?:to|and|-|through)\s*-?\s?[$\u20ac\u00a3\d]", s[m.end():m.end() + 14], re.I):
                    v.low = v.high = -a
                    v.start = p - 1
                else:
                    v.vague = True  # a minus sign in front of something that could not be read as a range
            elif re.match(r"\s*(?:to|and|-|through)\s*(?:negative\s+|minus\s+|-\s?)[$\u20ac\u00a3]", s[m.end():m.end() + 24], re.I):
                v.vague = True  # "$0.10 to -$0.05"
            if re.match(r"'?s\b", s[m.end():m.end() + 3]):
                v.vague = True  # "in the $4.20s"
            if re.match(r"\s*(?:per\s+(?:diluted\s+)?share\s+)?(?:net\s+)?loss(?:es)?\b", s[m.end():m.end() + 30], re.I) or \
                    re.search(r"\b(?:negative|minus|loss\s+of)\s*$", s[max(0, p - 12):p], re.I):
                v.vague = True  # "$0.05 loss", "negative $0.05"
            if v.low < 0 and re.match(r"\)?\s*(?:to|-|and)\s*\(?\s*[$\u20ac\u00a3]", s[m.end():m.end() + 12]):
                v.vague = True  # "($0.10) to $0.05": a range through zero we do not try to read
            if range_bad:
                v.vague = True  # never fall back to the first number of something written as a range
            elif v.form == "point" and _M_OPEN.match(s, m.end()) and not re.search(r"\b(?:from|by)\s+(?:approximately\s+|about\s+|at\s+least\s+)?$", s[max(0, p - 24):p], re.I):
                v.vague = True  # "$1.10 to at least $1.15": the other end is there but cannot be read
        v.us = s[p:p + 3].upper() == "US$" or bool(re.match(r"\s*(?:U\.?S\.?\s+dollars|USD)\b", s[v.end:v.end + 16]))
        if (cur == "USD" and not v.us and p > 0 and s[p - 1].isalpha()) or re.match(r"\s*(?:Canadian|Australian|CAD|AUD|NZD|SGD|HKD|MXN|BRL)\b", s[v.end:v.end + 14]):
            v.vague = True  # "NT$", "HK$", "Cdn$", "$5.0 billion Canadian": not US dollars
        taken.append((v.start, v.end))
        pos = v.end
        out.append(v)
    # ---- percentages ----
    for m in _P_DOWNUP.finditer(s):  # "down approximately 1% to up 1%"
        if not free(m.start(), m.end()):
            continue
        try:
            a, b = _num(m.group("a")), _num(m.group("b"))
        except ValueError:
            continue
        v = Val("pct", "range", -a, b, None, m.start(), m.end())
        v.signed = True
        taken.append((v.start, v.end))
        out.append(v)
    for m in _P_SAMEDIR.finditer(s):  # "down 4% to down 2%", "up 2% to up 4%"
        if not free(m.start(), m.end()) or m.group("d1").lower() != m.group("d2").lower():
            continue
        try:
            a, b = _num(m.group("a")), _num(m.group("b"))
        except ValueError:
            continue
        sg = -1 if m.group("d1").lower() == "down" else 1
        lo, hi = min(sg * a, sg * b), max(sg * a, sg * b)
        if lo < hi and hi - lo <= 40:
            v = Val("pct", "range", lo, hi, None, m.start(), m.end())
            v.signed = True
            taken.append((v.start, v.end))
            out.append(v)
    for m in _P_FLAT.finditer(s):
        if not free(m.start(), m.end()):
            continue
        b = _num(m.group("b"))
        lo, hi = (0.0, b) if (m.group("dir") or "up").lower() == "up" else (-b, 0.0)
        v = Val("pct", "range", lo, hi, None, m.start(), m.end())
        v.signed = (m.group("dir") or "").lower() == "down"
        taken.append((v.start, v.end))
        out.append(v)
    for m in _P_PAREN_RANGE.finditer(s):
        if not free(m.start(), m.end()) or not any(m.group(k) for k in ("p1", "p2", "p3", "p4", "c")):
            continue
        if re.search(r"[A-Za-z$]$", s[max(0, m.start() - 1):m.start()]):
            continue  # a footnote marker glued to a word, or an amount of money
        a = -_num(m.group("a"))
        b = -_num(m.group("b")) if m.group("b") else float(m.group("c").replace(",", "").replace("+", ""))
        lo, hi = min(a, b), max(a, b)
        if not (lo < hi and hi - lo <= 40):
            continue
        v = Val("pct", "range", lo, hi, None, m.start(), m.end())
        v.signed = True
        taken.append((v.start, v.end))
        out.append(v)
    for m in _P_RANGE.finditer(s):
        if not free(m.start(), m.end()):
            continue
        try:
            a, b = _num(m.group("a")), _num(m.group("b"))
        except ValueError:
            continue
        sep = m.group("sep").lower()
        if sep == "and" and not re.search(r"(?:between|range\s+of|range\s+from)\s*$", s[max(0, m.start() - 22):m.start()].lower()):
            continue
        sa, sb = m.group("sa"), m.group("sb")
        if sa == "-":
            a = -a
        if sb == "-":
            b = -b
        if sb == "-" and (sa == "-" or a == 0) and a > b:
            a, b = b, a  # "-2% to -4%", "0% to -2%"
        if not (a < b and b <= 1000 and b - a <= 40):
            continue
        if sep == "-" and re.search(r"[A-Za-z]$", s[max(0, m.start() - 1):m.start()]):
            continue
        v = Val("pct", "range", a, b, None, m.start(), m.end())
        v.signed = bool(sa or sb)  # the sign is printed: it is a rate of change, and "decline" must not flip it again
        if sep.strip("- ") == "to" and re.search(r"(?<!range\s)(?<!ranging\s)(?<!anywhere\s)\bfrom\s*$", s[max(0, m.start() - 20):m.start()], re.I):
            if not _TO_NEW.match(s, m.end()):
                v.transition = (a, b)  # "from 3% to 5%" is a change (previous -> new), not a range
        taken.append((v.start, v.end))
        out.append(v)
    for m in _P_POINT.finditer(s):
        if not free(m.start(), m.end()):
            continue
        try:
            a = _num(m.group("a"))
        except ValueError:
            continue
        st = m.start()
        signed = False
        if st > 0 and s[st - 1] in "-+" and (st < 2 or s[st - 2] in " (\t~'\""):
            if s[st - 1] == "-":
                a = -a
            st -= 1
            signed = True
        v = Val("pct", "point", a, a, None, st, m.end())
        v.signed = signed
        if re.search(r"\(\s?$", s[:m.start()]) and re.match(r"\s?\)", s[m.end():]) and \
                re.match(rf"\s?\)\s*(?:{_TO}|-)\s*\(?[\d.]+", s[m.end():]):
            v.vague = True
        elif _P_OPEN.match(s, m.end()) and not re.search(r"\b(?:from|by)\s+(?:approximately\s+|about\s+|at\s+least\s+)?[+-]?$", s[max(0, m.start() - 24):m.start()], re.I):
            v.vague = True
        elif re.search(r"\)\s*%?\s*(?:to|-|through|and)\s*[+-]?$", s[max(0, m.start() - 14):m.start()], re.I) and not re.search(r"\(\w{3,}[^()]*\)\s*%?\s*\w*\s*[+-]?$", s[max(0, m.start() - 60):m.start()]):
            v.vague = True  # the second end of a range whose first end, in parentheses, could not be read
        taken.append((v.start, v.end))
        out.append(v)
    out.sort(key=lambda v: v.start)
    # ---- qualifiers around each value ----
    for v in out:
        lead = s[max(0, v.start - 34):v.start]
        tail = s[v.end:v.end + 40]
        if re.search(r"/\s*$", lead) or re.search(r"mid-?point(?:\s+estimate)?\s+of\s*$", lead, re.I) or \
                (v.form == "point" and re.match(r"\s*(?:billion|million)?\s*,?\s*(?:or\s+[\d.]+\s?(?:%|percent)\s*,?\s*)?at\s+the\s+mid-?point\b", tail, re.I)):
            v.mid = True
        if re.match(r"\s*(?:per\s+(?:(?:fully[\s-]+)?diluted\s+|common\s+|basic\s+|ordinary\s+)*share|a\s+share|/\s?share)", tail, re.I):
            v.per_share = True
        if v.kind == "pct" and re.match(r"\s*of\s+(?!approximately)", tail, re.I):
            v.ratio = True
        if v.kind == "pct" and v.form == "point" and (re.match(r"\s*to\s+(?:up|down|flat|slightly|an?\s|in-line|unchanged|low|mid|high)", tail, re.I) or
                                                     (re.match(r"\s*and\s+(?:up|down|flat|an?\s+(?:increase|decrease|decline)|growth)\b", tail, re.I) and re.search(r"\bbetween\b[^.;,]{0,24}$", lead, re.I))):
            v.vague = True  # "down 1% to up slightly": the other end of the range is not a number we can read
        if re.match(r"\s*(?:bps|basis\s+points?|pts?\b|points?\b)", tail, re.I):
            v.ratio = True
        m = _VAGUE_RE.search(lead)
        if m or v.vague:
            v.vague = True
        elif v.form == "point":
            mf, mc = _FLOOR_RE.search(lead), _CEIL_RE.search(lead)
            if mc and re.fullmatch(r"\W*up\s+to\s*", lead, re.I):
                pass  # a text of its own ("up to $5 million"): parse_cell() reads it as a ceiling
            elif mc and re.search(r"\bup\s+to\s*['\"]?\s*$", lead, re.I) and not re.search(r"\b(?:of|be|at)\s+up\s+to\s*['\"]?\s*$", lead, re.I):
                v.vague = True  # "sales up to 5%": a ceiling or a change, the words do not say which
            elif mc:
                v.form, v.low, v.lead = "ceiling", None, v.start - (len(lead) - mc.start())
            elif mf and not mc:
                v.form, v.high, v.lead = "floor", None, v.start - (len(lead) - mf.start())
            elif re.match(r"\s*(?:per\s+(?:diluted\s+)?share\s+)?(?:or\s+(?:more|greater|higher|better|above)\b|\+)", tail, re.I):
                v.form, v.high = "floor", None
            elif re.match(r"\s*(?:per\s+(?:diluted\s+)?share\s+)?or\s+(?:less|lower|below|fewer)\b", tail, re.I):
                v.form, v.low = "ceiling", None
        ma = _APPROX_RE.search(lead)
        if ma:
            v.approx = True
            v.lead = min(v.lead, v.start - (len(lead) - ma.start()))
        if re.search(r"between\s*['\"]?\s*$", lead, re.I):
            v.between = True
    return out


# =====================================================================================================
# 4. Fiscal periods
# =====================================================================================================
_MONTHS = {"january": 1, "february": 2, "march": 3, "april": 4, "may": 5, "june": 6, "july": 7, "august": 8, "september": 9,
           "october": 10, "november": 11, "december": 12, "jan": 1, "feb": 2, "mar": 3, "apr": 4, "jun": 6, "jul": 7, "aug": 8,
           "sep": 9, "sept": 9, "oct": 10, "nov": 11, "dec": 12}
_MON = r"(?:january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)"
_DATE_RE = re.compile(rf"\b(?P<mon>{_MON})\.?\s+(?P<d>\d{{1,2}})(?:st|nd|rd|th)?,?\s+(?P<y>20\d\d)\b", re.I)
_DATE_NUM_RE = re.compile(r"\b(?P<m>\d{1,2})[./](?P<d>\d{1,2})[./](?P<y>(?:20)?\d\d)\b")
_ORD = {"first": 1, "second": 2, "third": 3, "fourth": 4, "1st": 1, "2nd": 2, "3rd": 3, "4th": 4}
_ORDS = r"(?:first|second|third|fourth|1st|2nd|3rd|4th)"
_FY = r"(?:FY\s?'?(?:20)?\d\d|CY\s?'?(?:20)?\d\d|fiscal(?:\s+year)?\s+'?(?:20)?\d\d|(?:calendar\s+(?:year\s+)?)?20\d\d)"

_PERIOD_PATTERNS = [
    # (kind, regex) ; first match at a position wins, longer / more specific patterns first
    ("qy", re.compile(rf"\b(?P<ord>{_ORDS})[\s-]+(?:fiscal\s+)?quarter\s+and\s+(?:full[\s-]+|fiscal\s+)?year(?:\s+of)?\s+(?P<fy>{_FY})\b", re.I)),
    ("qy", re.compile(rf"\b(?P<ord>{_ORDS})[\s-]+(?:fiscal\s+)?quarter\s+and\s+(?P<fy>fiscal\s+(?:year\s+)?'?20\d\d|FY\s?'?(?:20)?\d\d)(?![\d%])", re.I)),
    ("q", re.compile(rf"\b(?P<fy>{_FY})\s+(?P<ord>{_ORDS})[\s-]+quarter\b", re.I)),
    ("q", re.compile(rf"\b(?P<ord>{_ORDS})[\s-]+(?:fiscal\s+)?quarter(?:\s+(?:of\s+)?(?:the\s+)?(?P<fy>{_FY}))?(?![\w-])", re.I)),
    ("q", re.compile(r"\b(?:fiscal\s+|F)?Q(?P<q>[1-4])(?:\s*-\s*|\s+|\s?')?(?P<fy>FY\s?'?(?:20)?\d\d|fiscal(?:\s+year)?\s+(?:20)?\d\d|(?:20)?\d\d)(?!\d|[.,]\d|\s?(?:%|percent|million|billion))", re.I)),
    ("q", re.compile(r"\b(?P<q>[1-4])Q[\s-]?'?(?P<fy>(?:FY)?(?:20)?\d\d)(?![\d%])", re.I)),
    ("q", re.compile(r"\b(?:fiscal\s+|F)?Q(?P<q>[1-4])\b(?!\s?')", re.I)),
    ("mq", re.compile(rf"\b(?P<mon>{_MON})[\s-]+quarter(?:\s+(?:of\s+)?(?P<fy>20\d\d))?\b", re.I)),
    ("nq", re.compile(r"\b(?:next|current|upcoming|coming)\s+(?:fiscal\s+)?quarter\b", re.I)),
    ("ny", re.compile(r"\bnext\s+(?:fiscal\s+)?year\b", re.I)),
    ("qd", re.compile(rf"\b(?:(?:fiscal\s+)?quarter|three[\s-]+months?(?:\s+period)?|1[34][\s-]+weeks?)\s+end(?:ing|ed)\s+(?:on\s+)?(?P<mon>{_MON})\.?\s+(?P<d>\d{{1,2}}),?\s+(?P<y>20\d\d)", re.I)),
    ("half", re.compile(rf"\b(?:(?:(?:fiscal\s+(?:year\s+)?|FY\s?)?20\d\d\s+)?(?:first|second|back|front)[\s-]+half|[12]H\s?'?(?:20)?\d\d|[12]H\b|H[12]\b|six[\s-]+months|"
                        r"(?:(?:remainder|rest|balance)\s+of|remaining\s+(?:\w+\s+)?(?:quarters?|months?|weeks|portion|part)(?:\s+(?:of|in))?)(?:\s+(?:the|our|its|this))?(?:\s+(?:full|fiscal|calendar))?(?:\s+year)?(?=\W)|"
                        r"(?:next|last|final|first|past|coming|following)\s+(?:two|three|four|six|nine|twelve|eighteen|\d{1,2})\s+(?:quarters|months|weeks)|nine[\s-]+months|(?:\w+[\s-]+months?\s+)?transition(?:al)?\s+period|"
                        r"(?:two|three|four|five|six|seven|eight|nine|ten|eleven)-month\s+period|next\s+twelve\s+months|NTM\b|exit(?:ing|s)?(?:\s+rate)?(?:\s+(?:for|in|from|of))?(?:\s+the)?(?:\s+year)?\b)"
                        rf"(?:\s+(?:of\s+)?(?:the\s+)?{_FY}(?![\d%]))?", re.I)),
    ("yd", re.compile(rf"\b(?:(?:fiscal\s+)?year|twelve[\s-]+months?(?:\s+period)?|52[\s-]+weeks?|53[\s-]+weeks?)\s+end(?:ing|ed)\s+(?:on\s+)?(?P<mon>{_MON})\.?\s+(?P<d>\d{{1,2}}),?\s+(?P<y>20\d\d)", re.I)),
    ("y", re.compile(rf"\b(?:full[\s-]+)?(?:fiscal\s+)?year(?:\s+of)?\s+(?P<fy>{_FY})(?![\d%])", re.I)),
    ("y", re.compile(r"\b(?P<fy>FY\s?'?(?:20)?\d\d|fiscal\s+'?(?:20)?\d\d)(?![\d%])", re.I)),
    ("y", re.compile(r"\b(?P<fy>CY\s?'?(?:20)?\d\d|calendar\s+20\d\d)(?![\d%])", re.I)),
    ("y", re.compile(r"\b(?P<fy>20\d\d)\s+(?:full[\s-]+year|fiscal[\s-]+year|annual)\b", re.I)),
    ("y", re.compile(r"\b(?:full[\s-]+(?:fiscal\s+)?year|fiscal[\s-]+year|the\s+year|FY)\b(?!-(?:over|on|to)-)", re.I)),
]
_BARE_YEAR = re.compile(r"(?<![\d$.,/-])(?P<fy>20\d\d)(?![\d%/]|\.\d|,\d|\s?(?:million|billion|shares|employees|stores))")
_COMPARATOR_RE = re.compile(r"(?:compared\s+(?:to|with)|versus|vs\.?|\bfrom|\bover|\bthan|against|relative\s+to)\s+(?:the\s+)?"
                            r"(?:[$\u20ac\u00a3]\s?[\d.,]+\s*(?:billion|million|[bm])?\s+(?:in|for)\s+)?(?:the\s+)?(?:same\s+period\s+(?:of|in)\s+)?$", re.I)


def _fy_label(tok):
    d = re.findall(r"\d+", tok)
    if not d:
        return None
    y = int(d[-1])
    return y + 2000 if y < 100 else y


class Per:
    __slots__ = ("kind", "start", "end", "q", "fy", "date", "comparator", "month", "text", "calendar")

    def __init__(self, kind, start, end, q=None, fy=None, date=None, month=None, text=""):
        self.kind, self.start, self.end, self.q, self.fy, self.date, self.month, self.text = kind, start, end, q, fy, date, month, text
        self.comparator = False
        self.calendar = False  # named as a calendar year ("calendar 2026", "CY26")

    def __repr__(self):  # pragma: no cover
        return f"Per({self.kind},q={self.q},fy={self.fy},{self.start}-{self.end},{self.text!r})"


def find_periods(s, bare_year=False):
    """Fiscal-period phrases in s. kind: 'q' quarter, 'y' year, 'half', 'mq' month-named quarter, 'nq' next quarter."""
    out, taken = [], []
    for kind, rx in _PERIOD_PATTERNS:
        for m in rx.finditer(s):
            a, b = m.start(), m.end()
            if any(not (b <= x or a >= y) for x, y in taken):
                continue
            g = m.groupdict()
            p = Per(kind, a, b, text=m.group(0))
            if kind in ("q", "qy"):
                p.q = _ORD[g["ord"].lower()] if g.get("ord") else int(g["q"])
                p.fy = _fy_label(g["fy"]) if g.get("fy") else None
                if kind == "qy":
                    p.kind = "q"
                    cut = a + re.search(r"\s+and\s+", m.group(0), re.I).start()
                    p.end, p.text = cut, s[a:cut]
                    y = Per("y", cut + 1, b, fy=p.fy, text=s[cut + 1:b])
                    out.append(y)
            elif kind == "mq":
                p.month = _MONTHS[g["mon"].lower()]
                p.fy = int(g["fy"]) if g.get("fy") else None
                if g["mon"].lower() == "may" and not g.get("fy") and s[a:a + 3] != "May":
                    continue
            elif kind in ("yd", "qd"):
                try:
                    p.date = _dt.date(int(g["y"]), _MONTHS[g["mon"].lower()], int(g["d"]))
                except ValueError:
                    continue
                p.kind = "y" if kind == "yd" else "qd"
            elif kind == "y":
                p.fy = _fy_label(g["fy"]) if g.get("fy") else None
            taken.append((a, b))
            out.append(p)
    if bare_year:
        for m in _BARE_YEAR.finditer(s):
            a, b = m.start(), m.end()
            if any(not (b <= x or a >= y) for x, y in taken):
                continue
            before = s[max(0, a - 16):a]
            if re.search(rf"(?:{_MON})\.?,?\s+(?:\d{{1,2}}(?:st|nd|rd|th)?,?\s+)?$", before, re.I) or re.search(r"\d{1,2}[./]\d{1,2}[./]$", before):
                continue  # part of a date
            out.append(Per("y", a, b, fy=int(m.group("fy")), text=m.group(0)))
            out[-1].date = "bare"
    out.sort(key=lambda p: p.start)
    for p in out:
        if _COMPARATOR_RE.search(s[max(0, p.start - 60):p.start]) and not (p.kind == "half" and re.match(r"next|coming|following|remain|rest|balance", s[p.start:p.end], re.I)):
            p.comparator = True  # ("over the next twelve months" is a span, not a comparison)
        p.calendar = bool(re.search(r"\bcalendar\b|\bCY\s?'?\d", s[p.start:p.end], re.I) or re.search(r"\bcalendar\s+$", s[max(0, p.start - 10):p.start], re.I))
    return out


def _month_end(y, m):
    nxt = _dt.date(y + (m == 12), (m % 12) + 1, 1)
    return nxt - _dt.timedelta(days=1)


def _add_months_end(d, months):
    idx = d.year * 12 + (d.month - 1) + months
    return _month_end(idx // 12, idx % 12 + 1)


def _parse_iso(s):
    try:
        return _dt.date(*[int(x) for x in str(s)[:10].split("-")])
    except Exception:
        return None


class _CalYear(int):
    """A calendar year guided by a company whose fiscal year is (or was until recently) a different one: labelled CY, ends December 31."""


class Calendar:
    """The release's own fiscal calendar: which quarter it reports (q, fy label) and when that quarter ended."""

    def __init__(self, q=None, fy=None, end=None, fiscal=False, source=""):
        self.q, self.fy, self.end, self.fiscal, self.source = q, fy, end, fiscal, source
        self.doc_year = None
        self.reported_revenue = None
        self.fye = None
        self.vote_margin = None
        self.filed_gap = None
        self.filed = None          # release date (filing date given, else the dateline)
        self.year_end = None       # (date of the last fiscal year end before the reported quarter's end, "month" | "week") when printed
        self.year_ends = {}        # fiscal year -> its printed last day
        self.weeks53 = set()       # fiscal years the release calls 53-week years
        self.fye_changed = False   # the release says the company changed its fiscal year end
        self.own = set()           # words of the company's own name
        self.prelim = False        # the release announces preliminary results
        self.dollar = "USD"        # what a plain "$" stands for in this release
        self.week_quarters = False # the same quarter a year earlier ended 52 or 53 weeks before, not on the same date

    @property
    def shaky(self):
        """True when the text does not pin down the reported quarter: two quarter numbers are named about equally
        often, or the quarter end found is not within four months before the release date."""
        if self.vote_margin is not None and self.vote_margin > 0.85:
            return True
        if self.filed_gap is not None and not (0 <= self.filed_gap <= 125):
            return True
        return False

    @property
    def known(self):
        return self.q is not None and self.fy is not None

    def cur_fy(self):
        return self.fy if self.q < 4 else self.fy + 1

    def resolve(self, p):
        """-> (horizon, q, fy, explicit_year) for a period that can still be guided, else None."""
        if p.kind == "half":
            return None
        if not self.known and p.date not in (None, "bare"):
            return None
        if not self.known:
            if p.kind == "y" and p.fy and self.doc_year and p.fy in (self.doc_year, self.doc_year + 1) and p.date != "bare":
                return ("year", 4, p.fy, True)
            return None
        if p.calendar and p.kind in ("y", "q") and p.fy and self.other_than_calendar_year():
            # a calendar year is not this company's fiscal year of the same number
            if p.kind == "q" or self.end is None or not (20 < (_dt.date(p.fy, 12, 31) - self.end).days <= 460):
                return None
            return ("year", 4, _CalYear(p.fy), True)
        ridx = self.fy * 4 + self.q
        if self.shaky and p.fy is None and p.date in (None, "bare") and p.kind != "qd":
            return None  # the reported quarter is not certain: only periods that print their own year are used
        if p.kind == "nq":
            idx = ridx + 1
            return ("quarter", (idx - 1) % 4 + 1, (idx - 1) // 4, False)
        if p.kind == "ny":
            return ("year", 4, self.cur_fy() + (1 if self.q < 4 else 0), False)
        if p.kind == "qd":
            # "the quarter ending December 31, 2026": count 13-week steps from the quarter just reported
            if self.end is None:
                return None
            steps = round((p.date - self.end).days / 91.3)
            if not (1 <= steps <= 3) or abs((p.date - self.end).days - steps * 91.3) > 20:
                return None
            idx = ridx + steps
            return ("quarter", (idx - 1) % 4 + 1, (idx - 1) // 4, True)
        if p.kind == "mq":
            if self.end is None:
                return None
            em = self.end.month if self.end.day > 15 else (self.end.month - 2) % 12 + 1
            ahead = (p.month - em) % 12
            if ahead == 0 or ahead % 3:
                return None
            if p.fy is not None:
                yr_ahead = p.fy - (self.end.year if self.end.day > 15 or self.end.month > 1 else self.end.year - 1)
                target_abs = p.fy * 12 + p.month
                cur_abs = self.end.year * 12 + em
                ahead = target_abs - cur_abs
                if ahead <= 0 or ahead % 3 or ahead > 12:
                    return None
            idx = ridx + ahead // 3
            if idx - ridx > 3:
                return None
            return ("quarter", (idx - 1) % 4 + 1, (idx - 1) // 4, p.fy is not None)
        if p.kind == "q":
            if p.fy is not None:
                idx = p.fy * 4 + p.q
                if ridx < idx <= ridx + 3:
                    return ("quarter", p.q, p.fy, True)
                return None
            nxt = ridx + 1
            if p.q == (nxt - 1) % 4 + 1:
                return ("quarter", p.q, (nxt - 1) // 4, False)
            if self.q < 4 and p.q > self.q:
                return ("quarter", p.q, self.fy, False)
            return None
        if p.kind == "y":
            cur = self.cur_fy()
            if p.date not in (None, "bare"):
                # explicit year-end date: must be in the future relative to the reported quarter
                if self.end is None and re.search(r"\bended\b", p.text, re.I):
                    return None
                if self.end is not None:
                    days = (p.date - self.end).days
                    if days <= 20 or days > 760:
                        return None
                    left = (4 - self.q % 4) * 91.3
                    for n in (0, 1):
                        if abs(days - left - n * 365.25) <= 45:
                            return ("year", 4, cur + n, True)
                    if (p.date.month, p.date.day) == (12, 31) and self.other_than_calendar_year() and days <= 460:
                        return ("year", 4, _CalYear(p.date.year), True)
                    return None  # twelve months that are not a fiscal year of this company
                return ("year", 4, cur, True)
            if p.fy is not None:
                if p.fy in (cur, cur + 1):
                    return ("year", 4, p.fy, True)
                return None
            return ("year", 4, cur, False)
        return None

    def other_than_calendar_year(self):
        """Does the fiscal year end in a month other than December, or did the company just move its year end?"""
        if self.fye_changed:
            return True
        if not self.known or self.end is None:
            return False
        d = _add_months_end(self.end - _dt.timedelta(days=10), 3 * (4 - self.q))
        return d.month != 12

    @staticmethod
    def label(h, q, fy):
        if h == "year":
            return f"CY{int(fy)}" if isinstance(fy, _CalYear) else f"FY{fy}"
        return f"Q{q} FY{fy}"

    def period_end(self, h, q, fy, explicit=None):
        if explicit is not None and explicit != "bare":
            return explicit.isoformat()
        if isinstance(fy, _CalYear):
            return _dt.date(int(fy), 12, 31).isoformat()
        if not self.known or self.end is None:
            return None
        dq = (fy - self.fy) * 4 + ((4 if h == "year" else q) - self.q)
        if dq <= 0:
            return None
        d = self._counted_end(h, q, fy, dq)
        if (h == "year" or q == 4) and int(fy) in self.year_ends and abs((self.year_ends[int(fy)] - d).days) <= 20:
            return self.year_ends[int(fy)].isoformat()  # the release prints when that fiscal year ends
        if (h == "year" or q == 4) and self.year_end is not None:
            # the last fiscal year end is printed (balance sheet): count whole years from it
            base, kind = self.year_end
            n = fy - (self.fy - 1 if self.q < 4 else self.fy)
            if kind == "month":
                e = _add_months_end(base, 12 * n)
            else:
                e = base + _dt.timedelta(days=sum(371 if y in self.weeks53 else 364 for y in range(fy - n + 1, fy + 1)))
            if n >= 1 and abs((e - d).days) <= 30:
                return e.isoformat()
        return d.isoformat()

    def _counted_end(self, h, q, fy, dq):
        """Quarter ends counted forward from the quarter just reported."""
        d = self.end
        last = _month_end(d.year, d.month).day
        fye = getattr(self, "fye", None)
        month_year = fye is not None and fye.day >= _month_end(fye.year, fye.month).day - 1  # fiscal year ends on a month end
        if (d.day >= last - 2 or (d.day <= 3 and month_year)) and not self.week_quarters:  # calendar-month quarters (allowing a few days of drift)
            base = d if d.day > 15 else d - _dt.timedelta(days=d.day)
            return _add_months_end(base, 3 * dq)
        # 52/53-week calendars: 13 weeks a quarter (a 53-week year or a 14-week quarter makes this one week short)
        return d + _dt.timedelta(days=91 * dq)


# "fiscal 2027, which ends on October 2, 2027", "fiscal year 2027 (ending October 2, 2027)"
_FYEND_RE = re.compile(rf"\b(?:fiscal(?:\s+year)?|FY)\s*'?(?P<fy>20\d\d)\b[^.;\n\t$%]{{0,60}}?\b(?:ends|ending|will\s+end|concludes|concluding)\s+(?:on\s+)?(?:\w+,\s+)?(?P<mon>{_MON})\.?\s+(?P<d>\d{{1,2}}),?\s+(?P<y>20\d\d)", re.I)
_WEEKS53_RE = re.compile(r"\b(?:fiscal\s+)?(?:year\s+)?(?:FY\s?)?(?P<y>20\d\d)\s+(?:is|will\s+be|includes?|will\s+include|has|consists\s+of|contains)\s+(?:a\s+|an\s+)?(?:53(?:rd)?|extra|additional)[\s-]+weeks?\b", re.I)
_FYE_CHANGE_RE = re.compile(r"\b(?:change[ds]?|changing)\s+(?:in|of|to|its|our|the)\s+(?:its\s+|our\s+|the\s+)?fiscal[\s-]+year[\s-]+end\b", re.I)


def _printed_year_end(text, cal):
    """The last fiscal year end before the reported quarter's end, when the release prints it (balance sheet columns),
    with the kind of calendar it belongs to: "month" (always the same month end) or "week" (52/53 weeks)."""
    if not cal.known or cal.end is None:
        return None
    seen = {}
    for m in _DATE_RE.finditer(text):
        try:
            d = _dt.date(int(m.group("y")), _MONTHS[m.group("mon").lower()], int(m.group("d")))
        except ValueError:
            continue
        seen[d] = seen.get(d, 0) + 1
    for m in re.finditer(r"(?<![\d/])(\d{1,2})/(\d{1,2})/(20\d\d)(?![\d/])", text):
        try:
            d = _dt.date(int(m.group(3)), int(m.group(1)), int(m.group(2)))
        except ValueError:
            continue
        seen[d] = seen.get(d, 0) + 1

    def is_me(d):
        return d == _month_end(d.year, d.month)

    end = cal.end
    ago = [d for d in seen if abs((end - d).days - 365) <= 8]           # the same quarter a year earlier
    by_month = any((d.month, d.day) == (end.month, end.day) or (is_me(d) and is_me(end) and d.month == end.month) for d in ago)
    by_week = any((end - d).days in (364, 371) and not (is_me(d) and is_me(end) and d.month == end.month) for d in ago)
    cal.week_quarters = by_week and not by_month
    if cal.q == 4:
        if by_month and not by_week and is_me(end):
            return end, "month"
        return (end, "week") if by_week and not by_month else None
    near = sorted((d for d in seen if abs((end - d).days - cal.q * 91.3) <= 14), key=lambda d: (-seen[d], abs((end - d).days - cal.q * 91.3)))
    if cal.q == 3 and not near:  # 12-week quarters and a 16-week one
        near = sorted((d for d in seen if abs((end - d).days - 252) <= 8), key=lambda d: -seen[d])
    if by_month and not by_week:
        near = [d for d in near if is_me(d)]  # quarters that end on month ends: so does the year
    if not near:
        return None
    ye = near[0]
    if not is_me(ye):
        return (ye, "week") if ye.weekday() == end.weekday() else None  # 52/53-week periods always end on the same weekday
    if ye.weekday() != end.weekday() or (by_month and not by_week):
        return ye, "month"
    return (ye, "week") if by_week and not by_month else None


_ENDED_RE = re.compile(rf"\b(?P<what>quarters?|months|weeks|period|periods)(?:\s+(?:of\s+)?(?:fiscal\s+(?:year\s+)?)?(?:20\d\d|FY\s?\d\d))?,?\s+(?:and\s+(?:fiscal\s+|full\s+)?years?\s+)?ended\s+(?:on\s+)?"
                       rf"(?P<mon>{_MON})\.?\s+(?P<d>\d{{1,2}}),?\s+(?P<y>20\d\d)", re.I)
_ENDED0_RE = re.compile(rf"\b(?P<what>quarter)\s+and\s+(?:(?:fiscal|full)[\s-]+)?(?:year\s+)?(?:fiscal\s+)?(?:20\d\d|FY\s?\d\d),?\s+(?:which\s+)?ended\s+(?:on\s+)?"
                        rf"(?P<mon>{_MON})\.?\s+(?P<d>\d{{1,2}}),?\s+(?P<y>20\d\d)", re.I)
_ENDED2_RE = re.compile(rf"\b(?:which|that|year)\s+ended\s+(?:on\s+)?(?P<mon>{_MON})\.?\s+(?P<d>\d{{1,2}}),?\s+(?P<y>20\d\d)", re.I)
_ENDED3_RE = re.compile(rf"\b(?:quarters?|months|weeks|period)\s+ended\s+(?P<mon>{_MON})\.?\s+(?P<d>\d{{1,2}}),?(?!\s*20\d\d)", re.I)


def _dateline(head):
    """The date the release carries near its top ("ATLANTA, Oct. 27, 2026 -"), used when no filing date is given."""
    lines = head.split("\n")[:70]
    best = None
    for li, ln in enumerate(lines):
        for m in _DATE_RE.finditer(ln):
            before = ln[max(0, m.start() - 45):m.start()]
            if re.search(r"\b(?:ended|ending|as\s+of|through|since|until|by|on\s+or\s+about|payable|record|on)\s+(?:on\s+)?\(?$", before[-22:], re.I):
                continue
            try:
                d = _dt.date(int(m.group("y")), _MONTHS[m.group("mon").lower()], int(m.group("d")))
            except ValueError:
                continue
            score = 0
            if re.match(r"\s*[),]?\s*(?:-{1,2}|/PRNewswire|\(GLOBE|\(BUSINESS)", ln[m.end():m.end() + 16]):
                score += 2  # "... October 22, 2026 -- Company today announced"
            if re.search(r"(?:for\s+(?:immediate\s+)?release\W+(?:\w+,\s+)?|\(BUSINESS\s+WIRE\)\W*|[A-Z][A-Za-z.]+,?\s+[A-Z][A-Za-z.]+[.,;]*\s+[-(]?\s*|\(\s*)$", before):
                score += 1
            if best is None or score > best[0]:
                best = (score, d)
            if score >= 2:
                return d
    if best is not None:
        return best[1]
    for ln in lines[:25]:
        m = re.fullmatch(r"\s*(\d{1,2})/(\d{1,2})/(20\d\d)\s*", ln)
        if m:
            try:
                return _dt.date(int(m.group(3)), int(m.group(1)), int(m.group(2)))
            except ValueError:
                continue
    return None


def detect_calendar(text, hints=None):
    """Work out which fiscal quarter the release reports. text must be normalised."""
    hints = hints or {}
    head = text
    m = re.search(r"\n===== EX-", text[10:])
    if m:
        head = text[:m.start() + 10]
    filed = _parse_iso(hints.get("filed")) if hints.get("filed") else None
    if filed is None:
        filed = _dateline(head)
    fye = _parse_iso(hints.get("fyEnd")) if hints.get("fyEnd") else None
    cal = Calendar()
    lines = head.split("\n")
    top = "\n".join(lines[:45])
    # ---- which quarter number ----
    votes = {}
    firm = {}    # q -> times it is named as the quarter being reported
    labels = {}  # q -> {fy: weight}
    fiscal = bool(re.search(r"\b(?:fiscal\s+(?:year\s+)?'?(?:20)?\d\d|FY\s?'?(?:20)?\d\d)\b", head, re.I))
    for li, ln in enumerate(lines):
        if "quarter" not in ln.lower() and not re.search(r"\b(?:F?Q[1-4]|[1-4]Q)", ln):
            continue
        for p in find_periods(ln):
            if p.kind != "q":
                continue
            # the quarter named right next to "reports ... results" / "ended <date>" near the top is the reported one
            near = ln[max(0, p.start - 55):p.end + 45]
            headline = li < 45 and bool(re.search(r"\b(?:results|reports?|reported|announc\w+|ended|earnings|delivers?)\b", near, re.I)) \
                and not re.search(r"\b(?:guidance|outlook|expects?|forecast)\b", ln[max(0, p.start - 40):p.end + 25], re.I) \
                and not re.search(r"\bwill\s+be\b|\bexpected\s+to\b|\bupcoming\b|\bnext\b", ln[max(0, p.start - 60):p.start], re.I)
            w = 3 if headline else 1
            if p.comparator:
                w = 0.25
            if headline or re.match(r"[^.;]{0,40}?\bended\b", ln[p.end:]):
                firm[p.q] = firm.get(p.q, 0) + 1
            votes[p.q] = votes.get(p.q, 0) + w
            if p.fy is not None and not p.comparator:
                d = labels.setdefault(p.q, {})
                d[p.fy] = d.get(p.fy, 0) + w
    mvotes = {}
    for mm in re.finditer(rf"\b({_MON})\s+quarter(?:\s+(?:of\s+)?(20\d\d))?\b", head, re.I):
        k = _MONTHS[mm.group(1).lower()]
        mvotes.setdefault(k, [0, None])
        mvotes[k][0] += 1
        if mm.group(2):
            mvotes[k][1] = int(mm.group(2))
    # ---- quarter end date ----
    dvotes = {}
    order = []
    for rx in (_ENDED_RE, _ENDED0_RE, _ENDED2_RE):
        for mm in rx.finditer(head):
            g = mm.groupdict()
            if rx is _ENDED2_RE and re.search(r"(?:10-K|annual\s+report|form)\W+(?:\w+\W+){0,8}$", head[max(0, mm.start() - 90):mm.start()], re.I):
                continue
            if rx is _ENDED2_RE and mm.group(0).lower().startswith("year") and not re.search(r"quarter\s+and\s+(?:fiscal\s+|full\s+)?$", head[max(0, mm.start() - 30):mm.start()], re.I):
                continue
            ctx = head[max(0, mm.start() - 160):mm.start()]
            if re.search(r"\b(?:expected|expects?|will|anticipate[sd]?|guidance|outlook)\b[^.]*$", ctx, re.I):
                continue
            try:
                d = _dt.date(int(g["y"]), _MONTHS[g["mon"].lower()], int(g["d"]))
            except ValueError:
                continue
            if filed and (d > filed or (filed - d).days > 200):
                continue
            if d not in dvotes:
                order.append(d)
            dvotes[d] = dvotes.get(d, 0) + 1
    end = None
    if dvotes:
        best = max(dvotes.values())
        cands = [d for d in order if dvotes[d] == best]
        end = max(cands) if len(cands) > 1 else cands[0]
        newer = [d for d in dvotes if d > end and (d - end).days < 400 and dvotes[d] >= max(2, best // 3)]
        if newer:
            end = max(newer)
    if end is None:
        # split table headers: "Three Months Ended September 30," with the year in a following cell
        cnt = {}
        for mm in _ENDED3_RE.finditer(head):
            yrs = re.findall(r"\b(20\d\d)\b", head[mm.end():mm.end() + 160])
            if yrs:
                try:
                    d = _dt.date(max(int(y) for y in yrs[:4]), _MONTHS[mm.group("mon").lower()], int(mm.group("d")))
                except ValueError:
                    continue
                if filed and (d > filed or (filed - d).days > 200):
                    continue
                cnt[d] = cnt.get(d, 0) + 1
        if cnt:
            end = max(cnt, key=lambda d: (cnt[d], d))
    q = None
    margin = None
    if votes:
        q = max(votes, key=lambda k: (votes[k], -k))
        tot = sum(votes.values())
        others = [w for k, w in votes.items() if k != q]
        margin = (max(others) / votes[q]) if others else 0.0
        if votes[q] < 2 or votes[q] < 0.4 * tot:
            q = None
    weak = q is not None and bool(votes) and not firm.get(q)  # no headline and no "quarter ended" names it: it may be the quarter results are compared with
    cal.vote_margin = margin
    cal.filed_gap = (filed - end).days if (filed and end) else None
    use_month = False
    if mvotes and (q is None or sum(v[0] for v in mvotes.values()) > 2 * votes.get(q, 0)):
        use_month = True
    if weak and not use_month:
        cal.vote_margin = 1.0
    if use_month:
        mon = max(mvotes, key=lambda k: mvotes[k][0])
        yr = mvotes[mon][1] or next((v[1] for v in mvotes.values() if v[1]), None)
        if end is None and yr:
            end = _month_end(yr, mon)
        fmon = fye.month if fye else 12
        q = ((mon - fmon) % 12) // 3
        q = 4 if q == 0 else q
        if (mon - fmon) % 3:
            q = None
        labels = {}
    if q is None and fye and (end or filed):
        ref = end or (filed - _dt.timedelta(days=30))
        months = (ref.year - fye.year) * 12 + (ref.month - fye.month)
        if not end:
            months -= months % 3
        qq = round(months / 3.0)
        if 1 <= qq <= 4:
            q = qq
        elif qq == 0:
            q = 4
    # ---- fiscal-year label ----
    fy = None
    labs = labels.get(q, {}) if q else {}
    if end is not None:
        labs = {y: w for y, w in labs.items() if end.year - 1 <= y <= end.year + 1}
    if labs:
        best = max(labs.values())
        fy = max(y for y, w in labs.items() if w >= 0.6 * best)
    if end is not None:
        cal_label = end.year if not (end.month == 1 and end.day <= 12) else end.year - 1
        if fy is None:
            fy = cal_label
        elif not fiscal and end.month > 2 and fy != cal_label:
            # "First Quarter 2027 Results" for the quarter ended September 30, 2026: the headline itself names the fiscal year
            if not (fy == cal_label + 1 and labs.get(fy, 0) >= 3 and not labs.get(cal_label)):
                fy = cal_label
    if fy is None and q is not None:
        yrs = re.findall(r"\b(20\d\d)\b", top)
        if yrs:
            fy = max(set(int(y) for y in yrs), key=lambda y: (yrs.count(str(y)), y))
    if end is None and q is not None and fy is not None and not fiscal:
        end = _month_end(fy, 3 * q)
    if end is None and fye and q is not None:
        base = fye
        while filed and base + _dt.timedelta(days=366) < filed:
            base = _add_months_end(base, 12) if fye.day >= 28 else base + _dt.timedelta(days=364)
        if q < 4:
            end = _add_months_end(base, 3 * q) if base.day >= 28 else base + _dt.timedelta(days=91 * q)
            if filed and end > filed:
                end = None
    cal.q, cal.fy, cal.end, cal.fiscal = q, fy, end, fiscal
    cal.fye = fye
    cal.filed = filed
    cal.year_end = _printed_year_end(text, cal)
    cal.weeks53 = {int(m.group("y")) for m in _WEEKS53_RE.finditer(text)}
    for m in _FYEND_RE.finditer(text):
        try:
            cal.year_ends.setdefault(int(m.group("fy")), _dt.date(int(m.group("y")), _MONTHS[m.group("mon").lower()], int(m.group("d"))))
        except ValueError:
            continue
    cal.fye_changed = bool(_FYE_CHANGE_RE.search(text))
    yrs = re.findall(r"\b(20\d\d)\b", top)
    if yrs:
        cal.doc_year = max(set(int(y) for y in yrs), key=lambda y: (yrs.count(str(y)), y))
    return cal


# =====================================================================================================
# 5. Metric mentions (EPS, total-company revenue) inside a sentence
# =====================================================================================================
_TOK = re.compile(r"[A-Za-z][A-Za-z.'&/-]*|\d[\d,.]*%?|[^\sA-Za-z\d]")
_REV_HEAD = re.compile(r"\b(?:net\s+sales(?:\s+and\s+revenues?)?|net\s+revenues?|revenues?|sales)\b", re.I)
_EPS_HEAD = re.compile(r"\b(?:(?:earnings|income|profit)(?:\s*\(loss\))?[\s-]+per[\s-]+(?:diluted\s+|common\s+|basic\s+|ordinary\s+)*share"
                       r"|loss[\s-]+per[\s-]+(?:diluted\s+|common\s+)*share|EPS)\b", re.I)
_EARN_HEAD = re.compile(r"\b(?:net\s+)?(?:earnings|income)\b(?!\s*\(loss\)\s*per|[\s-]+per\b|\s+(?:from|before|release|call|conference|results|power|report|"
                        r"webcast|presentation|materials|date|season|announcement|tax|taxes|statement|growth))", re.I)
_REV_BAD_NEXT = re.compile(r"\s*(?:and\s+marketing|force|tax(?:es)?\b|volumes?\b|mix\b|cycle|teams?\b|channels?\b|per\b|-related|related|from\s+(?!continuing)|"
                           r"by\s+(?:segment|geography|region)|passenger|backlog|recognition|recognized|synerg|headwinds?|tailwinds?|impact|"
                           r"contribution|multiple|base\b|days|prices?\b|pricing|representatives?|organization|productivity|efficiency|"
                           r"operations|leadership|professionals?|momentum|trends?|performance|mix|-based|retention)", re.I)
_REV_MOD = {"total": None, "net": None, "consolidated": None, "worldwide": None, "global": None, "company": None, "overall": None,
            "gaap": "gaap", "reported": "gaap", "all-in": "gaap", "organic": "adjusted", "operational": "adjusted", "adjusted": "adjusted",
            "non-gaap": "adjusted", "constant": "adjusted", "currency": "adjusted", "constant-currency": "adjusted",
            "currency-neutral": "adjusted", "neutral": "adjusted", "cc": "adjusted", "local": "adjusted", "local-currency": "adjusted", "fx-neutral": "adjusted", "underlying": "adjusted", "group": None,
            "topline": None, "top-line": None, "operating": None}
_EPS_MOD = {"gaap": "gaap", "reported": "gaap", "non-gaap": "adjusted", "adjusted": "adjusted", "adj": "adjusted", "adj.": "adjusted",
            "core": "adjusted", "comparable": "adjusted", "underlying": "adjusted", "operating": "adjusted", "normalized": "adjusted",
            "diluted": None, "basic": None, "net": None, "currency-neutral": "adjusted", "neutral": "adjusted", "currency": "adjusted",
            "constant": "adjusted", "operational": "adjusted", "ongoing": "adjusted", "total": None}
_STOP = set("""the a an our its their this that these those such both all for in on to with at by as than into during and or but
 expects expect expected expecting anticipates anticipate anticipated anticipating forecasts forecast forecasting forecasted projects
 projecting projected estimates estimating estimated sees see raises raised raising raise increases increased increasing increase lowers
 lowered lowering lower reaffirms reaffirmed reaffirming reiterates reiterated reiterating maintains maintained maintaining updates updated
 updating narrows narrowed narrowing initiates initiated initiating provides provided providing guides guiding targets targeting is are be
 was were has have had delivered generated reported reports achieved posted recorded grow grew drive deliver generate achieve
 year quarter fiscal full full-year fy annual quarterly first second third fourth half guidance outlook range target midpoint mid-point
 record strong higher new prior previous current revised previously now still continued today total company company's
 q fq quarter's year's
 revises revising revise confirms confirmed confirming introduces introduced introducing issues issued issuing of
 affirms affirmed affirming affirm boosts boosted boosting lifts lifted lifting cuts cutting trims trimmed sets setting announces announced
 reporting delivers delivering posts tightens tightened widens widened narrows reiterate reaffirm maintain update guide guided see seeing
 expect anticipate project estimate target outlooks reflects reflecting implies implying assumes assuming
 while which where when if after before including includes include excluding
 gaap non-gaap adjusted
 january february march april may june july august september october november december""".split())
_METRIC_WORDS = {"eps", "share", "earnings", "revenue", "revenues", "sales", "income", "margin", "profit", "ebitda", "flow", "ebit"}
_CUE_TAIL = re.compile(r"\s+(?P<t>growth\s+(?:rate\s+)?(?:guidance|outlook|target|range|forecast)|growth|guidance(?:\s+range)?|outlook|range|targets?|forecast|expectations?)\b", re.I)


class Men:
    __slots__ = ("metric", "start", "end", "basis", "growth", "cue", "head_end", "neg", "both")

    def __init__(self, metric, start, end, basis, growth=False, cue=False):
        self.metric, self.start, self.end, self.basis, self.growth, self.cue = metric, start, end, basis, growth, cue
        self.head_end = end
        self.neg = False
        self.both = False  # "GAAP and adjusted EPS": one figure that stands for both

    def __repr__(self):  # pragma: no cover
        return f"Men({self.metric},{self.basis},{self.start}-{self.end},g={self.growth},c={self.cue})"


_PERIOD_WORDS = set("""year quarter fiscal full full-year fy annual quarterly first second third fourth half q fq quarter's year's 1st 2nd 3rd 4th
 january february march april may june july august september october november december""".split())


def _is_period_tok(tl):
    if tl in _PERIOD_WORDS:
        return True
    if re.fullmatch(r"(?:f?q[1-4]|[1-4]q'?\d\d|fy'?\d{0,4}|'?\d\d|20\d\d)", tl):
        return True
    if "-" in tl and all((part in _PERIOD_WORDS or part.isdigit()) for part in tl.split("-") if part):
        return True
    return False


def _scan_mods(s, pos, okmap, strict=True):
    """Walk backwards over the words in front of a metric noun. -> (start, basis set) or None if a qualifier we do
    not know (a segment, product or other metric) is attached.  Period words ("fourth-quarter", "FY 2026") are
    stepped over, so "Data Center fourth quarter revenue" is still seen as qualified and "Adjusted FY 2026 EPS"
    still as adjusted."""
    toks = [(m.group(0), m.start()) for m in _TOK.finditer(s, max(0, pos - 110), pos)]
    start, bases = pos, set()
    i = len(toks) - 1
    in_period = False
    while i >= 0:
        t, st = toks[i]
        tl = t.lower().rstrip(".") if t.lower() not in ("adj.",) else "adj."
        if tl in okmap or t.lower() in okmap:
            b = okmap.get(tl, okmap.get(t.lower()))
            if in_period and not b:
                return start, bases
            if b:
                bases.add(b)
            if not in_period:
                start = st
            i -= 1
            continue
        if _is_period_tok(tl):
            in_period = True
            i -= 1
            continue
        if not t[0].isalpha():
            if t in ("(", ")") and i > 0:
                i -= 1
                continue
            return start, bases
        if tl.endswith("'s") or tl.endswith("s'"):
            return start, bases
        if tl == "of":
            prev = toks[i - 1][0].lower() if i > 0 else ""
            if prev in ("guidance", "outlook", "forecast", "expectation", "expectations", "estimate", "estimates", "range", "target", "targets", "level", "midpoint"):
                return start, bases
            return None
        if tl in ("and", "or", "&"):
            prev = toks[i - 1][0].lower().rstrip(".") if i > 0 else ""
            if prev and prev[0].isalpha() and prev not in _STOP and prev not in okmap and prev not in _METRIC_WORDS and not prev.endswith("'s") \
                    and prev not in ("billion", "million", "percent", "bn", "mm", "b", "m", "cc", "basis") and not _is_period_tok(prev):
                return None
            return start, bases
        if tl in _STOP:
            return start, bases
        if "-" in tl and all((part in _STOP or part in okmap or part.isdigit()) for part in tl.split("-") if part):
            return start, bases
        if in_period and not strict:
            return start, bases
        return None
    return start, bases


# a basis named right after the metric: "EPS under GAAP", "EPS on a non-GAAP basis", "net sales, on an organic basis,"
_BASIS_WORDS = r"non-gaap|u\.s\.\s+gaap|gaap|adjusted|as[\s-]reported|reported|comparable|core|organic|constant[\s-]currency|currency[\s-]neutral|operational"
_BASIS_SUFFIX = re.compile(rf"\s*,?\s*(?:(?:under|in\s+accordance\s+with)\s+(?P<b1>u\.s\.\s+gaap|gaap)|on\s+an?\s+(?P<b2>{_BASIS_WORDS})\s+basis)(?![\w-])", re.I)
_BASIS_PHRASE = re.compile(rf"\bon\s+an?\s+(?P<b>{_BASIS_WORDS})\s+basis\b", re.I)


def _basis_word(w):
    return "gaap" if re.fullmatch(r"(?:u\.s\.\s+)?gaap|(?:as[\s-])?reported", w, re.I) else "adjusted"


def _basis_of(bases):
    if "adjusted" in bases and "gaap" in bases:
        return "unspecified"
    if "adjusted" in bases:
        return "adjusted"
    if "gaap" in bases:
        return "gaap"
    return "unspecified"


def find_mentions(s):
    """EPS / revenue / 'earnings' mentions in a (normalised, footnote-masked) sentence."""
    out = []
    for m in _EPS_HEAD.finditer(s):
        r = _scan_mods(s, m.start(), _EPS_MOD, strict=False)
        if r is None:
            continue
        start, bases = r
        end = m.end()
        # "EPS-diluted-adjusted", "EPS (Diluted)", "per share, diluted"
        while True:
            m2 = re.match(r"\s*[-,]?\s*\(?(diluted|adjusted|basic|non-gaap|gaap)\)?(?![\w])", s[end:], re.I)
            if not m2:
                break
            w = m2.group(1).lower()
            if w in ("adjusted", "non-gaap"):
                bases.add("adjusted")
            elif w == "gaap":
                bases.add("gaap")
            end += m2.end()
        m2 = re.match(r"\s+attributable\s+to\s+(?:the\s+)?(?:[A-Z][\w&.'-]*|common|share(?:holders|owners)|stockholders|company)(?:\s+(?:[A-Z][\w&.'-]*|share(?:holders|owners)|stockholders))?", s[end:])
        if m2:
            end += m2.end()
        m2 = re.match(r"\s+from\s+continuing\s+operations", s[end:], re.I)
        if m2:
            end += m2.end()
        m2 = re.match(r"\s*\(\s*[\"']?(?:diluted\s+|adjusted\s+)?EPS[\"']?\s*\)", s[end:], re.I)
        if m2:
            end += m2.end()
        m2 = re.match(r"\s*\((non-gaap|gaap|diluted)\)", s[end:], re.I)
        if m2:
            if m2.group(1).lower() == "non-gaap":
                bases.add("adjusted")
            elif m2.group(1).lower() == "gaap":
                bases.add("gaap")
            end += m2.end()
        for _ in range(4):
            m2 = re.match(r"\s*,?\s*\(?\s*from\s+continuing\s+operations\s*\)?|\s*\(\s*continuing\s+operations\s*\)", s[end:], re.I)
            if m2:
                end += m2.end()
                continue
            m2 = _BASIS_SUFFIX.match(s, end)
            if m2:
                bases.add(_basis_word(m2.group("b1") or m2.group("b2")))
                end = m2.end()
                continue
            break
        if re.search(r"\bbasic\b", s[start:end], re.I) and not re.search(r"\bdiluted\b", s[start:end], re.I):
            continue  # basic earnings per share are not what companies guide and analysts estimate
        men = Men("eps", start, end, _basis_of(bases))
        men.both = bool(re.search(r"(?<!non-)\b(?:gaap\s+(?:and|&)\s+(?:adjusted|non-gaap)|(?:adjusted|non-gaap)\s+(?:and|&)\s+gaap)\s+(?:diluted\s+|net\s+)*$", s[:m.start()], re.I))
        men.head_end = end
        men.neg = bool(re.match(r"loss[\s-]+per", m.group(0), re.I))
        m3 = _CUE_TAIL.match(s, end)
        if m3:
            t = m3.group("t").lower()
            men.growth = t.startswith("growth")
            men.cue = t != "growth"
            men.end = m3.end()
        out.append(men)
    for m in _REV_HEAD.finditer(s):
        if any(o.start <= m.start() < o.end for o in out):
            continue
        if _REV_BAD_NEXT.match(s, m.end()):
            continue
        r = _scan_mods(s, m.start(), _REV_MOD)
        if r is None:
            continue
        start, bases = r
        end = m.end()
        if re.fullmatch(r"company[\s-]+sales", s[start:end], re.I):
            continue  # a restaurant company's sales in its own restaurants
        m2 = re.match(r"\s*\((cc|non-gaap|gaap|constant\s+currency|organic)\)", s[end:], re.I)
        if m2:
            bases.add("gaap" if m2.group(1).lower() == "gaap" else "adjusted")
            end += m2.end()
        m2 = _BASIS_SUFFIX.match(s, end)
        if m2:
            bases.add(_basis_word(m2.group("b1") or m2.group("b2")))
            end = m2.end()
        men = Men("revenue", start, end, _basis_of(bases))
        men.head_end = end
        m3 = _CUE_TAIL.match(s, end)
        if m3:
            t = m3.group("t").lower()
            men.growth = t.startswith("growth")
            men.cue = t != "growth"
            men.end = m3.end()
        out.append(men)
    for m in _EARN_HEAD.finditer(s):
        if any(o.start <= m.start() < o.end for o in out):
            continue
        r = _scan_mods(s, m.start(), _EPS_MOD, strict=False)
        if r is None:
            continue
        start, bases = r
        end = m.end()
        if re.match(r"\s+attributable\b", s[end:], re.I):
            m2 = re.match(r"\s+attributable\s+to\s+(?!non-?controlling)(?:the\s+)?(?:[A-Z][\w&.'-]*|common|share(?:holders|owners)|stockholders|company)"
                          r"(?:\s+(?:[A-Z][\w&.'-]*|common|share(?:holders|owners)|stockholders)){0,3}", s[end:])
            if not m2:
                continue
            end += m2.end()
        men = Men("earn", start, end, _basis_of(bases))
        m3 = re.match(r"\s+(?P<t>guidance|outlook|range)\b", s[end:], re.I)
        if m3:
            men.cue = True
            men.end = end + m3.end()
        out.append(men)
    out.sort(key=lambda x: x.start)
    return out


# =====================================================================================================
# 6. Document model: lines, headings, guidance blocks
# =====================================================================================================
_CUE_NOUN = r"(?:guidance|outlook|forecasts?|targets?|projections?)"
_CUE_VERB = (r"(?:expects?|expecting|expected|anticipates?|anticipating|anticipated|forecasts?|forecasting|forecasted|projects|projecting|projected|"
             r"estimates|estimating|estimated|sees|targeting|targeted|guiding|guides|will)")
_ACT_DIR = r"(?:rais(?:e|es|ed|ing)|increas(?:e|es|ed|ing)|lower(?:s|ed|ing)?|reduc(?:e|es|ed|ing)|cut(?:s|ting)?|boost(?:s|ed|ing)?|lift(?:s|ed|ing)?)"
_ACT_KEEP = (r"(?:reaffirm(?:s|ed|ing)?|reiterat(?:e|es|ed|ing)|maintain(?:s|ed|ing)?|confirm(?:s|ed|ing)?|updat(?:e|es|ed|ing)|revis(?:e|es|ed|ing)|"
             r"narrow(?:s|ed|ing)?|tighten(?:s|ed|ing)?|initiat(?:e|es|ed|ing)|introduc(?:e|es|ed|ing)|provid(?:e|es|ed|ing)|issu(?:e|es|ed|ing)|"
             r"establish(?:es|ed|ing)?|widen(?:s|ed|ing)?)")
_CUE_ANY = re.compile(rf"\b(?:{_CUE_NOUN}|{_CUE_VERB}|{_ACT_DIR}|{_ACT_KEEP})\b", re.I)
_CUE_STRONG = re.compile(rf"\b(?:{_CUE_NOUN}|{_CUE_VERB})\b", re.I)
_RETRO = re.compile(r"\b(?:was|were|had\s+been|reported|delivered|generated|recorded|achieved|posted|totaled|totalled|came\s+in|grew|rose|fell|"
                    r"declined|decreased|exceeded|ahead\s+of|compared\s+(?:to|with)|versus|vs\.?)\b", re.I)
_RETRO_ATTACH = re.compile(r"(?:exceed\w*|above|below|ahead\s+of|beat\w*|versus|vs\.?|compared\s+(?:to|with)|relative\s+to|within|in[\s-]line\s+with|"
                           r"favorable\s+to|consistent\s+with|(?:high|low|top|upper|lower|mid)(?:er)?[\s-]?(?:end|point)\s+of|midpoint\s+of|better\s+than|"
                           r"worse\s+than|outperform\w*|against|prior|previous|original|initial|earlier|last\s+quarter's|not\s+in|included\s+in)"
                           r"\s+(?:both\s+)?(?:the\s+|our\s+|its\s+|management's\s+|company's\s+|\w+'s\s+)?(?:\w+\s+){0,3}$", re.I)
_LONGTERM = re.compile(r"\b(?:long[\s-]term|longer[\s-]term|medium[\s-]term|mid[\s-]term|multi[\s-]year|over\s+the\s+next\s+(?:\w+\s+)?years|"
                       r"next\s+(?:two|three|four|five|\d+)\s+years|through\s+(?:fiscal\s+|FY\s?)?20\d\d|by\s+(?:fiscal\s+|FY\s?|the\s+end\s+of\s+|year[\s-]end\s+)?"
                       r"(?:year\s+)?20\d\d|CAGR|compound(?:ed)?\s+annual|annualized|run[\s-]rate|per\s+year|annually|aspir\w+|ambitions?|"
                       r"investor\s+day|three[\s-]year|five[\s-]year|algorithm|20\d\d\s*(?:-|to|and|through)\s*(?:20)?\d\d|no\s+later\s+than|as\s+early\s+as|into\s+20\d\d|"
                       r"(?:by|before)\s+(?:the\s+end\s+of\s+)?(?:the\s+|this\s+)?decade|"
                       r"each\s+(?:fiscal\s+)?year|average\s+annual|on\s+average|(?:over|through(?:out)?|across)\s+(?:the|a|an?\s+full)\s+(?:\w+\s+)?cycle|over\s+time|mid-?cycle|"
                       r"(?:financial|growth|strategic|value[\s-]creation|operating|business)\s+(?:framework|model|plan|formula|ambitions?)|earnings\s+power|and\s+beyond|beyond\s+20\d\d|"
                       r"(?:beginning|starting)\s+in|(?:coming|future|subsequent)\s+years|sustainable|at\s+maturity|fully\s+ramped|peak\s+(?:sales|revenues?)|planning\s+(?:horizon|period)|"
                       r"normalized\s+for|once\s+(?:fully|complete\w*)|steady[\s-]state)\b", re.I)
_NEGATE = re.compile(r"\b(?:does\s+not\s+provide|do\s+not\s+provide|not\s+providing|no\s+longer|withdr[ae]w\w*|suspend\w*|would\s+have|"
                     r"based\s+on\s+the\s+following|"
                     r"consensus|analysts?'?|street|if\s+we|had\s+we|excluding\s+which)\b", re.I)
_SEQ = re.compile(r"\b(?:sequential(?:ly)?|quarter[\s-]over[\s-]quarter|q/q|qoq|from\s+the\s+(?:prior|previous)\s+quarter|"
                  r"(?:versus|vs\.?|over)\s+the\s+(?:prior|previous)\s+quarter)\b", re.I)
_GROW_UP = re.compile(r"\b(?:grow(?:th|s|ing)?|increas(?:e|es|ing)|up|higher|rise|gain|expand|improve(?:ment)?|change|yoy|y/y|year[\s-]over[\s-]year)\b", re.I)
_GROW_DOWN = re.compile(r"\b(?:declin(?:e|es|ing)|decreas(?:e|es|ing)|down|lower|fall|contract(?:ion)?|drop)\b", re.I)
_ADJ_REV = re.compile(r"\b(?:organic(?:ally)?|constant[\s-]currency|currency[\s-]neutral|in\s+cc|\bcc\b|ex[\s-]?fx|ex[\s-]currency|(?:fx|currency)[\s-]neutral|local[\s-]currenc(?:y|ies)|constant[\s-](?:exchange[\s-])?rates?|\bCER\b|operational|"
                      r"excluding\s+(?:the\s+)?(?:impact\s+of\s+)?(?:foreign\s+)?(?:currency|exchange|fx))\b", re.I)
_TERM_HEAD = re.compile(r"\b(?:results?|reports?|highlights|review|performance|summary|statements?\s+of|balance\s+sheets?|cash\s+flows?|conference\s+call|"
                        r"webcast|teleconference|about\s+(?![\d$~])\w+|forward[\s-]looking|safe\s+harbor|cautionary|contacts?|investor\s+relations|"
                        r"non-gaap\s+financial\s+measures|use\s+of\s+non-gaap|definitions|notes?\s+to|dividends?|repurchase|liquidity|"
                        r"(?:key\s+)?financial\s+(?:data|information|metrics)|by\s+(?:geograph\w+|segment|region|product|categor\w+|channel|brand|business|division|market)|announcements|developments|available\s+information|segments?|basis\s+of\s+presentation|supplemental\s+(?:information|data)|"
                        r"recent\s+events|key\s+metrics|editor's\s+notes?|risk\s+factors|reconciliations?|selected\s+\w+\s+data|"
                        r"operating\s+(?:metrics|data|statistics)|financial\s+statements|schedules?)\b", re.I)
_GUIDE_HEAD = re.compile(rf"\b(?:{_CUE_NOUN}|expects?|expectations)\b", re.I)
_GAP_OK = set("""of to be is are will now still also currently expected projected estimated anticipated forecast forecasted targeted
 in the a an range ranges between from for guidance outlook target targets growth grow increase decrease decline up down by at its our their
 approximately approx about around roughly least more than over on basis as with we it which
 total company consolidated full year full-year fiscal quarter quarterly annual
 gaap non-gaap adjusted diluted reported constant currency cc y/y yoy year-over-year
 this that both excess no less greater most minimum maximum exceed exceeding above below under roughly circa would""".split())
# after "... guidance / outlook / range" a participle may follow: "Earnings Outlook Raised to Greater Than $2.15"
_GAP_OK_AFTER_CUE = set("raised increased lowered reduced updated revised narrowed reaffirmed maintained affirmed reiterated unchanged remains set initiated introduced".split())


_RECON_SUB = re.compile(r"(?!.*\b(?:results?|reports?|segments?|statements?|highlights|three\s+months|nine\s+months|ended)\b).{0,90}\breconciliations?\s*:", re.I)
_PROJECTED = re.compile(r"\(?\s*(?:projected|forecast(?:ed)?|estimated)(?:\s+\d\d[\s-]+weeks?)?\s*\)?", re.I)


class Line:
    __slots__ = ("i", "start", "raw", "text", "blank", "bullet", "tab", "heading", "kind", "g", "parent", "proj", "old")


def _is_heading(t):
    w = t.split()
    if not w or len(w) > 18 or len(t) > 150:
        return False
    if not re.search(r"[A-Za-z]{3}", t):
        return False
    if t.rstrip()[-1] in ".;,":
        return False
    return True


_HEADLINE_VERB = re.compile(r"\b(?:provides|raises|updates|announces|reaffirms|reiterates|increases|lowers|maintains|issues|initiates|narrows|"
                            r"releases|delivers|posts|boosts|lifts|cuts|introduces|confirms|affirms|revises|sets|exceeds|reports|beats|tops)\b", re.I)


def _classify_line(L):
    """'guide' (starts a guidance block), 'term' (ends it) or ''."""
    t = L.text.strip()
    if L.blank or L.tab:
        return ""
    body = _BULLET_RE.sub("", t)
    has_cue = bool(_GUIDE_HEAD.search(body))
    intro = bool(re.search(r"\b(?:the\s+following|as\s+follows|below|is\s+for)\b", body, re.I)) or body.rstrip().endswith(":")
    if has_cue and intro and len(body) < 600 and not re.search(r"\b(?:reconcil\w+\s+(?:of|to)\s+(?:gaap|net|operating)|see\b)", body[:40], re.I):
        if re.search(r"\b(?:results|highlights)\s*:?\s*$", body, re.I):
            return "term"
        cues = list(_GUIDE_HEAD.finditer(body))
        if cues and all(_RETRO_ATTACH.search(body[max(0, m.start() - 60):m.start()]) for m in cues):
            return ""  # "Highlights compared to our outlook are as follows:" introduces results
        return "guide"
    if L.heading and (not L.bullet or body.rstrip().endswith(":")):
        retro = bool(re.search(r"\b(?:scorecard|achieved|achievement|delivered|delivering|met|tracking|attainment|recap|versus|vs\.?|against|compared|results?|reports?|announces?|delivers?|highlights|earnings|releases?|final)\b", body, re.I))
        if has_cue and not retro and not body.rstrip().endswith(":"):
            # a press-release headline ("... AND PROVIDES 2026 GUIDANCE", "Raises FY27 revenue guidance by $200M") is not
            # the heading of a guidance section: what follows it is usually the results summary
            if _HEADLINE_VERB.search(body) or re.match(r"(?:and|&|with|as|while)\b", body, re.I):
                return ""
        if has_cue and not retro:
            return "guide"
        if _TERM_HEAD.search(body) or (has_cue and retro):
            return "term"
        return ""
    # short action sentence: "The Company updates its fiscal 2026 guidance."
    if len(body.split()) <= 22 and re.search(rf"\b(?:{_ACT_DIR}|{_ACT_KEEP})\b", body, re.I) and re.search(rf"\b{_CUE_NOUN}\b", body, re.I) \
            and not re.search(r"[$%]", body) and body.rstrip().endswith("."):
        return "guide"
    return ""


def _title_like(t):
    w = [x for x in re.findall(r"[A-Za-z][A-Za-z'&.-]*", t) if x.lower() not in ("a", "an", "and", "as", "at", "by", "for", "in", "of", "on", "or", "the", "to", "with")]
    return len(t) < 110 and len(w) >= 2 and sum(1 for x in w if x[0].isupper()) >= 0.6 * len(w)


class Doc:
    """One exhibit: original text, a same-length working copy and per-line structure."""

    def __init__(self, raw):
        self.raw = raw
        t = _norm(raw)
        # bullets / footnote numbers that sit in their own table cell: "-<TAB>text", "1<TAB>text"
        t = re.sub(r"(?m)^([-*o\u2022\u25cf\u25aa\u25e6]|\(?\d{1,2}\)?|\(?[a-z]\))\t(?=\S)", lambda m: m.group(1) + " ", t)
        raw_lines = t.split("\n")
        # ---- re-join hard-wrapped prose (newline -> space keeps offsets) ----
        n_wrap = 0
        for a, b in zip(raw_lines, raw_lines[1:]):
            if a and b and "\t" not in a and "\t" not in b and a.rstrip()[-1:] not in ".!?:;\"" and b[:1].islower() and len(a) > 40:
                n_wrap += 1
        wrapped = n_wrap >= 8
        chars = list(t)
        pos = 0
        for k in range(len(raw_lines) - 1):
            a, b = raw_lines[k], raw_lines[k + 1]
            pos += len(a)
            join = False
            if a.strip() and b.strip() and "\t" not in a and "\t" not in b and not _BULLET_RE.match(b) and a.rstrip()[-1:] not in ".!?:":
                if b[:1].islower() and len(a) >= 25 and (wrapped or not _title_like(a)):
                    join = True
                elif len(a) >= 100 and len(b) >= 40:
                    join = True
                elif wrapped and len(a) >= 40 and not re.fullmatch(r"[\s$\d.,%()a-zA-Z-]{0,45}", b):
                    join = True
                elif wrapped and len(a) >= 40 and len(b) >= 40:
                    join = True
            if join:
                chars[pos] = " "
            pos += 1
        self.text = "".join(chars)
        self.masked = _mask_footnotes(self.text)
        self.lines = []
        off = 0
        for i, ln in enumerate(self.masked.split("\n")):
            L = Line()
            L.i, L.start, L.text = i, off, ln
            L.raw = self.text[off:off + len(ln)]
            L.blank = not ln.strip()
            L.tab = "\t" in ln
            L.bullet = bool(_BULLET_RE.match(ln)) and not L.tab
            L.heading = (not L.blank) and (not L.tab) and _is_heading(ln.strip())
            L.kind = ""
            L.g = None
            L.parent = None
            L.proj = None
            L.old = False
            off += len(ln) + 1
            self.lines.append(L)
        # ---- nested bullets: a second-level bullet is read in the light of the bullet above it ----
        last_top = None
        for L in self.lines:
            if L.blank:
                continue
            if not L.bullet:
                last_top = None
                continue
            ch = L.text.lstrip()[:1]
            if ch in "\u2022\u25cf":
                last_top = L.i
            elif last_top is not None:
                L.parent = last_top
        # ---- guidance blocks ----
        state, prose = None, 0
        nonblank = [L for L in self.lines if not L.blank]
        nxt = {a.i: b for a, b in zip(nonblank, nonblank[1:])}
        zone_end = next((L.i for L in nonblank if not L.tab and len(L.text) >= 200), 0)
        zone_end = min(zone_end, 60)
        for L in self.lines:
            if L.blank:
                L.g = state
                continue
            L.kind = _classify_line(L)
            if L.kind == "guide" and L.i < zone_end and not L.text.rstrip().endswith(":"):
                L.kind = ""
            if L.kind == "term" and L.i in nxt and not L.bullet:
                # a row label of a table ("Performance Margin", "Segment margin") is not a section heading:
                # it is directly followed by its value cells
                first = nxt[L.i].text.split("\t")[0].strip()
                if nxt[L.i].i - L.i <= 2 and parse_cell(first) is not None:
                    L.kind = ""
            if L.kind == "term" and state is not None and _RECON_SUB.fullmatch(L.text.strip()) and re.search(r"\breconcil", self.lines[state].text, re.I):
                L.kind = ""  # "Non-GAAP diluted EPS reconciliation:" inside a reconciliation of the guidance itself
            if not L.tab and _PROJECTED.fullmatch(L.text.strip()):
                above = [M for M in nonblank if L.i - 6 <= M.i < L.i][-4:]
                m = _DATE_RE.search(re.sub(r"\s+", " ", " ".join(M.text for M in above)))
                if m and re.search(r"\b(?:years?|quarters?|months|weeks)\s+end(?:ed|ing)\b", " ".join(M.text for M in above), re.I) and re.search(r"\byears?\s+end", " ".join(M.text for M in above), re.I):
                    try:
                        L.proj, L.kind = _dt.date(int(m.group("y")), _MONTHS[m.group("mon").lower()], int(m.group("d"))), "guide"
                    except ValueError:
                        pass
            if L.kind == "guide":
                state, prose = L.i, 0
            elif L.kind == "term":
                state = None
            elif state is not None:
                if L.i - state > 75:
                    state = None
                elif not L.tab and not L.bullet and len(L.text) > 220 and not _CUE_STRONG.search(L.text):
                    prose += 1
                    if prose > 3:
                        state = None
            L.g = state


_OLD_HEAD = re.compile(r"\b(?:prior|previous(?:ly)?|earlier|original(?:ly)?|old|former)\s+(?:[\w'-]+[\s-]+){0,5}?(?:guidance|outlook|forecasts?|targets?|expectations|ranges?|estimates?|guide)\b|"
                       r"^\W*(?:prior|previous(?:ly)?|old|former|original)(?:\s+(?:issued|provided|announced))?\W*$|\b(?:last|prior|previous)\s+(?:fiscal\s+)?year\b|\b(?:guidance|outlook)\s*[-:(]\s*(?:prior|previous)\b", re.I)
_NEW_HEAD = re.compile(r"\b(?:updat\w+|current\w*|revis\w+|new|latest|rais\w+|lower\w*|increas\w+|narrow\w+|reaffirm\w*|reiterat\w*|maintain\w*|chang\w+|compar\w+|versus|vs\.?|against|than|from|relative)\b", re.I)
_DATED_HEAD = re.compile(rf"(?:\b(?:guidance|outlook|forecast)\b[^.]{{0,30}}?(?:\bas\s+of|\bissued|\bprovided|\bgiven|\bdated|\bpublished|\bon|\()\s*(?:on\s+)?(?={_MON}\b|\d{{1,2}}/)|^\W*as\s+of\s+(?={_MON}\b|\d{{1,2}}/)|"
                         rf"^\W*(?={_MON}\.?\s+(?:\d{{1,2}},?\s+)?20\d\d\s+(?:guidance|outlook|forecast)\b))", re.I)


def _is_old_heading(t, cal):
    """"Previous guidance:", "Prior Outlook (July 28, 2026)", "Guidance as of July 28, 2026" (three months ago): what follows has been replaced."""
    if re.search(r"[$%]|^\W*\(|\bin\s+(?:parenthes[ei]s|brackets)\b", t, re.I):
        return False  # a remark that carries a figure, or the rest of a wrapped bullet
    if _OLD_HEAD.search(t) and not _NEW_HEAD.search(t):
        return True
    m = _DATED_HEAD.search(t)
    if m and cal.filed is not None:
        d = _parse_any_date(t[m.end():])
        if d is not None and (cal.filed - d).days > 20:
            return not re.search(r"\b(?:updat\w+|rais\w+|revis\w+|chang\w+|rates?|currenc\w+)\b", t, re.I)
    return False


def _mark_old(doc, cal):
    """Flag the lines that stand under the heading of an earlier guidance.  A heading that is one of several stacked column
    headings ("October 2026 Guidance" / "July 2026 Guidance") is not such a heading."""
    nb = [L for L in doc.lines if not L.blank]
    old, since = False, 0

    def header(L):
        return None if L.tab or len(L.text) > 70 else classify_header(L.text.strip())

    for k, L in enumerate(nb):
        t = L.text.strip()
        short = not L.tab and not L.bullet and len(t) < 160
        if short and (L.kind == "guide" or L.heading or t.endswith(":")):
            if _is_old_heading(t, cal):
                near = []
                for step in (-1, 1):
                    j = k + step
                    while 0 <= j < len(nb) and abs(j - k) <= 4:
                        h = header(nb[j])
                        if h is None:
                            break
                        near.append(h)
                        j += step
                since = -1
                old = not any((h.type == "rev" and h.val == "cur") or h.type in ("date", "other") or (h.type == "rev" and h.val == "prev" and h.period is not None) for h in near)
            elif (L.kind in ("guide", "term") and not (parse_label(t) and k + 1 < len(nb) and parse_cell(nb[k + 1].text.split("\t")[0].strip()) is not None)) or _NEW_HEAD.search(t):
                old = False
        elif old and since and not L.tab and not L.bullet and len(t) > 220:
            old = False  # running text again
        since += 1
        L.old = old


_CLOSING = re.compile(r"\bsubject\s+to\s+(?:the\s+)?(?:completion|finalization|finalisation|customary|audit|review|closing)\b|\bclosing\s+procedures\b|\bunaudited\b", re.I)


def _printed_in(text, metric, v):
    """Does the text state this very amount as a result ("diluted earnings per share were $4.05")?"""
    for m in re.finditer(r"\b(?:was|were|of|totaled|to)\s+(?:a\s+record\s+)?(?=\$)", text):
        for x in find_values(text[m.end():m.end() + 40])[:1]:
            if x.kind == "money" and x.form == "point" and x.low is not None and abs(x.low * (x.scale or 1) - v.low * (v.scale or 1)) <= 0.0005 * abs(v.low * (v.scale or 1)) and \
                    re.search(r"\b(?:was|were|totaled|grew|rose|increased|decreased|declined)\b[^.]{0,40}$", text[max(0, m.start() - 60):m.end()]):
                return True
    return False


_PRELIM = re.compile(r"\bpreliminary\b[^.\n]{0,70}\b(?:results|financial|revenues?|sales|unaudited|information|estimates)\b|\b(?:select|certain)\s+preliminary\b", re.I)


def _is_preliminary(text):
    lines = [ln for ln in text.split("\n") if ln.strip() and "\t" not in ln][:14]
    return any(_PRELIM.search(ln) and not re.search(r"\bpreliminary\s+(?:\w+\s+){0,3}(?:outlook|guidance|20\d\d)\b", ln, re.I) for ln in lines)


_PLAIN_DOLLAR = re.compile(r"\b(?:in|are|expressed|stated|reported|presented|denominated)\s+(?:\w+\s+){0,4}?(?P<c>Canadian|Australian|New\s+Zealand|Singapore|Hong\s+Kong|New\s+Taiwan)\s+(?:\(\w+\)\s+)?dollars|"
                           r"\b(?:figures|amounts|results|dollars|numbers|information)\s+(?:\w+\s+){0,4}?in\s+(?:millions\s+of\s+)?(?P<d>C\$|CAD|Cdn\$|CDN|A\$|AUD)(?!\w)", re.I)


def _plain_dollar(text):
    """The currency a plain "$" stands for: US dollars unless the release says its amounts are in another country's dollars."""
    if re.search(r"\b(?:in|are|expressed|stated|reported|presented)\s+(?:\w+\s+){0,4}?(?:U\.?S\.?|United\s+States)\s+dollars", text, re.I):
        return "USD"
    m = _PLAIN_DOLLAR.search(text)
    if not m:
        return "USD"
    w = (m.group("c") or m.group("d")).lower()
    return {"can": "CAD", "c$": "CAD", "cad": "CAD", "cdn": "CAD", "aus": "AUD", "a$": "AUD", "aud": "AUD", "new": "NZD", "sin": "SGD", "hon": "HKD"}.get(w[:3] if w not in ("c$", "a$") else w, "USD") \
        if not w.startswith("new taiwan") and not w.startswith("new\ttaiwan") else "TWD"


_ABBR = re.compile(r"(?:\b(?i:approx|adj|vs|inc|corp|co|ltd|no|etc|mr|ms|dr|jr|sr|st|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec|fig|est|excl|incl|u\.s|u\.k|e\.g|i\.e)|\b[A-Z])\.$")


def _scoping_text(t):
    """True for a short heading that names something other than the company, a period or guidance (a segment, a brand)."""
    t = _clean_label(t)
    w = t.split()
    if not (1 <= len(w) <= 5) or len(t) > 60 or re.search(r"[$%\d]", t) or t.endswith((".", ":", ";", ",")):
        return False
    if _GUIDE_HEAD.search(t) or _TERM_HEAD.search(t) or find_periods(t, bare_year=True):
        return False
    if re.search(r"\b(?:consolidated|total|company|companywide|overall|enterprise|summary|financial|gaap|non-gaap|metric|metrics|unaudited|adjusted|reported)\b", t, re.I):
        return False
    if parse_label(t) or classify_header(t) or _modifier_label(t):
        return False
    return bool(re.search(r"[A-Za-z]{3}", t))


def _scope_line(doc, i):
    """The sub-heading a bullet line sits under, if that sub-heading narrows the subject (else None)."""
    for k in range(i - 1, max(-1, i - 25), -1):
        L = doc.lines[k]
        if L.blank or L.bullet:
            continue
        if L.tab or L.kind:
            return None
        return L if (L.heading and _scoping_text(L.text)) else None
    return None


def split_sentences(s):
    """[(start, end)] spans of sentences / bullet fragments inside one line."""
    cuts = [0]
    for m in re.finditer(r"(?<=[.!?])[\"')\]]*\s+(?=[\"'(\[]?[A-Z\u2022])|\s+[\u2022\u25cf\u25aa\u25e6]\s+", s):
        left = s[:m.start()]
        if left.endswith(".") and _ABBR.search(left[-8:]):
            continue
        cuts.append(m.end())
    cuts.append(len(s))
    return [(a, b) for a, b in zip(cuts, cuts[1:]) if s[a:b].strip()]


# =====================================================================================================
# 7. Prose reader
# =====================================================================================================
# a comparison base named between the metric and its value: "sales growth, versus the prior year period, to be ..."
_CMP_GAP = re.compile(r",?\s*\b(?:(?:as\s+)?compared\s+(?:to|with)|versus|vs\.?|over)\s+(?:the\s+)?(?:(?:same\s+)?(?:prior|previous|last)[\s-]+(?:fiscal\s+)?year(?:'s)?"
                      r"(?:[\s-]+(?:period|quarter))?|(?:same\s+)?period\s+(?:a\s+year\s+ago|last\s+year)|(?:(?:the\s+)?full[\s-]+year\s+|fiscal\s+(?:year\s+)?)?20\d\d)\b,?", re.I)


def _gap_ok(gap, periods_in_gap, after_cue=False):
    g = list(gap)
    for a, b in periods_in_gap:
        for k in range(max(0, a), min(len(g), b)):
            g[k] = " "
    g = "".join(g)
    g = re.sub(r"\b(?:non-gaap|gaap|adjusted|reported)\s*:", " ", g, flags=re.I)
    g = re.sub(rf"\b(?:ending|ended)\s+{_MON}\.?\s+\d{{1,2}},?\s+20\d\d", " ", g, flags=re.I)
    g = _BASIS_PHRASE.sub(" ", g)
    g = _CMP_GAP.sub(" ", g)
    for tok in re.findall(r"[A-Za-z][A-Za-z./'-]*|\d[\d.,]*|[^\sA-Za-z\d]", g):
        tl = tok.lower().rstrip(".")
        if tl in _GAP_OK or (after_cue and tl in _GAP_OK_AFTER_CUE):
            continue
        if tok in ",:()'\"-~>=<\u2265\u2264":
            continue
        return False
    return True


def _excerpt(doc, a, b, lo=None, hi=None):
    """Verbatim text of the original between offsets, at most 300 characters, keeping [lo, hi) inside."""
    if b - a > 300 and lo is not None:
        a = max(a, min(lo, hi - 300))
        b = min(b, a + 300)
    return doc.raw[a:min(b, a + 300)].strip()


def _action_from_text(txt):
    t = txt.lower()
    if re.search(r"\b(?:rais(?:e|es|ed|ing)|increas(?:es|ed|ing)|lift(?:s|ed|ing)|boost(?:s|ed|ing))\b", t):
        return "raised"
    if re.search(r"\b(?:lower(?:s|ed|ing)|reduc(?:es|ed|ing)|cut(?:s|ting))\b", t):
        return "lowered"
    if re.search(r"\b(?:reaffirm|reiterat|maintain|confirm)\w*|\bunchanged\b|\bcontinues?\s+to\s+expect\b|\bstill\s+expect", t):
        return "reaffirmed"
    if re.search(r"\b(?:narrow|tighten)\w*", t):
        return "narrowed"
    if re.search(r"\b(?:initiat|introduc|establish)\w*", t):
        return "initiated"
    if re.search(r"\b(?:updat|revis)\w*|\bnow\s+expect|\bnow\s+anticipat|\bnow\s+(?:see|project)", t):
        return "updated"
    return None


def _action_from_numbers(low, high, plow, phigh, form):
    if plow is None and phigh is None:
        return None
    a0 = plow if plow is not None else phigh
    a1 = phigh if phigh is not None else plow
    b0 = low if low is not None else high
    b1 = high if high is not None else low
    eps = 1e-9
    if form == "floor" and plow is not None and phigh is not None and low >= phigh - eps:
        return "raised"  # "approximately 5%" has become "at least 5%"
    if abs(a0 - b0) < eps and abs(a1 - b1) < eps:
        return "reaffirmed"
    if b0 >= a0 - eps and b1 >= a1 - eps:
        return "raised"
    if b0 <= a0 + eps and b1 <= a1 + eps:
        return "lowered"
    if b0 > a0 and b1 < a1:
        return "narrowed"
    return "updated"


class _Ctx:
    def __init__(self, doc, cal, hints):
        self.doc, self.cal, self.hints = doc, cal, hints
        self.items = []
        self.ex = 0
        self.parts = set()


def detect_reported_revenue(text):
    """Total revenue just reported, in millions, read from the top of the release: (quarter, year), either may be None.
    Used only as a yardstick: revenue guidance an order of magnitude away from it is a segment or a typo."""
    head = text
    m = re.search(r"\n===== EX-", text[10:])
    if m:
        head = text[:m.start() + 10]
    n = 0
    rq = ry = None
    for ln in _mask_footnotes(head).split("\n"):
        if not ln.strip() or "\t" in ln:
            continue
        n += 1
        if n > 70 or (rq is not None):
            break
        if "$" not in ln:
            continue
        for a, b in split_sentences(ln):
            s = ln[a:b]
            if len(s) > 700:
                continue
            vals = [v for v in find_values(s) if v.kind == "money" and v.scale and v.form in ("point",)]
            if not vals:
                continue
            pers = [p for p in find_periods(s) if p.kind in ("q", "y", "mq")]
            for men in find_mentions(s):
                if men.metric != "revenue" or men.growth or men.cue:
                    continue
                if _CUE_STRONG.search(s[:men.start]):
                    continue
                v = next((x for x in vals if x.start >= men.end), None)
                if v is None or v.start - men.end > 75:
                    continue
                gap = s[men.end:v.start]
                if "$" in gap or re.search(r"[.;]\s", gap) or _CUE_STRONG.search(gap):
                    continue
                if not re.search(r"\b(?:of|was|were|totaled|to|at|reached)\s*(?:a\s+record\s+)?$|:\s*$", gap, re.I):
                    continue
                near = [p for p in pers if (p.end <= men.start and men.start - p.end <= 60) or (men.end <= p.start and p.end <= v.start)
                        or (p.start >= v.end and p.start - v.end <= 30)]
                near.sort(key=lambda p: min(abs(men.start - p.end), abs(p.start - v.end)))
                kind = None
                if near:
                    kind = "y" if near[0].kind == "y" else "q"
                elif re.search(r"\b(?:nine|six|twelve)[\s-]+months|year[\s-]to[\s-]date|\bytd\b", s, re.I):
                    kind = None
                elif re.search(r"quarter", s, re.I):
                    kind = "q"
                x = v.low * v.scale / 1e6
                if x < 1 or kind is None:
                    continue
                if kind == "q" and rq is None:
                    rq = x
                elif kind == "y" and ry is None:
                    ry = x
    return rq, ry


def _make_item(ctx, metric, basis, per, val, unit_scale_default=None, growth=False, sign=1, src="prose", cue=0, sentence="",
               action=None, prev=None, period_strength=0, growth_base=None, notes=None):
    """Turn (metric, value, resolved period) into an output item, or None when the value cannot be that metric."""
    h, q, fy, explicit, pend = per
    if val.vague or val.mid or val.desc:
        return None
    low, high, form = val.low, val.high, val.form
    if val.kind == "money":
        if metric == "eps":
            if val.scale is not None or val.currency != "USD" and False:
                return None
            for x in (low, high):
                if x is not None and not (-200 < x < 1000):
                    return None
            if not (val.decimals or val.per_share):
                return None
            unit = "per_share"
        else:
            sc = val.scale or unit_scale_default
            if sc is None:
                return None
            low = None if low is None else low * sc / 1e6
            high = None if high is None else high * sc / 1e6
            for x in (low, high):
                if x is not None and x < 1:
                    return None
            rq, ry = getattr(ctx.cal, "reported_revenue", None) or (None, None)
            x = low if low is not None else high
            if rq:
                lo_b, hi_b = (0.33, 3.0) if h == "quarter" else (1.5, 12.0)
                if not (lo_b * rq <= x <= hi_b * rq):
                    return None  # an order of magnitude away from the quarter just reported: a segment, not the company
            elif ry:
                lo_b, hi_b = (0.08, 0.75) if h == "quarter" else (0.4, 3.0)
                if not (lo_b * ry <= x <= hi_b * ry):
                    return None
            elif getattr(ctx.cal, "table_revenue", None):
                rt = ctx.cal.table_revenue
                lo_b, hi_b = (0.12, 4.0) if h == "quarter" else (0.5, 16.0)
                if not (lo_b * rt <= x <= hi_b * rt):
                    return None
            unit = "millions"
    else:
        if val.ratio or not growth:
            return None
        unit = "pct_growth"
        if sign < 0:
            low, high = (None if high is None else -high), (None if low is None else -low)
            if form == "floor":
                form = "ceiling"
            elif form == "ceiling":
                form = "floor"
        for x in (low, high):
            if x is not None and not (-95 <= x <= 400):
                return None
    plow = phigh = None
    if prev is not None and prev.kind == val.kind and not prev.vague:
        plow, phigh = prev.low, prev.high
        if prev.kind == "money" and unit == "millions":
            sc = prev.scale or val.scale or unit_scale_default
            if sc is None:
                plow = phigh = None
            else:
                plow = None if plow is None else plow * sc / 1e6
                phigh = None if phigh is None else phigh * sc / 1e6
        elif prev.kind == "money" and prev.scale is not None:
            plow = phigh = None
    act = _action_from_numbers(low, high, plow, phigh, form) or action
    if act is None:
        act = "initiated" if (h == "quarter" and ctx.cal.known and (fy * 4 + q) == (ctx.cal.fy * 4 + ctx.cal.q + 1)) else "unknown"
    conf = 0.50 + cue + period_strength
    if form == "range":
        conf += 0.03
    if plow is not None or phigh is not None:
        conf += 0.04

    def r(x):
        return None if x is None else round(float(x), 4)
    return {"metric": metric, "basis": basis, "horizon": h, "period": Calendar.label(h, q, fy), "periodEnd": pend, "form": form, "unit": unit,
            "low": r(low), "high": r(high), "growthBase": growth_base if unit == "pct_growth" else None,
            "currency": ctx.cal.dollar if val.currency == "USD" and not val.us else val.currency,
            "action": act, "prevLow": r(plow), "prevHigh": r(phigh), "sentence": sentence, "confidence": round(min(conf, 0.99), 3),
            "_src": src, "_notes": notes or [], "_bare": src == "table" or cue <= 0.10}


def _valid_periods(cal, periods):
    out = []
    for p in periods:
        r = cal.resolve(p)
        if r:
            out.append((p, r))
    return out


_LONG_HEAD = re.compile(r"\b(?:long(?:er)?[\s-](?:term|range)|medium[\s-]term|mid[\s-]term|multi[\s-]year|(?:three|four|five)[\s-]year|20\d\d\s*(?:-|to|through)\s*(?:20)?\d\d\b(?![/.-]\d)|"
                        r"(?:through|by)\s+(?:fiscal\s+|FY\s?)?20\d\d|CAGR|(?:financial|growth|strategic|value[\s-]creation|operating)\s+(?:framework|model|algorithm|ambitions?)|algorithm|planning\s+(?:horizon|period)|"
                        r"over\s+(?:the\s+)?(?:time|cycle)|mid-?cycle|aspirations?|and\s+beyond|beyond\s+20\d\d|(?:targets?|goals?)\s+set\b|investor\s+day)", re.I)


def _context_period(ctx, li, limit=40, allow_bare=True):
    """Nearest line above li (inside the same guidance block) that names exactly one period still open for
    guidance. -> (resolved, explicit date, strength) or None."""
    doc, cal = ctx.doc, ctx.cal
    if not cal.known:
        return None  # without the release's calendar a period borrowed from another line cannot be checked
    g = doc.lines[li].g
    head = None  # the period named by the heading of the block, when it is a single one
    if g is not None and g != li:
        hp = [(p, cal.resolve(p)) for p in find_periods(doc.lines[g].text, bare_year=True) if not p.comparator]
        hp = [(p, r) for p, r in hp if r]
        if len({r[:3] for _, r in hp}) == 1:
            p, r = max(hp, key=lambda x: (x[1][3], x[0].date != "bare"))
            head = (r, 0.05 if p.date == "bare" else (0.08 if r[3] else 0.03))
    lo = max(0, li - limit)
    if g is not None:
        lo = max(lo, g - 2)
    seen_prose = 0
    for k in range(li - 1, lo - 1, -1):
        L = doc.lines[k]
        if L.blank:
            continue
        if L.kind == "term":
            return None
        t = L.text
        if len(t) > 700:
            continue
        if (L.heading or L.kind == "guide") and len(t) < 160 and _LONG_HEAD.search(t):
            return None  # "Medium-Term Targets (2026-2029)"
        if L.tab and any(isinstance(parse_cell(c), dict) and not parse_cell(c).get("na") for c in t.split("\t")[1:]):
            continue  # a row with its own figures ("Q4 2026 revenue | ...") says nothing about the next row
        ps = find_periods(t, bare_year=allow_bare and (L.heading or L.kind == "guide" or len(t) < 160))
        if not L.tab and not L.bullet and L.heading and L.kind != "guide" and len(t) < 90 and _SO_FAR.search(t) and not re.search(r"[$%]", t) and classify_header(t) is None and _other_header(t) is None:
            return None  # "Year-to-date 2026": what has been achieved so far
        if not ps:
            continue
        ps_nc = [p for p in ps if not p.comparator]
        vp = _valid_periods(cal, ps_nc)
        if not vp and not L.tab and not L.bullet and (L.heading or L.kind == "guide" or t.rstrip().endswith(":")) and not re.search(r"[$%]", t) and len(t) < 200 and ps and \
                (any(p.kind == "half" for p in ps_nc) or t.rstrip().endswith(":") or (k > 0 and L.heading and len(t) < 90)):
            return None  # "Second Half 2026:", "The 2025 base-year figures are:", "Third Quarter 2026"
        if cal.q == 4 and vp and all(r[0] == "year" and not r[3] for _, r in vp):
            return None  # "Full Year ..." in a fourth-quarter release is as likely the year just ended
        if not vp:
            # a line that only talks about past periods: keep looking, but not through long result paragraphs
            if not L.heading and L.kind != "guide" and len(t) > 200:
                seen_prose += 1
                if seen_prose > 2:
                    return None
            continue
        keys = {r[:3] for _, r in vp}
        if len(keys) > 1:
            # heading naming a quarter and a year ("Q4 and FY 2026 guidance"): ambiguous for a single value
            return None
        p, r = max(vp, key=lambda x: (x[1][3], x[0].date != "bare"))
        for pp, rr in vp:
            if pp.date not in (None, "bare"):
                p = pp
        strength = 0.08 if r[3] else 0.03
        if p.date == "bare":
            strength = 0.05
        if L.kind != "guide" and not L.heading and not L.tab:
            strength -= 0.02
        if head is not None and head[0][:3] == r[:3]:
            strength = max(strength, head[1])
        elif head is not None and L.bullet and L.kind != "guide" and k != g:
            return None  # the bullet above speaks of another period than the heading: which of the two applies here is not clear
        return r, (p.date if p.date not in (None, "bare") else None), strength
    return None


_COORD = re.compile(r"\s*(?:and|&|/|,|or)\s*(?:(?:the|its|our|for|in)\s+)*", re.I)


def _sentence_period(ctx, s, men_start, men_end, val_end, gap_span, vals=()):
    """Period for a candidate from its own sentence. -> ('ok', resolved, date, strength) | ('none',) | ('bad',)"""
    cal = ctx.cal
    ps = find_periods(s, bare_year=True)
    if not ps:
        return ("none",)
    in_gap = [p for p in ps if gap_span[0] <= p.start and p.end <= gap_span[1] or (men_start <= p.start and p.end <= men_end)]
    in_gap = [p for p in in_gap if not p.comparator]
    after = None
    for p in ps:
        if p.start >= val_end and p.start - val_end <= 60:
            between = s[val_end:p.start]
            if re.fullmatch(r"(?:['\"]?\s*per\s+(?:diluted\s+|common\s+)?share)?['\"]?\s*,?\s*(?:for|in|during|of)\s+(?:the\s+|its\s+|our\s+)?", between, re.I):
                after = p
            break
    # "...5% to 6% organic growth in the fourth quarter; ... and adjusted EPS of ...": a period placed after a number
    # ("in the fourth quarter;") belongs to what precedes it, not to the next metric
    before = [p for p in ps if p.end <= men_start and not (
        re.search(r"[\d%]\S*\s+(?:[A-Za-z-]+\s+){0,4}(?:in|for|during)\s+(?:the\s+)?$", s[max(0, p.start - 70):p.start]) and
        re.match(r"\s*(?:[;,.)]|$|and\b|with\b)", s[p.end:p.end + 6]))]
    chosen = None
    if in_gap:
        chosen = in_gap[-1]
    elif after is not None:
        chosen = after
    elif before:
        nc = [p for p in before if not p.comparator]
        if nc:
            chosen = nc[-1]
            ck = cal.resolve(chosen)
            for p in nc[:-1]:
                r0 = cal.resolve(p)
                if p is nc[-2] and _COORD.fullmatch(s[p.end:chosen.start]) and (r0 or (0,))[:3] != (ck or (0,))[:3]:
                    return ("bad",)  # "for the fourth quarter and full year 2026, ...": the figure may belong to either
                if r0 and ck and r0[:3] != ck[:3] and any(chosen.end <= v.start and v.end <= men_start for v in vals):
                    return ("bad",)  # "for Q4, revenue of $1.3B, bringing full-year revenue to $5.0B, and EPS of ...": which of the two?
            # "...fourth-quarter and full-year 2026 guidance. For the full year...": take the nearest one
    if chosen is None:
        return ("none",)
    if chosen.kind == "half":
        return ("bad",)
    r = cal.resolve(chosen)
    if r is None:
        # an explicit period that is already reported (or not resolvable): this is not guidance we can date
        if chosen.comparator:
            return ("none",)
        return ("bad",)
    if cal.q == 4 and not r[3] and chosen.kind == "y" and (cal.prelim or any(p.kind == "q" and p.q == 4 and p.fy in (None, cal.fy) and not p.comparator for p in ps)):
        return ("bad",)  # next to the quarter just ended, "the full year" is the year just ended
    strength = 0.12 if r[3] else 0.06
    return ("ok", r, chosen.date if chosen.date not in (None, "bare") else None, strength)


_FROM_TO = re.compile(r"\s*(?:per\s+share\s*)?['\"]?\s*,?\s*to\s+(?:now\s+)?(?:be\s+)?['\"]?\s*(?:at\s+least\s+|approximately\s+|about\s+|between\s+|(?:a\s+|the\s+)?(?:(?:new|revised|updated)\s+)?range\s+of\s+)?['\"]?\s*", re.I)
_BY_TO = re.compile(r"\s*(?:at\s+the\s+mid-?point\s*)?,?\s*to\s+(?:be\s+)?(?:now\s+)?(?:in\s+(?:the|a)\s+range\s+(?:of|from)\s+|between\s+|approximately\s+|about\s+|at\s+least\s+|(?:a\s+)?range\s+of\s+)?['\"]?\s*", re.I)
_PREV_AFTER = re.compile(r"['\"]?\s*(?:per\s+(?:diluted\s+)?share\s*)?['\"]?\s*(?:,?\s*(?:as\s+)?(?:compared\s+(?:to|with)|versus|vs\.?|over)\s+(?:the\s+)?(?:(?:full[\s-]+year|fiscal(?:\s+year)?)\s+)?20\d\d)?"
                         r"\s*,?\s*\(?\s*(?:which\s+is\s+)?(?:(?P<dir>up|down|an\s+increase|a\s+decrease|increased|raised|lowered|reduced|revised)\s+)?"
                         r"(?:(?P<conn>from|versus|vs\.?|compared\s+(?:to|with)|as\s+compared\s+(?:to|with))\s+)?(?:the\s+|its\s+|our\s+|an?\s+)?"
                         r"(?P<pw>previous(?:ly)?|prior|earlier|original)?\s*(?:expected\s+|expectation\s+of\s+)?"
                         r"(?P<gw>guidance|expectation|estimate|outlook|range|forecast|projection|guide)?\s*(?:range\s+)?(?:(?:was\s+|for\s+)?(?:of\s+)?|:\s*)"
                         r"['\"]?\s*(?:at\s+least\s+|approximately\s+|about\s+|~\s*|between\s+|up\s+|growth\s+of\s+)?['\"]?\s*$", re.I)
_ACT_AFTER = re.compile(r"[^.;]{0,90}?\b(?:(?P<up>higher|above|up|increase)|(?P<down>lower|below|down|decrease))\b[^.;]{0,30}?\b(?:than|from|versus|vs\.?)?\s*(?:the\s+|our\s+|its\s+)?(?:prior|previous|earlier|former)\s+"
                        r"(?:guidance|outlook|range|forecast|expectations?|estimate)", re.I)
_ANNEX = re.compile(r"['\"]?\s*(?:per\s+share\s*)?,?\s*(?:or\s+)?(?:(?:representing|reflecting|implying|which\s+represents|equating\s+to|equal\s+to)\s+)?"
                    r"(?:(?:an?\s+)?(?P<w1>increase|growth|decrease|decline)\s+of\s+|(?P<w2>up|down)\s+|to\s+(?P<w3>grow|increase|decline|decrease)\s+(?:by\s+)?|"
                    r"(?:y/y|year[\s-]over[\s-]year)\s+growth\s+of\s+)?(?:between\s+|approximately\s+|about\s+|at\s+least\s+)?$", re.I)


def _attached_period(s, pos, periods):
    """The period phrase hooked onto a value that ends at pos: "... $0.51 to $0.55 for Q3"."""
    for p in periods:
        if p.start >= pos:
            if re.fullmatch(r"(?:['\"]?\s*per\s+(?:diluted\s+|common\s+)?share)?['\"]?\s*,?\s*(?:for|in|during)\s+(?:the\s+|its\s+|our\s+)?(?:full\s+)?", s[pos:p.start], re.I):
                return p
            return None
    return None


_WHOLE = re.compile(r"\b(?:total|consolidated|company)\b", re.I)
_OR_PER_SHARE = re.compile(r"\s*,?\s*\(?\s*(?:or|equivalent\s+to|equal\s+to|equating\s+to|which\s+(?:is|equals|equates\s+to|translates\s+(?:in)?to))\s+(?:an?\s+)?(?:(?:diluted\s+)?(?:EPS|earnings)\s+of\s+)?"
                           r"(?:(?:in\s+)?(?:the|a)?\s*range\s+of\s+|between\s+|approximately\s+|about\s+|at\s+least\s+|~)?", re.I)
_BARE_GAP = re.compile(r"\s*(?::|of|to|to\s+be|at|is|are|-|growth\s+of|to\s+grow|to\s+increase|to\s+decline|to\s+decrease|to\s+be\s+up|to\s+be\s+down|up|down)?\s*(?:of\s+|by\s+)?"
                       r"(?:(?:non-gaap|gaap|adjusted|reported)\s*:\s*)?(?:(?:approximately|approx\.?|about|around|roughly|at\s+least|between)\s+|"
                       r"in\s+(?:the|a)\s+range\s+(?:of\s+(?:approximately\s+|about\s+|around\s+)?|around\s+|between\s+|from\s+)?|~|>\s?=?\s*|\u2265\s*)?['\"]?\s*", re.I)
_SECOND_LEAD = re.compile(r"\s*(?:(?:y/y|yoy|year[\s-]over[\s-]year|growth)\s*)?[,;]?\s*(?:and\s+|with\s+|including\s+|reflecting\s+|representing\s+|which\s+(?:includes|reflects)\s+)+(?:an?\s+|its\s+|our\s+)?", re.I)
_LEAD_WORDS = re.compile(r"\b(?:for|in|during|the|our|its|we|now|company|company's|consolidated|total|updated|revised|current|new|guidance|outlook|an?|of|on|as)\b", re.I)
_OLD_WORDS = re.compile(r"\b(?:prior|previous(?:ly)?|earlier|original(?:ly)?|initial(?:ly)?|last|former|old)\b", re.I)


def _lead_in_ok(lead):
    """Words between the start of a bullet and its metric that do not narrow the subject: a period, "on a GAAP basis,", "the company's"."""
    if len(lead) > 90 or _OLD_WORDS.search(lead):
        return False
    t = _BASIS_PHRASE.sub(" ", lead)
    for p in reversed(find_periods(t, bare_year=True)):
        t = t[:p.start] + " " + t[p.end:]
    t = _LEAD_WORDS.sub(" ", t)
    return not re.search(r"[A-Za-z0-9$%]", t)


# tags that say which of two values is which: "... in constant currency and ... in USD", "... on a reported basis and ... on an organic basis"
_TAG = re.compile(r"\s*,?\s*(?:(?P<cc>(?:in|at|on\s+an?)\s+constant[\s-]currency(?:\s+basis)?|in\s+cc|on\s+a\s+currency[\s-]neutral\s+basis)"
                  r"|(?P<usd>in\s+(?:USD|U\.?S\.?\s+dollars?))"
                  r"|(?P<gaap>on\s+an?\s+(?:as[\s-])?(?:reported|gaap)\s+basis|as\s+reported)"
                  r"|(?P<adj>on\s+an?\s+(?:organic|adjusted|non-gaap|comparable|core|operational)\s+basis|organically))(?![\w-])", re.I)
_TAG_BOTH = re.compile(r"\s*,?\s*(?:both\s+)?(?:in\s+constant[\s-]currency\s+and\s+(?:in\s+)?(?:USD|U\.?S\.?\s+dollars)|in\s+(?:USD|U\.?S\.?\s+dollars)\s+and\s+(?:in\s+)?constant[\s-]currency|"
                       r"(?:as\s+reported|on\s+a\s+reported\s+basis)\s+and\s+(?:in|on\s+a)\s+constant[\s-]currency(?:\s+basis)?)(?!\w)", re.I)
_TAG_GLUE = re.compile(r"\s*,?\s*(?:(?:and|or|but)\s+)?(?:(?:to\s+)?(?:(?P<up>up|grow(?:th)?|increase)|(?P<down>down|decline|decrease))\s+)?(?:(?:of|by|to|in|a|the|range|between|from|approximately|about|around)\s+)*", re.I)


def _tag(s, pos):
    m = _TAG.match(s, pos)
    return (m.lastgroup, m.end()) if m else (None, pos)


# what a value is limited to when the limit follows it: "... of 8% in its Cloud segment", "... 9% in China"
_SCOPE_AFTER = re.compile(r"\s*,?\s*(?:per\s+share\s*)?(?:y/y|yoy|year[\s-]over[\s-]year|growth|annual(?:ly)?|increase)?\s*(?:compared\s+(?:to|with)\s+20\d\d\s*)?"
                          r"(?:in|for|from|within|across|at)\s+(?:(?:our|its|the|their|this|that)\s+)?"
                          r"(?:(?:(?!constant\b|the\b|our\b|fiscal\b|full\b|continuing\b|all\b|quarter\b|year\b)[\w&.'/-]+\s+){0,4}?(?:segments?|divisions?|business(?:es)?(?!\s+as)|business\s+units?|units?|brands?|regions?|categor(?:y|ies)|"
                          r"portfolios?|franchises?|products?|geograph(?:y|ies)|subsidiar(?:y|ies)|joint\s+ventures?|acquisitions?|customers?|subscriptions?|services)\b"
                          r"|(?:the\s+)?(?:u\.s\.|us\b|united\s+states|north\s+america|south\s+america|americas|latin\s+america|europe|emea|china|greater\s+china|asia|apac|asia[\s-]pacific|japan|india|"
                          r"canada|mexico|brazil|germany|united\s+kingdom|international(?:ly)?|emerging\s+markets|developed\s+markets))", re.I)
# a part of the company that earns the revenue: "the acquired business is expected to contribute revenue of ..."
_PART_EARNS = re.compile(r"\b(?:acquisitions?|acquired|acquiring|transactions?|merger|divest\w*|joint\s+ventures?|partnerships?|contracts?|agreements?|programs?|launch(?:es)?|products?|brands?|"
                         r"segments?|divisions?|units?|subsidiar(?:y|ies)|extra\s+week|53rd\s+week|additional\s+week)\b[^.;]{0,60}?\b(?:contribut\w*|generat\w*|add(?:s|ed|ing)?|deliver\w*|produc(?:e|es|ing)|"
                         r"provid(?:e|es|ing)|bring\w*|account\w*|represent\w*|yield\w*)\b[^.;]{0,60}$", re.I)
_OTHERS = re.compile(r"\b(?:industry|markets?|customers?|clients?|peers|competitors?|economists?)\s+(?:expects?|anticipates?|forecasts?|projects?|estimates?|to\s+(?:grow|decline|be|see)|is\s+expected|are\s+expected|will)\b", re.I)
_EFFECT = r"(?:headwinds?|tailwinds?|impacts?|benefits?|drag|effects?|pressures?|contributions?|accretion|dilution|hit|charges?|costs?|upside|downside|risks?)"
_EFFECT_ON = re.compile(rf"\b{_EFFECT}\s+(?:to|on|of|in|for|from)\s+(?:(?:the|our|its|total|company|gaap|non-gaap|adjusted|diluted|reported)\s+)*$", re.I)
_CHANGE_IN = re.compile(r"\b(?:increases?|decreases?|reductions?|declines?|improvements?|changes?|growth|gains?|rise|drop)\s+(?:in|to|of)\s+(?:(?:the|our|its|total|company|gaap|non-gaap|adjusted|diluted|reported|net)\s+)*$", re.I)
_STEP_GAP = re.compile(r"\b(?:increase|decrease|grow|decline|improve|rise|fall|drop|up|down|higher|lower|growth)\s+(?:by\s+|of\s+)?(?:approximately\s+|about\s+|around\s+|at\s+least\s+|between\s+|~\s*)?$", re.I)
_AND_TO = re.compile(r"\b(?:and|or)\s+(?:to|on)\s+(?:(?:the|our|its)\s+)?$", re.I)
_SUPPOSE = re.compile(r"^\W*(?:if|had|were)\b|\b(?:downside|upside|base|bear|bull|stress|hypothetical|illustrative|severe|adverse)[\s-]+(?:case|scenario)\b|\bscenarios?\b|\bpro[\s-]?forma\b|"
                      r"\b(?:hypothetical|illustrative)\b", re.I)
_END_OF_RANGE = re.compile(r"\b(?:low|lower|high|higher|upper|top|bottom)(?:er|est)?[\s-]*(?:end|half|bound|limit)\b|\bmid-?point\b|\bmid[\s-]range\b", re.I)


def _active_past(pre, m, doc_month):
    """Is this cue somebody's earlier expectation? "In July, we expected ...", "the company had projected ...", "our outlook in July was ..."."""
    w = m.group(0).lower()
    before, after = pre[max(0, m.start() - 40):m.start()], pre[m.end():m.end() + 40]
    if w in ("expected", "anticipated", "projected", "estimated", "forecasted", "targeted") and re.search(r"\b(?:we|company|management|it|they)\s+(?:had\s+)?(?:previously\s+|originally\s+|initially\s+)?$", before, re.I):
        return True
    if re.fullmatch(_CUE_NOUN, w):
        mm = re.match(rf"\s*,?\s*(?:\w+\s+){{0,3}}?(?:in|from|on|as\s+of|dated|issued|provided|given)\s+(?:late\s+|early\s+|mid-?)?(?P<mon>{_MON})\b", after, re.I)
        if mm and doc_month and _MONTHS[mm.group("mon").lower()] != doc_month:
            return True
    return False


# ---- the words in front of a metric: who guides, and what exactly ----
_OWN_VERB = (r"(?:reports?|reported|announces?|announced|delivers?|posts?|releases?|provides?|raises?|updates?|achieves?|exceeds?|grows?|increases?|reaffirms?|affirms?|records?|beats?|"
             r"issues?|declares?|accelerates?|completes?|surpass(?:es)?|tops?|narrows?|lowers?|maintains?|initiates?|today|has\s+today)")


def _own_names(text):
    """Words of the company's own name, read off the headline, the dateline, the listing line and the web address."""
    lines = [ln for ln in text.split("\n") if ln.strip() and "\t" not in ln][:60]
    top = "\n".join(lines)
    out = set()

    def add(t):
        for w in re.findall(r"[A-Za-z0-9][\w&.'-]*", t):
            w = re.sub(r"'s$", "", w.lower()).strip(".,'-")
            if len(w) > 1:
                out.add(w)
    for ln in lines[:30]:
        if ln.rstrip().endswith(".") and len(ln) > 60:
            continue  # a sentence, not a headline
        m = re.match(rf"\W*(.{{2,60}}?),?\s+(?:today\s+)?{_OWN_VERB}\b", ln, re.I)
        if m and len(m.group(1).split()) <= 6 and all(w[0].isupper() or w[0].isdigit() or w.lower() in ("and", "of", "&", "the", "de", "e.l.f") for w in re.findall(r"[\w&][\w&.'-]*", m.group(1))) \
                and not re.search(r"\b(?:quarter|year|revenues?|sales|earnings|EPS|growth|income|first|second|third|fourth|record|strong|fiscal|20\d\d|we|our|it|this|management|company)\b", m.group(1), re.I):
            add(m.group(1))
    for m in re.finditer(r"([A-Z][\w&.,'\- ]{1,60}?)\s*\(\s*(?:the\s+)?[\"']?(?:NYSE|NASDAQ|Nasdaq|Cboe|TSX|Company|ticker)", top):
        add(" ".join(m.group(1).split()[-6:]))
        break  # the first one; a later one may be somebody else's
    for m in re.finditer(r"(?:NYSE|NASDAQ|Nasdaq)(?:\s+\w+)?\s*:\s*([A-Z.]{1,6})", top):
        add(m.group(1))
        break
    for m in re.finditer(r"([A-Z][\w&.,'\- ]{1,50}?)\s*(?:\([^)]{0,80}\)\s*)*,?\s+(?:today|has\s+today)\s+(?:announced|reported|released|issued|provided)", top):
        add(" ".join(m.group(1).split()[-6:]))
    for m in re.finditer(r"(?m)^\s*(?:about|ABOUT|About)\s+([A-Z][\w&.,'\- ]{1,50}?)\s*(?::|$)", text):
        add(m.group(1))
    for m in re.finditer(r"([A-Z][\w&.'-]*(?:\s+(?:&\s+)?[A-Z][\w&.'-]*){0,4}),?\s+(?:Inc|Corp|Corporation|Company|Co|plc|PLC|Ltd|Limited|N\.V|S\.A|Incorporated|LLC|L\.P)\b", "\n".join(lines[:40])):
        add(m.group(1))
        break
    for m in re.finditer(r"\b[Aa]ttributable\s+to\s+(?!the\b)([A-Z][\w&.'-]*)", text):
        add(m.group(1))
        break
    for m in re.finditer(r"\b(?:www\.|investors?\.|ir\.|https?://(?:www\.|investors?\.|ir\.)?)([a-z0-9-]{2,30})\.(?:com|net|org|co|gov)\b", text, re.I):
        out.add(m.group(1).lower())
    # the boilerplate names the speaker, too, often by the short name the text uses: "ABC undertakes no obligation to update ..."
    for m in re.finditer(r"\b([A-Z][\w&-]*(?:\.[A-Za-z])*)\s+(?:(?:specifically|expressly)\s+)?(?:undertakes|assumes|disclaims|does\s+not\s+(?:undertake|assume|intend)|has\s+no\s+(?:obligation|duty))\b", text):
        add(m.group(1))
    for m in re.finditer(r"\b([A-Z][\w&-]*)\s+(?:uses|believes|presents|supplements)\s+(?:that\s+)?(?:these|the|its|certain)?\s*(?:\w+\s+){0,2}non-GAAP", text):
        add(m.group(1))
    return out - {"and", "of", "the", "for", "in", "segment", "business", "division", "it", "we", "this", "company", "management"}


_FUNC = set("""the a an our its their this that these those all both of for in on to at by as and or & we us it they now also still currently continue continues continuing continued further again
 therefore accordingly company company's companies corporation firm enterprise management management's board directors team leadership group total consolidated worldwide global overall full fiscal
 financial annual quarterly updated revised new current latest guidance outlook forecast forecasts target targets projection projections expectation expectations estimate estimates estimated
 range ranges midpoint mid-point approximately about around roughly business top-line topline line top non-gaap gaap adjusted reported organic diluted net core comparable underlying
 operational constant currency currency-neutral calendar cc basis ending ended next upcoming coming what results performance year-over-year y/y yoy eps revenue revenues sales earnings per share income growth non u.s following""".split())
_GOVERN = re.compile(r"(?:expect(?:s|ed|ing)?|anticipat(?:e|es|ed|ing)|forecast(?:s|ed|ing)?|project(?:s|ed|ing)?|estimat(?:e|es|ed|ing)|sees?|seeing|target(?:s|ed|ing)?|guid(?:e|es|ing)|call(?:s|ing)|"
                     r"assum(?:e|es|ing)|impl(?:y|ies|ying)|reflect(?:s|ing)?|is|are|be|remains?|gives?|giving|sets?|setting|announc(?:e|es|ed|ing)|plans?|will|affirm(?:s|ed|ing)?|offer(?:s|ing)?|"
                     r"shar(?:es|ing)|outlin(?:e|es|ed|ing)|publish(?:es|ed|ing)?|support(?:s|ing)?|underpin(?:s|ning)?|embed(?:s|ded)?|following|adjust(?:s|ed|ing)?)", re.I)
_MAKE = re.compile(r"(?:deliver|generate|achieve|report|record|post|produce|realize|have|see|earn)", re.I)
_NOT_THIS = re.compile(r"(?:\b(?:not|never|cannot|unable|fail\w*|previously|originally|initially|earlier|had|instead\s+of|rather\s+than|without|before|prior\s+to|until)|n't)\s+(?:\w+\s+){0,2}$", re.I)
_STILL = re.compile(r"\b(?:reaffirm|reiterat|maintain|confirm|affirm|continu)\w*\b", re.I)
_EARLIER = re.compile(rf"\b(?:last|previous|prior)\s+(?:quarter|month)\b(?!'s)|\b(?:weeks|months|days|quarters?)\s+ago\b|\bat\s+the\s+(?:beginning|start|outset)\s+of\b|\b(?:coming|heading|going)\s+into\s+the\b|"
                      rf"\bentering\s+the\b|\buntil\s+(?:now|today|recently)\b|\bwhen\s+(?:we|it|the\s+company)\b", re.I)
_EARLIER_MONTH = re.compile(rf"^\W*(?:back\s+)?(?:in|on|since|from)\s+(?:late\s+|early\s+|mid-)?(?P<mon>{_MON})\b\.?(?!\s+quarter)", re.I)
_GONE = re.compile(r"\boff\s+the\s+table\b|\b(?:is|are|being|been)\s+replaced\b|\boutdated\b|\bobsolete\b|\bno\s+longer\b|\bwithdr[ae]w\w*|\brescind\w*|\bretract\w*|\bsuspen(?:d|sion)\w*|\bunder\s+review\b|\bnot\s+(?:be\s+)?rel(?:y|ied)\b|\bsuperseded\b|\breplaced\s+by\b|"
                   r"\bdiscontinu(?:ed|ing)\b(?!\s+operations)|\bdid\s+not\s+(?:contemplate|include|assume|reflect|anticipate)\b|\b(?:excluded|assumed|included)\s+(?:no|the|a|an)\b", re.I)
_LEAD_FUNC = set("""addition light view response recognition connection terms summary closing exchange foreign rates rate time today date strong strength momentum demand execution progress trends visibility
 environment conditions uncertainty backdrop assumptions year-to-date modeling purposes reference beginning result macroeconomic economic market perspective remaining impact continuing operations
 closed ending ended ahead well order line conjunction level current reasons moving looking point planning bottom whole previous prior earlier macro geopolitical inflationary challenging uncertain dynamic volatile
 solid continued ongoing robust healthy dollars overall stated announced issued provided""".split())
_OTHER_LEAD = re.compile(r"^\W*(?:and\s+|but\s+|with\s+)?(?P<w>for|in|at|within|across|excluding|outside|among|absent|without|on|under|from|ex|before|according\s+to|per)\b", re.I)
_FX_ONLY = re.compile(r"^\W*(?:and\s+)?excluding\s+(?:the\s+)?(?:(?:impacts?|effects?)\s+of\s+)?(?:(?:changes|fluctuations|movements)\s+in\s+)?(?:foreign\s+)?(?:currency|exchange|fx)\b", re.I)


def _known_word(w, own):
    tl = w.lower().strip("().,\"'*")
    if not tl or re.fullmatch(r"f?q[1-4]['-]?(?:fy)?'?\d{0,4}|[1-4]q['-]?\d{2,4}|fy['-]?\d{2,4}e?|5[23](?:-week)?|weeks?", tl) or tl in _FUNC or tl in _REV_MOD or tl in _EPS_MOD or _is_period_tok(tl) or re.fullmatch(r"[\d.,/]+(?:st|nd|rd|th)?", tl):
        return True
    base = re.sub(r"'s?$", "", tl)
    if base in _FUNC or base in own:
        return True
    return "-" in tl and all(p in _FUNC or p in own or _is_period_tok(p) or p.isdigit() or p in _EPS_MOD for p in tl.split("-") if p) and not re.search(r"\d-week", tl)


def _governor(s, men, vals, body0, own):
    """Walk back from the metric to the word that governs it. -> ("start" | "list" | "verb", position) or None when that
    word makes the figure something else ("expected to lower EPS ...", "missed its EPS guidance ...", "compares to the outlook for ...")."""
    noun = men.cue
    toks = [(m.group(0), m.start()) for m in _TOK.finditer(s, body0, men.start)]
    spans = [(v.start, v.end) for v in vals if v.end <= men.start]
    for t, a in reversed(toks):
        if any(x <= a < y for x, y in spans) or t in ",;:." or t[-1] == "," or (t == "-" and s[a - 1:a] in ("", " ")):
            return ("list", a)
        if not (t[0].isalnum()):
            continue
        tl = t.lower().rstrip(".")
        if tl == "with":
            # ", with EPS of ..." goes on with the list; "a company with revenue of ..." describes the noun in front of it
            pm = re.search(r"([\w'.-]+|,)\s*$", s[body0:a])
            if any(y <= a and not s[y:a].strip() for _, y in spans):
                return ("list", a)  # "... of $5.0 billion with EPS of ..."
            if pm is not None and pm.group(1).lower() in ("comfortable", "consistent"):
                continue
            if pm is None or pm.group(1) == "," or pm.group(1)[-1:] in ",)" or _is_period_tok(pm.group(1).lower()) or pm.group(1).lower() in ("growth", "performance", "results"):
                return ("list", a)
            return None
        if tl in ("while", "that", "where", "well"):
            return ("list", a)
        if tl in ("as", "on", "after", "following", "upon", "amid", "despite", "before", "without"):
            if tl == "as" and re.search(r"\bwell\s+$", s[:a], re.I):
                return ("list", a)
            if not (tl == "on" and re.match(r"on\s+an?\b[^,;]{0,40}\bbasis\b", s[a:], re.I)):
                return None  # "raises its outlook on EPS of $1.10"
            continue
        if re.fullmatch(r"expected|projected|anticipated|estimated|forecasted", tl) and re.search(r"\b(?:with|has|have|had|of|an?|its|their|and)\s+$", s[:a], re.I):
            continue  # "a company with expected 2026 revenue of ...": whose, the words further left say
        if re.fullmatch(_CUE_NOUN, tl) or tl in ("range", "expectations", "estimate", "estimates"):
            noun = True
            if tl in ("forecast", "forecasts", "targets", "target", "estimates"):
                pw = re.search(r"([\w&'-]+)\.?\s+(?:now\s+)?$", s[body0:a])
                if pw and (re.fullmatch(r"company|we|management|it|inc|corp|corporation|co|plc|ltd", pw.group(1), re.I) or (pw.group(1).lower() in own and pw.group(1)[-2:] != "'s")):
                    return ("verb", a) if not _NOT_THIS.search(s[max(0, a - 40):a]) else None
            continue
        verb = None
        if tl in ("confident", "comfortable", "confidence") and noun:
            return ("verb", a) if not _NOT_THIS.search(s[max(0, a - 40):a]) else None
        if _MAKE.fullmatch(tl):
            m = re.search(r"\b(?:on\s+track|expect(?:s|ed)?|anticipat(?:es?|ed)|project(?:s|ed)?|forecast(?:s|ed)?|estimat(?:es?|ed)|plans?)\s+(?:that\s+it\s+will\s+|to\s+)(?:now\s+|still\s+)?$", s[:a], re.I)
            if m:
                return ("verb", m.start()) if not _NOT_THIS.search(s[max(0, m.start() - 40):m.start()]) else None
            return None
        if re.fullmatch(_ACT_DIR, tl) or tl in ("lower", "reduce", "cut", "raise", "increase", "lift", "boost", "trim", "trims", "trimmed", "hike", "hikes"):
            verb = "dir"
        elif re.fullmatch(_ACT_KEEP, tl):
            verb = "keep"
        elif _GOVERN.fullmatch(tl) and tl != "following":
            verb = "cue"
        if verb:
            if verb == "dir" and not noun:
                return None  # "expected to lower EPS $0.05": a step, not a level
            if _NOT_THIS.search(s[max(0, a - 40):a]):
                still = list(_STILL.finditer(s, max(body0, a - 70), a))
                if re.search(r"\bpreviously\s+$", s[:a], re.I) and still and not _NOT_THIS.search(s[max(0, still[-1].start() - 40):still[-1].start()]):
                    return ("verb", still[-1].start())  # "reaffirms its previously announced 2026 EPS guidance"
                return None
            if verb == "keep" and tl in ("provide", "provides") and re.search(r"\b(?:expected|anticipated|projected)\s+to\s+$", s[:a], re.I):
                m = re.search(r"\b(?:expected|anticipated|projected)\s+to\s+$", s[:a], re.I)
                return ("verb", m.start())
            return ("verb", a)
        if _known_word(t, own):
            continue
        return None
    return ("start", body0)


def _past_block(doc, cal, g):
    """Does the heading or introduction of a block name the year, and is it one that has already been reported?"""
    if g is None or doc.lines[g].tab or not cal.known or re.search(r"\b(?:based\s+on|compared|relative\s+to|versus|vs\.?|from)\b", doc.lines[g].text, re.I):
        return False
    ps = [p for p in find_periods(doc.lines[g].text, bare_year=True) if p.fy is not None and not p.comparator]
    return bool(ps) and all(cal.resolve(p) is None and p.fy <= cal.fy for p in ps)


def _subject_ok(s, pos, vals, body0, own):
    """Is it the company itself that expects / raises / guides? Looks at the words between the start of the clause and the verb at pos."""
    toks = [(m.group(0), m.start()) for m in _TOK.finditer(s, body0, pos)]
    spans = [(v.start, v.end) for v in vals if v.end <= pos]
    edge, found = None, False
    for t, a in reversed(toks):
        if any(x <= a < y for x, y in spans) or t in ",;:." or t[-1] == "," or (t == "-" and s[a - 1:a] in ("", " ")):
            edge = t[-1]
            break
        if not t[0].isalnum():
            continue
        tl = t.lower().rstrip(".")
        if tl in ("and", "while", "that", "which", "but", "as", "with"):
            edge = tl
            break
        if tl in ("is", "are", "has", "have", "been", "being", "am", "pleased", "confident", "proud", "well-positioned", "positioned", "able", "comfortable", "recently", "already", "hereby", "thus", "so", "today", "here") \
                or _GOVERN.fullmatch(tl) or re.fullmatch(_ACT_DIR, tl) or re.fullmatch(_ACT_KEEP, tl):
            continue
        found = True
        if not _known_word(t, own) and not (own == set() and t[0].isupper()):
            return False
        if t == "New" and "new" not in own and re.match(r"\s+(?P<w>[A-Z][\w&.-]*)", s[a + 3:]) and \
                re.sub(r"'s?$", "", re.match(r"\s+(?P<w>[A-Z][\w&.'-]*)", s[a + 3:]).group("w").lower()) in own:
            return False  # "New Corvane expects ...": the company as it will be after a separation
    words = [w for w in re.findall(r"[A-Za-z0-9][\w&.'-]*", s[body0:pos])]
    said = re.search(r"\b(?:[Aa]s|[Aa]ccording\s+to|[Pp]er)\s+([A-Z][\w&.'-]*)|([A-Z][\w&.'-]*)\s+(?:said|announced|reported|noted|stated|indicated|disclosed)\b", s[body0:pos])
    if said and own and not _known_word(said.group(1) or said.group(2), own) and re.search(r"\b(?:it|they|which|that)\s+(?:now\s+|still\s+|also\s+)?$", s[body0:pos], re.I):
        return False  # "As Meridian announced, it expects ..."
    if own and edge == "and" and not found:
        mm = re.match(r"\W*((?:[A-Z][\w&.'-]*\s+){1,3})(?:reported|announced|said|stated|noted|posted|has|is|was|will|had|also|recently)\b", s[body0:])
        if mm and not any(_known_word(w, own) for w in mm.group(1).split()):
            return False  # "Meridian reported third-quarter results and expects ..."
    if own and edge == "," and not found and words:
        phrase = s[body0:pos].split(",")[0]
        if not re.match(r"\W*(?:for|in|at|on|with|based|reflecting|given|including|assuming|as|to|by|from|looking|turning|due|because|despite|although|while|following|after)\b", phrase, re.I) and \
                not re.search(rf"\b(?:{_CUE_VERB}|{_ACT_DIR}|{_ACT_KEEP}|is|are|has|have|was|were)\b", phrase, re.I) and \
                not all(_known_word(w, own) for w in re.findall(r"[A-Za-z0-9][\w&.'-]*", phrase)) and s[body0:pos].count(",") >= 2:
            return False  # "Corvane's largest customer, Meridian, expects ..."
    if edge in (",", "which"):
        # nothing but a relative clause in front of the verb: "Meridian, in which we hold a 40% stake, expects ..."
        first = re.match(r"\W*([A-Za-z0-9][\w&.'-]*)", s[body0:])
        if first and first.group(1)[0].isupper() and not _known_word(first.group(1), own) and own and \
                re.match(r"\W*[A-Z0-9][\w&.'-]*(?:\s+[A-Z][\w&.'-]*){0,3}\s*,", s[body0:]) and not re.match(
                r"\W*(?:Additionally|Moreover|Furthermore|However|Finally|Looking|Based|Reflecting|Given|Including|Assuming|Turning|Overall|Therefore|Accordingly|Today|Consequently|Meanwhile|Importantly|As|With|For|In|At|On|To)\b", s[body0:]):
            return False
    return True


def _lead_scope_ok(s, pos, vals, body0, own, eps=False):
    """False when a lead-in narrows the subject: "In Aerospace, we expect ...", "Excluding fuel, ...", "Cloud: revenue ...", "On a 52-week basis, ..."."""
    first_val = min([v.start for v in vals if v.start >= body0] or [pos])
    head = s[body0:min(pos, first_val)]
    m = re.match(r"\W*([^:,;$%]{1,60}?)(?::\s|\s+-\s)", head)
    if m and not re.search(rf"\b(?:{_CUE_VERB})\b", m.group(1), re.I):
        if not all(_known_word(w, own) or re.fullmatch(rf"{_ACT_DIR}|{_ACT_KEEP}", w, re.I) or w.lower() in ("key", "metrics", "summary", "quarter's", "profit", "profitability", "line", "is", "are", "follows", "below", "highlights", "includes") for w in re.findall(r"[A-Za-z0-9][\w&.'/-]*", m.group(1))):
            return False
    start = body0
    last_val = max([v.end for v in vals if v.end <= pos] or [body0])
    for part, segs in ((0, re.split(r"[,;:]\s", s[start:min(pos, first_val)])), (1, re.split(r"[,;:]\s", s[last_val:pos])[-1:] if last_val > body0 else [])):
        for seg in segs:
            mm = _OTHER_LEAD.match(seg)
            if not mm:
                continue
            if mm.group("w").lower() == "excluding" or mm.group("w").lower() == "ex":
                if not _FX_ONLY.match(seg) and not (eps and re.match(r"^\W*excluding\s+(?:the\s+)?(?:(?:impacts?|effects?)\s+of\s+)?(?:specified|special|certain|one-time|non-recurring|unusual|these|such|those|restructuring|"
                                                                     r"amortization|acquisition-related|non-cash|discrete)\b", seg, re.I)):
                    return False
                continue
            if mm.group("w").lower() in ("without", "absent", "before", "outside"):
                return False  # "Before tariffs, ...": what would be, not what is expected
            cut = re.search(rf"\b(?:{_CUE_VERB}|{_ACT_DIR}|{_ACT_KEEP}|we|we're|our)\b", seg[mm.end():], re.I)
            body = seg[mm.end():mm.end() + cut.start()] if cut and not re.match(r"\s*our\b", seg[mm.end():], re.I) else seg[mm.end():]
            if mm.group("w").lower() in ("in", "for", "at", "within", "across") and re.match(r"\s*our\b", seg[mm.end():], re.I):
                cut = re.search(rf"\b(?:{_CUE_VERB}|{_ACT_DIR}|{_ACT_KEEP}|we|we're)\b", body, re.I)
                body = body[:cut.start()] if cut else body
            body = re.sub(r"\bU\.?S\.?\s+dollars\b", " ", body, flags=re.I)
            if any(not _known_word(w, own) and re.sub(r"'s$", "", w.lower().strip(".'")) not in _LEAD_FUNC for w in re.findall(r"[A-Za-z0-9][\w&.'/-]*", body)):
                return False
    return True


# ---- the words behind a value: what it is limited to, or measured against ----
_FROM_PART = re.compile(r"\s*(?:per\s+(?:diluted\s+)?share)?\s*,?\s*(?:(?:all\s+)?(?:related|relating|attributable|tied|linked|due)\s+to|(?:associated|in\s+connection)\s+with|(?:resulting|arising|stemming|coming|generated|derived)\s+(?:from|by)|"
                        r"from\s+(?!(?:the\s+|our\s+|its\s+|a\s+|an\s+)?(?:\d|[$+\u20ac\u00a3-]|prior|previous|earlier|initial|original|former|old|mid-?point|range|continuing|a\s+year|last|year|fiscal|FY|full|Q[1-4]|first|second|third|fourth|same|between|approximately|about|around|up|down|at|low|high|flat|"
                        r"comparable|reported|adjusted|non-gaap|gaap|base|quarter|current|expected|foreign|currency|growth|just|guidance|outlook|January|February|March|April|May|June|July|August|September|October|November|December)\b))", re.I)
_EX_PART = re.compile(r"\s*(?:per\s+(?:diluted\s+)?share)?\s*(?:y/y|yoy|year[\s-]over[\s-]year|growth)?\s*,?\s*(?:(?:and|but|or)\s+)?(?:excluding|excl\.?|ex-|net\s+of|before|on\s+a\s+(?:comparable\s+)?(?:52|53)-?\s?week|on\s+a\s+(?:two|three|2|3)-year|"
                      r"on\s+a\s+(?:same-store|like-for-like|pro\s+forma)|adjusted\s+for)\b", re.I)
_EX_OK = re.compile(r"^\W*(?:excluding|excl\.?|ex-)\s*(?:the\s+)?(?:(?:impacts?|effects?)\s+(?:of|from)\s+)?(?:(?:changes|fluctuations|movements)\s+in\s+)?(?:foreign\s+)?(?:currency|exchange|fx)\b", re.I)
_WEEK53 = re.compile(r"\b(?:52|fifty-two)[\s-]week\s+(?:basis|comparable|comparison)|\b(?:excluding|without|ex|removing|absent)\s+(?:the\s+)?(?:(?:impacts?|effects?|benefits?)\s+(?:of|from)\s+)?(?:the\s+)?(?:53rd|fifty-third|extra|additional)\s+week|\bcomparable\s+(?:52|53)", re.I)
_AFTER_IN = re.compile(r"\s*(?:per\s+(?:diluted\s+)?share)?\s*(?:y/y|yoy|year[\s-]over[\s-]year|growth)?\s*(?:in|for|at|within|across)\s+(?:the\s+|our\s+|its\s+)?(?P<w>[A-Z][\w&.'-]*)")
_AFTER_NOT = re.compile(r"\s*(?:per\s+(?:diluted\s+)?share)?\s*(?:y/y|yoy|year[\s-]over[\s-]year|growth)?\s*(?:(?:that\s+)?(?:was\s+|were\s+|we\s+|it\s+)?(?:earned|reported|achieved|recorded|delivered|posted|generated|realized)\b|"
                        r"(?:per|in\s+each|each|every|a)\s+(?:quarter|year|month)\b|(?:points?\s+)?(?:faster|slower|ahead)\b|(?:above|below|better\s+than|worse\s+than|higher\s+than|lower\s+than|over)\s+(?:the\s+|our\s+)?(?:\w+\s+)?(?:market|industry|sector|peers?|gdp|category|inflation)\b|"
                        r"(?:in|of|for|from|as)\s+(?:(?!(?:the|fiscal|full|first|second|third|fourth|calendar|quarter|year)\b)[\w-]+\s+){0,3}(?:charges?|costs?|expenses?|dilution|accretion|benefits?|gains?|losses|impacts?|headwinds?|tailwinds?|synerg\w+|savings|refunds?|amortization)\b)", re.I)
_AGAINST = re.compile(r"\s*(?:per\s+(?:diluted\s+)?share)?\s*(?:y/y|yoy|year[\s-]over[\s-]year|growth|increase|decline|decrease|higher|lower|sales\s+growth|revenue\s+growth)?\s*,?\s*(?:as\s+)?"
                      r"(?:compared\s+(?:to|with)|versus|vs\.?|over|from|relative\s+to|against|above|on\s+top\s+of)\s+", re.I)


_TAIL_CUT = re.compile(r"[,;:.()\"]|\s(?:and|while|with(?!\s+respect)|which|reflecting|including|includes|excluding|driven|representing|or|as(?!\s+a\s+result)|due|primarily|led|compared|"
                       r"versus|vs\.?|up|down|an?\s+(?:increase|decrease|decline)|growth\s+of|respectively|plus|assuming|based|at\s+the\s+mid|from|which|that|per\s+(?:diluted\s+)?share|"
                       r"after|before|subject|given|despite|to\s+reflect|compares?|over\s+(?:our|the|its|20\d\d|fiscal|prior|last))\b|$", re.I)
_TAIL_PROSE = set("""for in the full fiscal year quarter period of to be range midpoint constant currency cc usd dollars year-over-year y/y yoy growth increase decline decrease organic organically reported on a an basis gaap
 non-gaap adjusted comparable approximately respectively total this next ending ended points percent billion million is are expected projected anticipated forecast estimated compared prior last year's
 calendar its our current exchange rates annual approx about over continuing operations at local currencies neutral fx fx-neutral
 ex-currency lower higher company whole consolidated enterprise as-reported currency-neutral full-year reaffirmed raised lowered maintained updated narrowed reiterated increased confirmed unchanged affirmed initiated introduced issued provided now""".split())


def _prose_tail_ok(s, pos, own):
    """The words right behind a value in running text, up to the next comma or clause, may only say what the value is
    ("... in constant currency", "... for the full year"), never narrow it ("... overseas", "... via distributors", "... for restructuring")."""
    t = s[pos:pos + 120]
    m = re.match(r"\s*(?:per\s+(?:diluted\s+|common\s+)?share)?", t, re.I)
    t = " " + t[m.end():]
    c = _TAIL_CUT.search(t)
    seg = t[:c.start()] if c else t
    for w in re.findall(r"[A-Za-z][\w&.'/-]*", seg):
        wl = w.lower().strip(".'")
        if wl in _TAIL_PROSE or _is_period_tok(wl) or wl in own or re.fullmatch(r"u\.s|us\$", wl):
            continue
        return False
    return True


def _against_other(s, pos, per, cal):
    """Is the growth rate that ends at pos measured against something else than the same period a year earlier ("... compared to the third quarter", "... vs. 2019")?"""
    m = _AGAINST.match(s, pos)
    if not m:
        return False
    tail = s[m.end():m.end() + 70]
    tail = re.split(r"[;,(]|\.\s|\band\b", tail)[0]
    h, q, fy = per[0], per[1], per[2]
    if re.search(r"\b(?:just[\s-]completed|recently\s+completed|prior|previous|preceding|immediately)\s+(?:\w+\s+)?quarter|\b(?:prior|previous|last)\s+quarter|\bquarter\s+just\b|\bsequential", tail, re.I):
        return not re.search(r"\bprior[\s-]year\b|\byear[\s-]ago\b|\blast\s+year\b|\bquarter\s+(?:of\s+)?(?:last|the\s+prior|the\s+previous)\s+year", tail, re.I)
    for p in find_periods(tail, bare_year=True):
        if p.kind == "q":
            if h == "year" or p.q != q:
                return True
            if p.fy is not None and p.fy != int(fy) - 1 and p.fy != int(fy):
                return True
        elif p.kind == "mq" and h == "quarter" and cal.end is not None:
            idx = (fy * 4 + q) - (cal.fy * 4 + cal.q)
            tm = _add_months_end(cal.end - _dt.timedelta(days=10), 3 * idx).month
            if p.month != tm:
                return True
        elif p.kind == "half":
            return True
        elif p.kind == "y" and p.fy is not None and (p.fy < int(fy) - 1 or p.fy > int(fy)):
            return True
    return bool(re.search(r"\b(?:20\d\d|pre-pandemic|pre-covid)\s+(?:base|levels?)\b", tail, re.I)) and not re.search(rf"\b{int(fy) - 1}\b", tail)


_PAIR_GLUE = re.compile(r"\s*(?:per\s+(?:diluted\s+)?share\s*)?,?\s*and\s+(?:(?:of|between|approximately|about|around|to|a|the|in|range)\s+)*", re.I)


def _extract_respectively(ctx, L, a, b, vals):
    """Exactly two values for exactly two things: "GAAP and adjusted EPS of $1.10 to $1.20 and $1.40 to $1.50, respectively",
    "revenue and adjusted EPS to be $5.0 billion and $1.45, respectively".  Anything longer or less regular is left alone."""
    doc, cal = ctx.doc, ctx.cal
    s = L.text[a:b]
    base = L.start + a
    if len(re.findall(r"\brespectively\b", s, re.I)) != 1 or len(s) > 600 or _SUPPOSE.search(s) or _NEGATE.search(s) or _LONGTERM.search(s) or _OLD_WORDS.search(s):
        return []
    end = re.search(r"\brespectively\b", s, re.I).start()
    k = next((i for i, v in enumerate(vals) if v.start < end and re.fullmatch(r"\s*(?:per\s+(?:diluted\s+)?share\s*)?,?\s*", s[v.end:end], re.I)), None)
    if k is None or k == 0:
        return []
    v1, v2 = vals[k - 1], vals[k]
    if v2.lead < v1.end or not _PAIR_GLUE.fullmatch(s[v1.end:v2.lead]) or any(v.vague or v.mid or v.ratio or v.transition for v in (v1, v2)):
        return []
    if any(v.end <= v1.start for v in vals):
        return []  # a longer list, or figures that belong to something else
    mens = [m for m in find_mentions(s) if m.end <= v1.start and m.metric in ("eps", "revenue")]
    if not mens:
        return []
    last = mens[-1]
    gap = s[last.end:v1.lead]
    gper = [(p.start - last.end, p.end - last.end) for p in find_periods(s, bare_year=True) if last.end <= p.start and p.end <= v1.lead]
    if not _gap_ok(gap, gper, last.cue) or re.search(r"\b(?:was|were)\b", gap, re.I):
        return []
    if last.both and last.metric == "eps" and len(mens) == 1:
        order = re.findall(r"non-gaap|gaap|adjusted", s[max(0, last.start - 40):last.end], re.I)[-2:]
        what = [("eps", "gaap" if w.lower() == "gaap" else "adjusted", last) for w in order]
        first = last
    elif len(mens) == 2 and mens[0].metric != mens[1].metric and re.fullmatch(r"\s*,?\s*and\s+(?:its\s+|our\s+)?", s[mens[0].end:mens[1].start], re.I):
        what = [(m.metric, m.basis, m) for m in mens]
        first = mens[0]
    else:
        return []
    pre = s[:first.start]
    cue = None
    for m in reversed(list(_CUE_STRONG.finditer(pre + " " * 1))):
        if not _RETRO.search(pre[m.end():]) and not _RETRO_ATTACH.search(pre[max(0, m.start() - 60):m.start()]) and not _active_past(pre, m, cal.filed.month if cal.filed else None):
            cue = m
        break
    if cue is None and not re.search(r"\b(?:expected|projected|forecast(?:ed)?|anticipated|estimated)\b", gap, re.I) and not last.cue:
        return []
    if _RETRO_ATTACH.search(pre[-70:]) or _PART_EARNS.search(pre):
        return []
    body0 = len(s) - len(_BULLET_RE.sub("", s))
    if L.old or _EARLIER.search(pre) or _GONE.search(s) or _FROM_PART.match(s, end + len("respectively")) or _AFTER_NOT.match(s, end + len("respectively")) or _WEEK53.search(s) or \
            not _lead_scope_ok(s, first.start, vals, body0, cal.own) or (L.g is not None and L.g != L.i and _foreign_heading(doc.lines[L.g].text.strip(), cal.own, ctx.parts)):
        return []
    gov = _governor(s, first, vals, body0, cal.own) if cue is not None or last.cue else ("start", body0)
    if gov is None or not _subject_ok(s, gov[1] if gov[0] == "verb" else (cue.start() if cue is not None else first.start), vals, body0, cal.own):
        return []
    ps = [p for p in find_periods(s, bare_year=True) if not p.comparator]
    if any(p.kind == "half" for p in ps):
        return []
    keys = {(cal.resolve(p) or (None,))[:3] for p in ps}
    if len(keys) > 1 or (None,) in keys:
        return []
    if ps:
        p = max(ps, key=lambda x: (x.date not in (None, "bare"), x.fy is not None))
        rr = cal.resolve(p)
        per = (rr[0], rr[1], rr[2], rr[3], cal.period_end(rr[0], rr[1], rr[2], p.date if p.date not in (None, "bare") else None))
        strength = 0.12 if rr[3] else 0.06
    else:
        r = _context_period(ctx, L.i)
        if r is None:
            return []
        rr, d, strength = r
        per = (rr[0], rr[1], rr[2], rr[3], cal.period_end(rr[0], rr[1], rr[2], d))
    out = []
    for (metric, basis, men), v in zip(what, (v1, v2)):
        it = _make_item(ctx, metric, basis, per, v, growth=men.growth, src="prose", cue=0.16, period_strength=strength,
                        sentence=_excerpt(doc, base, base + len(s), base + first.start, base + v2.end), action=_action_from_text(pre + " " + gap))
        if it is None:
            return []  # the two figures do not fit the two things: read neither
        out.append(it)
    return out


def _extract_sentence(ctx, L, a, b, prev_items):
    doc, cal = ctx.doc, ctx.cal
    s = L.text[a:b]
    base = L.start + a
    if len(s) > 900:
        return []
    vals = find_values(s)
    if not vals or len(vals) > 14:
        return []
    if re.search(r"\brespectively\b", s, re.I):
        return _extract_respectively(ctx, L, a, b, vals)
    if re.search(r"\bbased\s+on\s+the\s+following\b", s, re.I):
        return []  # "guidance is based on the following FY26 figures: Net sales: ..., adjusted EPS: ..." are base-year actuals
    mens = find_mentions(s)
    out = []
    body0 = len(s) - len(_BULLET_RE.sub("", s))
    in_block = L.g is not None
    is_fragment = L.bullet or (len(L.text) < 220 and not L.tab)

    # ---- anaphoric EPS: "This outlook equates to a range of $2.15 to $2.25 per share" ----
    if prev_items and not L.old and not any(m.metric in ("eps",) for m in mens):
        m0 = re.match(r"\s*(?:This|That|The)\s+(?:outlook|guidance|range|forecast)\s+(?:equates|translates|corresponds|amounts)\s+to\s+(?:a\s+|an\s+)?(?:EPS\s+)?(?:range\s+of\s+)?", s, re.I)
        if m0:
            v = next((x for x in vals if x.start >= m0.end() - 1), None)
            pe = [it for it in prev_items if it["metric"] == "eps"]
            if v is not None and v.start - m0.end() <= 1 and v.per_share and v.kind == "money" and pe:
                ref = pe[-1]
                yr = int(ref["period"][-4:])
                per = (ref["horizon"], int(ref["period"][1]) if ref["horizon"] == "quarter" else 4, _CalYear(yr) if ref["period"].startswith("CY") else yr, True, ref["periodEnd"])
                it = _make_item(ctx, "eps", ref["basis"], per, v, src="prose", cue=0.16, period_strength=0.06,
                                sentence=_excerpt(doc, base, base + len(s), base + v.start, base + v.end), action=ref["action"])
                if it:
                    out.append(it)
            return out
    if not mens:
        return []
    sent_long = bool(_LONGTERM.search(s))
    sent_neg = bool(_NEGATE.search(s))
    used_vals = set()
    parent = doc.lines[L.parent] if L.parent is not None else None
    scope = _scope_line(doc, L.i) if (L.bullet and in_block) else None
    if _SUPPOSE.search(s[:400]):
        return out  # "if ...", "had the transaction closed ...", scenarios, pro forma figures
    doc_month = cal.filed.month if cal.filed else None
    inblock_end = None  # where the last item accepted on the strength of its bullet alone ends
    for mi, men in enumerate(mens):
        nxt_men = mens[mi + 1].start if mi + 1 < len(mens) else len(s)
        cand = None
        if scope is not None and men.metric == "revenue" and (men.start - body0) <= 14 and \
                not re.search(r"\b(?:total|consolidated|company)\b", s[men.start:men.end], re.I):
            continue  # "Data Center / \u2022Revenue of ..." : the bullet is about that sub-heading
        if men.metric == "revenue" and not re.search(r"\b(?:total|consolidated|company)\b", s[men.start:men.end], re.I) and \
                re.search(r"\b(?:for|in|within|at)\s+(?:our\s+|the\s+|its\s+)?(?:[\w&.'-]+\s+){1,4}(?:segment|division|business\s+unit)\b[^.;]*$", s[max(0, men.start - 140):men.start], re.I):
            continue  # "For our Cloud segment, we expect fourth quarter revenue of ..." 
        if parent is not None and parent.kind != "guide" and men.metric == "revenue" and \
                not re.search(r"\b(?:total|consolidated|company)\b", s[men.start:men.end], re.I):
            continue  # "revenue" in a sub-bullet is scoped by its parent bullet (e.g. an AI-infrastructure bullet)
        after = [v for v in vals if v.start >= men.end and id(v) not in used_vals]
        vfirst = False
        if after and after[0].start <= nxt_men and (not after[0].mid or re.search(r"\bby\s*(?:approximately\s+|about\s+)?$", s[men.end:after[0].start], re.I)):
            cand = after[0]
        # ---- value-first: "an expected 22-24% year-over-year increase in net sales", "5% to 6% organic growth" ----
        if cand is None or not _gap_ok(s[men.end:cand.start], [], men.cue):
            before = [v for v in vals if v.end <= men.start and v.kind == "pct" and id(v) not in used_vals]
            if before and men.metric == "revenue":
                v = before[-1]
                mid = s[v.end:men.start]
                lead_cue = re.search(r"\b(?:expected|expects?|anticipated|anticipates?|projected|projects|forecast(?:ed|s)?|targeted|targets)\s+(?:an?\s+)?(?:approximately\s+|about\s+)?$", s[:v.lead], re.I)
                if lead_cue and (re.fullmatch(r"\s*(?:y/y|yoy|year[\s-]over[\s-]year|annual)?\s*(?:(?P<w>increase|growth|rise|decline|decrease)\s+in\s+)(?:the\s+|its\s+|our\s+)?(?:fiscal\s+|full[\s-]year\s+)?", mid, re.I)
                                 or (men.growth and re.fullmatch(r"\s*(?:y/y|yoy|year[\s-]over[\s-]year)?\s*", mid, re.I))):
                    cand, vfirst = v, True
                    vf_cue = lead_cue
        if cand is None:
            # "5% to 6% organic growth in the fourth quarter" (no revenue noun)
            continue
        v = cand
        gap = s[men.end:v.start] if not vfirst else ""
        pre = s[:men.start] if not vfirst else s[:v.lead]
        gper = [(p.start - men.end, p.end - men.end) for p in find_periods(s, bare_year=True) if men.end <= p.start and p.end <= v.start] if not vfirst else []
        prev = None
        sign = 1
        anchor = v
        # ---- "guidance by $1.5 billion to be in the range of $21.0 to $22.0 billion": skip the increment ----
        grows_by = v.kind == "pct" and not men.cue and not re.search(rf"\b{_CUE_NOUN}\b", gap, re.I) and \
            bool(re.search(r"\b(?:grow|increase|rise|decline|decrease|fall|up|down|higher|lower|expand|improve)\s+by\s*(?:approximately\s+|about\s+|around\s+|~\s*)?$", gap, re.I))
        if not vfirst and not grows_by and re.search(r"\bby\s*(?:approximately\s+|about\s+)?$", gap, re.I):
            k = vals.index(v)
            if k + 1 < len(vals) and _BY_TO.fullmatch(s[v.end:vals[k + 1].start]) and vals[k + 1].start <= nxt_men:
                used_vals.add(id(v))
                gap = re.sub(r"\bby\s*(?:approximately\s+|about\s+)?$", "", gap, flags=re.I)
                v = anchor = vals[k + 1]
            else:
                continue
        # ---- "from $2.15 - $2.25 to $2.35 - $2.45" ----
        elif not vfirst and re.search(r"(?<!range\s)(?<!ranging\s)\bfrom\s*['\"]?\s*(?:at\s+least\s+|approximately\s+)?['\"]?\s*$", gap, re.I):
            k = vals.index(v)
            if not re.search(rf"\b(?:{_ACT_DIR}|{_ACT_KEEP}|adjust(?:s|ed|ing)?|chang(?:e|es|ed|ing)|mov(?:e|es|ed|ing)|improv(?:e|es|ed|ing)|rais\w*)\b", pre + " " + gap, re.I) and not men.cue:
                continue  # "expects EPS from $1.10 to $1.20" may be a range, "grow revenue from $1.1B to $1.2B" starts from last year
            if re.search(r"\b(?:grow|rise|climb|expand|declin|decreas|fall|drop)\w*\b", gap, re.I) or \
                    (re.search(r"\b(?:increas|improv)\w*\b", gap, re.I) and not men.cue and not re.search(rf"\b{_CUE_NOUN}\b", gap, re.I)):
                continue  # "EPS to increase from $2.10 to $2.30" starts from last year's figure
            if v.transition:
                pv = Val(v.kind, "point", v.transition[0], v.transition[0], v.scale, v.start, v.end, v.currency)
                nv = Val(v.kind, "point", v.transition[1], v.transition[1], v.scale, v.start, v.end, v.currency)
                nv.decimals = pv.decimals = v.decimals
                nv.per_share = v.per_share
                nv.ratio, nv.vague, nv.signed, nv.mid, nv.us = v.ratio, v.vague, v.signed, v.mid, v.us
                prev, v = pv, nv
            elif k + 1 < len(vals) and _FROM_TO.fullmatch(s[v.end:vals[k + 1].start]) and vals[k + 1].kind == v.kind:
                prev, v = v, vals[k + 1]
                anchor = v
                used_vals.add(id(prev))
            else:
                continue
            gap = re.sub(r"\bfrom\s*['\"]?\s*(?:at\s+least\s+|approximately\s+)?['\"]?\s*$", "", gap, flags=re.I)
        elif v.transition:
            continue
        if not vfirst and not _gap_ok(gap, gper, men.cue):
            continue
        if v.vague or v.mid:
            continue
        used_vals.add(id(v))
        used_vals.add(id(anchor))
        # ---- metric / unit ----
        metric = men.metric
        if metric == "earn":
            if v.kind == "money" and v.scale and not v.per_share and not vfirst and prev is None:
                # "net income of $410 million to $430 million, or $4.10 to $4.30 per diluted share"
                k = vals.index(anchor)
                nv = vals[k + 1] if k + 1 < len(vals) else None
                if nv is None or nv.kind != "money" or nv.scale or not nv.per_share or nv.transition or \
                        re.search(r"\boperating\s+income\b", s[men.start:men.end], re.I) or not _OR_PER_SHARE.fullmatch(s[v.end:nv.start]):
                    continue
                v = anchor = nv
                used_vals.add(id(nv))
            elif not (v.kind == "money" and v.per_share):
                continue
            metric = "eps"
        if metric == "revenue" and not _WHOLE.search(s[men.start:men.end]) and _SCOPE_AFTER.match(s, v.end):
            continue  # "... of 8% in its Cloud segment"
        if _PART_EARNS.search(s[:men.start]) or _OTHERS.search(s[:men.start]):
            continue
        bare = s[:men.start]
        for p in reversed(find_periods(bare, bare_year=True)):
            if re.fullmatch(r"\s*", bare[p.end:]):
                bare = bare[:p.start]
        if v.kind == "money" and (_CHANGE_IN.search(bare) or _STEP_GAP.search(gap) or (men.growth and not men.cue and re.match(r"\s*(?:of|by)\b", s[men.end:v.start]))):
            continue  # "an increase in EPS of $0.10", "EPS to increase $0.10 to $0.12", "EPS growth of $0.10": a change, not a level
        if v.kind == "money" and re.match(r"\s*(?:per\s+(?:diluted\s+)?share\s*)?(?:,?\s*\(?\s*or\s+[^,;()]{1,30}[,)]\s*)?(?:below|above|higher|lower|better|worse|more|less|ahead|under|over)\b(?!\s+the\s+next)", s[v.end:], re.I):
            continue  # "EPS to be $0.10 below our earlier outlook"
        if _EFFECT_ON.search(bare) or (_AND_TO.search(bare) and re.search(rf"\b{_EFFECT}\s+(?:to|on)\b", bare, re.I)):
            continue  # "a headwind to EPS of $0.10 to $0.12 and to revenue growth of 1% to 2%"
        basis = men.basis
        if basis == "unspecified":
            mbp = _BASIS_PHRASE.search(gap)
            lead_b = None
            for m in _BASIS_PHRASE.finditer(s[:men.start]):
                if not s[:m.start()].strip(" \t\u2022\u25cf\u25aa\u25e6-*o") or re.search(r"(?:[,;:]|\band)\s*$", s[:m.start()]):
                    if not any(m.end() <= x.start < men.start for x in vals) or not s[:m.start()].strip(" \t\u2022\u25cf\u25aa\u25e6-*o"):
                        lead_b = m
            mbp = mbp or lead_b
            if mbp:
                basis = _basis_word(mbp.group("b"))  # "on a GAAP basis, EPS of ...", "EPS on a GAAP basis of ..."
                if metric == "revenue" and v.kind == "money" and basis == "adjusted" and not re.search(r"non-gaap|adjusted|organic", mbp.group("b"), re.I):
                    basis = "unspecified"
        growth = False
        tail = s[v.end:v.end + 70]
        if v.kind == "pct":
            gtxt = gap + " " + (mid if vfirst else "")
            after_g = re.match(r"\s*(?:y/y|yoy|year[\s-]over[\s-]year|year[\s-]on[\s-]year)?\s*(?P<w>growth|increase|decline|decrease|higher|lower)?", tail, re.I)
            wafter = (after_g.group("w") or "").lower() if after_g else ""
            yoy_after = bool(re.match(r"\s*(?:y/y|yoy|year[\s-]over[\s-]year|year[\s-]on[\s-]year)", tail, re.I))
            if men.growth or _GROW_UP.search(gtxt) or _GROW_DOWN.search(gtxt) or wafter or yoy_after or v.signed:
                growth = True
            elif men.cue and re.fullmatch(r"\s*(?:of|to|at|to\s+be|is|:)?\s*(?:approximately\s+|about\s+|at\s+least\s+|between\s+)?['\"]?\s*", gap, re.I):
                growth = True  # "net sales guidance to 22 to 24 percent" can only be a growth rate
            if not growth:
                continue
            if v.signed:
                growth, sign = True, 1
            elif (_GROW_DOWN.search(gtxt) and not _GROW_UP.search(re.sub(r"\bgrowth\b", "", gtxt, flags=re.I))) or wafter in ("decline", "decrease", "lower"):
                sign = -1
            if _SEQ.search(s[max(0, v.lead - 40):v.end + 60]):
                continue
            if re.search(r"\b(?:margin|rate|ratio)\b", gap, re.I):
                continue
        if metric == "revenue" and (_ADJ_REV.search(tail[:45]) or _ADJ_REV.search(gap) or re.search(r"\ball\s+in\s+constant\s+currency\b", s[v.end:], re.I)):
            if v.kind == "pct":
                basis = "adjusted"
        # "... of $4.10 to $4.30 per share on a GAAP basis": the basis may be stated right after the value
        mb_after = re.match(rf"['\"]?\s*(?:per\s+(?:diluted\s+)?share\s*)?,?\s*on\s+an?\s+(?P<b>{_BASIS_WORDS})\s+basis\b", tail, re.I)
        if mb_after and basis == "unspecified":
            basis = _basis_word(mb_after.group("b"))
        # ---- is it forward-looking? ----
        cue = None
        if sent_neg and _NEGATE.search(s[max(0, men.start - 90):v.end + 25]):
            continue
        if sent_long:
            # "... its 2026 earnings guidance of $4.10 to $4.30 per share and its long-term growth rate of 6% to 8%": the second part is another subject
            after_v = re.split(r";|,?\s+and\s+(?:its|our|reaffirm\w*|reiterat\w*|continues?)\b", s[v.end:v.end + 80], maxsplit=1)[0]
            if _LONGTERM.search(s[max(0, men.start - 120):v.end] + after_v):
                continue
        pre_tail = pre[-70:]
        if _RETRO_ATTACH.search(pre_tail) and not re.search(rf"\b(?:{_CUE_VERB})\b[^,;]*$", pre_tail, re.I):
            continue
        if re.search(r"\b(?:prior[\s-]year|last\s+year(?:'s)?|year[\s-]ago|previous\s+year(?:'s)?)\s+$", pre_tail, re.I):
            continue
        gap_cue = bool(re.search(r"\b(?:expected|projected|forecast(?:ed)?|anticipated|estimated|targeted|will)\b", gap, re.I)) or men.cue
        pre_cues = [m for m in _CUE_ANY.finditer(pre)]
        strong_pre = None
        for m in reversed(pre_cues):
            between = pre[m.end():]
            if _RETRO.search(between):
                continue
            w = m.group(0).lower()
            if _RETRO_ATTACH.search(pre[max(0, m.start() - 60):m.start()]):
                continue
            if re.search(r"\b(?:as|than|had|previously|originally|initially|earlier)\s+(?:we\s+|the\s+company\s+)?(?:had\s+)?(?:previously\s+)?$", pre[max(0, m.start() - 30):m.start()], re.I):
                continue  # "as expected", "better than expected", "we had expected"...
            if _active_past(pre, m, doc_month):
                continue
            if re.fullmatch(r"(?:expected|anticipated|estimated|projected|forecasted|targeted)", w) and re.search(r"\b(?:an?|the|our|its|their)\s+$", pre[:m.start()], re.I) and \
                    any(m.end() <= x.start and x.end <= men.start for x in vals):
                continue  # "an expected tax rate of 21% and EPS of $4.05"
            is_dir = bool(re.fullmatch(_ACT_DIR, w))
            is_keep = bool(re.fullmatch(_ACT_KEEP, w))
            if is_dir:
                # "increased revenue to $5.2 billion" is a result; "raised its revenue guidance to" is guidance
                if not (men.cue or re.search(rf"\b{_CUE_NOUN}\b", between + gap, re.I)):
                    continue
            elif is_keep and re.match(r"reaffirm|reiterat", w) and any(not q.comparator and cal.resolve(q) and (q.fy or q.date) for q in find_periods(s)):
                pass
            elif is_keep:
                if not (men.cue or re.search(rf"\b{_CUE_NOUN}\b", between + gap, re.I) or
                        re.search(r"\bto\s+be\b|\bin\s+the\s+range\b|\brange\s+of\b|\bbetween\b|\bat\s+least\b", gap, re.I)):
                    continue
            strong_pre = m
            break
        if gap_cue and not re.search(r"\b(?:was|were)\b", gap, re.I):
            cue = 0.16
        elif strong_pre is not None:
            cue = 0.16 if _CUE_STRONG.fullmatch(strong_pre.group(0)) else 0.14
        elif in_block and is_fragment and not _OLD_WORDS.search(s[:men.start]) and _BARE_GAP.fullmatch(_BASIS_PHRASE.sub(" ", gap)) and \
                (not s[body0:men.start].strip() or _lead_in_ok(s[body0:men.start]) or
                 (inblock_end is not None and _SECOND_LEAD.fullmatch(s[inblock_end:men.start]))):
            # a bullet under a guidance heading; a second metric in it may follow the first ("..., reflecting organic growth of 3%")
            cue = 0.06
            gl = doc.lines[L.g].text
            if re.search(r"\b(?:expects?|anticipates?|forecasts?|projects?|as\s+follows|the\s+following)\b[^.]*:\s*$", gl, re.I):
                cue = 0.10  # "For the fourth quarter, we expect:" is a sentence about what follows, not just a heading
        if cue is None:
            continue
        if cue <= 0.10 and L.g is not None and L.g != L.i and not doc.lines[L.g].tab and not _intro_ok(doc.lines[L.g].text.strip(), cal.own):
            continue  # under "For Aerospace, we expect:", "If tariffs are lifted, the Company expects:"
        if cue <= 0.10 and re.search(r"\b(?:surpass\w*|topp(?:ed|ing)|exceed(?:ed|ing)|beat(?:s|ing)?|outpac\w*|outperform\w*|came\s+in|was|were|delivered|achieved)\b", s[v.end:v.end + 120], re.I):
            continue  # "Adjusted EPS of $0.63, surpassing our guidance": a result
        if L.old and (cue <= 0.10 or not re.search(r"\bnow\b|\b(?:rais|lower|increas|reduc|updat|revis|narrow|reaffirm|reiterat|maintain)\w*", s[:v.start], re.I)):
            continue  # under "Previous guidance:"
        if L.g is not None and L.g != L.i and not doc.lines[L.g].tab and not _WHOLE.search(s[men.start:men.end]) and _foreign_heading(doc.lines[L.g].text.strip(), cal.own, ctx.parts):
            continue  # under "Cloud Segment Outlook"
        if scope is not None and cue <= 0.10:
            continue  # a bullet under a sub-heading that is neither a period nor the company
        # ---- who says so, and of what? ----
        own = cal.own
        if not _lead_scope_ok(s, men.start if not vfirst else v.lead, vals, body0, own, metric == "eps" and v.kind == "money"):
            continue
        if _EARLIER.search(s[body0:men.start]):
            continue  # "Last quarter, we provided guidance of ..."
        em = _EARLIER_MONTH.match(s[body0:])
        if em and doc_month and _MONTHS[em.group("mon").lower()] != doc_month:
            continue
        om = re.search(rf"\b(?P<mon>{_MON})\b\.?(?:\s+\d{{1,2}},?)?(?:\s+20\d\d)?\s+(?:guidance|outlook|forecast|expectations?|projections?|estimates?)\b", s[max(0, men.start - 90):men.end], re.I)
        if om and doc_month and _MONTHS[om.group("mon").lower()] != doc_month:
            continue  # "the July outlook for EPS of ..."
        noun_cue = men.cue or (strong_pre is not None and bool(re.fullmatch(_CUE_NOUN, strong_pre.group(0), re.I)))
        if noun_cue and _GONE.search(s[v.end:v.end + 170]):
            continue  # "... guidance of $4.00 to $4.10 should no longer be relied upon"
        gov = None
        if not vfirst and cue > 0.10 and not (gap_cue and not men.cue):
            gov = _governor(s, men, vals, body0, own)
            if gov is None:
                continue  # "missed its EPS guidance of ...", "expected to lower EPS $0.05"
            at = gov[1] if gov[0] == "verb" else (strong_pre.start() if strong_pre is not None else None)
            if at is not None and not _subject_ok(s, at, vals, body0, own):
                continue  # somebody else's forecast, or a segment's
            if gov[0] == "verb" and re.match(_ACT_DIR, s[gov[1]:], re.I) and re.fullmatch(r"\s*(?:(?:approximately|about|around)\s+)?", gap) and prev is None and anchor is v:
                if v.kind == "pct" or v.form != "range" or not (v.low > 0 and v.high / v.low <= 1.25):
                    continue  # "raising revenue guidance 2% to $5.1 billion": the size of the step
        if v.form == "point" and re.fullmatch(r"\s*(?:to|and|through|-)?\s*", s[v.end:]):
            nl = next((M for M in doc.lines[L.i + 1:L.i + 3] if not M.blank), None)
            if s[v.end:].strip() or (nl is not None and b >= len(L.text.rstrip()) and re.match(r"\s*(?:to|and|through|-)\s+(?:approximately\s+|about\s+)?[$\d(]", nl.text, re.I)):
                continue  # a range broken over two lines
        if v.kind == "money" and re.match(r"\s*(?:\(\s*\$\s?[\d.,]+(?:\s*(?:to|-)\s*\$?\s?[\d.,]+)?\s*\)|(?:/|,|,?\s+or)\s*\$?\s?\d*\.\d+(?!\d)\s*(?:[.,;)]|$|per\b|for\b|in\b))", s[v.end:]) and v.scale is None and v.form == "point":
            continue  # "$3.80 ($4.20)", "$4.20/$4.30", "$4.20 or $4.30": two figures
        if v.kind == "pct" and men.growth and not vfirst and re.match(r"\s*(?:percentage\s+)?(?:points?\s+)?(?:higher|lower|above|below|better|worse|more|less)\b", s[v.end:], re.I):
            continue  # "revenue growth to be 1% to 2% lower than previously expected"
        if metric == "eps" and basis == "unspecified" and v.kind == "money" and re.search(r"\bexcluding\s+(?:the\s+)?(?:(?:impacts?|effects?)\s+of\s+)?(?:specified|special|certain|one-time|non-recurring|unusual|these|such|those)\b[^,;]{0,40},\s*(?:\w+\s+){0,4}$", s[body0:men.start], re.I):
            basis = "adjusted"
        if not vfirst and not _prose_tail_ok(s, max(x.end for x in [v] + [x for x in vals if x.start >= v.end and x.start - v.end <= 1]), cal.own):
            continue  # "... of 8% to 9% overseas", "... $4.2 billion via distributors"
        if _AFTER_NOT.match(s, v.end):
            continue  # "exceed the $3.95 earned in 2025", "5% per quarter", "2% faster than the market", "$0.10 in charges"
        if v.form == "point" and re.search(r"\bat\s+the\s+mid-?point\b", s[body0:men.start], re.I):
            continue
        if gov is not None and gov[0] == "list" and strong_pre is not None:
            between = [x for x in vals if strong_pre.end() <= x.start and x.end <= gov[1]]
            if not out and re.fullmatch(r"(?:expected|projected|anticipated|estimated|forecasted)", strong_pre.group(0), re.I) and re.search(r"\b(?:with|has|have|of|an?)\s+$", s[body0:strong_pre.start()], re.I):
                continue  # "Meridian, with expected 2026 revenue of ..."
            if gov[1] > strong_pre.start() and not between and (s[gov[1]] == ";" or (s[gov[1]] == "," and re.fullmatch(_CUE_NOUN, strong_pre.group(0), re.I))) and not men.cue:
                continue  # "Raises 2026 outlook; EPS of $1.10": another statement
            if re.search(r"\b(?:reduc|lower|increas|benefit|hurt|dilut|add|impact|affect|boost)\w*\s+(?:to\s+)?(?:(?:the|our|its|full-year|fiscal|20\d\d|diluted|adjusted|gaap|non-gaap)\s+)*(?:EPS|earnings\s+per\s+share)\b", s[body0:men.start], re.I):
                continue  # "expects restructuring to reduce EPS, with EPS of $0.10 falling in ...": the size of an effect
            if not out and not between and re.search(r"\b(?:acqui[rs]\w+|merg\w+|divest\w*|sale\s+of|stake|joint\s+venture|partner\w*|transaction|purchase\s+of|spin[\s-]?off|separation)\b", s[body0:men.start], re.I):
                continue  # "expects the acquisition to close in 2026, with revenue of ..."
        if _FROM_PART.match(s, v.end):
            continue  # "EPS of $0.10 from the acquired business"
        nextv = next((x.start for x in vals if x.start >= v.end), len(s))
        if _WEEK53.search(s[max(body0, men.start - 70):v.end]) or _WEEK53.search(s[v.end:min(nextv, v.end + 90)]):
            continue  # a comparison that leaves the 53rd week out
        if metric == "revenue" and not _WHOLE.search(s[men.start:men.end]):
            ma_in = _AFTER_IN.match(s, v.end)
            if ma_in and not _known_word(ma_in.group("w"), own) and ma_in.group("w").lower().strip(".") not in ("cc", "usd", "local", "dollars", "u.s") and not re.match(r"\s*dollars", s[ma_in.end():], re.I):
                continue  # "growth of 5% to 6% in Aerospace"
        if metric == "revenue" and _EX_PART.match(s, v.end):
            mx = _EX_PART.match(s, v.end)
            rest = s[mx.end() - len(mx.group(0).split()[-1]):]
            if v.kind == "pct" and _EX_OK.match(rest):
                basis = "adjusted"
            elif re.search(r"\borganic\b", s[men.start:men.end], re.I) and re.match(r"excluding\b[^.;]{0,50}\b(?:acquisitions?|divestitures?|currency|exchange)\b", rest, re.I):
                pass  # what "organic" means anyway
            else:
                continue  # "... excluding fuel", "... on a two-year stack"
        kn = vals.index(anchor)
        if not vfirst and prev is None and kn + 1 < len(vals) and vals[kn + 1].kind == v.kind and vals[kn + 1].start <= nxt_men and \
                re.fullmatch(r"\s*(?:per\s+(?:diluted\s+)?share)?\s*(?:,?\s*and|/|&)\s*(?:of\s+)?(?:approximately\s+|about\s+)?['\"]?", s[anchor.end:vals[kn + 1].lead], re.I) and \
                _attached_period(s, anchor.end, find_periods(s, bare_year=True)) is None and \
                re.match(r"\s*(?:per\s+(?:diluted\s+)?share)?\s*(?:[,.;()'\"/]|$|(?:for|in|during|at|on|and|or|versus|vs|compared|y/y|yoy|year|growth)\b)", s[vals[kn + 1].end:], re.I):
            continue  # "EPS of $1.10 and $4.20": two figures, and nothing that says which is which
        if v.form == "point" and _END_OF_RANGE.search(s[(strong_pre.start() if strong_pre is not None else max(0, men.start - 60)):v.start]):
            continue  # "raised the low end of its EPS guidance to $1.10"
        if re.search(r"\bif\b|\b(?:as|for)\s+an?\s+(?:example|illustration)\b", pre[-160:], re.I):
            continue
        # results sentences that mention guidance only to compare ("... , above our guidance")
        if re.match(r"[^.;]{0,60}\b(?:above|below|ahead\s+of|exceed\w+|beat\w*|within|in[\s-]line\s+with|compared\s+to)\s+(?:the\s+|our\s+|its\s+)?(?:\w+\s+){0,3}(?:guidance|outlook|expectations)", s[v.end:], re.I) \
                and strong_pre is None and not gap_cue:
            continue
        # ---- inline "GAAP: ... ; Non-GAAP: ..." ----
        seq = [(v, basis)]
        extra = {}  # id(value) -> (sign, growth base) where it differs from the first value's
        mb = re.search(r"\b(non-gaap|gaap|adjusted|reported)\s*:\s*$", gap, re.I)
        if mb:
            seq = [(v, "gaap" if mb.group(1).lower() in ("gaap", "reported") else "adjusted")]
            k = vals.index(anchor)
            if k + 1 < len(vals):
                mb2 = re.fullmatch(r"\s*[;,]?\s*(?:and\s+)?(non-gaap|gaap|adjusted|reported)\s*:\s*", s[v.end:vals[k + 1].start], re.I)
                if mb2:
                    seq.append((vals[k + 1], "gaap" if mb2.group(1).lower() in ("gaap", "reported") else "adjusted"))
                    used_vals.add(id(vals[k + 1]))
        # ---- "X in constant currency and Y in USD", "X on a reported basis, and Y on an organic basis" ----
        elif not vfirst and prev is None and anchor is v:
            k = vals.index(anchor)
            t1, e1 = _tag(s, v.end)
            if v.kind == "pct" and metric == "revenue" and _TAG_BOTH.match(s, v.end):
                seq = [(v, "gaap"), (v, "adjusted")]
            elif t1 and k + 1 < len(vals) and vals[k + 1].kind == v.kind and vals[k + 1].scale == v.scale and not vals[k + 1].vague:
                nv = vals[k + 1]
                mg = _TAG_GLUE.fullmatch(s[e1:nv.lead]) if nv.lead >= e1 else None
                t2, _ = _tag(s, nv.end)
                if mg and t2 and t2 != t1 and {t1, t2} in ({"cc", "usd"}, {"cc", "gaap"}, {"gaap", "adj"}):
                    sg = sign if nv.signed is False and not mg.group("up") and not mg.group("down") else (-1 if mg.group("down") else 1)
                    sg = 1 if nv.signed else sg
                    used_vals.add(id(nv))
                    pair = [(v, t1, sign), (nv, t2, sg)]
                    if v.kind == "money" and "cc" in (t1, t2):
                        pair = [x for x in pair if x[1] != "cc"]  # the figure in dollars is the guidance
                    seq = []
                    for vv, tg, sgn in pair:
                        if metric == "revenue":
                            bb = "adjusted" if tg in ("cc", "adj") else "gaap"
                        else:
                            bb = basis if tg in ("cc", "usd") else ("gaap" if tg == "gaap" and "cc" not in (t1, t2) else ("adjusted" if tg == "adj" else basis))
                        if v.kind == "money" and metric == "revenue" and "adj" not in (t1, t2):
                            bb = men.basis
                        seq.append((vv, bb))
                        extra[id(vv)] = (sgn, "constant currency" if tg == "cc" else None)
        if men.both and len(seq) == 1 and v.kind == "money" and metric == "eps" and prev is None:
            seq = [(v, "gaap"), (v, "adjusted")]
        # ---- previous value after the new one ----
        if prev is None:
            k = vals.index(seq[-1][0]) if len(seq) > 1 else vals.index(anchor)
            if k + 1 < len(vals) and (not vfirst or vals[k + 1].start > men.end):
                mp = _PREV_AFTER.fullmatch(s[(men.end if vfirst else vals[k].end):vals[k + 1].start])
                pv = vals[k + 1]
                if mp and pv.kind == v.kind and len(seq) == 1:
                    after_pv = s[pv.end:pv.end + 40]
                    has_word = bool(mp.group("pw") or mp.group("gw")) or bool(re.match(r"\s*(?:increase\s+|growth\s+)?previously", after_pv, re.I))
                    if not (mp.group("conn") or mp.group("pw") or mp.group("dir")):
                        mp = None
                    actual = re.match(r"\s*(?:per\s+(?:diluted\s+)?share\s*)?['\"]?\s*(?:(?:growth|increase|reported|achieved|recorded|delivered|earned|actual|adjusted|on\s+a\s+\w+\s+basis)\s+)*(?:in|for|a\s+year|last|during|reported|achieved|recorded|"
                                      r"previously\s+reported|the\s+(?:prior|previous)\s+year)\b", after_pv, re.I)
                    if mp is not None and not men.cue and not mp.group("gw") and not mp.group("pw") and re.search(r"\b(?:increas|grow|ris|improv|climb|expand|declin|decreas|fall|drop)\w*\s+to\b", gap, re.I):
                        mp, has_word = None, False  # "revenue to increase to $5.0 billion from $4.8 billion": from last year's figure
                    if mp is not None and actual and not mp.group("gw") and not re.match(r"\s*(?:for|in)\s+(?:the\s+)?(?:prior|previous)\s+(?:guidance|outlook)", after_pv, re.I) and (mp.group("conn") or mp.group("dir")) and not mp.group("pw"):
                        mp, has_word = None, False
                    if re.match(r"\s*(?:growth\s+)?previously\s+reported", after_pv, re.I):
                        mp, has_word = None, False
                    plain_from = mp is not None and bool(re.search(r"\bfrom\b", mp.group(0), re.I)) and not actual and \
                        (pv.form == "range" or men.cue or bool(re.search(rf"\b(?:{_ACT_DIR}|{_ACT_KEEP})\b", pre + " " + gap, re.I)))
                    if mp is not None and (has_word or plain_from):
                        prev = pv
                        used_vals.add(id(pv))
            if prev is None and len(seq) == 1 and not vfirst and k + 2 < len(vals) and vals[k + 1].kind == "pct" and vals[k + 2].kind == v.kind == "money":
                mp = _PREV_AFTER.fullmatch(s[vals[k + 1].end:vals[k + 2].start])
                if mp and mp.group("pw") and re.fullmatch(r"\s*,?\s*(?:(?:or|representing|reflecting|a|an)\s+)*(?:growth\s+of|up|an\s+increase\s+of|increase\s+of)\s+(?:approximately\s+|about\s+)?", s[vals[k].end:vals[k + 1].start], re.I):
                    prev = vals[k + 2]
                    used_vals.add(id(prev))
        # ---- period ----
        if not seq:
            continue
        vend = seq[-1][0].end if not vfirst else men.end
        mt = _TAG_BOTH.match(s, vend) or _TAG.match(s, vend)
        vend = mt.end() if mt and not vfirst else vend  # "... 5% in constant currency in the fourth quarter"
        sp = _sentence_period(ctx, s, men.start, men.end, vend, (men.end, v.start) if not vfirst else (0, 0), vals)
        per = None
        pstrength = 0
        if sp[0] == "bad":
            continue
        if re.match(r"\s*\(\s*(?:Q[1-4]|[1-4]Q|FY|fourth|third|second|first|full|quarter|year)", s[vend:], re.I):
            continue  # "$1.10 (Q4) and $4.20 (FY)"
        if sp[0] != "ok" and re.search(r"\bannual\s+(?:\w+\s+){0,3}growth\b", s[max(0, men.start - 30):men.end + 12], re.I):
            continue  # "target annual revenue growth of 6% to 8%": no year is named, it is a rate for every year
        if sp[0] == "ok":
            r, pdate, pstrength = sp[1], sp[2], sp[3]
            per = (r[0], r[1], r[2], r[3], cal.period_end(r[0], r[1], r[2], pdate))
        else:
            # earlier sentences of the same paragraph, then headings above
            earlier = L.text[:a]
            ps = [p for p in find_periods(earlier) if not p.comparator] if 0 < len(earlier) < 1500 and cal.known else []
            r = None
            for p in reversed(ps[-4:]):
                rr = cal.resolve(p)
                if rr:
                    r = (rr, p.date if p.date not in (None, "bare") else None, 0.05 if rr[3] else 0.02)
                    break
                if p.kind in ("q", "y", "mq") and p.fy is not None:
                    break
            if r is None:
                r = _context_period(ctx, L.i)
            if r is None:
                continue
            rr, pdate, pstrength = r
            per = (rr[0], rr[1], rr[2], rr[3], cal.period_end(rr[0], rr[1], rr[2], pdate))
        if L.g is not None and L.g != L.i and not (sp[0] == "ok" and sp[1][3]) and _past_block(doc, cal, L.g):
            continue  # "... the following expectations for 2025:" over a bullet that says "full-year"
        if growth and _against_other(s, v.end, per, cal):
            continue  # "... compared to the third quarter", "... versus 2019"
        if growth and any(re.search(r"20\d\d", m.group(0)) and int(re.search(r"20\d\d", m.group(0)).group(0)) != int(per[2]) - 1 for m in _CMP_GAP.finditer(gap)):
            continue
        if per[0] == "year" and cal.known and not isinstance(per[2], _CalYear) and per[2] > cal.cur_fy() and \
                re.search(r"\b(?:targets?|targeting|goals?|objectives?|on\s+track|on\s+the\s+path|path\s+to|reach(?:ing)?|ambitions?|milestones?|commitments?)\b", s[body0:v.end], re.I):
            continue  # a target set for a later year
        if cal.prelim and cal.q == 4 and per[0] == "year" and sp[0] != "ok":
            continue
        if _CLOSING.search(s):
            continue  # "... subject to completion of the audit": results that are being closed
        if cal.q == 4 and per[0] == "year" and not per[3] and v.form == "point" and v.kind == "money" and _printed_in(doc.text, metric, v):
            continue  # an unnamed full year, and a figure the release prints as a result
        action = _action_from_text(pre + " " + gap)
        if action in (None, "updated") and a:
            earlier_act = _action_from_text(L.text[:a][-300:])
            if earlier_act and (action is None or earlier_act != "updated"):
                action = earlier_act
        if action is None and L.g is not None and L.g != L.i:
            action = _action_from_text(doc.lines[L.g].text)
        if prev is None and action not in ("raised", "lowered") and not vfirst:
            # "..., half a point above the prior outlook": the direction is stated, the old figure is not
            maa = _ACT_AFTER.match(s, seq[-1][0].end)
            if maa:
                action = "raised" if maa.group("up") else "lowered"
        lo_off = base + (men.start if not vfirst else v.start)
        if men.neg:
            # "loss per share of $0.10 to $0.15": the figures are printed without a sign ("$(0.15) to $(0.10)" already has one)
            seq = [(_negate(vv), bb) if vv.kind == "money" and max(x for x in (vv.low, vv.high) if x is not None) > 0 else (vv, bb) for vv, bb in seq]
            if prev is not None and prev.kind == "money" and max(x for x in (prev.low, prev.high) if x is not None) > 0:
                prev = _negate(prev)
        for vv, bb in seq:
            hi_off = base + (prev.end if prev is not None and prev.end > vv.end else vv.end)
            sgn, gbase = extra.get(id(vv), (sign, None))
            it = _make_item(ctx, metric, bb, per, vv, growth=growth, sign=sgn, src="prose", cue=cue, period_strength=pstrength, growth_base=gbase,
                            sentence=_excerpt(doc, base, base + len(s), min(lo_off, base + (prev.start if prev is not None else vv.start)), hi_off),
                            action=action, prev=prev)
            if it:
                out.append(it)
        if cue in (0.06, 0.10) and strong_pre is None and not gap_cue:
            inblock_end = seq[-1][0].end if seq else v.end
        # ---- "... $0.51 to $0.55 for Q3 and $2.15 to $2.25 for FY27": a second value with its own period ----
        if len(seq) == 1 and prev is None and not vfirst and not men.neg and sp[0] == "ok":
            k = vals.index(anchor)
            ps_all = find_periods(s, bare_year=True)
            p1 = _attached_period(s, anchor.end, ps_all)
            if p1 is not None and k + 1 < len(vals) and vals[k + 1].kind == anchor.kind and id(vals[k + 1]) not in used_vals \
                    and re.fullmatch(r"\s*,?\s*and\s+(?:of\s+)?(?:approximately\s+|about\s+)?", s[p1.end:vals[k + 1].start], re.I):
                v2 = vals[k + 1]
                p2 = _attached_period(s, v2.end, ps_all)
                r2 = cal.resolve(p2) if p2 is not None else None
                if r2 is not None and not v2.vague and not v2.mid:
                    used_vals.add(id(v2))
                    per2 = (r2[0], r2[1], r2[2], r2[3], cal.period_end(r2[0], r2[1], r2[2], p2.date if p2.date not in (None, "bare") else None))
                    it = _make_item(ctx, metric, basis, per2, v2, growth=growth, sign=sign, src="prose", cue=cue, period_strength=0.12 if r2[3] else 0.06,
                                    sentence=_excerpt(doc, base, base + len(s), lo_off, base + p2.end), action=action)
                    if it:
                        out.append(it)
        # ---- growth annex after a level: ", up 11% - 12% Y/Y and 11% in CC" ----
        v_last = seq[-1][0]
        if v_last.kind == "money" and len(seq) == 1:
            v_last = anchor
            k = vals.index(anchor)
            if k + 1 < len(vals) and vals[k + 1].kind == "pct" and id(vals[k + 1]) not in used_vals:
                pv = vals[k + 1]
                ma = _ANNEX.fullmatch(s[v_last.end:pv.start])
                tail2 = s[pv.end:pv.end + 60]
                if ma and not pv.vague and not pv.ratio:
                    words = " ".join(w for w in (ma.group("w1"), ma.group("w2"), ma.group("w3")) if w).lower()
                    after_w = re.match(r"\s*(?:y/y|yoy|year[\s-]over[\s-]year|year[\s-]on[\s-]year)?\s*(?:growth|increase)?", tail2, re.I).group(0).strip()
                    if (words or after_w) and not _against_other(s, pv.end, per, cal) and not _WEEK53.search(s[pv.end:min([x.start for x in vals if x.start >= pv.end] + [pv.end + 60])]) and not _SEQ.search(s[v_last.end:pv.end + 50]) and not re.match(r"\s*(?:from\s+the\s+mid|at\s+the\s+mid|margin)", tail2, re.I):
                        sgn = -1 if re.search(r"down|decrease|decline", words) and not pv.signed else 1
                        used_vals.add(id(pv))
                        cc_both = re.match(r"\s*(?:y/y|yoy|year[\s-]over[\s-]year)?\s*,?\s*and\s+in\s+(?:cc|constant\s+currency)\b", tail2, re.I)
                        only_cc = re.match(r"\s*(?:y/y\s+)?(?:in\s+(?:cc|constant\s+currency)|on\s+a\s+constant[\s-]currency\s+basis|organic(?:ally)?)\b", tail2, re.I)
                        b0 = "adjusted" if only_cc else basis
                        it = _make_item(ctx, metric, b0, per, pv, growth=True, sign=sgn, src="prose", cue=cue, period_strength=pstrength - 0.02,
                                        sentence=_excerpt(doc, base, base + len(s), lo_off, base + pv.end), action=action)
                        if it:
                            out.append(it)
                            if cc_both and metric == "revenue":
                                it2 = dict(it)
                                it2["basis"] = "adjusted"
                                out.append(it2)
                        if metric == "revenue" and k + 2 < len(vals) and vals[k + 2].kind == "pct":
                            p2 = vals[k + 2]
                            if re.fullmatch(r"\s*(?:y/y|yoy|year[\s-]over[\s-]year)?\s*,?\s*and\s+", s[pv.end:p2.start], re.I) and \
                                    re.match(r"\s*(?:y/y\s+)?in\s+(?:cc|constant\s+currency)\b", s[p2.end:p2.end + 40], re.I) and not p2.vague:
                                used_vals.add(id(p2))
                                it3 = _make_item(ctx, metric, "adjusted", per, p2, growth=True, sign=sgn, src="prose", cue=cue, period_strength=pstrength - 0.02,
                                                 sentence=_excerpt(doc, base, base + len(s), lo_off, base + p2.end), action=action)
                                if it3:
                                    out.append(it3)
    # ---- "... and 5% to 6% organic growth in the fourth quarter" (percent first, no revenue noun) ----
    for v in vals:
        if v.kind != "pct" or id(v) in used_vals or v.vague or v.ratio:
            continue
        mo = re.match(r"\s*(?:y/y\s+|year[\s-]over[\s-]year\s+)?organic\s+(?:(?:net\s+)?(?:sales|revenue)\s+)?growth\b", s[v.end:v.end + 60], re.I)
        if not mo:
            continue
        pre = s[:v.lead]
        if sent_neg or (sent_long and _LONGTERM.search(s[max(0, v.start - 100):v.end + 80])):
            continue
        if _RETRO_ATTACH.search(pre[-70:]):
            continue
        ok = None
        for m in reversed(list(_CUE_STRONG.finditer(pre))):
            if not _RETRO.search(pre[m.end():]) and not _RETRO_ATTACH.search(pre[max(0, m.start() - 60):m.start()]) and not _NOT_THIS.search(pre[max(0, m.start() - 40):m.start()]) and \
                    not _active_past(pre, m, doc_month) and _subject_ok(s, m.start(), vals, body0, cal.own):
                ok = m
            break
        if ok is None or L.old or _EARLIER.search(pre) or _WEEK53.search(s[v.end:v.end + 80]) or not _lead_scope_ok(s, v.lead, vals, body0, cal.own):
            continue
        if not re.search(r"(?:,|\band|\bwith|\bof|\bto)\s*(?:approximately\s+|about\s+)?$", pre):
            continue
        end_m = v.end + mo.end()
        ps = find_periods(s)
        chosen = None
        for p in ps:
            if p.start >= end_m and re.fullmatch(r"\s*(?:for|in|during)\s+(?:the\s+)?", s[end_m:p.start], re.I):
                chosen = p
                break
        if chosen is None:
            continue
        r = cal.resolve(chosen)
        if r is None:
            continue
        per = (r[0], r[1], r[2], r[3], cal.period_end(r[0], r[1], r[2], None))
        it = _make_item(ctx, "revenue", "adjusted", per, v, growth=True, src="prose", cue=0.16, period_strength=0.12 if r[3] else 0.06,
                        sentence=_excerpt(doc, base, base + len(s), base + v.start, base + chosen.end), action=None)
        if it:
            out.append(it)
    return out


def _extract_prose(ctx):
    doc = ctx.doc
    for L in doc.lines:
        if L.blank or L.tab:
            continue
        if "$" not in L.text and "%" not in L.text and "percent" not in L.text.lower():
            continue
        prev_items = []
        for a, b in split_sentences(L.text):
            got = _extract_sentence(ctx, L, a, b, prev_items)
            for it in got:
                it["_line"], it["_ex"], it["_bul"] = L.i, ctx.ex, L.bullet
            prev_items = got or prev_items
            ctx.items.extend(got)


# =====================================================================================================
# 8. Table reader
# =====================================================================================================
_NA_RE = re.compile(r"^(?:n/?a|na|-+|\u2014|no\s+change|unchanged|same|nm)$", re.I)
_KEEP_RE = re.compile(r"^(?:no\s+change|unchanged|same)$", re.I)
_EPS_LABEL_OK = set("""earnings loss income profit per share eps diluted basic common net gaap non adjusted adj core comparable operating
 underlying normalized reported currency neutral constant operational excluding acquisitions and divestitures attributable to from continuing
 operations growth change yoy y/y year over full fiscal total range guidance outlook estimated expected projected annual vs prior % cc mid point
 midpoint ordinary the of assuming dilution measure measures ongoing attributable""".split())
_REV_LABEL_OK = set("""total net consolidated company worldwide global revenue revenues sales and gaap non reported estimated organic operational
 adjusted constant currency cc neutral growth yoy y/y year over change increase vs prior % full fiscal all in range guidance outlook expected
 projected annual b m bn mm millions billions usd $ mid point midpoint the of as operating measure measures""".split())


def _clean_label(t):
    t = _BULLET_RE.sub("", t.strip())
    t = re.sub(r"(?<=[A-Za-z]{3})\d{1,2}(?:,\s?\d{1,2})*(?=[\s:;,.)/*]|$)", "", t)
    t = re.sub(r"(?<=[A-Za-z)\s])\((?:\d{1,2}|[a-z])\)", "", t)
    t = re.sub(r"[*\u2020\u2021]+", "", t)
    return re.sub(r"\s+", " ", t).strip(" :")


_OTHER_YEAR_LABEL = re.compile(r"\b(?:prior|previous|last|preceding|beginning|base|baseline|actual|old|former|initial|original)\b", re.I)


def parse_label(raw):
    """A table-row label -> dict(metric, basis, growth, scale) when it is cleanly EPS or total-company revenue, else None."""
    t = _clean_label(raw)
    if not t or len(t) > 110:
        return None
    low = t.lower()
    if _OTHER_YEAR_LABEL.search(low) and not re.search(r"\b(?:vs\.?|versus|over|from|change|growth|increase|compared|than)\b", low):
        return None  # "Prior year adjusted EPS", "Adjusted EPS, previous guidance"
    if re.search(r"20\d\d\s*(?:-|to|through|/)\s*(?:20)?\d\d\b", low) or (re.search(r"\bannual\b", low) and re.search(r"\bgrowth\b", low)):
        return None  # "EPS growth, 2026-2028", "Annual EPS growth"
    if re.search(r"\bbasic\b", low) and "diluted" not in low:
        return None  # basic earnings per share are not what companies guide
    if re.fullmatch(r"company[\s-]+sales", low):
        return None  # sales in the restaurants a company runs itself
    scale = None
    if re.search(r"\(\s*\$?\s*(?:in\s+)?(?:b|bn|billions?)\s*\)|\$\s?b\b|\bin\s+billions\b", low):
        scale = 1e9
    elif re.search(r"\(\s*\$?\s*(?:in\s+)?(?:m|mm|millions?)\s*\)|\$\s?m\b|\bin\s+millions\b", low):
        scale = 1e6
    bases = set()
    if re.search(r"non[\s-]?gaap|\badj(?:usted|\.)?(?![a-z])|\bcore\b|\bcomparable\b|\bunderlying\b|\bnormalized\b|\borganic\b|\boperational\b|"
                 r"constant[\s-]currency|\bcc\b|currency[\s-]neutral|\bexcluding\b|\bongoing\b", low):
        bases.add("adjusted")
    if re.search(r"(?<!non-)(?<!non )(?<!non)\bgaap\b|\breported\b|\ball-in\b", low):
        bases.add("gaap")
    growth = bool(re.search(r"\bgrowth\b|\byoy\b|y/y|\bchange\b|\bincrease\b|%|year[\s-]over[\s-]year", low))
    core = re.sub(r"/\s*mid-?point", " ", low)
    core = re.sub(r"\(\s*\$?\s*(?:in\s+)?(?:b|bn|billions?|m|mm|millions?)\s*\)", " ", core)
    core = core.replace("non-gaap", "non gaap").replace("year-over-year", "yoy").replace("all-in", "all in")
    toks = re.findall(r"[a-z/%$]+", core.replace("-", " ").replace("(", " ").replace(")", " "))
    if not toks:
        return None
    is_eps = bool(re.search(r"\b(?:earnings|income|profit|loss)(?:\s*\(loss\))?[\s-]+per[\s-]+(?:\w+\s+){0,2}share|\beps\b|earnings-per-share", low))
    is_rev = bool(re.search(r"\b(?:revenues?|sales)\b", low))
    metric = None
    if is_eps:
        unknown = []
        skip = 0
        for i, tk in enumerate(toks):
            if skip:
                skip -= 1
                continue
            if tk in _EPS_LABEL_OK:
                if tk == "to" and i > 0 and toks[i - 1] == "attributable":
                    skip = 3  # "attributable to <Company Name>"
                continue
            unknown.append(tk)
        unknown = [u for u in unknown if u not in ("diluted",)]
        if not unknown:
            metric = "eps"
        if metric is None and re.search(r"attributable\s+to", low):
            # company name after "attributable to": tolerate up to 3 unknown words placed right after it
            rest = re.split(r"attributable\s+to", core, 1)[1]
            rest_toks = re.findall(r"[a-z/%$]+", rest.replace("-", " "))
            lead_unknown = 0
            for tk in rest_toks:
                if tk in _EPS_LABEL_OK:
                    break
                lead_unknown += 1
            if len(unknown) <= lead_unknown <= 3:
                metric = "eps"
    elif is_rev:
        if all(tk in _REV_LABEL_OK for tk in toks) and not re.search(r"\bcost\s+of\b|%\s+of\b|\bof\s+(?:net\s+)?(?:sales|revenue)", low):
            metric = "revenue"
    elif re.fullmatch(r"organic\s+growth", core.strip()):
        return {"metric": "revenue", "basis": "adjusted", "growth": True, "scale": None, "label": t}
    if metric is None:
        return None
    if metric == "revenue" and "and" in toks and not re.search(r"sales\s+and\s+revenues?", low):
        return None
    neg = metric == "eps" and bool(re.search(r"\bloss[\s-]+per\b", low)) and not re.search(r"earnings|income|profit", low)
    return {"metric": metric, "basis": _basis_of(bases), "growth": growth, "scale": scale, "label": t, "neg": neg}


def _modifier_label(raw):
    """Row labels that only qualify the label above them: 'GAAP', 'Non-GAAP', '(non-GAAP)', 'Change vs. Prior Year', 'Consolidated'."""
    t = _clean_label(raw).lower().strip("()")
    if re.fullmatch(r"(?:u\.s\.\s+)?gaap|as\s+reported|reported", t):
        return ("basis", "gaap")
    if re.fullmatch(r"non[\s-]?gaap|adjusted|adjusted\s+\(non-gaap\)|non-gaap\s+\(adjusted\)", t):
        return ("basis", "adjusted")
    if re.fullmatch(r"(?:%\s*)?(?:change|growth)\b.*(?:prior\s+year|yoy|y/y|year)[\s/a-z-]*", t):
        return ("change", None)
    if re.fullmatch(r"consolidated|total|total\s+company|company", t):
        return ("group", None)
    return None


class Col:
    __slots__ = ("type", "val", "period", "date", "scale", "text", "line", "solo", "guide", "month")

    def __init__(self, type_, val=None, period=None, date=None, scale=None, text=""):
        self.type, self.val, self.period, self.date, self.scale, self.text = type_, val, period, date, scale, text
        self.line, self.solo, self.guide = -1, False, False  # where the header cell stood: line, alone on it, a guidance heading itself
        self.month = None  # month of a vintage printed without its year ("June Outlook")

    def __repr__(self):  # pragma: no cover
        return f"Col({self.type},{self.val},{self.period},{self.date})"


def _parse_any_date(t):
    m = _DATE_RE.search(t)
    if m:
        try:
            return _dt.date(int(m.group("y")), _MONTHS[m.group("mon").lower()], int(m.group("d")))
        except ValueError:
            return None
    m = _DATE_NUM_RE.search(t)
    if m:
        y = int(m.group("y"))
        y = y + 2000 if y < 100 else y
        try:
            return _dt.date(y, int(m.group("m")), int(m.group("d")))
        except ValueError:
            return None
    m = re.search(rf"\b({_MON})\.?\s+(20\d\d)\b", t, re.I)
    if m:
        return _dt.date(int(m.group(2)), _MONTHS[m.group(1).lower()], 28)
    return None


_HDR_WORDS = r"(?:guidance|guide|outlook|targets?|forecast|estimates?|expectations?|update|range|projected|projection|\(e\)|e)"
_REV_WORDS = {"prior": "prev", "previous": "prev", "previously": "prev", "old": "prev", "former": "prev", "original": "orig", "initial": "orig",
              "updated": "cur", "current": "cur", "new": "cur", "revised": "cur", "latest": "cur"}


def _other_header(raw):
    """A column that holds neither current nor earlier guidance: a change, a growth rate, last year's actual figure, or remarks."""
    low = _clean_label(raw).lower().strip("() ")
    if not low or len(low) > 60:
        return None
    note = r"(?:(?:additional|other|supporting|key)\s+)?(?:details?|comments?|commentary|notes?|remarks?|assumptions?|exclusions?|drivers?|considerations?)"
    if re.fullmatch(rf"{note}(?:\s*(?:&|and|/|,)\s*{note})*", low):
        return Col("note", text=raw)
    chg = r"(?:change|variance|growth|difference|increase|decrease|delta|y/y|yoy|year[\s-]over[\s-]year)"
    if re.fullmatch(rf"(?:%|\$|percent(?:age)?|implied|estimated)?\s*{chg}(?:\s+(?:{chg}|%|rate|range|at\s+(?:the\s+)?mid-?point|\(?(?:vs\.?|versus|from|compared\s+to)\s+(?:the\s+)?"
                    r"(?:prior|previous|last)(?:\s+(?:year|guidance|outlook|range|forecast))?\)?))*", low):
        return Col("other", text=raw)
    if re.fullmatch(r"(?:same\s+)?(?:prior|previous|last|comparable)[\s-]+(?:fiscal\s+)?year(?:'s)?(?:[\s-]+(?:period|quarter|actuals?|results?|reported))*|year[\s-]ago(?:[\s-]+(?:period|quarter|actuals?|results?))*|"
                    r"actuals?(?:\s+results?)?", low):
        return Col("other", text=raw)
    return None


def _vintage_header(t):
    """Headers made of a revision word, a date or month and guidance words in any order: "March 2026 Guidance", "FY26 Updated Outlook", "June (Prior)"."""
    low = t.lower()
    ps = find_periods(t, bare_year=False)
    d = _parse_any_date(t)
    rest = list(low)
    for p in ps:
        for k in range(p.start, p.end):
            rest[k] = " "
    rest = "".join(rest)
    if d:
        for rx in (_DATE_RE, _DATE_NUM_RE, re.compile(rf"\b(?:{_MON})\.?\s+20\d\d\b", re.I)):
            rest = rx.sub(" ", rest, count=1)
    else:
        rest = re.sub(r"\b20\d\d\b", " ", rest) if not ps else rest
    month = None
    if not d:
        mm = re.search(rf"\b({_MON})\b\.?(?:\s+\d{{1,2}}(?:st|nd|rd|th)?\b)?", rest)
        if mm:
            month = _MONTHS[mm.group(1)]
            rest = rest[:mm.start()] + " " + rest[mm.end():]
    words = re.findall(r"[a-z]+|\d+", rest)
    revs = [w for w in words if w in _REV_WORDS]
    has_word = any(re.fullmatch(_HDR_WORDS, w) for w in words)
    if any(not (w in _REV_WORDS or re.fullmatch(_HDR_WORDS, w) or w in ("as", "of", "from", "on", "at", "issued", "provided", "given", "dated", "full", "year", "the", "financial")) for w in words):
        return None
    if len(set(revs)) == 1 and (d or month or ps or has_word or re.search(r"\b20\d\d\b", low)):
        c = Col("rev", val=_REV_WORDS[revs[0]], text=t, date=d)
        c.period = ps[0] if len(ps) == 1 else None
        if c.period is None and not ps and not d:
            by = find_periods(t, bare_year=True)
            c.period = by[0] if len(by) == 1 else None
        return c
    if not revs and d and (has_word or re.search(r"\bas\s+of\b", low)):
        c = Col("date", date=d, text=t)
        c.period = ps[0] if len(ps) == 1 else None
        return c
    if not revs and month and not ps and (has_word or re.search(r"\bas\s+of\b", low)):
        c = Col("date", text=t)
        c.month = month
        return c
    return None



def classify_header(raw):
    """A table cell that is a column header -> Col, else None."""
    t = _clean_label(raw)
    if not t or len(t) > 70:
        return None
    low = t.lower()
    m = re.fullmatch(r"\(?\s*(?:u\.s\.\s+)?(?:\$|dollars|usd)?\s*(?:amounts\s+)?(?:in\s+)?(millions|billions|thousands)(?:\s+of\s+(?:u\.s\.\s+)?dollars)?(?:[,\s]+except[^)]*)?\)?", low)
    if m:
        return Col("fill", scale={"millions": 1e6, "billions": 1e9, "thousands": 1e3}[m.group(1)], text=t)
    mr = re.fullmatch(r"(?:(?:guidance|range|outlook)\s+)?(low|high|minimum|maximum)(?:[\s-]+end)?(?:\s+of)?(?:\s+(?:the\s+)?(?:guidance|range|outlook|estimates?))*", low)
    if mr:
        return Col("range", val={"minimum": "low", "maximum": "high"}.get(mr.group(1), mr.group(1)), text=t)
    if low in ("midpoint", "mid-point", "mid point"):
        return Col("range", val="mid", text=t)
    if low in ("adjustments", "adjustment", "reconciling items"):
        return Col("adj", text=t)
    if re.fullmatch(r"(?:(?:consolidated|financial|key|guidance|outlook|performance)\s+)?(?:metrics?|measures?|items?)|(?:forecast|guidance|outlook|target)\s+(?:value|amount|figure)s?|"
                    r"guidance(?:\s+as\s+of)?|outlook|as\s+of|\(?unaudited\)?|approximately", low):
        return Col("fill", text=t)
    m = re.fullmatch(rf"(?:u\.s\.\s+)?(non[\s-]?gaap|gaap|adjusted|as\s+reported|reported)(?:\s+{_HDR_WORDS})?", low)
    if m:
        return Col("basis", val="gaap" if m.group(1) in ("gaap", "as reported", "reported") else "adjusted", text=t)
    m = re.match(r"(prior|previous|previously|old|former|original|initial|updated|current|new|revised|latest)\b(.*)$", low)
    if m:
        rest = m.group(2)
        ps = find_periods(rest, bare_year=True)
        rest2 = list(rest)
        for p in ps:
            for k in range(p.start, p.end):
                rest2[k] = " "
        rest2 = "".join(rest2)
        d = _parse_any_date(rest)
        if d:
            rest2 = _DATE_RE.sub(" ", rest2)
            rest2 = _DATE_NUM_RE.sub(" ", rest2)
        if re.fullmatch(rf"(?:\s|{_HDR_WORDS}|as\s+of|from|\(|\)|,)*", rest2):
            kind = "prev" if m.group(1) in ("prior", "previous", "previously", "old", "former") else ("orig" if m.group(1) in ("original", "initial") else "cur")
            c = Col("rev", val=kind, text=t, date=d)
            c.period = ps[0] if len(ps) == 1 else None
            return c
    d = _parse_any_date(t)
    if d and re.fullmatch(rf"(?:(?:guidance|outlook)\s+)?(?:as\s+of|original\s+from|from|provided|issued|on|at)?\s*(?:{_MON}\.?\s+(?:\d{{1,2}},?\s+)?20\d\d|\d{{1,2}}[./]\d{{1,2}}[./](?:20)?\d\d)", low):
        return Col("date", date=d, text=t)
    ps = find_periods(t, bare_year=True)
    if len(ps) >= 1:
        rest = list(low)
        for p in ps:
            for k in range(p.start, p.end):
                rest[k] = " "
        rest = "".join(rest)
        if re.fullmatch(rf"(?:\s|{_HDR_WORDS}|full|year|for|the|and|ending|ended|results?|actuals?|final|reported|preliminary|,|\(|\))*", rest):
            keys = {(p.kind, p.q, p.fy) for p in ps}
            if len(keys) == 1 or (len(ps) == 2 and any(p.date not in (None, "bare") for p in ps)):
                p = next((p for p in ps if p.date not in (None, "bare")), ps[0])
                c = Col("period", period=p, text=t)
                if re.search(r"\b(?:results?|actuals?|final|reported|preliminary)\b", rest):
                    c.val = "actual"  # "2025 Results", "Fiscal 2026 Actuals", "Final 2025 Guidance": never current guidance
                return c
    return _vintage_header(t)


# a value given in words: it fills its column but has no number to read ("Mid-teens", "High-single digit growth", "Low-end of +3% to +8%")
_WORDED = re.compile(r"^\W*(?:(?:at|toward|towards|near)\s+)?(?:the\s+)?(?:low|high|upper|lower|top|bottom)(?:er)?[\s-]+(?:end|half)\s+of\b.{0,50}$", re.I)
_WORDED_VOCAB = set("""low lower mid middle high higher upper single double triple digit digits teens twenties thirties forties percent percentage growth decline increase decrease
 flat flattish slight slightly modest modestly moderate moderately strong positive negative up down to and or approximately about around roughly the a in of range y yoy
 year over at very plus""".split())
_WORDED_CORE = set("digit digits teens twenties thirties forties flat flattish slight slightly modest modestly moderate moderately positive negative".split())


def _worded(cell):
    c = cell.strip()
    if not c or len(c) > 70:
        return False
    if _WORDED.match(c):
        return True
    w = re.findall(r"[a-z]+", c.lower())
    return not re.search(r"\d", c) and bool(w) and all(x in _WORDED_VOCAB for x in w) and any(x in _WORDED_CORE for x in w)


_PREV_NOTE = re.compile(r"^\(?\s*(?:(?:as\s+)?compared\s+(?:to|with)|versus|vs\.?|(?:up|down|raised|lowered|increased|reduced|revised)?\s*from)?\s*(?:the\s+|our\s+|its\s+|a\s+)?"
                        r"(?:previous(?:ly)?|prior|earlier|former|old)\s*(?:forecast|guidance|guide|outlook|range|expectation|estimate|target)?\s*(?:range\s*)?(?:was\s+|of\s+|:\s*)*(?:approximately\s+|about\s+|at\s+least\s+|~\s*)?$", re.I)
_SAME_NOTE = re.compile(r"^\(?\s*(?:unchanged|no\s+change|reaffirmed|reiterated|maintained)\b(?:\s+(?:from|vs\.?|versus)\s+(?:the\s+|our\s+|its\s+)?(?:previous|prior|earlier)\b.{0,40})?\W*$", re.I)


def _prev_note(cell):
    """(old value or None, unchanged?) when a remark next to a value says what the guidance was: "Compared to the prior forecast of ~$2.15"."""
    c = cell.strip()
    if _SAME_NOTE.match(c[:90]):
        return None, True
    vs = find_values(c[:160])
    if vs and _PREV_NOTE.match(c[:vs[0].lead if vs[0].lead < vs[0].start else vs[0].start]) and not vs[0].vague and not vs[0].mid:
        return vs[0], False
    return None, False


_CELL_PREFIX = re.compile(r"^\s*['\"]?\s*(?:(?P<basis>non-gaap|gaap|adjusted|reported)\s*:\s*)?['\"]?\s*(?:(?:in\s+)?(?:the|a)\s+range\s+of\s+)?(?:(?P<dir>increase(?:\s+of)?|decrease(?:\s+of)?|decline(?:\s+of)?|growth\s+of|up|down|\+)\s*)?"
                          r"(?:(?:approximately|approx\.?|about|around|roughly|~|at\s+least|more\s+than|greater\s+than|in\s+excess\s+of|up\s+to|between|>\s?=?|\u2265)\s*)?['\"]?\s*$", re.I)


_TAIL_WORDS = set("""growth increase decline decrease higher lower y/y yoy year-over-year year over the prior previous last from versus vs vs. compared to with cc constant currency fx neutral organic organically reported
 per share diluted gaap non-gaap adjusted adj or more greater better above below less than at in on a an basis and of plus unchanged reaffirmed reiterated maintained raised lowered increased updated narrowed no change
 million billion approximately approx about up down flat excluding exchange foreign rates impact midpoint mid-point mid point usd each both range guidance outlook same comparable as nominal local currencies b m bn mm current new""".split())
_TAIL_FREE = re.compile(r"\b(?:which\s+)?(?:includ(?:es|ed|ing)|inclusive|reflect(?:s|ing)|assum(?:es|ing)|driven\s+by|consisting|supported\s+by|due\s+to)\b", re.I)
_TAIL_NOT = re.compile(r"\bper\s+(?:year|annum|quarter)\b|\b(?:each|a)\s+year\b|\bannual|\bsequential|\bquarter[\s-]over|\bq/q|\bwithdrawn|\bprior\s+to\b|\bfrom\s+the\s+(?:prior|previous)\s+quarter", re.I)


def _tail_ok(rest, v):
    """Do the words behind the value of a table cell only describe it?  Anything that could limit or move it ("in Cloud", "by 2028",
    "(H2)", "vs. Q3", "higher", "withdrawn") makes the cell unreadable."""
    t = rest
    if _TAIL_NOT.search(t):
        return False
    mf = _TAIL_FREE.search(t)
    if mf:
        t = t[:mf.start()]
    if v.kind == "money":
        if v.scale is None and re.search(r"\bexcluding\b", t, re.I):
            t = t[:re.search(r"\bexcluding\b", t, re.I).start()]
        if re.match(r"\s*(?:per\s+(?:diluted\s+)?share\s*)?[,(]?\s*(?:higher|lower|above|below|increase|decrease|decline|growth|more|less|dilution|accretion|better|worse)\b", t, re.I):
            return False
    elif re.search(r"\bexcluding\b", t, re.I) and not re.search(r"\bexcluding\s+(?:the\s+)?(?:impacts?\s+of\s+)?(?:foreign|currency|exchange|fx)\b", t, re.I):
        return False
    others = find_values(t)
    for x in others:
        lo, hi = (v.low if v.low is not None else v.high), (v.high if v.high is not None else v.low)
        before = t[:x.start]
        if x.kind == v.kind and x.form == "point" and lo - 1e-9 <= x.low <= hi + 1e-9:
            continue  # the midpoint
        if x.kind == v.kind and x.form == "point" and x.scale != v.scale and re.search(r"/\s*$", before):
            continue
        if re.search(r"\b(?:prior|previous(?:ly)?|from|vs\.?|versus|compared\s+(?:to|with)|was)\b[^/]{0,24}$", before, re.I):
            continue  # what it was before
        if x.kind != v.kind:
            continue  # the same thing as a rate, or as an amount
        return False
    for x in reversed(others):
        t = t[:x.start] + " " + t[x.end:]
    t = re.sub(r"\(\s*(?:\d{1,2}|[a-z])\s*\)", " ", t)
    t = re.sub(r"\b20\d\d\b", " ", t) if re.search(r"\b(?:vs\.?|versus|over|from|compared\s+(?:to|with)|than)\s+(?:fiscal\s+|FY\s?|full[\s-]year\s+)?20\d\d\b", t, re.I) else t
    return all(w.lower().strip(".") in _TAIL_WORDS or w.lower() in ("fiscal", "fy", "full-year") for w in re.findall(r"[A-Za-z][A-Za-z/.-]*", t)) and not re.search(r"\d", re.sub(r"[$\u20ac\u00a3]\s?[\d.,]+\s?[BMK]?\b|[\d.]+\s?%", " ", t))


def parse_cell(cell):
    """A table cell that holds a guidance value -> dict(val, basis, dir, growth, cc, keep) ; 'na' ; or None (text)."""
    c = cell.strip()
    if not c or len(c) > 80:
        return None
    if _NA_RE.match(c.strip("'\" ")):
        return {"na": True, "keep": bool(_KEEP_RE.match(c.strip("'\" ")))}
    cn = c
    mn = re.fullmatch(rf"~?\(\s?(?P<a>{_N})\s?%?\s?\)\s?%?", c)
    if mn and "%" in c:  # "(5)%", "(5%)"
        v = Val("pct", "point", -_num(mn.group("a")), -_num(mn.group("a")), None, 0, len(c))
        v.signed = True
        return {"val": v, "basis": None, "growth": True, "sign": 1, "cc": False, "na": False}
    if _BULLET_RE.match(cn):
        return None
    vals = find_values(cn)
    if not vals:
        return None
    v = vals[0]
    mp = _CELL_PREFIX.match(cn[:v.start])
    if not mp:
        return None
    if re.search(r"\b(?:tailwind|headwind|impact|benefit|contribution|charge|consisting)\b", cn, re.I):
        return None
    rest = cn[v.end:]
    if v.kind == "pct" and re.match(r"\s*of\b", rest, re.I):
        return None
    if len(vals) > 1 and not all(x.mid or x.start > v.end + 1 for x in vals[1:]):
        return None
    # the rest of the cell may only describe the value, not start a sentence
    if len(rest) > 45:
        return None
    if re.search(r"\b(?:sequential|quarter[\s-]over[\s-]quarter|q/q)\b", rest, re.I):
        return None
    d = (mp.group("dir") or "").lower()
    if v.form == "point" and (v.between or re.search(r"\b(?:to|and|through)\s*$|-\s*$", rest, re.I)):
        return {"na": True, "keep": False, "word": None}  # half of a range: "Between $4.20", "$4.20 to"
    if re.search(r"\bup\s+to\s*$", cn[:v.start], re.I):
        if v.form == "point":
            v.form, v.low = "ceiling", None
        d = ""
    if re.fullmatch(r"\W*(?:prior|previous(?:ly)?|old|former|original)(?:\s+(?:guidance|outlook|range))?\W*", rest, re.I):
        return {"na": True, "keep": False, "word": v}  # "$4.00 - $4.10 (prior)"
    if (v.kind == "money" and d) or not _tail_ok(rest, v):
        return {"na": True, "keep": False, "word": None}  # "+$0.10", "$0.10 higher", "5% in Cloud": fills its column, but is not a figure to show
    grow = bool(d) or bool(re.search(r"\b(?:growth|increase|decline|decrease|y/y|yoy|year[\s-]over[\s-]year)\b", rest, re.I))
    sign = -1 if re.match(r"decrease|decline|down", d) or re.search(r"\b(?:decline|decrease)\b", rest, re.I) else 1
    b = mp.group("basis")
    if v.signed:
        grow, sign = True, 1
    return {"val": v, "basis": None if not b else ("gaap" if b.lower() in ("gaap", "reported") else "adjusted"), "growth": grow, "sign": sign, "rest": rest,
            "cc": bool(re.search(r"\bcc\b|constant\s+currency|organic", rest, re.I)), "na": False}


_PAST_HEAD = re.compile(r"\b(?:three|six|nine|twelve|\d{1,2})[\s-]+(?:months|weeks)\s+ended\b|\b(?:quarters?|years?|periods?)\s+ended\b", re.I)
_AHEAD_WORD = re.compile(r"\b(?:ending|projected|forecast|guidance|outlook|estimated?|expected)\b", re.I)


def _past_heading(lines, nxt_line, L, cal):
    """Does this short line head a table of results ("Three Months Ended September 30,")? A date that lies ahead of the reported quarter does not."""
    if len(L.text) > 160 or not _PAST_HEAD.search(L.text) or _AHEAD_WORD.search(L.text):
        return False
    if L.bullet or re.match(r"\s*(?:\(?\w\)|[*\u2020\u2021]|note\b)", L.text, re.I) or re.search(r"[.;]\s*$", L.text) or len(L.text.split()) > 18:
        return False  # a footnote or a sentence, not a heading
    ahead, M = L.text, L
    for _ in range(3):
        M = nxt_line.get(M.i)
        if M is None:
            break
        if _AHEAD_WORD.search(M.text) and len(M.text) < 60:
            return False
        ahead += " " + M.text
    ds = []
    for m in _DATE_RE.finditer(re.sub(r"\s+", " ", ahead)):
        try:
            ds.append(_dt.date(int(m.group("y")), _MONTHS[m.group("mon").lower()], int(m.group("d"))))
        except ValueError:
            continue
    if cal.end is not None and ds and max(ds) > cal.end + _dt.timedelta(days=20):
        return False
    return True


def _merge_cells(cells):
    """Put back together what the filing's layout split over several cells: "$ | 1.10", "$1.17 | +/- $0.10", "$(0.42 | )", "$1.10 | to | $1.15"."""
    first, k = [], 0
    while k < len(cells):
        c, o = cells[k]
        if c in ("$", "US$") and k + 1 < len(cells) and re.match(r"\(?[\d.]", cells[k + 1][0]):
            first.append((c + cells[k + 1][0], o))
            k += 2
        else:
            first.append((c, o))
            k += 1
    cells, out, k = first, [], 0
    while k < len(cells):
        c, o = cells[k]
        nx = cells[k + 1][0] if k + 1 < len(cells) else ""
        if out and re.match(r"(?:\+\s?/\s?-|\u00b1|plus\s+or\s+minus)\s*(?:\$|[\d.]+\s?%)", c, re.I) and re.search(r"\d", out[-1][0]) and parse_cell(out[-1][0]):
            out[-1] = (out[-1][0] + " " + c, out[-1][1])
        elif out and c == ")" and re.match(r"(?:\$\s?\(|\(\s?\$)\s?[\d.,]+$", out[-1][0]):
            out[-1] = (out[-1][0] + ")", out[-1][1])
        elif out and c in (")%", "%", ") %") and re.match(r"[~<>+-]?\(?\s?[\d.]+$", out[-1][0]):
            out[-1] = (out[-1][0] + c.replace(" ", ""), out[-1][1])
        elif out and c.lower() in ("to", "through") and nx and parse_cell(out[-1][0]) and not _NA_RE.match(out[-1][0]) and not _NA_RE.match(nx) and \
                (parse_cell(nx) or re.fullmatch(r"\(?[\d,]+(?:\.\d+)?\)?", nx)):
            out[-1] = (out[-1][0] + " to " + nx, out[-1][1])
            k += 1
        else:
            out.append((c, o))
        k += 1
    return out


def _extract_tables(ctx):
    doc, cal = ctx.doc, ctx.cal
    lines = doc.lines
    hdr = []          # current header group: list of Col
    hdr_line = -1
    hdr_open = False  # still collecting header cells
    pend = []         # pending label texts: (text, line index, char offset)
    row = None        # {"labels": [...], "cells": [...], "first": line idx, "last": line idx}
    group_metric = None
    unit_note = None  # "(in millions)" seen in the block
    blocked = False   # under the heading of a results table, until the next guidance heading

    def flush():
        nonlocal row, group_metric
        if row is None:
            return
        r, row = row, None
        r["wide"], r["odd"], r["section"], r["side"] = wide, odd, section, side
        _emit_row(ctx, r, hdr, hdr_line, group_metric, unit_note, set_group)

    def set_group(lab):
        nonlocal group_metric
        group_metric = lab

    in_block = False
    nonblank = [L for L in lines if not L.blank]
    nxt_line = {a.i: b for a, b in zip(nonblank, nonblank[1:])}
    prev_nb = {b.i: a for a, b in zip(nonblank, nonblank[1:])}
    group_name = None  # the last name of a group of rows
    wide = 0           # number of columns on the header line, whether understood or not
    odd = []           # those that were not understood
    locked = False     # the guidance heading itself names a part of the company
    section = None     # a heading of its own that names a part of the company
    side = False       # under a heading that announces effects or sensitivities, not guidance
    for L in lines:
        if L.blank:
            continue
        if L.g is None:
            if in_block:
                flush()
                hdr, hdr_open, pend, group_metric, unit_note = [], False, [], None, None
                in_block = False
            blocked = False
            continue
        in_block = True
        txt = L.text
        row_label = L.kind == "guide" and L.i in nxt_line and bool(parse_label(txt)) and parse_cell(nxt_line[L.i].text.split("\t")[0].strip()) is not None
        if L.kind == "guide" and not row_label:
            flush()
            wide, odd, section, side = 0, [], None, False
            if len(txt) < 110 and not L.tab and L.heading and re.search(r"\b(?:estimated|expected|projected|anticipated)\s+(?:\w+\s+){0,3}(?:impacts?|effects?|benefits?)\b|^\W*(?:impacts?|effects?|sensitivit)", txt, re.I):
                side = True
            locked = not L.tab and ((len(txt) < 160 and _foreign_heading(txt, cal.own, ctx.parts)) or (len(txt) < 400 and not _intro_ok(txt, cal.own)))
            if locked:
                section = txt
            blocked = len(txt) < 160 and bool(_LONG_HEAD.search(txt))
            if blocked:
                flush()
                hdr, hdr_open, pend, group_metric = [], False, [], None
        elif not blocked and _past_heading(lines, nxt_line, L, cal):
            flush()
            hdr, hdr_open, pend, group_metric = [], False, [], None
            blocked = True
        if blocked:
            continue
        if L.proj is not None:
            # "Year Ended | Sep 30, 2027 | (Projected)": a column of projections in a reconciliation table
            flush()
            hdr, hdr_open, pend, group_metric = [], False, [], None
            if cal.end is None or not (20 < (L.proj - cal.end).days <= 760):
                blocked = True
                continue
            c = Col("period", period=Per("y", 0, 0, date=L.proj), text=txt)
            c.line, c.solo = L.i, True
            hdr, hdr_line = [c], L.i
            continue
        if not L.tab:
            whole = classify_header(txt)
            if L.kind == "guide" and whole is None:
                # a new guidance heading / intro sentence starts a new table context
                flush()
                hdr, hdr_open, pend, group_metric = [], False, [], None
                continue
            if len(txt) > 160:
                # a prose paragraph ends whatever table was open
                flush()
                hdr, hdr_open, pend = [], False, []
                continue
            if whole is None and L.heading and not parse_label(txt) and any(p.kind in ("q", "y", "mq") for p in find_periods(txt, bare_year=len(txt.split()) <= 6 and not re.search(r"[$%]", txt))) and not _prev_note(txt)[0]:
                # a sub-heading that names a period ("Fourth Quarter 2026 Considerations"): columns above no longer apply
                flush()
                hdr, hdr_open, pend, group_metric = [], False, [], None
                wide, odd = 0, []
                if _SIDE_HEAD.search(txt) and not re.search(r"[$%]|^\W*(?:includ|exclud|reflect|assum)", txt, re.I):
                    side = True
                elif _SO_FAR.search(txt) or _foreign_heading(txt, cal.own, ctx.parts):
                    section, side = txt, False
                elif not locked:
                    section, side = None, False
                continue
        cells = []
        off = 0
        for c in txt.split("\t"):
            if c.strip():
                cells.append((c.strip(), L.start + off))
            off += len(c) + 1
        cells = _merge_cells(cells)
        line_has_value = any(isinstance(parse_cell(c), dict) and not parse_cell(c).get("na") for c, _ in cells)
        line_has_header = any(h is not None and h.type != "fill" for h in (classify_header(c) for c, _ in cells))
        if L.tab and not line_has_value and len(cells) >= 2 and not any(parse_label(c) for c, _ in cells) and all(len(c) <= 70 for c, _ in cells) and \
                not any(re.fullmatch(r"\(?[\d.,]+\)?", c) and classify_header(c) is None for c, _ in cells[1:]):
            h0 = classify_header(cells[0][0])
            corner0 = (h0 is not None and h0.type == "fill") or bool(re.fullmatch(r"(?:key\s+|financial\s+)?(?:metrics?|measures?|items?|description|category|guidance|outlook)", cells[0][0].strip(" :"), re.I))
            rest = cells[1:] if corner0 else cells
            if line_has_header or corner0 or any(re.search(r"\b(?:guidance|outlook|targets?|actuals?|prior|current|previous|20\d\d[AEF]?|base(?:line)?|low|high|long[\s-]term|segment)\b|^(?:from|to|was|now|old|new)$", c, re.I) for c, _ in rest):
                flush()
                wide = len(rest)
                odd = [c for c, _ in rest if classify_header(c) is None and _other_header(c) is None and not re.fullmatch(_PLAIN_HEADER, c.strip(), re.I)]
        elif (L.heading if not L.tab else (len(cells) == 1 and _is_heading(txt.strip()))) and not line_has_value and L.kind != "guide" and not L.bullet:
            nx = nxt_line.get(L.i)
            nx_first = nx.text.split("\t")[0].strip() if nx is not None else ""
            if nx is not None and (parse_cell(nx_first) is None or (nx.tab and re.search(r"[A-Za-z]{3,}\s+[A-Za-z]{2,}", nx_first))):
                # not the label of a row whose figures follow on lines of their own
                past = [p for p in find_periods(txt, bare_year=True) if not p.comparator] if classify_header(txt) is None and not parse_label(txt) else []
                if _SIDE_HEAD.search(txt) and not parse_label(txt) and not re.search(r"[\d%$]|^\W*(?:includ|exclud|reflect|assum)", re.sub(r"\b20\d\d\b", "", txt), re.I):
                    flush()
                    side = True
                elif _section_text(txt) or (_SO_FAR.search(txt) and classify_header(txt) is None and _other_header(txt) is None) or re.search(r"\b5[23][\s-]?weeks?\b", txt) or (past and all(cal.resolve(p) is None for p in past) and cal.known):
                    flush()
                    section, side = txt, False
                elif re.search(r"\b(?:total|consolidated|company)\b", txt, re.I) or (classify_header(txt) is not None and not locked):
                    flush()
                    section, side = None, False
        for ci, (c, o) in enumerate(cells):
            pc = parse_cell(c)
            if pc is None and _worded(c) and (row is not None or (pend and ci > 0)):
                wv = next((v for v in find_values(c)), None)
                pc = {"na": True, "keep": False, "word": wv}  # fills its column, has no figure of its own
            if pc is not None and (row is not None or pend):
                if row is None:
                    row = {"labels": pend, "cells": [], "first": pend[0][1], "last": L.i, "start": pend[0][2], "end": L.start + len(txt)}
                    pend = []
                row["cells"].append((pc, c))
                row["last"] = L.i
                row["end"] = L.start + len(txt)
                hdr_open = False
                continue
            if pc is not None:
                continue  # value with no label in front: ignore
            hc = classify_header(c)
            if hc is None and (hdr_open or line_has_header):
                hc = _other_header(c)
            is_row_label = hc is not None and ci == 0 and line_has_value
            if hc is not None and hc.type == "basis" and len(cells) == 1 and not hdr_open:
                nx = nxt_line.get(L.i)
                nx_first = nx.text.split("\t")[0].strip() if nx is not None else ""
                if nx is None or classify_header(nx_first) is None:
                    is_row_label = True
            if hc is not None and not is_row_label:
                flush()
                hc.line, hc.solo, hc.guide = L.i, not L.tab, L.kind == "guide"
                if not hdr_open and hc.type == "period" and hc.val is None and hc.solo and not hc.guide and hdr_line >= 0 and L.i - hdr_line <= 30 and \
                        sum(1 for x in hdr if x.type in ("rev", "date", "other", "basis", "range")) >= 2 and cal.resolve(hc.period) is not None:
                    # the name of a group of rows ("FY'26") under columns that keep their meaning
                    hdr = [x for x in hdr if not (x.type == "period" and x.solo)] + [hc]
                    pend, group_metric, group_name = [], None, hc
                    continue
                if not hdr_open:
                    prev_line = prev_nb.get(L.i)
                    under = group_name is not None and prev_line is not None and (prev_line.i == group_name.line or L.i == group_name.line)
                    hdr, hdr_line = ([group_name] if under else []), L.i
                    hdr_open = True
                    group_metric = None if not pend else group_metric
                hdr.append(hc)
                if hc.type == "fill" and hc.scale:
                    unit_note = hc.scale
                continue
            # text cell
            if row is not None and row["last"] >= L.i - 2 and re.match(r"(?:to|and|through|-)(?:\s*(?:approximately\s+|about\s+)?[$\d(~].*)?$", c, re.I):
                row = None  # the other end of a range on a line of its own: the row cannot be read
                hdr_open = False
                continue
            if row is not None:
                pv, same = _prev_note(c)
                if pv is not None or same:
                    row["note"] = (pv, same)
                    flush()
                    hdr_open = False
                    continue
            if row is not None and _BULLET_RE.match(c) and not parse_label(c):
                continue  # sub-notes inside a row ("\u2022Approx. 3% currency tailwind")
            if row is not None and row["last"] == L.i and any(
                    isinstance(parse_cell(c2), dict) and not parse_cell(c2).get("na") for c2, _ in cells[ci + 1:]):
                row = None  # text in the middle of a row's values: columns cannot be told apart, drop the row
            flush()
            hdr_open = False
            if re.fullmatch(r"\(?\s*(?:\$\s*)?in\s+(?:millions|billions)[^)]*\)?", c, re.I):
                unit_note = 1e9 if "billion" in c.lower() else 1e6
                continue
            pend.append((c, L.i, o))
            if len(pend) > 4:
                pend = pend[-4:]
    flush()


def _arrange(hdr, cal, n=None):
    """The header cells of a table laid out as columns -> (columns, period of the whole table or None, rearranged?).
    A column is a dict with any of period / actual / basis / rev / date / range / other.  None when the layout is not clear."""
    cols = [c for c in hdr if c.type not in ("fill", "note")]
    table_period, changed = None, False

    def pkey(c):
        r = cal.resolve(c.period) if c.period is not None else None
        return r[:3] if r else None

    # a guidance heading that names its period is not a column of the table under it
    while len(cols) > 1 and cols[0].type == "period" and cols[0].guide and cols[0].solo and cols[0].val is None and \
            (any(not c.solo for c in cols[1:]) or (n is not None and n >= 2 and len(cols) - 1 == n and all(c.type != "period" for c in cols[1:])) or (cols[1].type == "period" and cols[1].solo and pkey(cols[1]) == pkey(cols[0]) is not None)):
        table_period = cols[0].period
        cols = cols[1:]
        changed = True
    # a heading cell broken over two lines: a year and "Guide" / "Prior"
    brk = [i for i in range(len(cols) - 1) if cols[i].type == "period" and cols[i + 1].type == "rev" and cols[i + 1].period is None and cols[i + 1].line == cols[i].line + 1
           and not any(c.line == cols[i].line for c in cols[i + 1:]) and not any(c.line == cols[i + 1].line for c in cols[:i + 1])]
    if brk and len(brk) == sum(1 for c in cols if c.type == "rev") and (len(brk) >= 2 or not cols[brk[0]].solo):
        out, i = [], 0
        while i < len(cols):
            if i in brk:
                m = Col("rev", val=cols[i + 1].val, period=cols[i].period, date=cols[i + 1].date, text=cols[i].text + " " + cols[i + 1].text)
                m.line = cols[i].line
                out.append(m)
                i += 2
            else:
                out.append(cols[i])
                i += 1
        cols, changed = out, True
        joined = True
    else:
        joined = False

    def one(c):
        d = {}
        if c.type == "period":
            d["period"] = c.period
            if c.val == "actual":
                d["actual"] = True
        elif c.type == "rev":
            d["rev"], d["date"] = c.val, c.date
            if c.period is not None:
                d["period"] = c.period
        elif c.type == "date":
            d["date"], d["month"] = c.date, c.month
            if c.period is not None:
                d["period"] = c.period
        elif c.type == "basis":
            d["basis"] = c.val
        elif c.type == "range":
            d["range"] = c.val
        else:
            d["other"] = True
        return d

    groups = [cols] if joined else []
    for c in cols if not joined else []:
        if groups and (groups[-1][-1].line == c.line or (groups[-1][-1].solo and c.solo)):
            groups[-1].append(c)
        else:
            groups.append([c])
    if len(groups) == 1:
        g = groups[0]
        if len(g) > 1 and g[-1].type == "period" and g[-1].solo and g[-1].val is None and sum(1 for c in g[:-1] if c.type in ("rev", "date", "other", "basis", "range")) >= 2 \
                and not any(c.type == "period" and c.val is None for c in g[:-1]):
            table_period = g[-1].period  # the name of the first group of rows, right under the column headings
            g, changed = g[:-1], True
        return [one(c) for c in g], table_period, changed
    if len(groups) == 2:
        up, low = groups
        if up[0].solo and low[0].solo is False and len(up) == 1 and up[0].type == "period" and up[0].val is None and not any(c.type == "period" for c in low):
            return [one(c) for c in low], up[0].period, True  # one heading over all the columns
        if low[0].solo and len(low) == 1 and low[0].type == "period" and low[0].val is None and len(up) >= 2 and not any(c.type == "period" and c.val is None for c in up):
            return [one(c) for c in up], low[0].period, True  # the name of a group of rows
        k, m = len(up), len(low)
        tu, tl = {c.type for c in up}, {c.type for c in low}
        if k >= 2 and m > k and m % k == 0 and not (tu & tl) and tl <= {"range", "basis", "adj", "rev", "date"} and tu <= {"period", "basis", "rev", "date"}:
            j = m // k
            blocks = [low[i * j:(i + 1) * j] for i in range(k)]
            sig = [[(c.type, c.val) for c in bl] for bl in blocks]
            if all(s == sig[0] for s in sig) and len({str(x) for x in sig[0]}) == j:
                return [{**one(u), **one(c)} for u, bl in zip(up, blocks) for c in bl], table_period, True
        if k == m and k >= 2 and not (tu & tl) and tl | tu <= {"range", "basis", "rev", "date", "period"}:
            return [{**one(u), **one(c)} for u, c in zip(up, low)], table_period, True
    return None, table_period, changed


def _pick_cells(cells, cols, cal, table_period):
    """Cells of one row matched with the columns of _arrange() -> list of (cell, basis, period, previous cell), or None when anything is ambiguous."""
    if cols is None or len(cells) != len(cols):
        return None

    def usable(ci):
        return ci is not None and not ci.get("na")

    groups = {}
    for (c, _), col in zip(cells, cols):
        if col.get("other") or col.get("actual") or col.get("range") == "mid":
            continue
        per = col.get("period") or table_period
        if per is not None:
            r = cal.resolve(per)
            if r is None:
                if col.get("period") is not None:
                    continue  # a period that has been reported: last year's actual figure
                return None
            key = (r[:3], col.get("basis"))
        else:
            key = (None, col.get("basis"))
        groups.setdefault(key, []).append((c, col, per))
    if len({k[0] for k in groups}) > 1 and any(k[0] is None for k in groups):
        return None
    out = []
    for (_, basis), g in groups.items():
        per = g[0][2]
        rev = [x for x in g if x[1].get("rev") or x[1].get("date") or x[1].get("month")]
        if rev and len(rev) != len(g):
            return None
        rng = [x for x in g if x[1].get("range")]
        if rng and len(rng) != len(g):
            return None

        def vint(col):
            if col.get("date"):
                return col["date"]
            if col.get("month") and cal.filed is not None:
                y = cal.filed.year if col["month"] <= cal.filed.month else cal.filed.year - 1
                return _dt.date(y, col["month"], 28)
            return None

        def state(col):
            return (col.get("rev"), vint(col))

        states = []
        for x in g:
            if state(x[1]) not in states:
                states.append(state(x[1]))
        cur = prv = None
        if len(states) == 1:
            if states[0][0] in ("prev", "orig"):
                return None
            cur = states[0]
        else:
            if all(s[0] for s in states):
                cc = [s for s in states if s[0] == "cur"]
                pp = [s for s in states if s[0] == "prev"] or [s for s in states if s[0] == "orig"]
                if len(cc) != 1 or len(pp) > 1:
                    return None
                cur, prv = cc[0], pp[0]
            elif any(s[0] == "cur" for s in states) and len(states) == 2 and not any(s[0] in ("prev", "orig") for s in states):
                cur = next(s for s in states if s[0] == "cur")
                prv = next(s for s in states if s is not cur)
            elif all(s[1] for s in states):
                order = sorted(states, key=lambda s: s[1])
                if order[-1][0] in ("prev", "orig") or any(s[0] == "cur" for s in order[:-1]):
                    return None
                if len({s[1] for s in states}) != len(states) or (cal.filed is not None and order[-1][1] > cal.filed + _dt.timedelta(days=31)):
                    return None
                cur = order[-1]
                prv = order[-2] if (order[-1][1] - order[-2][1]).days <= 200 else None
            else:
                return None

        def cell_of(s):
            xs = [x for x in g if state(x[1]) == s]
            if rng:
                lo = next((x[0] for x in xs if x[1].get("range") == "low"), None)
                hi = next((x[0] for x in xs if x[1].get("range") == "high"), None)
                return _joined(lo, hi) if len(xs) == 2 and usable(lo) and usable(hi) else None
            return xs[0][0] if len(xs) == 1 else None

        c = cell_of(cur)
        if c is None:
            if any(usable(x[0]) for x in g):
                return None
            continue
        if not usable(c):
            continue
        pc = cell_of(prv) if prv is not None else None
        out.append((c, c.get("basis") or basis, per, pc if usable(pc) or (pc and pc.get("word")) else None))
    return out or None


def _joined(lo, hi):
    """The cells of a Low and a High column as one range."""
    a, b = lo["val"], hi["val"]
    if a.kind != b.kind or a.form != "point" or b.form != "point" or a.vague or b.vague:
        return None
    if not a.low < b.low:
        if a.low == b.low:
            return lo
        if not (a.low < 0 and b.low < 0):
            return None
        a, b = b, a  # losses: the "low" column may hold the smaller loss
    v = Val(a.kind, "range", a.low, b.low, a.scale or b.scale, a.start, a.end, a.currency)
    v.decimals, v.signed = a.decimals and b.decimals, a.signed or b.signed
    return {"val": v, "basis": None, "growth": lo.get("growth") or hi.get("growth"), "sign": 1 if v.signed else lo.get("sign", 1), "cc": False, "na": False}


_SO_FAR = re.compile(r"\b(?:year[\s-]to[\s-]date|ytd|trailing|last\s+twelve|(?:three|six|nine)[\s-]months|to\s+date|actuals?|achieved|realized)\b", re.I)
_SIDE_HEAD = re.compile(r"\b(?:sensitivit(?:y|ies)|impacts?|effects?|headwinds?|tailwinds?|contributions?|accretion|dilution|bridge|walk)\b", re.I)
_NOT_SECTION = re.compile(r"\b(?:profit|margin|income|ebitda|ebit|eps|earnings|cash|flow|tax|capital|expenditures?|expenses?|shares?|rate|interest|costs?|depreciation|amortization|metrics?|measures?|assumptions?|"
                          r"considerations?|details?|notes?|per\s+share|sales|revenues?|growth|return|leverage|debt|inventory|stores?|units?|range|low|high|prior|previous|updated|current|new|actuals?|change|approximately|"
                          r"unaudited|gaap|non-gaap|adjusted|reported|organic|diluted|basic|exchange|currency|acquisitions?|divestitures?|translation|compensation|dividends?|repurchases?|continuing|operations|performance|targets?|statement|profitability|balance\s+sheet|shareholders?|stockholders?)\b", re.I)


_PLAIN_HEADER = r"(?:(?:fy\d*|full|year|fiscal|guidance|outlook|ranges?|amounts?|values?|estimates?d?|forecasts?|company|consolidated|total|expected|projected|20\d\d|q[1-4]|approximately|low|high|to|of|the|our|in|millions|billions|percent|unaudited|dollars|\$|%)[\W_]*)+"


def _section_text(t):
    """A stand-alone line of a table that names a part of the company ("Performance Materials", "Cloud")."""
    return _scoping_text(t) and not _NOT_SECTION.search(t) and _clean_label(t)[:1].isupper()


_REGION = re.compile(r"\b(?:north\s+america|south\s+america|latin\s+america|americas|europe|emea|china|asia|apac|japan|india|canada|mexico|brazil|international|domestic|u\.s\.|united\s+states)\b", re.I)


_HEAD_WORDS = set("""unaudited summary table update updates assumptions commentary reconciliation reconciliations measures metrics select selected additional considerations preliminary initial information
 highlights details overview key item items statement statements reaffirmed raised increased lowered maintained unchanged continued all-in""".split())


_HEAD_ADJ = set("""financial corporate key strategic capital operational operating earnings market management investor modeling detailed improved strong positive raised increased reaffirmed expected other near-term
 short-term longer-term forward forward-looking annual quarterly holiday seasonal sales revenue eps profit margin cash flow tax store tariff fx currency sustainability fiscal allocation return capital balance sheet profitability growth
 q1 q2 q3 q4 company's full-year stand-alone consolidated unchanged narrowed lowered today's formal official published recent prior previous old original earlier long-term long medium-term""".split())


def _intro_ok(t, own):
    """Does the sentence that introduces a list ("For the full year 2026, the Company expects:") speak of the whole company, unconditionally?"""
    sents = split_sentences(t)
    if len(t) > 400 and not t.rstrip().endswith(":"):
        return True  # a paragraph, not an introduction
    if sents:
        t = t[sents[-1][0]:sents[-1][1]] if t.rstrip().endswith(":") else t[sents[0][0]:sents[0][1]]
    if _SUPPOSE.search(t):
        return False
    m = re.search(rf"\b(?:{_CUE_VERB})\b", t, re.I)
    if m:
        if not _lead_scope_ok(t, m.start(), [], 0, own) or not _subject_ok(t, m.start(), [], 0, own):
            return False
    mm = re.search(r"\b(?:guidance|outlook|expectations|targets|following|results)\b[^:.]{0,24}?\b(?:for|in)\s+(?:the\s+|its\s+|our\s+)?(?P<x>[A-Z][\w&.'-]*)", t)
    if mm and not _known_word(mm.group("x"), own) and not re.match(r"\w+\s*:", t[mm.start("x"):]) and mm.group("x").lower() not in _HEAD_WORDS | _HEAD_ADJ:
        return False
    return True


def _foreign_heading(t, own, parts):
    """A guidance heading that limits itself to a segment, a region or another company ("Cloud Segment 2026 Outlook", "Meridian Joint Venture Guidance")."""
    if len(t) > 110 or re.search(r"[$%]|[.;]\s", t) or re.search(rf"\b(?:{_CUE_VERB})\b", re.sub(r"\b(?:projected|estimated|expected)\b", "", t, flags=re.I), re.I):
        return False
    if re.search(r"\b(?:segments?|divisions?|joint\s+ventures?|subsidiar(?:y|ies)|business\s+units?|spinco|remainco)\b", t, re.I) and not re.search(r"\b(?:consolidated|total|company)\b|\bby\s+segment\b|\band\s+segment\b|\bsegment\s+(?:and|guidance\s+and)\b", t, re.I):
        return True
    if _REGION.search(t) and not re.search(r"\b(?:consolidated|total|company)\b", t, re.I) and not any(w.lower() in own for w in re.findall(r"[A-Za-z.]+", _REGION.search(t).group(0))):
        return True
    mh = re.match(r"\W*((?:[A-Z0-9][\w&.'/-]*\s+){1,4})(?:Outlook|Guidance|Forecast)\b", t)
    if mh and len(t.split()) <= 8 and not _HEADLINE_VERB.search(t) and not re.search(rf"\b(?:{_ACT_DIR}|{_ACT_KEEP}|and|&|on|with)\b", mh.group(1), re.I) and \
            any(not _known_word(w, own) and w.lower().strip(".'") not in _HEAD_ADJ | _HEAD_WORDS for w in mh.group(1).split()):
        return True  # "Aerospace Outlook", "Cloud Guidance for Fiscal 2026"
    md = re.search(r"\s(?:-|:)\s+([A-Z][\w&.-]*(?:\s+[A-Z][\w&.-]*){0,2})\s*$", t)
    if md and re.search(r"\b(?:guidance|outlook)\b", t[:md.start()], re.I) and not any(_known_word(w, own) or w.lower() in _HEAD_WORDS for w in md.group(1).split()):
        return True  # "Full Year 2026 Guidance - Cloud"
    words = [re.sub(r"'s?$", "", w.lower()).strip(".") for w in re.findall(r"[A-Za-z][\w&.'-]*", t)]
    return any(w in parts and w not in own and not _known_word(w, own) for w in words)


def _parts_of(text, own):
    """Names the release uses for parts of the company: words in front of "segment", "segment revenue" or that head a "... revenue" row of its tables."""
    out = {}
    for m in re.finditer(r"\b([A-Z][\w&.-]+)\s+(?:segment|division|business\s+unit)\b", text):
        out[m.group(1).lower()] = out.get(m.group(1).lower(), 0) + 1
    for m in re.finditer(r"(?m)^\s*(?:[-\u2022o]\s*)?([A-Z][\w&.-]+)\s+(?:net\s+)?(?:revenues?|sales)\b", text):
        out[m.group(1).lower()] = out.get(m.group(1).lower(), 0) + 1
    return {w for w in out if w not in own and not _known_word(w, own) and w not in ("cost", "the", "other", "record", "strong", "product", "products", "service", "services", "unaudited", "key", "reportable", "operating", "business",
                                                                                     "quarterly", "historical", "supplemental", "summary", "third", "second", "first", "fourth", "corporate", "increased", "higher", "lower", "gross", "our", "by")}


def _emit_row(ctx, r, hdr, hdr_line, group_metric, unit_note, set_group):
    doc, cal = ctx.doc, ctx.cal
    labels = r["labels"]
    # ---- which metric ----
    lab = None
    mods = []
    lab_line, lab_off = labels[-1][1], labels[-1][2]
    if not r.get("split") and len(labels) >= 2 and labels[-1][1] - labels[-2][1] == 1:
        # two labels stacked in one cell, a growth rate and a level ("Sales growth" / "Sales"): the figures go by their unit
        la, lb = parse_label(labels[-2][0]), parse_label(labels[-1][0])
        if la and lb and la["metric"] == lb["metric"] and la["basis"] == lb["basis"] and la["growth"] != lb["growth"]:
            for lb_i, want in ((-2, la), (-1, lb)):
                kind = "pct" if want["growth"] else "money"
                part = dict(r)
                part["labels"], part["split"] = [labels[lb_i]], True
                part["cells"] = [c for c in r["cells"] if (c[0]["val"].kind if c[0].get("val") else ("pct" if c[0].get("word", 0) != 0 else kind)) == kind]
                _emit_row(ctx, part, hdr, hdr_line, None, unit_note, set_group)
            return
    if parse_label(labels[-1][0]) is None and _modifier_label(labels[-1][0]) is None:
        # a label wrapped over two or three lines: "Net income" / "per diluted share", "Diluted EPS" / "(Continuing Operations)"
        for k in (2, 3):
            part = labels[-k:]
            if len(part) < k or any(y[1] - x[1] > 1 for x, y in zip(part, part[1:])):
                break
            pl = parse_label(" ".join(x[0] for x in part))
            if pl:
                labels = labels[:-k] + [(" ".join(x[0] for x in part), part[0][1], part[0][2])]
                lab_line, lab_off = part[0][1], part[0][2]
                break
    if len(labels) >= 2 and labels[-1][1] - labels[-2][1] == 1 and re.search(r"\b(?:on|to|of|from|in|for|per|by|and|excluding|including|less|plus)\s*$", _clean_label(labels[-2][0]), re.I) \
            and not parse_label(labels[-2][0] + " " + labels[-1][0]):
        return  # "Tariff impact on" / "diluted earnings per share"
    row_period = None
    if re.search(r"20\d\d\s*(?:-|to|through|/)\s*(?:20)?\d\d\b", labels[-1][0]):
        return  # "EPS growth, 2026-2028"
    if _modifier_label(labels[-1][0]) is None:
        # "FY26 adjusted EPS", "Q4 2026 revenue growth": the period is part of the label
        txt = labels[-1][0]
        ps = find_periods(_mask_footnotes(txt), bare_year=True)
        if len(ps) > 1 and parse_label(txt) and not any(p.comparator for p in ps):
            return
        if len(ps) == 1 and not ps[0].comparator and (parse_label(txt) is None or ps[0].kind in ("half", "nq", "ny", "qd", "mq", "q") or ps[0].fy is not None):
            rest = (txt[:ps[0].start] + " " + txt[ps[0].end:]).strip(" ,:-")
            if parse_label(txt) and not parse_label(rest):
                return
            if parse_label(rest):
                row_period = ps[0]
                labels = labels[:-1] + [(rest, labels[-1][1], labels[-1][2])]
    for text, li, off in reversed(labels):
        if lab is None:
            pl = parse_label(text)
            if pl:
                lab = pl
                lab_line, lab_off = li, off
                continue
            ml = _modifier_label(text)
            if ml:
                mods.append(ml)
                continue
            break
        else:
            # the line just above the metric label may carry its basis ("Non-GAAP" / "EPS")
            ml = _modifier_label(text)
            if ml and ml[0] == "basis" and lab["basis"] == "unspecified" and lab_line - li <= 2:
                lab = dict(lab)
                lab["basis"] = ml[1]
                lab_line, lab_off = li, off
            break
    if lab is None:
        if mods and len(mods) == 1 and mods[0][0] == "basis" and len(labels) == 1 and group_metric is not None:
            lab = dict(group_metric)
        else:
            return
    elif any(m[0] == "basis" for m in mods):
        set_group(dict(lab))
    lab = dict(lab)
    if lab["metric"] == "revenue" and not re.search(r"\b(?:total|consolidated|company)\b", lab.get("label", ""), re.I):
        above = [x for x in labels if x[1] < lab_line and lab_line - x[1] <= 3]
        if above and not _modifier_label(above[-1][0]) and not parse_label(above[-1][0]) and _scoping_text(above[-1][0]):
            return  # a segment name right above the row label
    if r.get("side"):
        return  # "Estimated impact on 2026": effects, not the guidance itself
    if r.get("section") and not (lab["metric"] == "revenue" and re.search(r"\b(?:total|consolidated|company)\b", lab.get("label", ""), re.I)):
        return  # rows of a part of the company
    r = dict(r)
    r["first"], r["start"] = lab_line, lab_off
    for kind, val in mods:
        if kind == "basis":
            lab["basis"] = val
        elif kind == "change":
            lab["change_sub"] = True
    cells = [c for c in r["cells"]]
    n = len(cells)
    if n == 0:
        return
    # ---- columns ----
    cols = [c for c in hdr if c.type in ("basis", "rev", "date", "period", "adj", "range")] if hdr_line >= 0 and hdr_line <= r["first"] + 0 and r["first"] - hdr_line <= 45 else []
    scale = lab.get("scale") or next((c.scale for c in hdr if c.type == "fill" and c.scale), None) or unit_note
    n_rev = sum(1 for c in cols if c.type == "rev")
    n_date = sum(1 for c in cols if c.type == "date")
    n_basis = sum(1 for c in cols if c.type == "basis")
    n_per = sum(1 for c in cols if c.type == "period")
    n_rng = sum(1 for c in cols if c.type == "range")
    hdr_period = None
    pcs = [c for c in cols if c.type == "period"]
    emb = [c.period for c in cols if c.type == "rev" and c.period is not None]
    picks = []  # (cellinfo, basis override, Per or None, prev cellinfo or None, keep)

    if any(c.type == "rev" and (c.val == "prev" or (c.val == "orig" and not re.match(r"\W*initial", c.text, re.I))) for c in cols) and not any(c.type == "rev" and c.val == "cur" for c in cols) and \
            not any(c.type == "date" for c in cols) and sum(1 for c in cols if c.type == "rev") == 1 and not any(c.type == "other" for c in hdr) and n <= 1:
        return  # the only column is headed "Prior Guidance"
    if len([c for c in cols if c.type in ("rev", "date")]) == 1 and any(c.type in ("rev", "date") and c.val != "cur" and c.date and cal.filed is not None and (cal.filed - c.date).days > 20 for c in cols):
        return  # the only column is headed with the date of an earlier statement
    if any(lines_old for lines_old in (doc.lines[r["first"]].old,)):
        return  # under the heading of an earlier guidance
    wide = r.get("wide") or 0
    if wide >= 2 and n == 1 and not (n_basis >= 2 and wide <= n_basis + n_per):
        return  # one figure under several columns: which one it belongs to is not known
    if n == 1 and r.get("odd") and len(r["odd"]) == wide:
        return  # the figure stands under a heading nobody understands ("Long-Term Target", "2025 Baseline")

    def cur_prev_index(ccols):
        if all(c.type == "rev" for c in ccols):
            cur = [i for i, c in enumerate(ccols) if c.val == "cur"]
            prv = [i for i, c in enumerate(ccols) if c.val == "prev"]
            org = [i for i, c in enumerate(ccols) if c.val == "orig"]
            if len(cur) != 1:
                return None
            p = prv[-1] if len(prv) >= 1 else (org[0] if len(org) == 1 else None)
            if len(prv) > 1:
                return None
            return cur[0], p
        if all(c.type == "date" and c.date for c in ccols):
            order = sorted(range(len(ccols)), key=lambda i: ccols[i].date)
            if len({c.date for c in ccols}) != len(ccols):
                return None
            if cal.filed is not None and ccols[order[-1]].date > cal.filed + _dt.timedelta(days=31):
                return None  # not the dates of two guidance statements
            # a column a year older is last year's guidance, not what this one replaces
            return order[-1], (order[-2] if (ccols[order[-1]].date - ccols[order[-2]].date).days <= 200 else None)
        return None

    dim = None
    rd = [c for c in cols if c.type in ("rev", "date")]
    if n_rev >= 2 and n_rev == len(rd):
        dim = "rev"
        dcols = rd
    elif n_date >= 1 and len(rd) >= 2 and all(c.date for c in rd):
        dim = "rev"
        dcols = [Col("date", date=c.date, text=c.text) for c in rd]
    elif n_basis >= 2:
        dim = "basis"
        dcols = [c for c in cols if c.type in ("basis", "adj")]
    elif n_per >= 2:
        dim = "period"
        dcols = pcs
    elif n_rng >= 2:
        dim = "range"
        dcols = [c for c in cols if c.type == "range"]
    if dim != "period" and len(pcs) == 1:
        hdr_period = pcs[0].period
    elif dim == "rev" and emb and len({(p.kind, p.q, p.fy) for p in emb}) == 1:
        hdr_period = emb[0]

    def usable(ci):
        return ci is not None and not ci.get("na")

    hdr = list(hdr)
    plain = [c for c in hdr if c.type == "fill" and not c.scale and re.search(r"\b(?:guidance|outlook|forecast|target)\b", c.text, re.I)]
    own_cols = [c for c in hdr if not (c.type == "fill" and (c.scale or c not in plain)) and c.type != "note" and not (c.guide and c.solo and (c.type == "period" or c is hdr[0]))]
    if plain and n >= 2 and any(c.type == "other" or (c.type == "rev" and c.val in ("prev", "orig")) for c in own_cols) and not any(c.type == "rev" and c.val == "cur" for c in own_cols):
        take = plain if len(own_cols) == n else (plain[1:] if len(own_cols) == n + 1 and own_cols[0] is plain[0] else [])
        if len(take) == 1:
            new = Col("rev", val="cur", text=take[0].text)
            new.line, new.solo, new.guide = take[0].line, take[0].solo, False
            hdr[hdr.index(take[0])] = new
            cols = cols + [new] if cols else [new]
    acols, aper, arranged = _arrange(hdr, cal, n) if cols else (None, None, False)
    if plain and any(c.type == "rev" and c in hdr and c not in cols for c in hdr):
        arranged = True
    corner = acols is not None and len(acols) == n + 1 > 2 and set(acols[0]) == {"basis"} and not any(c.get("basis") for c in acols[1:])
    mixed = acols is not None and len(acols) == n and any("period" in c and not (c.get("rev") or c.get("date")) for c in acols) and any(c.get("rev") or c.get("date") for c in acols)
    if arranged or corner or mixed or any(c.type == "other" for c in hdr) or any(c.type == "date" and c.date is None for c in cols):
        # columns of more than one kind: every cell must fall under a column whose meaning is known
        grid = _pick_cells(cells, acols[1:] if corner else acols, cal, aper)
        hdr_period = aper
        if grid is not None:
            picks = [(c, b, p, pv) for c, b, p, pv in grid]
            if corner and lab["basis"] == "unspecified":
                lab["basis"] = acols[0]["basis"]  # "Non-GAAP" in the corner of the table names the basis of every row
        elif aper is not None and n == 1 and usable(cells[0][0]) and acols is not None and all(c.get("basis") for c in acols):
            picks = [(cells[0][0], cells[0][0].get("basis"), None, None)]
        if not picks:
            return
    elif len(pcs) == 1 and dim != "period" and pcs[0].val == "actual":
        return
    elif dim is None:
        inline = [c for c, _ in cells if usable(c) and c.get("basis")]
        live = [c for c, _ in cells if usable(c)]
        if n == 1 and usable(cells[0][0]):
            picks.append((cells[0][0], cells[0][0].get("basis"), None, None))
        elif n == 2 and lab.get("change_sub") and len(live) == 2 and live[0]["val"].kind == "money" and live[1]["val"].kind == "pct":
            picks.append((live[0], None, None, None))
            g2 = dict(live[1])
            g2["growth"] = True
            picks.append((g2, None, None, None))
        elif n >= 2 and len(live) == 1 and all(c.get("keep") for c, _ in cells if not usable(c)):
            # "no change | At least $20 billion": whichever column is which, the printed value still stands
            picks.append((live[0], live[0].get("basis"), None, live[0], "keep"))
        elif n == 2 and len(inline) == 2 and inline[0]["basis"] != inline[1]["basis"]:
            for c, _ in cells:
                picks.append((c, c["basis"], None, None))
        else:
            return
    elif dim == "basis":
        if n == len(dcols):
            for (c, _), col in zip(cells, dcols):
                if col.type == "basis" and usable(c):
                    picks.append((c, c.get("basis") or col.val, None, None))
        elif n == 1 and usable(cells[0][0]):
            picks.append((cells[0][0], cells[0][0].get("basis"), None, None))
        elif n == 2 and len(dcols) == 2:
            bcols = [c for c in dcols if c.type == "basis"]
            for (c, _), col in zip(cells, bcols):
                if usable(c):
                    picks.append((c, c.get("basis") or col.val, None, None))
        else:
            return
    elif dim == "rev":
        cp = cur_prev_index(dcols)
        if cp is None:
            return
        ci, pi = cp
        k = len(dcols)
        if n == k:
            cur = cells[ci][0]
            prv = cells[pi][0] if pi is not None else None
            if cur.get("na"):
                if cur.get("keep") and usable(prv):
                    # "no change" in the current column: the earlier column still stands
                    order = list(range(k))
                    if all(c.type == "date" for c in dcols):
                        order = sorted(range(k), key=lambda i: dcols[i].date)
                    else:
                        order = [i for i in range(k) if i != ci] + [ci]
                    src = None
                    for i in reversed(order[:-1]):
                        if usable(cells[i][0]):
                            src = cells[i][0]
                            break
                    if src is not None:
                        picks.append((src, src.get("basis"), None, src, "keep"))
                else:
                    return
            else:
                if prv is not None and prv.get("na") and prv.get("keep"):
                    prv = None
                picks.append((cur, cur.get("basis"), None, prv if usable(prv) or (prv and prv.get("word")) else None))
        elif n == 2 * k and lab.get("change_sub"):
            kinds = [c.get("val").kind if usable(c) else None for c, _ in cells]
            if all(kinds[2 * j] == "money" and kinds[2 * j + 1] == "pct" for j in range(k)):
                picks.append((cells[2 * ci][0], None, None, cells[2 * pi][0] if pi is not None else None))
                g = dict(cells[2 * ci + 1][0])
                g["growth"] = True
                pg = cells[2 * pi + 1][0] if pi is not None else None
                picks.append((g, None, None, pg))
            else:
                return
        else:
            return
    elif dim == "period":
        if n != len(dcols):
            return
        for (c, _), col in zip(cells, dcols):
            if usable(c) and col.val != "actual":
                picks.append((c, c.get("basis"), col.period, None))
    elif dim == "range":
        if n != len(dcols):
            return
        lo = next((c for (c, _), col in zip(cells, dcols) if col.val == "low"), None)
        hi = next((c for (c, _), col in zip(cells, dcols) if col.val == "high"), None)
        if not (usable(lo) and usable(hi)):
            return
        a, b = lo["val"], hi["val"]
        if a.kind != b.kind or a.form != "point" or b.form != "point" or not (a.low < b.low):
            return
        v = Val(a.kind, "range", a.low, b.low, a.scale or b.scale, a.start, a.end, a.currency)
        v.decimals = a.decimals and b.decimals
        picks.append(({"val": v, "basis": None, "growth": lo.get("growth"), "sign": 1, "cc": False, "na": False}, None, None, None))
    bare = [c for c in cols if c.type == "period" and not c.guide and re.fullmatch(r"\W*(?:FY\s?)?20\d\d\W*", c.text)]
    if len(bare) >= 2 and any(cal.resolve(c.period) is None for c in bare):
        # "2026 | 2025 | Change": the layout of a results table; only a figure that is plainly an estimate is taken from it
        picks = [pk for pk in picks if pk[0]["val"].form != "point" or pk[0]["val"].approx]
    if not picks:
        return
    # ---- period ----
    ctx_per = None
    if row_period is not None:
        if any(pk[2] is not None and cal.resolve(pk[2]) != cal.resolve(row_period) for pk in picks):
            return
        hdr_period = row_period
    if hdr_period is not None:
        rr = cal.resolve(hdr_period)
        if rr is None:
            return
        ctx_per = (rr, hdr_period.date if hdr_period.date not in (None, "bare") else None, 0.1 if rr[3] else 0.05)
    elif any(pk[2] is None for pk in picks):
        ctx_per = _context_period(ctx, r["first"], limit=80)
        if ctx_per is None:
            return
    if ctx_per is not None and not ctx_per[0][3] and _past_block(doc, cal, doc.lines[r["first"]].g):
        return
    head_txt = " ".join(doc.lines[k].text for k in range(max(0, (doc.lines[r["first"]].g or 0) - 1), (doc.lines[r["first"]].g or 0) + 1))
    action_hint = _action_from_text(head_txt + " " + " ".join(c.text for c in hdr))
    for pk in picks:
        c, basis_o, pcol, prv = pk[0], pk[1], pk[2], pk[3]
        keep = len(pk) > 4
        v = c["val"]
        if v.kind == "money" and lab["metric"] == "eps" and lab["growth"] and not lab.get("change_sub"):
            continue  # "EPS growth | $0.10 to $0.12" is a step, not a level
        if pcol is not None:
            rr = cal.resolve(pcol)
            if rr is None:
                continue
            per = (rr[0], rr[1], rr[2], rr[3], cal.period_end(rr[0], rr[1], rr[2], pcol.date if pcol.date not in (None, "bare") else None))
            pstr = 0.1 if rr[3] else 0.05
        else:
            rr, pdate, pstr = ctx_per
            per = (rr[0], rr[1], rr[2], rr[3], cal.period_end(rr[0], rr[1], rr[2], pdate))
        if v.kind == "pct" and c.get("rest") and _against_other(c["rest"], 0, per, cal):
            continue  # "2% to 3% vs. Q3"
        basis = basis_o or lab["basis"]
        if lab["basis"] != "unspecified" and basis_o and basis_o != lab["basis"]:
            basis = lab["basis"] if lab["basis"] == "adjusted" else basis_o
        growth = lab["growth"] or c.get("growth") or lab.get("change_sub") or (v.kind == "pct" and v.signed)
        if v.kind == "pct" and lab["metric"] == "revenue" and (c.get("cc") or basis_o == "adjusted"):
            basis = "adjusted"
        pv = prv["val"] if prv is not None and not prv.get("na") else None
        note = r.get("note")
        if pv is None and note and len(picks) == 1:
            pv = note[0]
            if note[1]:
                action_hint = "reaffirmed"
        if lab.get("neg") and v.kind == "money":
            # "loss per share | $0.10 to $0.15" is printed without a sign; "$(0.15) to $(0.10)" already has one
            v = _negate(v) if max(x for x in (v.low, v.high) if x is not None) > 0 else v
            pv = _negate(pv) if pv is not None and pv.kind == "money" and max(x for x in (pv.low, pv.high) if x is not None) > 0 else pv
        gbase = "constant currency" if lab["metric"] == "eps" and re.search(r"\bconstant[\s-]currency\b|\bcurrency[\s-]neutral\b", lab.get("label", ""), re.I) else None
        it = _make_item(ctx, lab["metric"], basis, per, v, unit_scale_default=scale, growth=bool(growth), sign=c.get("sign", 1), src="table", growth_base=gbase,
                        cue=0.12 if cols else 0.10, period_strength=pstr, sentence=_excerpt(doc, r["start"], r["end"]),
                        action="reaffirmed" if keep else action_hint, prev=None if keep else pv)
        if it and pv is None and prv is not None and prv.get("word") is not None and prv["word"].kind == v.kind:
            # "Low-end of +3% to +8%": which way the guidance moved is clear only when the new figures lie outside the old range
            w, xs = prv["word"], [x for x in (it["low"], it["high"]) if x is not None]
            if xs and w.low is not None and w.high is not None and it["unit"] != "millions":
                it["action"] = "lowered" if max(xs) < w.low else ("raised" if min(xs) > w.high else it["action"])
        if it:
            if keep:
                it["action"] = "reaffirmed"
                it["prevLow"], it["prevHigh"] = it["low"], it["high"]
            it["_line"], it["_ex"] = r["first"], ctx.ex
            ctx.items.append(it)


def _extract_transposed(ctx):
    """Tables that print the metrics across and the periods (or GAAP / non-GAAP) down:
        (blank) | Revenue | Non-GAAP EPS
        Q4 2026 | $1.30B - $1.34B | $1.01 - $1.05"""
    doc, cal = ctx.doc, ctx.cal
    nb = [L for L in doc.lines if not L.blank]

    def split(L):
        out, off = [], 0
        for c in L.text.split("\t"):
            if c.strip():
                out.append((c.strip(), L.start + off))
            off += len(c) + 1
        return _merge_cells(out)

    for k, H in enumerate(nb):
        if H.g is None or not H.tab or H.old:
            continue
        gh = doc.lines[H.g]
        if not gh.tab and (_foreign_heading(gh.text.strip(), cal.own, ctx.parts) or (len(gh.text) < 160 and _LONG_HEAD.search(gh.text))):
            continue
        head = split(H)
        labs = [parse_label(c) for c, _ in head]
        if len(head) < 2 or not any(labs) or any(parse_cell(c) is not None for c, _ in head) or any(classify_header(c) is not None and classify_header(c).type != "fill" for c, _ in head):
            continue
        if labs[0] is None and (len(head) < 3 or not (classify_header(head[0][0]) or re.fullmatch(r"(?:fiscal\s+)?(?:period|quarter|year|basis)s?", head[0][0], re.I))):
            first_free = False
        else:
            first_free = labs[0] is None
        for R in nb[k + 1:k + 7]:
            if not R.tab or R.g != H.g:
                break
            cells = split(R)
            name = classify_header(cells[0][0])
            if name is None or name.type not in ("period", "basis") or len(cells) < 2:
                break
            if name.val == "actual":
                continue
            body = [parse_cell(c) for c, _ in cells[1:]]
            cols = labs[1:] if first_free else labs
            if any(x is None for x in body) or len(body) != len(cols):
                break
            if name.type == "period":
                rr = cal.resolve(name.period)
                if rr is None:
                    continue
                d, strength = (name.period.date if name.period.date not in (None, "bare") else None), (0.1 if rr[3] else 0.05)
            else:
                r = _context_period(ctx, H.i, limit=80)
                if r is None:
                    break
                rr, d, strength = r
            per = (rr[0], rr[1], rr[2], rr[3], cal.period_end(rr[0], rr[1], rr[2], d))
            for lab, c in zip(cols, body):
                if lab is None or c.get("na"):
                    continue
                basis = lab["basis"] if name.type == "period" or lab["basis"] != "unspecified" else name.val
                v = c["val"]
                if v.kind == "pct" and c.get("rest") and _against_other(c["rest"], 0, per, cal):
                    continue
                if v.kind == "money" and lab["metric"] == "eps" and lab["growth"]:
                    continue
                if lab.get("neg") and v.kind == "money" and max(x for x in (v.low, v.high) if x is not None) > 0:
                    v = _negate(v)
                it = _make_item(ctx, lab["metric"], basis, per, v, unit_scale_default=lab.get("scale"), growth=bool(lab["growth"] or c.get("growth") or (v.kind == "pct" and v.signed)),
                                sign=c.get("sign", 1), src="table", cue=0.12, period_strength=strength, sentence=_excerpt(doc, H.start, R.start + len(R.text)),
                                action=_action_from_text(doc.lines[H.g].text))
                if it:
                    it["_line"], it["_ex"] = R.i, ctx.ex
                    ctx.items.append(it)


# =====================================================================================================
# 9. Validation, de-duplication, confidence
# =====================================================================================================
def _mid(it):
    lo, hi = it["low"], it["high"]
    if lo is None:
        return hi
    if hi is None:
        return lo
    return (lo + hi) / 2.0


def _apply_hints(items, cal, hints):
    """Analysts anchor on guidance, so a level far from consensus for the same fiscal year is a red flag.
    Bands are wide on purpose (GAAP vs adjusted, one-time charges, stale consensus)."""
    if not hints or not cal.known:
        return items
    cur = cal.cur_fy()
    fye = _parse_iso(hints.get("fyEnd")) if hints.get("fyEnd") else None
    out = []
    for it in items:
        fy = int(it["period"][-4:])
        idx = 1 if fy == cur else (2 if fy == cur + 1 else None)
        if fye is not None:
            # eps1/rev1 are for the fiscal year after the last reported one, eps2/rev2 for the year after that
            end = _parse_iso(cal.period_end("year", 4, fy))
            if end is not None:
                years = (end - fye).days / 365.25
                idx = 1 if 0.8 <= years <= 1.2 else (2 if 1.8 <= years <= 2.2 else None)
        if idx is None:
            out.append(it)
            continue
        m = _mid(it)
        if it["unit"] == "per_share":
            c = hints.get(f"eps{idx}")
            if c and abs(c) > 0.2 and m is not None:
                if it["horizon"] == "quarter":
                    c = c / 4.0
                    lo, hi = (-1.5, 4.0) if c > 0 else (-4.0, 1.5)
                else:
                    lo, hi = (0.25, 3.0) if c > 0 else (-3.0, 3.0)
                ratio = m / c
                if lo <= ratio <= hi:
                    it["confidence"] = round(min(0.99, it["confidence"] + (0.04 if 0.7 <= ratio <= 1.4 else 0.0)), 3)
                    it["_notes"].append("consensus ok")
                else:
                    it["confidence"] = round(it["confidence"] - (0.35 if it["basis"] != "gaap" else 0.2), 3)
                    it["_notes"].append("far from consensus")
        elif it["unit"] == "millions":
            c = hints.get(f"rev{idx}")
            if c and c > 0 and m is not None:
                c = c / 1e6
                if it["horizon"] == "quarter":
                    c = c / 4.0
                    lo, hi = 0.35, 2.6
                else:
                    lo, hi = 0.6, 1.6
                ratio = m / c
                if lo <= ratio <= hi:
                    it["confidence"] = round(min(0.99, it["confidence"] + 0.04), 3)
                    it["_notes"].append("consensus ok")
                else:
                    it["confidence"] = round(it["confidence"] - 0.4, 3)
                    it["_notes"].append("far from consensus")
        out.append(it)
    return out


def _same(a, b, tol=1e-6):
    for k in ("low", "high"):
        x, y = a[k], b[k]
        if (x is None) != (y is None):
            return False
        if x is not None and abs(x - y) > tol * max(1.0, abs(x)):
            return False
    return True


def _siblings(a, b):
    """Two rows of one table, or two bullets of one list (e.g. 'Diluted EPS to grow ~2%' right above 'Adjusted diluted
    EPS to grow ~2%'): equal numbers there are a coincidence, not a repetition."""
    if a.get("_src") != b.get("_src") or a.get("_ex") != b.get("_ex") or a["basis"] == b["basis"]:
        return False
    if a.get("_line") is None or b.get("_line") is None:
        return False
    d = abs(a["_line"] - b["_line"])
    if a.get("_src") == "table":
        return 0 < d <= 12
    return 0 < d <= 6 and bool(a.get("_bul")) and bool(b.get("_bul"))


_DOC_ACT = re.compile(rf"\b(?P<verb>rais(?:es|ed|ing)|increas(?:es|ed|ing)|lower(?:s|ed|ing)|reduc(?:es|ed|ing)|cut(?:s|ting)|reaffirm(?:s|ed|ing)?|"
                      rf"reiterat(?:es|ed|ing)|maintain(?:s|ed|ing)?|affirm(?:s|ed|ing)?)\s+(?P<obj>[^.;:\n$%]{{0,90}}?)\b(?:guidance|outlook|targets?)\b", re.I)


def _doc_actions(text):
    """What the release says happened to its full-year guidance, e.g. "Raised FY27 revenue and non-GAAP EPS guidance"
    -> [("raised", {"revenue", "eps:adjusted"})].  An empty set means "guidance" in general."""
    out = []
    for m in _DOC_ACT.finditer(text):
        obj = m.group("obj")
        tail = re.match(r"\s+(?:range\s+)?(?:for|on|of)\s+([^.;:\n$%]{0,70})", text[m.end():m.end() + 90])
        if tail:
            obj = obj + " " + tail.group(1)  # "maintained its outlook for organic sales growth"
        if re.search(r"\b(?:quarter(?:ly)?|q[1-4]|dividend|repurchase|long[\s-]term|20(?:2[89]|3\d)|segment|margin|cash\s+flow|ebitda|capital)\b", obj, re.I):
            continue
        sent = text[max(text.rfind(". ", 0, m.start()), text.rfind("\n", 0, m.start())) + 1:m.start()][-220:]
        if re.search(r"\b(?:first|second|third|fourth|next|q[1-4])\b[\s-]*(?:fiscal\s+)?(?:quarter)?[^.]{0,60}\b(?:guidance|outlook|targets?)\b", sent, re.I):
            sent = ""  # an earlier guidance of the sentence is for a quarter
        if not re.search(r"\b(?:full[\s-]+year|fiscal|fy\s?'?\d\d|20\d\d|annual|its|our|the\s+company's)\b", sent + " " + obj + " " + text[m.end():m.end() + 40], re.I):
            continue
        v = m.group("verb").lower()
        act = "raised" if re.match(r"rais|increas", v) else ("lowered" if re.match(r"lower|reduc|cut", v) else "reaffirmed")
        metrics = set()
        if re.search(r"\b(?:revenues?|sales)\b", obj, re.I) and not re.search(r"\b(?:organic|subscription|product|segment|comparable)\b", obj, re.I):
            metrics.add("revenue")
        me = re.search(r"(?:\b(?:(?P<b>non-gaap|adjusted|core|comparable)|(?P<g>gaap))\s+(?:diluted\s+)?)?\b(?:EPS|earnings\s+per\s+share)\b", obj, re.I)
        if me:
            metrics.add("eps:adjusted" if me.group("b") else ("eps:gaap" if me.group("g") else "eps"))
        if not metrics and re.search(r"\b(?:revenue|sales|eps|earnings|margin|cash|income|profit|ebit\w*|organic|bookings|arr)\b", obj, re.I):
            continue  # about some other measure
        out.append((act, metrics))
    return out


def _apply_doc_actions(items, text):
    acts = _doc_actions(_norm(text))
    if not acts:
        return
    for it in items:
        # a statement about this very basis ("reaffirming GAAP EPS guidance") overrides one about EPS at large
        own = it["metric"] == "eps" and any("eps:" + it["basis"] in m for _, m in acts)
        if it["horizon"] != "year" or it["action"] not in ("unknown", "updated") or it["prevLow"] is not None or it["prevHigh"] is not None:
            continue
        found = set()
        for act, metrics in acts:
            if not metrics:
                found.add(act)
            elif it["metric"] == "revenue" and "revenue" in metrics and it["basis"] != "adjusted":
                found.add(act)
            elif it["metric"] == "eps" and (("eps" in metrics and not own) or "eps:" + it["basis"] in metrics):
                found.add(act)
        if len(found) == 1:
            it["action"] = found.pop()


def _dedupe(items):
    out = []
    for it in sorted(items, key=lambda x: (-x["confidence"], x["basis"] == "unspecified")):
        dup = None
        for o in out:
            if all(o[k] == it[k] for k in ("metric", "horizon", "period", "unit", "form")) and _same(o, it):
                if o["basis"] == it["basis"] or ("unspecified" in (o["basis"], it["basis"]) and not _siblings(o, it)):
                    dup = o
                    break
        if dup is None:
            out.append(it)
            continue
        if dup["basis"] == "unspecified" and it["basis"] != "unspecified":
            # only adopt the more specific basis when no sibling already carries it
            if not any(o is not dup and o["basis"] == it["basis"] and all(o[k] == it[k] for k in ("metric", "horizon", "period", "unit", "form")) and _same(o, it) for o in out):
                dup["basis"] = it["basis"]
        if dup["prevLow"] is None and dup["prevHigh"] is None and (it["prevLow"] is not None or it["prevHigh"] is not None):
            dup["prevLow"], dup["prevHigh"] = it["prevLow"], it["prevHigh"]
            if it["action"] not in ("unknown", "initiated"):
                dup["action"] = it["action"]
        if dup["action"] in ("unknown",) and it["action"] != "unknown":
            dup["action"] = it["action"]
        if not dup.get("_seen2"):
            dup["confidence"] = round(min(0.99, max(dup["confidence"], it["confidence"]) + 0.04), 3)
            dup["_seen2"] = True
        else:
            dup["confidence"] = round(max(dup["confidence"], it["confidence"]), 3)
        if dup["periodEnd"] is None:
            dup["periodEnd"] = it["periodEnd"]
    # an "unspecified" twin of a specific-basis item with the same numbers adds nothing
    res = []
    for it in out:
        if it["basis"] == "unspecified" and any(o is not it and o["basis"] != "unspecified" and not _siblings(o, it) and all(o[k] == it[k] for k in ("metric", "horizon", "period", "unit", "form")) and _same(o, it) for o in out):
            continue
        res.append(it)
    out = res
    # revenue level printed identically in the GAAP and non-GAAP columns: one item, GAAP
    res = []
    for it in out:
        if it["metric"] == "revenue" and it["unit"] == "millions" and it["basis"] == "adjusted" and \
                any(o["basis"] == "gaap" and all(o[k] == it[k] for k in ("metric", "horizon", "period", "unit", "form")) and _same(o, it) for o in out):
            continue
        res.append(it)
    out = res
    # a value that equals another item's *previous* value is the old guidance, not a second guide
    res = []
    for it in out:
        stale = False
        for o in out:
            if o is it or any(o[k] != it[k] for k in ("metric", "horizon", "period", "unit")):
                continue
            if o["prevLow"] is None and o["prevHigh"] is None:
                continue
            if not (o["basis"] == it["basis"] or "unspecified" in (o["basis"], it["basis"])):
                continue
            prev = {"low": o["prevLow"], "high": o["prevHigh"]}
            cand = {"low": it["low"], "high": it["high"]}
            if it["form"] == "point" and o["prevLow"] is not None and o["prevHigh"] is not None and o["prevLow"] != o["prevHigh"]:
                continue
            if _same(prev, cand) and not _same(o, it):
                stale = True
                break
        if not stale:
            res.append(it)
    return res


_STATEMENT = re.compile(r"\bstatements?\s+of\s+(?:consolidated\s+)?(?:net\s+)?(?:income|operations|earnings|comprehensive\s+income|profit)|\bincome\s+statements?\b|\b(?:income|operations|earnings)\s+statements?\b", re.I)


def detect_table_revenue(text):
    """Revenue in the first numeric column of the income statement, in millions, or None: a softer yardstick for when no
    sentence states it (which period the column covers is not checked)."""
    unit, seen = None, 0
    for ln in _mask_footnotes(text).split("\n"):
        if not ln.strip():
            continue
        if _STATEMENT.search(ln) and len(ln) < 140:
            seen, unit = 1, None
        elif not seen:
            continue
        else:
            seen += 1
        if seen > 30:
            seen = 0
            continue
        mu = re.search(r"\bin\s+(thousands|millions|billions)\b|\b(thousands|millions|billions)\s+of\s+(?:u\.s\.\s+)?dollars|\$\s?(?:in\s+)?(millions|thousands|billions)", ln, re.I)
        if mu and unit is None:
            unit = {"thousands": 1e-3, "millions": 1.0, "billions": 1e3}[next(g for g in mu.groups() if g).lower()]
        if "\t" not in ln or unit is None:
            continue
        cells = [c.strip() for c in ln.split("\t")]
        lab = parse_label(cells[0])
        if not lab or lab["metric"] != "revenue" or lab["growth"] or lab["basis"] == "adjusted":
            continue
        nums = [c for c in cells[1:] if re.fullmatch(r"\$?\s?\d[\d,]*(?:\.\d+)?", c)]
        if len(nums) >= 2:
            x = float(re.sub(r"[$,\s]", "", nums[0])) * unit
            return x if x >= 1 else None
    return None


def _reported_figures(docs):
    """Numbers printed in rows of results (outside guidance blocks, two figures or more): {"eps": {...}, "revenue": {...}}."""
    out = {"eps": set(), "revenue": set()}
    for doc in docs:
        for L in doc.lines:
            if L.blank or not L.tab or L.g is not None:
                continue
            cells = [c.strip() for c in L.text.split("\t") if c.strip()]
            if not cells:
                continue
            pl = parse_label(cells[0])
            metric = pl["metric"] if pl else ("eps" if re.match(r"(?:diluted|basic|assuming\s+dilution)\b", cells[0], re.I) or re.search(r"\bper\s+(?:\w+\s+){0,2}share\b", cells[0], re.I) else None)
            if metric is None:
                continue
            nums = [float(re.sub(r"[$,()\s]", "", c)) for c in cells[1:] if re.fullmatch(r"\$?\s?\(?\d[\d,]*(?:\.\d+)?\)?", c)]
            if len(nums) >= 2:
                out[metric].update(nums)
    return out


def _is_reported(it, figures):
    """A single figure without a cue of its own (a table row, a bare bullet) that the release also prints as a result."""
    if it["form"] != "point" or it["unit"] == "pct_growth" or not it.get("_bare"):
        return False
    x = abs(it["low"])
    if it["unit"] == "per_share":
        return any(abs(x - y) < 0.0051 for y in figures["eps"])
    return any(abs(x - y * k) <= 0.0005 * x for y in figures["revenue"] for k in (1.0, 1e-3, 1e3))


def _drop_conflicts(items):
    """Two levels of one metric, basis and period that are far apart cannot both be right (a quarter and a year under one
    heading, a figure from another table): neither is returned."""
    groups = {}
    for it in items:
        if it["unit"] != "pct_growth":
            basis = it["basis"] if it["metric"] == "eps" else ("adjusted" if it["basis"] == "adjusted" else "gaap")
            groups.setdefault((it["metric"], basis, it["horizon"], it["period"]), []).append(it)
    bad = set()
    for g in groups.values():
        ms = [_mid(i) for i in g]
        lo = [i["low"] if i["low"] is not None else i["high"] for i in g]
        hi = [i["high"] if i["high"] is not None else i["low"] for i in g]
        if len(g) > 1 and g[0]["metric"] == "revenue" and max(lo) > min(hi) * 1.06:
            bad.update(id(i) for i in g)
        if len(g) > 1 and g[0]["metric"] == "eps" and max(lo) - min(hi) > 0.02 * max(abs(x) for x in lo + hi):
            bad.update(id(i) for i in g)  # two ranges of the same measure that do not even touch: one of them is something else
        if len(g) > 1 and (min(ms) <= 0 < max(ms) or (min(ms) > 0 and max(ms) / min(ms) > 1.6) or (max(ms) <= 0 and min(ms) < 1.6 * max(ms))):
            bad.update(id(i) for i in g)
    return [i for i in items if id(i) not in bad]


_LISTING = re.compile(r"\b(?:NYSE|NASDAQ|Nasdaq|NasdaqGS|NYSE\s+American|TSX)\s*:\s*([A-Z][A-Z.]{0,5})\b")


def _other_release(part, first, cal):
    """Is this further exhibit about another quarter (an older deck), or another company (a target's own release)?"""
    head = "\n".join([ln for ln in part.split("\n") if ln.strip()][:14])
    a, b = _LISTING.search(first[:6000]), _LISTING.search(head)
    if a and b and a.group(1) != b.group(1) and a.group(1) not in _LISTING.findall(part):
        return True
    lines = [ln for ln in head.split("\n") if len(ln) < 120 and not ln.startswith("=====")]
    qs = {(p.q, p.fy) for ln in lines for p in find_periods(ln) if p.kind == "q" and p.fy is not None and not p.comparator}
    if cal.known and qs and (cal.q, cal.fy) not in qs and all(fy * 4 + q < cal.fy * 4 + cal.q for q, fy in qs):
        return True
    d = _dateline("\n".join(lines))
    return bool(d and cal.filed and 20 < (cal.filed - d).days < 2000 and not re.search(r"\b(?:ended|as\s+of|ending)\b", head, re.I))


def extract(text, hints=None):
    """Guidance items (EPS and total-company revenue) found in one earnings-release text. See module docstring."""
    if not text or not text.strip():
        return []
    hints = hints or {}
    try:
        cal = detect_calendar(_norm(text), hints)
    except Exception:
        cal = Calendar()
    try:
        cal.reported_revenue = detect_reported_revenue(_norm(text))
    except Exception:
        cal.reported_revenue = None
    try:
        cal.table_revenue = detect_table_revenue(_norm(text))
    except Exception:
        cal.table_revenue = None
    try:
        cal.own = _own_names(_norm(text))
        cal.prelim = _is_preliminary(_norm(text))
        cal.dollar = _plain_dollar(_norm(text))
        parts_named = _parts_of(_norm(text), cal.own)
    except Exception:
        parts_named = set()
    parts = re.split(r"(?m)^(?====== EX-)", text)
    first = next((p for p in parts if p.strip()), "")
    parts = [p for p in parts if p is first or not _other_release(_norm(p), _norm(first), cal)]
    items, docs = [], []
    for ex_no, part in enumerate(parts):
        if not part.strip():
            continue
        try:
            doc = Doc(part)
        except Exception:  # a malformed exhibit must not take the others down
            continue
        docs.append(doc)
        _mark_old(doc, cal)
        ctx = _Ctx(doc, cal, hints)
        ctx.ex, ctx.parts = ex_no, parts_named
        for reader in (_extract_prose, _extract_tables, _extract_transposed):
            before = len(ctx.items)
            try:
                reader(ctx)
            except Exception:
                del ctx.items[before:]  # all-or-nothing per reader: never keep half-built output
        items.extend(ctx.items)
    figures = _reported_figures(docs)
    items = [it for it in items if not _is_reported(it, figures)]
    items = _apply_hints(items, cal, hints)
    items = _dedupe(items)
    items = _drop_conflicts(items)
    try:
        _apply_doc_actions(items, text)
    except Exception:
        pass
    out = []
    for it in items:
        if it["confidence"] < MIN_CONFIDENCE:
            continue
        it = {k: v for k, v in it.items() if not k.startswith("_")}
        out.append(it)
    # one fiscal period has one end date
    for key in {(i["horizon"], i["period"]) for i in out}:
        same = [i["periodEnd"] for i in out if (i["horizon"], i["period"]) == key and i["periodEnd"]]
        if len(set(same)) > 1:
            best = max(set(same), key=lambda d: (same.count(d), d))
            counted = cal.period_end("year", 4, cal.cur_fy()) if cal.known and cal.cur_fy() in cal.weeks53 and key == ("year", f"FY{cal.cur_fy()}") else None
            best = counted if counted in same else best  # a year the release calls a 53-week year
            for i in out:
                if (i["horizon"], i["period"]) == key and i["periodEnd"] and abs((_parse_iso(i["periodEnd"]) - _parse_iso(best)).days) <= 10:
                    i["periodEnd"] = best
    out.sort(key=lambda x: (x["metric"], x["horizon"] != "year", x["period"], x["unit"], x["basis"], x["low"] if x["low"] is not None else -1e18))
    return out


def guidance_for(ticker, hints=None, prev=None):
    """Latest earnings release of `ticker` and the guidance read from it.
    If prev is given and still describes the latest release (same accession), prev is returned unchanged and
    only the filing lists are downloaded."""
    now = _dt.datetime.now(_dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    res = {"ticker": ticker.upper(), "fetchedAt": now, "status": "error", "release": None, "items": [], "error": None}
    try:
        cands = _release_candidates(ticker)
        if not cands:
            res["status"] = "no_release"
            return res
        if prev and isinstance(prev, dict) and (prev.get("release") or {}).get("accession") == cands[0]["accession"] \
                and prev.get("status") in ("found", "none_found"):
            return prev
        rel = text = None
        for c in cands[:3]:
            _resolve(c)
            if not c["exhibits"]:
                continue
            if prev and isinstance(prev, dict) and (prev.get("release") or {}).get("accession") == c["accession"] \
                    and prev.get("status") in ("found", "none_found"):
                return prev
            if "2.02" not in (c.get("items") or ""):
                # candidate from the Yahoo-only fallback: accept it only if it reads like a results release
                t = release_text(c)
                if len(t) < 3000 or not detect_calendar(_norm(t), {"filed": c["filed"]}).known:
                    continue
                text = t
            rel = c
            break
        if rel is None:
            res["status"] = "no_release"
            return res
        keys = sorted(rel["exhibits"])
        first = rel["exhibits"][keys[0]]
        res["release"] = {"filed": rel["filed"], "accession": rel["accession"], "url": rel["secIndex"], "exhibit": _sec_equivalent(rel, first)}
        if text is None:
            text = release_text(rel)
        h = dict(hints or {})
        h.setdefault("filed", rel["filed"])
        res["items"] = extract(text, h)
        res["status"] = "found" if res["items"] else "none_found"
    except Exception as e:
        res["status"] = "error"
        res["error"] = f"{type(e).__name__}: {e}"[:300]
    return res


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit("usage: guidance_data.py TICKER | --file release.txt")
    if sys.argv[1] == "--file":
        print(json.dumps(extract(open(sys.argv[2]).read()), indent=1))
    else:
        print(json.dumps(guidance_for(sys.argv[1]), indent=1))
