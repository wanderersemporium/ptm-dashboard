#!/usr/bin/env python3
"""
The whole US stock market for the dashboard, instead of a fixed watchlist.

build_universe()    every US-listed company above a size floor, one row each, tagged with its
                    Yahoo industry and sector and carrying the three fiscal-year EPS figures the
                    growth and P/E checks are built on.
symbol_directory()  every ticker people type (stocks, ADRs, ETFs, funds, the large OTC names) with
                    a clean name, so any symbol can be looked up and added, whatever its size.
resolve_symbol()    one live lookup for anything the directory does not hold (small OTC names,
                    mutual funds, indices, crypto).

Where the numbers come from
  - Names, market caps and prices: Yahoo's screener, every run (about 5 seconds for everything).
    The screen is not filtered by exchange: Yahoo's exchange codes drift (Cboe listings are "BTS",
    the Texas Stock Exchange is "TEX"), so what counts as US-listed is decided here, against the
    exchanges' own symbol directory (Nasdaq Trader) whenever it can be downloaded.
  - Industry and sector: one screen per Yahoo industry (145 of them, about 15 seconds). The
    screener's quotes carry no industry themselves.
  - EPS: one call per company, so it is the slow part (about 0.12 s each). e0 is the base the
    analysts' table gives for the fiscal year before the current one, e1 the consensus for the
    current fiscal year, e2 for the next; "fy" says which year that is. Growth is measured from
    e0, never from the trailing twelve months. Yahoo's table is not on one basis for every name:
    for some it is the GAAP consensus (Alphabet's 2026 figure includes investment gains), for most
    the adjusted one. The quote page carries a second consensus for the same two years; where the
    two disagree by more than 3% the row is listed in "alt" so the page can say so.

Time. budget_s is the ceiling for the whole call. The listing comes first and is always fetched
(it gives up after LISTING_CAP_S of retrying); the industry screens may use up to half of what is
left, at most TAG_CAP_S, and stop after three failed screens in a row; the EPS refresh gets the
rest. Nothing sleeps or retries past the deadline, so a run can overshoot by one request's
timeout (30 s) at worst. The EPS fields are refreshed at most once per max_age_h, never-fetched
companies first, then the stalest. What is not reached keeps its previous figures and its
previous date, so a row always says how old its EPS is.

build_universe() never raises: a failure returns what there is and says so in "stats".
symbol_directory() and read_directory() do raise when the exchange files cannot be fetched or are
cut short, because a symbol list with holes is worse than yesterday's; main() then keeps the
previous file.

What build_universe() returns
  {"v": 1, "fetchedAt": UTC ISO, "minCap": 3e9,
   "industries": [["Banks - Diversified", "Financial Services"], ...],   names as company profiles show them
   "cols": ["sym", "name", "ind", "cap", "price", "cur", "e0", "e1", "e2", "n", "at", "fy"],
   "rows": [["AAPL", "Apple Inc.", 126, 5098.33, 350.83, "USD", 8.98, 9.4294, 10.5991, 40, "2026-12-01", "2027-09"], ...],
   "atMin": [29935420, ...],
   "sameAs": {"GOOG": "GOOGL", "BRK-A": "BRK-B", "BEPC": "BEP", ...},
   "alt": {"GOOGL": [12.8745, 15.4072], ...},
   "fx": {"CNY": 0.1412, "DKK": 0.1551, ...}, "fxAt": 29935420,
   "failedAt": {"XYZ": 29935420}, "capChecks": {"RML": [29935420, true], "SIM": [29935420, false]},
   "stats": {"total", "withEstimates", "refreshed", "carried", "failed", ...}}
  rows     largest market cap first. ind indexes "industries" (null if Yahoo gives none); cap is in
           $ billions and at least minCap, except that a company already in the table stays until
           it falls 5% below it (otherwise names at the floor flicker in and out); cur is the
           currency the EPS figures are in: price / (e1 * fx[cur]) is the P/E, and without an fx
           rate there is none (Alibaba's EPS is in CNY, Novo's in DKK, TSMC's in USD); n is the
           analyst count behind e1 (null when Yahoo says 0 beside real figures); at is the day the
           EPS fields were last refreshed, null if never; fy is the month the fiscal year of e1
           ends ("2027-09" for Apple, "2026-12" for most): e0 is the year before it and e2 the
           year after. An fy already in the past is a year that has ended: until the company
           reports it and Yahoo rolls its table, e1 is the estimate for a finished year
           (TransDigm, the Canadian banks in December). A name ending in "…" was cut to fit.
  atMin    one entry per row, same order: that refresh as minutes since 1970 (UTC). The date alone
           is too coarse to tell whether a figure is older than max_age_h.
  sameAs   every ticker that was folded into another row: the other share classes of one company
           (the most liquid class is the row) and the few exchangeable twins listed in
           SAME_BUSINESS. Typing GOOG should find the GOOGL row.
  alt      USD rows only: Yahoo's quote-page consensus [this fiscal year, next fiscal year] where
           it differs from e1 or e2 by more than 3%. A cross-check, not a correction.
  fx       US dollars per one unit of each currency that occurs in "cur" (Yahoo's cross rates),
           refreshed with the same max_age_h; fxAt is when, in minutes like atMin.
  failedAt symbols whose last EPS request failed, and when: they go to the back of the queue next
           time, so one bad symbol cannot hold up the rest. State for the next run.
  capChecks the thinly traded companies whose market cap was compared with their listings abroad:
           [when, true if Yahoo's US figure was found not believable]. Asked again after max_age_h;
           until then, and whenever the comparison cannot be made, the last verdict stands. State
           for the next run; the companies left out are in stats.capErrors.
  stats    total = refreshed + carried + pending. failed lists up to 50 symbols whose refresh was
           tried and did not work; stopped says why a run ended early ("budget", "rate limit",
           "empty answers", ...); conflicts and untagged list industry problems; notListed lists
           the symbols Yahoo still quotes on a US exchange that the exchanges' directory no longer
           carries (they are left out; "directory" says whether it could be checked this run, and
           when it could not, the symbols found the last time stay out);
           capErrors lists companies left out because Yahoo's market cap is not believable;
           dropped counts everything left out, by reason; exchanges lists Yahoo exchange codes
           this module has not met (their companies are kept if the directory lists them);
           altCount is the size of "alt"; error is set only when the listing itself could not
           be fetched and the previous result was returned unchanged. The same keys are present
           on every path.

What symbol_directory() returns
  [[symbol in Yahoo style, name, kind], ...] sorted by symbol. kind is "S" for a listed stock or
  ADR, "E" for an ETF, ETN or closed-end fund, "O" for a company that trades over the counter in
  the US (only those above the size floor, taken from the same screen: NSRGY, TCEHY).

Run it:  python3 universe_data.py [--budget SECONDS] [--cold] [--out DIR]
         python3 universe_data.py --lookup SYMBOL
Writes universe.json and symbols.json next to this file (or into DIR).
"""

import json
import math
import os
import re
import ssl
import sys
import time
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

VERSION = 1                 # raise when the stored shape changes, so old copies are not reused
MIN_CAP = 3e9
MAX_AGE_H = 20
BUDGET_S = 300              # a full cold refresh takes about 225 s; the dashboard kills its refresh at 600
COLS = ["sym", "name", "ind", "cap", "price", "cur", "e0", "e1", "e2", "n", "at", "fy"]
NAME_MAX = 34

# Yahoo's exchange codes. Only used when the exchanges' own directory is not at hand.
LISTED_CODES = frozenset({"NMS", "NYQ", "NGM", "NCM", "ASE", "BTS", "TEX", "PCX", "CXI"})
OTC_CODES = frozenset({"PNK", "OQB", "OQX", "OID", "OEM", "YHD"})
ELSEWHERE = frozenset({"FRA", "STU", "HAM", "HAN", "DUS", "MUN", "BER", "GER"})      # German regional venues: a last resort

PAGE = 250                  # the most Yahoo's screener returns per request
PAGE_OVERLAP = 10           # pages overlap by this much: see Yahoo._screen
PAUSE_S = 0.04              # between estimate calls
RATE_LIMIT_ROW = 3          # this many "too many requests" answers in a row ends the run ...
RATE_LIMIT_TOTAL = 6        # ... or this many in total
RATE_BACKOFF_S = 5          # wait after the first one; doubles each time
ERROR_ROW = 8               # this many other failures in a row means the source is down
ERROR_BACKOFF_S = 0.5
EMPTY_ROW = 10              # this many empty answers in a row, from companies that should have figures, is an outage
EMPTY_RETRY_H = 2           # a company Yahoo had nothing for is asked again this soon, after everyone else
KEEP_DAYS = 3               # an empty answer does not erase figures younger than this
MAX_PROFILE_LOOKUPS = 40    # companies whose industry is settled from their own profile, per run
MAX_FAILED = 50
SHRINK_FLOOR = 0.6          # a listing this much smaller than the last one is a broken answer
KEEP_BAND = 0.95            # a company already in the table stays until its cap falls below this share of the floor
LISTING_CAP_S = 60          # the listing step gives up retrying after this long
TAG_CAP_S = 60              # the industry step never takes longer than this ...
TAG_SHARE = 0.5             # ... nor more than this share of the budget that is left
SCREEN_FAIL_ROW = 3         # this many failed industry screens in a row ends the industry step
TURNOVER_FLOOR = 1e-6       # dollars traded a day / market cap below this: the cap is a data error, no questions asked
SUSPECT_TURNOVER = 1e-4     # below this the cap is checked against the company's listings abroad
CAP_RATIO = 5               # Yahoo's US cap this many times the largest one abroad is not believable
MAX_CAP_CHECKS = 8          # such checks per run
FOREIGN_MAX = 3             # foreign listings looked at per check
EPS_CHECK_TOL = 0.03        # e1/e2 against the quote page's own consensus
EPS_CHECK_ABS = 0.02
MIN_SYMBOLS = 5000          # an exchange directory smaller than this is a broken download
DIRECTORY_MISS = 0.02       # a directory that denies this share of Yahoo's US-listed companies is not believed

USER_AGENT = "quant-dashboard/1.0"
SYMDIR = "https://www.nasdaqtrader.com/dynamic/symdir/"
SYMBOL_NAME_MAX = 80

# Two listings of one business that are not share classes by name: the "corporation" twin is
# exchangeable one for one into the partnership's units and has no operations of its own.
SAME_BUSINESS = {"BEPC": "BEP", "BIPC": "BIP", "BBUC": "BBU"}
SUBUNITS = {"GBp": ("GBP", 0.01), "GBX": ("GBP", 0.01), "ILA": ("ILS", 0.01), "ZAc": ("ZAR", 0.01), "ZAC": ("ZAR", 0.01)}


# ------------------------------------------------------------------- utilities

def fin(x):
    try:
        x = float(x)
        return x if math.isfinite(x) else None
    except (TypeError, ValueError):
        return None


def num(x):
    """x if it is a real, finite number (not a string that looks like one), else None."""
    return x if isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x) else None


def iso(epoch):
    return datetime.fromtimestamp(epoch, timezone.utc).isoformat(timespec="seconds")


def iso_day(epoch):
    return datetime.fromtimestamp(epoch, timezone.utc).date().isoformat()


def day_start(day):
    """Epoch seconds of 00:00 UTC on 'YYYY-MM-DD', or None."""
    try:
        return datetime.fromisoformat(str(day)[:10]).replace(tzinfo=timezone.utc).timestamp()
    except (TypeError, ValueError):
        return None


def month_of(day):
    """'2027-09' from '2027-09-30' (or from a datetime), else None."""
    m = re.match(r"(\d{4})-(\d{2})", str(day)) if day is not None else None
    return f"{m.group(1)}-{m.group(2)}" if m and 1 <= int(m.group(2)) <= 12 else None


def http_status(exc):
    """The HTTP status an exception carries, if it carries one."""
    code = getattr(getattr(exc, "response", None), "status_code", None)
    if isinstance(code, int):
        return code
    m = re.search(r"\bHTTP Error (\d{3})\b", str(exc))
    return int(m.group(1)) if m else None


def is_rate_limit(exc):
    return ("ratelimit" in type(exc).__name__.lower() or http_status(exc) == 429
            or "too many requests" in str(exc).lower())


def is_bad_body(exc):
    """An answer that was not JSON (an error page): worth another try, unlike a rejected argument."""
    return (isinstance(exc, json.JSONDecodeError) or "jsondecode" in type(exc).__name__.lower()
            or "expecting value" in str(exc).lower())


def yahoo_label(s):
    """The screener writes 'Banks—Diversified' where the company page writes 'Banks - Diversified'."""
    return s.replace(" - ", "—")


def profile_label(s):
    """The reverse of yahoo_label(): the industry name as a company profile shows it."""
    return re.sub(r"\s*—\s*", " - ", s)


def name_key(name):
    return re.sub(r"[^a-z0-9]+", " ", str(name or "").lower()).strip()


# ------------------------------------------------------------------ the source

class Yahoo:
    """Everything fetched from outside, in one place so tests can swap it for a fake.

    A source needs listings(min_cap), industries(), industry_symbols(label, min_cap),
    estimates(symbol) and profile(symbol). It may also offer listed() (the exchanges' directory),
    foreign_caps(symbol, name) and usd_per(currency); without them those checks are skipped.
    The build sets give_up_at: no retry may sleep past that moment."""

    give_up_at = None
    clock = staticmethod(time.time)

    def __init__(self, sleep=time.sleep, clock=time.time):
        import yfinance
        self.yf = yfinance
        self.sleep = sleep
        self.clock = clock

    def _out_of_time(self, wait=0.0):
        return self.give_up_at is not None and self.clock() + wait >= self.give_up_at

    def industries(self):
        """{sector: [industry labels as the screener spells them]}."""
        const = self.yf.const
        for name in ("SECTOR_INDUSTY_MAPPING", "SECTOR_INDUSTRY_MAPPING"):      # the first spelling is yfinance's own
            m = getattr(const, name, None)
            if m:
                return {s: sorted(v) for s, v in m.items()}
        m = (getattr(const, "EQUITY_SCREENER_EQ_MAP", None) or {}).get("industry")
        if isinstance(m, dict) and m:
            return {s: sorted(v) for s, v in m.items()}
        raise RuntimeError("this yfinance version no longer lists Yahoo's industries")

    def _page(self, query, offset):
        last = None
        for attempt in range(3):
            try:
                # sorted by ticker so the pages cannot shuffle between requests while prices move
                return self.yf.screen(query, size=PAGE, offset=offset, sortField="ticker", sortAsc=True)
            except Exception as e:
                if isinstance(e, ValueError) and not is_bad_body(e):
                    raise                               # an argument Yahoo does not accept: retrying will not help
                last = e
                wait = (RATE_BACKOFF_S if is_rate_limit(e) else 1) * (attempt + 1)
                if attempt == 2 or self._out_of_time(wait):
                    break
                self.sleep(wait)
        raise last

    def _screen(self, extra, min_cap):
        """Every quote matching the screen, each symbol once.

        While the market is open a company hovering at the size floor drops in and out of the
        result between two page requests, which shifts every later row by one: seen live, one
        company came back twice and another not at all. So consecutive pages overlap, which
        absorbs a shift of up to PAGE_OVERLAP rows, and the count is checked against Yahoo's.

        There is no exchange filter on purpose. yfinance only lets a query name the exchange
        codes it knows, and Yahoo has since moved Cboe listings to "BTS" and added "TEX" for the
        Texas Stock Exchange (Energy Transfer, Cboe, Dillard's ...). company_rows() decides."""
        Q = self.yf.EquityQuery
        query = Q("and", [Q("eq", ["region", "us"]), *extra, Q("gte", ["intradaymarketcap", min_cap])])
        last = None
        for attempt in range(2):
            if attempt and self._out_of_time():
                break
            out, seen, offset, least = [], set(), 0, None
            while True:
                r = self._page(query, offset) or {}
                quotes = r.get("quotes") or []
                before = len(out)
                for q in quotes:
                    if isinstance(q, dict) and q.get("symbol") and q["symbol"] not in seen:
                        seen.add(q["symbol"])
                        out.append(q)
                total = fin(r.get("total"))
                if total is not None:
                    least = total if least is None else min(least, total)
                if len(quotes) < PAGE or len(out) == before:
                    break                       # the last page, or a page that brought nothing new
                offset += PAGE - PAGE_OVERLAP
            if least is None or len(out) >= least - PAGE_OVERLAP:
                return out
            last = IOError(f"the screener returned {len(out)} of {int(least)} listings")
        raise last

    def listings(self, min_cap):
        """Every quote Yahoo files under the US above min_cap: common stock, preferreds, notes
        and the over-the-counter lines of foreign companies alike."""
        return self._screen([], min_cap)

    def industry_symbols(self, label, min_cap):
        Q = self.yf.EquityQuery
        return [q["symbol"] for q in self._screen([Q("eq", ["industry", label])], min_cap)]

    def estimates(self, sym):
        """{"e0", "e1", "e2", "n", "cur", "fy"} from Yahoo's earnings estimate, each None when absent.
        Returns None when Yahoo has no such page for the symbol (404). An answer that arrived but
        holds no estimates comes back with every field None: whether that is a fund or an outage
        is for the caller to judge. Raises when the request itself fails."""
        t = self.yf.Ticker(sym)
        # yfinance hides HTTP errors by default, which makes a failed request look like "no
        # estimates". Show them for this one call, then put the setting back.
        debug = getattr(getattr(self.yf, "config", None), "debug", None)
        hidden = debug is not None and getattr(debug, "hide_exceptions", None) is True
        df = None
        try:
            if hidden:
                debug.hide_exceptions = False
            df = t.earnings_estimate
        except (KeyError, TypeError, IndexError):
            pass                                        # answered, and the answer has no estimates block
        except Exception as e:
            if http_status(e) == 404:
                return None
            raise
        finally:
            if hidden:
                debug.hide_exceptions = True

        def cell(row, col):
            try:
                return fin(df.at[row, col])
            except Exception:
                return None

        # The currency and the fiscal year end are not in the public table. If yfinance moves its
        # private cache they come back None: cur then falls back to the reporting currency.
        trend = getattr(getattr(t, "_analysis", None), "_earnings_trend", None)
        cur = fy = None
        for r in trend if isinstance(trend, list) else []:
            if isinstance(r, dict) and r.get("period") == "0y":
                e = r.get("earningsEstimate")
                cur = e.get("earningsCurrency") if isinstance(e, dict) else None
                fy = month_of(r.get("endDate"))
        out = {"e0": cell("0y", "yearAgoEps"), "e1": cell("0y", "avg"), "e2": cell("+1y", "avg")}
        if all(v is None for v in out.values()):
            fy = None                                   # a fund's empty table still names a year, long past
        n = cell("0y", "numberOfAnalysts")
        if n is not None and n <= 0 and out["e1"] is not None:
            n = None                                    # "0 analysts" beside a consensus (TransDigm): unknown, not zero
        out.update(n=None if n is None else int(n), cur=cur if isinstance(cur, str) and cur else None, fy=fy)
        return out

    def profile(self, sym):
        """(industry, sector) as the company's own Yahoo profile shows them."""
        info = self.yf.Ticker(sym).info or {}
        return info.get("industry"), info.get("sector")

    def listed(self):
        """Every symbol the US exchanges list today, in Yahoo style (see read_directory)."""
        return listed_symbols(read_directory())

    def usd_per(self, cur):
        """US dollars one unit of `cur` buys, from Yahoo's cross rate, or None if there is none."""
        if cur == "USD":
            return 1.0
        base, scale = SUBUNITS.get(cur, (cur, 1.0))
        if not isinstance(base, str) or not re.fullmatch(r"[A-Z]{3}", base):
            return None
        cache = self.__dict__.setdefault("_fx", {})
        if base not in cache:
            v = fin(self.yf.Ticker(f"{base}USD=X").fast_info["lastPrice"])
            cache[base] = v if v and v > 0 else None
        return None if cache[base] is None else cache[base] * scale

    def _search(self, text):
        try:
            return list(self.yf.Search(text, max_results=10, news_count=0, lists_count=0).quotes or [])
        except TypeError:                               # an older or newer signature
            return list(self.yf.Search(text).quotes or [])

    def foreign_caps(self, sym, name):
        """The company's market value in US dollars as each of its listings outside the US shows
        it (at most FOREIGN_MAX of them, home exchanges before the German regional ones)."""
        found = []
        for q in self._search(name):
            code = q.get("exchange") if isinstance(q, dict) else None
            if (code and code not in LISTED_CODES and code not in OTC_CODES and q.get("quoteType") == "EQUITY"
                    and q.get("symbol") and q["symbol"] != sym
                    and name_key(q.get("longname") or q.get("shortname")) == name_key(name)):
                found.append((code in ELSEWHERE, len(found), q["symbol"]))
        caps = []
        for _, _, other in sorted(found)[:FOREIGN_MAX]:
            fi = self.yf.Ticker(other).fast_info
            cap, rate = fin(fi["marketCap"]), self.usd_per(fi["currency"])
            if cap and rate:
                caps.append(cap * rate)
        return caps

    def resolve(self, sym):
        """{"sym", "name", "kind", "type", "exchange"} for any symbol Yahoo knows, or None."""
        want = str(sym or "").strip().upper()
        for q in self._search(want) if want else []:
            if isinstance(q, dict) and str(q.get("symbol") or "").upper() == want:
                name = str(q.get("longname") or q.get("shortname") or "").strip().strip('"').strip()
                kind, code = q.get("quoteType"), q.get("exchange")
                return {"sym": want, "name": clip(name) or want,
                        "kind": "E" if kind in ("ETF", "MUTUALFUND") else "X" if kind != "EQUITY" else "O" if code in OTC_CODES else "S",
                        "type": kind, "exchange": code}
        return None


def resolve_symbol(sym, source=None, log=print):
    """Look one symbol up live: {"sym", "name", "kind", "type", "exchange"}, or None when Yahoo
    does not know it or cannot be asked. kind is "S" stock, "E" ETF or mutual fund, "O" over the
    counter, "X" anything else (index, currency, crypto, future). Never raises."""
    try:
        return (source or Yahoo()).resolve(sym)
    except Exception as e:
        try:
            (log or (lambda m: None))(f"lookup {sym}: {type(e).__name__}: {e}")
        except Exception:
            pass
        return None


# ------------------------------------------------------- one row per company

PREF_SYMBOL = re.compile(r"-P[A-Z]?$")                       # BAC-PB, TY-P
OTHER_SYMBOL = re.compile(r"-(UN|WT|WS|RI|RT)$")             # units, warrants, rights
DEBT_WORDS = re.compile(r"\d\s?%|\bnotes?\b|\bdebentures?\b|\bsr nt\b|\bbonds? due\b", re.I)
PREF_WORDS = re.compile(r"\bprefer|\bpfd\b|\bdepos|\bdep\.? shs\b|\bcumul|\bperpetual\b|\bfloating rate\b"
                        r"|\bfixed[- ](?:rate|to)\b", re.I)          # Yahoo cuts short names off: "... - Depos"
EXTRA_WORDS = re.compile(r"\bwarrants?\b|\brights?\b|\bunits?\b", re.I)
PARTNER_WORDS = re.compile(r"common units?|partner|beneficial", re.I)
CLASS_TAIL = re.compile(r"[\s,\-]*\b(?:class|series|cl\.?)\s+[a-z](?:-\d)?\b.*$"
                        r"|[\s,\-]*\b(?:common|ordinary|capital)\s+(?:stock|shares?)\b.*$", re.I)
FUND_WORDS = re.compile(r"\bETNs?\b|\bexchange[- ]traded notes?\b|\bfund\b", re.I)
BDC_WORDS = re.compile(r"\blending\b|\bBDC\b|\bbusiness development\b", re.I)
BULLION = re.compile(r"\bphysical\b.*\btrust\b|\b(?:gold|silver|platinum|palladium|bitcoin|ethereum)\b.*\btrust\b", re.I)
# closed-end funds that call themselves a trust ("BlackRock Floating Rate Income Trust") ...
FUND_TRUST = re.compile(r"\b(?:municipals?|muni|bond|income|dividend|term|equity|utility|global|micro-cap|small-cap"
                        r"|multi-media|value|wellness|technology|sciences|resources|allocation|investors|universal"
                        r"|focus|opportunit\w+|duration|floating|senior|grade)\b.*\btrust\b|\btrust for\b", re.I)
# ... which property, mortgage and royalty trusts are not
NOT_A_FUND = re.compile(r"\brealty\b|\breal estate\b|\bpropert|\broyal|\blodging\b|\bhotel|\bhospitality\b|\bmortgage\b"
                        r"|\bfinance trust\b|\bbancorp\b|\bREIT\b|\benergy trust\b|\bpetroleum\b", re.I)


def is_fund_name(name):
    """Closed-end funds, bullion trusts and exchange-traded notes, told by their name. A business
    development company that calls itself a fund (Blackstone Secured Lending Fund) is a lender
    with earnings estimates, so it is not one."""
    name = name or ""
    if FUND_WORDS.search(name):
        return not BDC_WORDS.search(name)
    return bool(BULLION.search(name) or (FUND_TRUST.search(name) and not NOT_A_FUND.search(name)))


def security_kind(sym, long_name, short_name):
    """'common', or why a screener quote is not a company's common stock."""
    text = f"{long_name or ''} | {short_name or ''}"
    if PREF_SYMBOL.search(sym):
        return "preferred"
    if OTHER_SYMBOL.search(sym):
        return "unit, warrant or right"
    if DEBT_WORDS.search(text):
        return "note"
    # Nasdaq preferreds have no dash (AGNCN, VLYPP), so only the name gives them away. Short
    # symbols are spared: Yahoo's short name for Bank of Nova Scotia's common stock says "Pfd".
    if len(sym) >= 5 or "-" in sym:
        if PREF_WORDS.search(text) and not re.search(r"\bamerican dep", text, re.I):
            return "preferred"
        if EXTRA_WORDS.search(text) and not PARTNER_WORDS.search(text):
            return "unit, warrant or right"
    return "common"


def company_key(name):
    """Share classes of one company share this key. Legal endings are kept on purpose:
    Blue Owl Capital Inc. and Blue Owl Capital Corporation are different companies."""
    return re.sub(r"[^a-z0-9]+", " ", CLASS_TAIL.sub("", name).lower()).strip()


LEGAL_TAIL = re.compile(r"[\s,]+(?:inc|incorporated|corp|corporation|co|company|ltd|limited|plc|llc|l\.?p|n\.?v|ag|se|tbk"
                        r"|\(publ\)|public limited company|public company limited|national association|n\.a"
                        r"|s\.?\s?a\.?(?:\s?a\.?|\s?b\.?\s+de\s+c\.?\s?v\.?)?)\.?$", re.I)
LEGAL_HEAD = re.compile(r"^Perusahaan Perseroan \(Persero\)\s+", re.I)       # "state-owned limited company", before the name
LOOSE_END = re.compile(r"(?:[\s,&\-]+(?:of|and|the|de|del|do|da|y|e)?)+$", re.I)


def clip(name, limit=SYMBOL_NAME_MAX):
    """name in at most `limit` characters; whole words are cut and the cut is marked with "…"."""
    name = re.sub(r"\s+", " ", str(name or "")).strip()
    if len(name) <= limit:
        return name
    room = limit - 1
    cut = name[:room + 1]
    cut = cut[:cut.rfind(" ")] if " " in cut[room // 2:] else name[:room]
    return (LOOSE_END.sub("", cut) or name[:room]).rstrip(" ,.&-") + "…"


def display_name(name, limit=NAME_MAX):
    """A company name of at most `limit` characters. Legal forms go first ("Inc.", ", National
    Association", "Public Limited Company"), then a trailing " - Alias"; if whole words still
    have to go, the name ends in "…" so that a stub is not mistaken for the full name."""
    name = CLASS_TAIL.sub("", str(name or "").strip().strip('"').strip()).strip(" ,-")
    name = re.sub(r"\s+", " ", name)
    if len(name) > limit:
        name = LEGAL_HEAD.sub("", name)
    while len(name) > limit and LEGAL_TAIL.search(name):
        name = LEGAL_TAIL.sub("", name)
    if len(name) > limit and " - " in name:
        name = name[:name.rfind(" - ")].rstrip(" ,-")           # "Petróleo Brasileiro S.A. - Petrobras"
        while len(name) > limit and LEGAL_TAIL.search(name):
            name = LEGAL_TAIL.sub("", name)
    return clip(name, limit)


def quote_name(q):
    """The company's full name. A few quotes have no longName, and their shortName can be a stub
    ("Manchester" for Manchester United), so the longer of the two fallbacks is used."""
    full = str(q.get("longName") or "").strip()
    if not full:
        full = max((str(q.get(k) or "").strip() for k in ("shortName", "displayName")), key=len)
    return full.strip('"').strip()


def liquidity(q):
    """Dollars traded on an average day."""
    px = fin(q.get("regularMarketPrice")) or 0
    for k in ("averageDailyVolume3Month", "averageDailyVolume10Day", "regularMarketVolume"):
        v = fin(q.get(k))
        if v:
            return px * v
    return 0.0


def is_otc(q):
    return q.get("exchange") in OTC_CODES or "OTC" in str(q.get("fullExchangeName") or "").upper()


def listing_status(q, sym, listed, gone=()):
    """'listed', or why not. With the exchanges' directory at hand it decides alone, whatever
    code Yahoo uses: that is what keeps new exchanges in and delisted companies out."""
    code = q.get("exchange")
    if listed is not None:
        if sym in listed:
            return "listed"
        return "no longer listed" if code in LISTED_CODES else "not a US-listed equity"
    if is_otc(q):
        return "not a US-listed equity"
    return "no longer listed" if sym in gone else "listed"


def company_rows(quotes, min_cap=MIN_CAP, listed=None, keep=(), gone=(), notes=None):
    """One common-stock row per company.

    listed is the set of symbols in the exchanges' directory (None when unknown: Yahoo's exchange
    codes then decide, and `gone`, the symbols found delisted last time, stay out). keep is the
    set of symbols already in the table: they stay down to KEEP_BAND of the floor.

    Returns (rows, dropped): rows are dicts with sym, name, full, cap, price, cur (the reporting
    currency, a fallback for the estimate currency), liq, q1/q2 (the quote page's own EPS
    consensus for this and next fiscal year), classes (the tickers folded into this row) and
    folded ([(ticker, full name)] of the same); dropped is {reason: [symbols left out]}.
    notes, if given, receives "exchanges": the codes seen that this module does not know."""
    groups, dropped, odd = {}, {}, set()

    def drop(why, sym):
        dropped.setdefault(why, []).append(sym)

    for q in quotes:
        if not isinstance(q, dict):
            drop("no name", "?")
            continue
        sym = str(q.get("symbol") or "").strip().upper()
        full = quote_name(q)
        if not sym or not full:
            drop("no name", sym or "?")
            continue
        if q.get("quoteType") not in (None, "EQUITY"):
            drop("not a US-listed equity", sym)
            continue
        where = listing_status(q, sym, listed, gone)
        if where != "listed":
            drop(where, sym)
            continue
        if q.get("exchange") and q["exchange"] not in LISTED_CODES and not is_otc(q):
            odd.add(str(q["exchange"]))
        kind = security_kind(sym, q.get("longName"), q.get("shortName"))
        if kind != "common":
            drop(kind, sym)
            continue
        if is_fund_name(full):
            drop("fund", sym)                     # Yahoo types closed-end funds and bullion trusts as equity
            continue
        price, cap = fin(q.get("regularMarketPrice")), fin(q.get("marketCap"))
        if not price or price <= 0 or not cap:
            drop("no market cap", sym)            # nearly always a preferred the rules above missed
            continue
        if cap < min_cap and not (sym in keep and cap >= KEEP_BAND * min_cap):
            drop("below the size floor", sym)
            continue
        usd = q.get("currency") in (None, "USD") and q.get("financialCurrency") in (None, "USD")
        groups.setdefault(company_key(full), []).append(
            {"sym": sym, "name": display_name(full), "full": full, "cap": cap, "price": price,
             "cur": q.get("financialCurrency") or None, "liq": liquidity(q),
             "q1": fin(q.get("epsCurrentYear")) if usd else None, "q2": fin(q.get("epsForward")) if usd else None})

    by_sym = {}
    for members in groups.values():
        members.sort(key=lambda m: (-m["liq"], -m["cap"], m["sym"]))       # the most liquid class first
        best = members[0]
        if 0 < best["liq"] < TURNOVER_FLOOR * best["cap"]:
            # Yahoo sometimes prices a foreign company's whole ordinary share count at the ADS price:
            # Quhuo (QH) showed as $281B while $30,000 of it traded a day. Thin but real listings
            # trade twenty times faster than this; the ones in between are checked in the build.
            for m in members:
                drop("market cap not believable", m["sym"])
            continue
        best["folded"] = [(m["sym"], m["full"]) for m in members[1:]]
        for m in members[1:]:
            drop("share class", m["sym"])
        by_sym[best["sym"]] = best
    for twin, main in SAME_BUSINESS.items():
        if twin in by_sym and main in by_sym:
            t = by_sym.pop(twin)
            by_sym[main]["folded"] += [(t["sym"], t["full"]), *t["folded"]]
            drop("share class", t["sym"])
    rows = sorted(by_sym.values(), key=lambda r: (-r["cap"], r["sym"]))
    for r in rows:
        r["classes"] = [s for s, _ in r["folded"]]
    if notes is not None:
        notes["exchanges"] = sorted(odd)
    return rows, dropped


def otc_names(quotes, listed=None):
    """[[symbol, name], ...] of the companies in a listing that trade over the counter."""
    out = {}
    for q in quotes:
        if not isinstance(q, dict) or q.get("quoteType") != "EQUITY" or not q.get("longName"):
            continue
        sym = str(q.get("symbol") or "").strip().upper()
        if (sym and is_otc(q) and (listed is None or sym not in listed)
                and security_kind(sym, q.get("longName"), q.get("shortName")) == "common"):
            out[sym] = clip(quote_name(q))
    return [[s, out[s]] for s in sorted(out)]


# ----------------------------------------------------------- industry tagging

def tag_industries(source, min_cap, log=print, clock=None, deadline=None):
    """({symbol: (industry, sector)}, {symbol: [industries]} conflicts, [labels that failed or were not tried]).

    A symbol that turns up in two industries is not given either: it is reported as a conflict
    and settled from the company's own profile by the caller. The walk stops when `deadline`
    (on `clock`) has passed, after SCREEN_FAIL_ROW failed screens in a row, or at the first
    screen Yahoo refuses for the rate: whatever is left is listed with the failures."""
    tags, conflicts, errors = {}, {}, []
    try:
        sectors = source.industries()
        labels = [(sector, label) for sector in sorted(sectors) for label in sorted(sectors[sector])]
    except Exception as e:
        log(f"industries: {type(e).__name__}: {e}")
        return tags, conflicts, ["(the list of industries)"]
    bad_row = 0
    for k, (sector, label) in enumerate(labels):
        why = None
        if bad_row >= SCREEN_FAIL_ROW:
            why = "Yahoo keeps refusing"
        elif deadline is not None and clock is not None and clock() >= deadline:
            why = "out of time"
        if why:
            log(f"industries: stopped ({why}); {len(labels) - k} of {len(labels)} screens not tried")
            errors.extend(profile_label(l) for _, l in labels[k:])
            break
        try:
            symbols = source.industry_symbols(label, min_cap)
        except Exception as e:
            log(f"industry {label}: {type(e).__name__}: {e}")
            errors.append(profile_label(label))
            bad_row = SCREEN_FAIL_ROW if is_rate_limit(e) else bad_row + 1
            continue
        bad_row = 0
        tag = (profile_label(label), sector)
        for s in symbols:
            if s in conflicts:
                if tag[0] not in conflicts[s]:
                    conflicts[s].append(tag[0])
            elif s in tags and tags[s] != tag:
                conflicts[s] = [tags.pop(s)[0], tag[0]]
            else:
                tags[s] = tag
    return tags, conflicts, errors


# ---------------------------------------------------------------- previous run

def r4(x):
    x = fin(x)
    return None if x is None else round(x, 4)


def clean_eps(cells):
    """[cur, e0, e1, e2, n] with anything that is not what it should be turned into None."""
    cur, e0, e1, e2, n = cells
    n = num(n)
    return [cur if isinstance(cur, str) and re.fullmatch(r"[A-Za-z]{3}", cur) else None,
            *(None if num(v) is None else round(v, 4) for v in (e0, e1, e2)),
            None if n is None or n < 0 else int(n)]


def read_prev(prev):
    """{symbol: {"eps": [cur, e0, e1, e2, n], "at": day or None, "ts": epoch seconds or None,
    "tag": (industry, sector) or None, "fy": "YYYY-MM" or None}} from an earlier result.
    Anything unreadable gives {}; a cell that is not what it should be becomes None."""
    out = {}
    try:
        if not isinstance(prev, dict) or prev.get("v") != VERSION:
            return out
        ix = {c: i for i, c in enumerate(prev["cols"])}
        rows = prev["rows"]
        inds = prev.get("industries") or []
        mins = prev.get("atMin")
        if not isinstance(mins, list) or len(mins) != len(rows):
            mins = [None] * len(rows)
        for r, m in zip(rows, mins):
            at = r[ix["at"]]
            # the date alone is too coarse for an age in hours: fall back to the start of that day
            ts = m * 60.0 if num(m) is not None else day_start(at) if at else None
            i = r[ix["ind"]]
            tag = tuple(inds[i][:2]) if isinstance(i, int) and not isinstance(i, bool) and 0 <= i < len(inds) else None
            if tag is not None and not all(isinstance(t, str) for t in tag):
                tag = None
            fy = r[ix["fy"]] if "fy" in ix and len(r) > ix["fy"] else None
            out[str(r[ix["sym"]])] = {"eps": clean_eps([r[ix[k]] for k in ("cur", "e0", "e1", "e2", "n")]),
                                      "at": at if ts is not None else None, "ts": ts, "tag": tag,
                                      "fy": fy if isinstance(fy, str) and month_of(fy) == fy else None}
    except Exception:
        return {}
    return out


def read_memo(prev):
    """What an earlier result remembers besides its rows: {"failedAt", "notListed", "capChecks", "fx", "fxAt"}."""
    memo = {"failedAt": {}, "notListed": set(), "capChecks": {}, "fx": {}, "fxAt": None}
    if not isinstance(prev, dict) or prev.get("v") != VERSION:
        return memo
    f = prev.get("failedAt")
    if isinstance(f, dict):
        memo["failedAt"] = {str(s): int(m) for s, m in f.items() if num(m) is not None}
    stats = prev.get("stats") if isinstance(prev.get("stats"), dict) else {}
    if isinstance(stats.get("notListed"), list):
        memo["notListed"] = {s for s in stats["notListed"] if isinstance(s, str)}
    checks = prev.get("capChecks")
    if isinstance(checks, dict):
        memo["capChecks"] = {str(s): [int(v[0]), v[1]] for s, v in checks.items()
                             if isinstance(v, list) and len(v) == 2 and num(v[0]) is not None and isinstance(v[1], bool)}
    fx = prev.get("fx")
    if isinstance(fx, dict):
        memo["fx"] = {str(c): v for c, v in fx.items() if num(v) is not None and v > 0}
        memo["fxAt"] = int(prev["fxAt"]) if num(prev.get("fxAt")) is not None else None
    return memo


def count_estimates(rows):
    i = COLS.index("e1")
    return sum(1 for r in rows if isinstance(r, list) and len(r) > i and r[i] is not None)


def blank_stats(**known):
    """Every key "stats" ever carries, so the page finds the same shape whatever happened."""
    stats = {"total": 0, "withEstimates": 0, "refreshed": 0, "carried": 0, "failed": [], "failedCount": 0,
             "pending": 0, "stale": 0, "stopped": None, "seconds": 0.0, "listings": 0, "dropped": {},
             "untagged": [], "conflicts": [], "industryErrors": [], "directory": False, "notListed": [],
             "capErrors": [], "exchanges": [], "altCount": 0}
    stats.update(known)
    return stats


def unchanged(prev, min_cap, reason, now):
    """The answer when the listing itself could not be fetched: the previous result as it was
    (it keeps its own fetchedAt, because nothing in it is newer), or an empty one."""
    if isinstance(prev, dict) and prev.get("v") == VERSION and isinstance(prev.get("rows"), list) and prev["rows"]:
        out = dict(prev)
        n = len(prev["rows"])
        was = prev.get("stats") if isinstance(prev.get("stats"), dict) else {}
        kept = {k: was[k] for k in ("notListed", "capErrors") if isinstance(was.get(k), list)}
        for key, empty in (("sameAs", {}), ("alt", {}), ("fx", {}), ("fxAt", None), ("failedAt", {}), ("capChecks", {})):
            out.setdefault(key, empty)            # a file from before these existed
        out["stats"] = blank_stats(total=n, withEstimates=count_estimates(prev["rows"]), carried=n,
                                   stopped="error", error=reason, **kept)
        return out
    return {"v": VERSION, "fetchedAt": iso(now), "minCap": min_cap, "industries": [], "cols": list(COLS), "rows": [],
            "atMin": [], "sameAs": {}, "alt": {}, "fx": {}, "fxAt": None, "failedAt": {}, "capChecks": {},
            "stats": blank_stats(stopped="error", error=reason)}


# ------------------------------------------------------------------ the build

def build_universe(prev=None, budget_s=BUDGET_S, min_cap=MIN_CAP, max_age_h=MAX_AGE_H, log=print, *,
                   source=None, clock=time.time, sleep=time.sleep, listed=None, extras=None):
    """Every US-listed company above min_cap. See the module docstring for the shape.

    prev is the result of an earlier call (or None). listed is the set of symbols in the
    exchanges' directory if the caller already has it; left None, the source is asked for it,
    and False means "unknown, do not ask". extras, if a dict, receives "names" ({symbol: full
    company name}) and "otc" ([[symbol, name]] of the over-the-counter companies in the same
    screen) for symbol_directory(). source, clock and sleep exist for tests."""
    log = log or (lambda msg: None)
    try:
        return _build(prev, budget_s, min_cap, max_age_h, log, source, clock, sleep, listed, extras)
    except Exception as e:                       # nothing a data source does may stop the dashboard's refresh
        reason = f"{type(e).__name__}: {e}"
        try:
            log(f"universe: {reason}; keeping the previous result")
        except Exception:
            pass
        try:
            now = clock()
        except Exception:
            now = time.time()
        return unchanged(prev, min_cap, reason, now)


def set_limit(source, when):
    try:
        source.give_up_at = when
    except Exception:
        pass


def differs(a, b):
    return a is not None and b is not None and abs(a - b) > max(EPS_CHECK_TOL * max(abs(a), abs(b)), EPS_CHECK_ABS)


def _build(prev, budget_s, min_cap, max_age_h, log, source, clock, sleep, listed, extras):
    t0 = clock()
    deadline = t0 + max(0.0, fin(budget_s) or 0.0)
    max_age_s = (fin(max_age_h) or 0.0) * 3600
    old, memo = read_prev(prev), read_memo(prev)
    if source is None:
        source = Yahoo(sleep, clock)
    same_floor = isinstance(prev, dict) and fin(prev.get("minCap")) == fin(min_cap)
    floor = min_cap * KEEP_BAND

    # 1. who is listed, how big, at what price
    set_limit(source, t0 + LISTING_CAP_S)
    quotes = source.listings(floor)
    if listed is None and callable(getattr(source, "listed", None)):
        try:
            listed = source.listed()
        except Exception as e:
            log(f"universe: the exchanges' directory could not be read ({type(e).__name__}: {e}); going by Yahoo's exchange codes")
    listed = None if listed is None or listed is False else set(listed)
    keep = set(old) if same_floor else set()
    notes = {}
    companies, dropped = company_rows(quotes, min_cap, listed, keep, notes=notes)
    gone = dropped.get("no longer listed", [])
    if listed is not None and len(gone) > max(5, DIRECTORY_MISS * len(companies)):
        log(f"universe: the directory denies {len(gone)} symbols Yahoo lists; not believed this run")
        listed = None
    if listed is None:
        companies, dropped = company_rows(quotes, min_cap, None, keep, memo["notListed"], notes)
    if not companies:
        raise IOError("the screener returned no companies")
    if old and same_floor and len(companies) < SHRINK_FLOOR * len(old):
        raise IOError(f"the listing shrank from {len(old)} to {len(companies)} companies")

    # a cap the trading cannot support is checked against the company's listings abroad
    ask, asked, cap_errors, cap_checks = getattr(source, "foreign_caps", None), 0, [], {}
    for c in list(companies):
        if not 0 < c["liq"] < SUSPECT_TURNOVER * c["cap"]:
            continue
        was = memo["capChecks"].get(c["sym"])
        young = was is not None and 0 <= t0 - was[0] * 60 < max_age_s
        wrong = None
        if callable(ask) and not young and asked < MAX_CAP_CHECKS and clock() < t0 + LISTING_CAP_S:
            asked += 1
            try:
                caps = [v for v in (fin(x) for x in ask(c["sym"], c["full"]) or []) if v and v > 0]
                if caps:
                    wrong = max(caps) * CAP_RATIO < c["cap"]
                if caps or not (was and was[1]):
                    cap_checks[c["sym"]] = [int(t0 // 60), bool(wrong)]       # no listing abroad to compare with is an answer too
            except Exception as e:
                log(f"cap check {c['sym']}: {type(e).__name__}: {e}")
        if wrong is None and was is not None:
            wrong = was[1]                        # asked not long ago, or could not be asked now: the last verdict stands
            cap_checks.setdefault(c["sym"], was)
        if wrong:
            companies.remove(c)
            cap_errors.append(c["sym"])
            for s in [c["sym"], *c["classes"]]:
                dropped.setdefault("market cap not believable", []).append(s)
    cap_errors += [s for s in dropped.get("market cap not believable", []) if s not in cap_errors]
    if not companies:
        raise IOError("the screener returned no companies")
    not_listed = dropped.get("no longer listed", [])
    if isinstance(extras, dict):
        extras["names"] = {s: n for c in companies for s, n in [(c["sym"], c["full"]), *c["folded"]]}
        extras["otc"] = otc_names(quotes, listed)
    log(f"universe: {len(quotes)} listings, {len(companies)} companies ({time_used(clock, t0)})")
    for why in sorted(set(dropped) - {"preferred", "note", "share class", "no market cap", "not a US-listed equity",
                                      "below the size floor"}):
        log(f"universe: left out, {why}: {', '.join(dropped[why][:20])}")
    if notes.get("exchanges"):
        log(f"universe: exchange codes not seen before: {', '.join(notes['exchanges'])}")

    # 2. industry and sector
    now = clock()
    tag_deadline = now + min(TAG_CAP_S, max(0.0, deadline - now) * TAG_SHARE)
    set_limit(source, tag_deadline)
    tags, conflicts, tag_errors = tag_industries(source, floor, log, clock, tag_deadline)
    untagged, lookups, lookup_errors = [], 0, 0
    for c in companies:
        sym = c["sym"]
        tag = tags.get(sym)
        was = (old.get(sym) or {}).get("tag")
        if tag is None and sym not in conflicts and tag_errors and was:
            tag = was                             # its screen failed this run: yesterday's answer stands
        if tag is None and lookups < MAX_PROFILE_LOOKUPS and lookup_errors < SCREEN_FAIL_ROW and clock() < tag_deadline:
            lookups += 1                          # in no screen, or in two: ask the company's own profile
            try:
                industry, sector = source.profile(sym)
                lookup_errors = 0
                if industry and sector:
                    tag = (profile_label(str(industry)), str(sector))
            except Exception as e:
                lookup_errors += 1
                log(f"profile {sym}: {type(e).__name__}: {e}")
        if tag is None and sym not in conflicts and was:
            tag = was
        if tag is None:
            untagged.append(sym)
        c["tag"] = tag
    for sym, where in conflicts.items():
        log(f"universe: {sym} is in more than one industry screen: {', '.join(where)}")
    log(f"universe: {len(companies) - len(untagged)} tagged, {len(untagged)} untagged, "
        f"{len(conflicts)} conflicts, {len(tag_errors)} screens failed or not tried ({time_used(clock, t0)})")
    set_limit(source, deadline)

    # 3. exchange rates for the currencies the EPS figures are (or are likely to be) in
    fx, fx_at = dict(memo["fx"]), memo["fxAt"]
    rate = getattr(source, "usd_per", None)

    def fetch_fx(currencies):
        """Ask for each rate; True when every one that was asked for answered."""
        misses = 0
        for cur in currencies:
            if misses >= 3 or clock() >= deadline:
                return False
            try:
                v = fin(rate(cur))
            except Exception as e:
                misses += 1
                log(f"fx {cur}: {type(e).__name__}: {e}")
                continue
            if v and v > 0:
                fx[cur], misses = float(f"{v:.6g}"), 0
        return misses == 0

    if callable(rate):
        now = clock()
        # the currency a row had last time, else the one the company reports in (TSMC reports in
        # TWD and is estimated in USD, so on a cold start a few rates are fetched for nothing)
        likely = {old[c["sym"]]["eps"][0] or c["cur"] if c["sym"] in old else c["cur"] for c in companies}
        likely = sorted(w for w in likely if w and w != "USD")
        if fx_at is None or fx_at * 60 > now + 300 or now - fx_at * 60 >= max_age_s:
            if likely and fetch_fx(likely):
                fx_at = int(now // 60)
        else:
            fetch_fx([w for w in likely if w not in fx])

    # 4. EPS: reuse what is young enough, refresh the rest within the budget. The order is what
    # keeps one bad symbol from holding up the rest: never asked, then the stalest, then the
    # companies Yahoo had nothing for, and last the ones whose previous request failed.
    now = clock()
    failed_at = dict(memo["failedAt"])
    empty_age = min(max_age_s, EMPTY_RETRY_H * 3600)
    due = []
    for c in companies:
        o = old.get(c["sym"])
        ts = o["ts"] if o else None
        if ts is not None and ts > now + 300:
            ts = None                             # stamped in the future: a wrong clock, not a fresh figure
        c["old"], c["ts"] = o, ts
        c["had"] = o is not None and any(v is not None for v in o["eps"][1:4])
        c["blank"] = ts is not None and not c["had"]              # asked before, and Yahoo had nothing
        c["rank"] = (3, failed_at[c["sym"]]) if c["sym"] in failed_at else (0, 0) if ts is None else (2 if c["blank"] else 1, ts)
        if ts is None or now - ts >= (empty_age if c["blank"] else max_age_s):
            due.append(c)
    due.sort(key=lambda c: (*c["rank"], -c["cap"]))
    refreshed, failed, stopped = 0, [], None
    rate_row = rate_total = error_row = 0
    streak = []                                   # empty answers in a row from companies that should have figures
    pause = PAUSE_S
    for c in due:
        if clock() >= deadline:
            stopped = "budget"
            break
        sym = c["sym"]
        try:
            est = source.estimates(sym)
            if est is not None and not isinstance(est, dict):
                raise TypeError(f"estimates came back as {type(est).__name__}")
        except Exception as e:
            failed.append(sym)
            failed_at[sym] = int(clock() // 60)
            limited = is_rate_limit(e)
            if limited:
                rate_row, rate_total = rate_row + 1, rate_total + 1
                if rate_row >= RATE_LIMIT_ROW or rate_total >= RATE_LIMIT_TOTAL:
                    stopped = "rate limit"
                    break
                wait = RATE_BACKOFF_S * 2 ** (rate_row - 1)
                pause = min(pause * 2 + 0.1, 1.0)             # and go slower for the rest of the run
            else:
                error_row += 1
                if error_row >= ERROR_ROW:
                    stopped = f"errors ({type(e).__name__}: {e})"[:120]
                    break
                wait = 0.0 if c["rank"][0] == 3 else ERROR_BACKOFF_S * error_row     # a known failure is no news
            if wait:
                if clock() + wait >= deadline:
                    stopped = "rate limit" if limited else "budget"
                    break
                sleep(wait)
            continue
        rate_row = error_row = 0
        done = clock()
        empty = est is None or all(est.get(k) is None for k in ("e0", "e1", "e2"))
        if empty and c["had"] and c["ts"] is not None and done - c["ts"] < KEEP_DAYS * 86400:
            failed.append(sym)                    # probably a hiccup: keep the figures, ask again next run
        else:
            est = est or {}
            n = fin(est.get("n"))
            c["new"] = clean_eps([est.get("cur") or c["cur"], r4(est.get("e0")), r4(est.get("e1")), r4(est.get("e2")),
                                  None if n is None else int(n)])
            c["new_fy"] = month_of(est.get("fy"))
            c["ts_was"], c["ts"] = c["ts"], done
            refreshed += 1
            failed_at.pop(sym, None)
        if not empty:
            streak = []
        elif not c["blank"]:
            streak.append(c)
            if len(streak) >= EMPTY_ROW:
                # an outage that answers "nothing" is not news about ten companies: take the
                # blanks back, so they are asked again instead of standing for max_age_h
                for x in streak:
                    if "new" in x:
                        del x["new"]
                        x["ts"] = x["ts_was"]
                        refreshed -= 1
                        failed.append(x["sym"])
                    failed_at[x["sym"]] = int(done // 60)
                stopped = "empty answers"
                break
        sleep(pause)
    if stopped:
        log(f"universe: stopped early ({stopped})")

    # a currency that only turned up in this run's estimates, then keep the rates the table uses
    used = {(c["new"] if "new" in c else c["old"]["eps"] if c["old"] else [c["cur"]])[0] or c["cur"] for c in companies}
    used = sorted(w for w in used if w and w != "USD")
    if callable(rate):
        fetch_fx([w for w in used if w not in fx])
    fx = {c: fx[c] for c in used if c in fx}

    # 5. the table
    industries = sorted({c["tag"] for c in companies if c["tag"]}, key=lambda t: (t[1], t[0]))
    index = {t: i for i, t in enumerate(industries)}
    rows, mins, alt, carried, pending, stale = [], [], {}, 0, 0, 0
    end = clock()
    for c in companies:
        o = c["old"]
        if "new" in c:
            eps, fy = c["new"], c["new_fy"]
        elif o is not None:
            eps, fy = [o["eps"][0] or c["cur"], *o["eps"][1:]], o["fy"]
        else:
            eps, fy = [c["cur"], None, None, None, None], None
        ts = c["ts"]
        if ts is None:
            pending += 1                          # never refreshed: first in line next run
        elif "new" not in c:
            carried += 1
            if end - ts >= max_age_s:
                stale += 1                        # carried although it was due: budget, early stop or a failure
        if eps[0] == "USD" and (differs(eps[2], c["q1"]) or differs(eps[3], c["q2"])):
            alt[c["sym"]] = [r4(c["q1"]), r4(c["q2"])]
        price = round(c["price"], 2 if c["price"] >= 1 else 4)
        rows.append([c["sym"], c["name"], index.get(c["tag"]), round(c["cap"] / 1e9, 2), price, *eps,
                     None if ts is None else iso_day(ts), fy])
        mins.append(None if ts is None else int(ts // 60))
    in_table = {c["sym"] for c in companies}
    stats = blank_stats(
        total=len(rows), withEstimates=count_estimates(rows), refreshed=refreshed, carried=carried,
        failed=failed[:MAX_FAILED], failedCount=len(failed), pending=pending, stale=stale, stopped=stopped,
        seconds=round(end - t0, 1), listings=len(quotes),
        dropped={why: len(syms) for why, syms in sorted(dropped.items())},
        untagged=untagged[:MAX_FAILED], conflicts=[[s, w] for s, w in list(conflicts.items())[:MAX_FAILED]],
        industryErrors=tag_errors[:MAX_FAILED], directory=listed is not None, notListed=not_listed[:MAX_FAILED],
        capErrors=cap_errors[:MAX_FAILED], exchanges=notes.get("exchanges", []), altCount=len(alt))
    log(f"universe: {len(rows)} companies in {len(industries)} industries, {stats['withEstimates']} with estimates; "
        f"{refreshed} refreshed, {carried} carried, {pending} pending, {len(failed)} failed ({time_used(clock, t0)})")
    return {"v": VERSION, "fetchedAt": iso(end), "minCap": min_cap, "industries": [list(t) for t in industries],
            "cols": list(COLS), "rows": rows, "atMin": mins,
            "sameAs": {s: c["sym"] for c in companies for s in c["classes"]}, "alt": alt, "fx": fx, "fxAt": fx_at,
            "failedAt": {s: m for s, m in sorted(failed_at.items()) if s in in_table},
            "capChecks": dict(sorted(cap_checks.items())), "stats": stats}


def time_used(clock, t0):
    return f"{clock() - t0:.0f}s"


# ------------------------------------------------------------ symbol directory

def http_text(url, timeout=15, retries=1):
    """The body of a small text file. Gives up after about half a minute: the two directory files
    come in under a second each when the server is well, and the dashboard's refresh is on a clock."""
    try:
        import certifi
        ctx = ssl.create_default_context(cafile=certifi.where())
    except Exception:
        ctx = ssl.create_default_context()
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    last = None
    for attempt in range(retries + 1):
        try:
            with urllib.request.urlopen(req, timeout=timeout, context=ctx) as resp:
                return resp.read().decode("utf-8", errors="replace")
        except Exception as e:
            last = e
            if attempt < retries:
                time.sleep(3 * (attempt + 1))
    raise last


I = r"(?-i:[A-Z])"      # one capital letter, even inside a case-insensitive pattern
LISTED_DEBT = re.compile(r"\d\s?%|\bnotes?\b|\bdebentures?\b|\bmortgage bonds\b|\bSTRATS\b|\bCorTS\b|corporate[- ]backed trust"
                         r"|\btrust certificates\b|\basset[- ]backed\b|\brepackaged\b|\bcapital trust\b|\bcapital securities\b"
                         r"|^tennessee valley authority\b", re.I)      # TVA has no stock: TVC and TVE are its bonds
LISTED_PREF = re.compile(r"\bprefer(?:red|ence)\b\s+(?:stock|shares?|units?|securities)|\btrust preferred\b"
                         r"|\bpreferred\s*$|\bpreferred\b.*\bseries\b|\bseries\b.*\bpreferred\b", re.I)
ADR_WORDS = re.compile(r"\bamerican\s+deposit[ao]ry\b|\b(?-i:AD[SR]s?)\b", re.I)
LISTED_EXTRA = re.compile(r"\bwarrants?\b|\(ADW\)|\brights?\b|\bunits?,? ?\(?each\b|\bconsisting of\b"
                          r"|\b(?:corporate|equity) units?\b", re.I)
WHEN_ISSUED = re.compile(r"\bwhen[- ]?(?:issued|distributed)\b|\bex[- ]distribution\b", re.I)
# where the description of the security starts in a name that has no " - " before it
NYSE_TAIL = re.compile(
    r"(?:[\s,]+|(?<=\)))(?:"
    rf"(?:class|series|cl)\s+{I}{{1,2}}(?:-\d)?\b(?![a-z])|{I}\s+(?:ordinary|common)\s+(?:shares?|stock)\b"
    r"|(?:new\s+)?common\b|ordinary\s+shares?\b|ord\s+sh"
    r"|(?:sponsored\s+)?american\s+deposit[ao]ry\b|deposit[ao]ry\s+(?:shares?|receipts?|units?)\b|(?:sponsored\s+)?(?-i:AD[SR]s?)\b"
    r"|(?:common\s+)?shares?\s+of\s+beneficial\b|beneficial\s+(?:interests?|unit)\b"
    r"|(?:limited\s+partnership\s+|lp\s+|operating\s+partnership\s+)?units\b|limited\s+partnership\s*$"
    r"|subordinate\s+voting\b|(?:n\.?y\.?\s+|new\s+york\s+)?regist(?:ry|ered)\s+shares\b|capital\s+stock\b"
    r"|\$?\.?\d[\d.]*\s+par\b|sbi\s*$|stock\s*$|new\s*$"
    r").*$", re.I)
NASDAQ_UNITS_OK = re.compile(r"common units?|depositary units?|units? of beneficial|partner", re.I)
CLASS_OF = re.compile(rf"\b(class|series)\s+({I}{{1,2}}(?:-\d)?)\b(?![a-z])", re.I)
# what the exchange file holds for a handful of funds instead of a name
NOT_A_NAME = re.compile(r"(?:ETF|common units?|(?:common |ordinary )?(?:shares|stock)(?: of beneficial interest)?)", re.I)


def tidy(name):
    name = re.sub(r"\s+", " ", name).strip(" ,;-")
    name = re.sub(r"^(?:common )?shares of beneficial interest of ", "", name, flags=re.I)
    m = re.match(r"^(.*\S)\s*\(The\)$", name) or re.match(r"^(.*\S), The$", name)
    if m:                                                   # "Southern Company (The)", "GDL Fund, The"
        name = m.group(1) if m.group(1).lower().startswith("the ") else "The " + m.group(1)
    name = re.sub(r"\s*\([^()]*\)$", "", name).strip(" ,;-")       # "(DE)", "(Holding Company)", "(Canada)"
    words = name.split()
    half = len(words) // 2
    if half and len(words) % 2 == 0 and words[:half] == words[half:]:
        name = " ".join(words[:half])                       # the exchange sometimes prints the name twice
    name = re.sub(r"\b(\w+)\s+\1$", r"\1", name, flags=re.I)      # ... or only its last word: "RELX PLC PLC", "... ETF ETF"
    return clip(name, SYMBOL_NAME_MAX)


def strip_tail(name):
    """A company name without the description of the security that follows it."""
    for _ in range(3):
        cut = NYSE_TAIL.sub("", name)
        if cut == name or not cut.strip():
            break
        name = cut
    return name


def class_of(text):
    m = CLASS_OF.search(text or "")
    return f"{m.group(1).title()} {m.group(2)}" if m else None


def nasdaq_listing(sym, name, etf):
    """(Yahoo symbol, name, kind, share class) for one line of nasdaqlisted.txt, or None to leave it out."""
    if etf == "Y":
        return sym, tidy(name), "E", None
    head, sep, what = name.rpartition(" - ")
    if not sep:
        head, what = name, ""
    if LISTED_DEBT.search(what) or LISTED_PREF.search(what) or re.search(r"\bprefer", what, re.I):
        return None
    if re.search(r"deposit[ao]ry shares?", what, re.I) and not re.search(r"american", what, re.I):
        return None                                   # depositary shares of a preferred (WAFDP)
    if re.search(r"\bwarrants?\b|\(ADW\)|\brights?\b", what, re.I):
        return None
    if re.search(r"\bunits?\b", what, re.I) and not NASDAQ_UNITS_OK.search(what):
        return None                                   # SPAC units, tangible equity units
    if WHEN_ISSUED.search(what) and len(sym) == 5 and sym.endswith("V"):
        return None                                   # CEG and SNDK still carry the wording as ordinary stock
    # Nasdaq calls business development companies "Closed End Fund" too, and those are stocks with
    # earnings estimates, so only the name decides (see is_fund_name)
    head = re.sub(r"\s+(?:common stock|ordinary shares|common shares)\s*$", "", head, flags=re.I)
    return sym, tidy(head), "E" if is_fund_name(head) else "S", class_of(what)


def other_listing(act, name, etf, nasdaq_symbol=""):
    """The same for one line of otherlisted.txt (NYSE, NYSE American, NYSE Arca, Cboe, IEX, TXSE)."""
    sym = act.replace(".", "-")
    if etf == "Y":
        return sym, tidy(name), "E", None
    if re.search(r"\bETNs?\b|\bexchange[- ]traded notes?\b", name, re.I):
        return sym, tidy(re.sub(r"\s+due\s+\w+ \d+, \d{4}\s*$", "", name, flags=re.I)), "E", None
    # the Nasdaq-style symbol marks preferreds (-), warrants (+), units (=), rights (^) and when-issued (#)
    if "$" in act or re.search(r"[-+=^#*~]", nasdaq_symbol or ""):
        return None
    if LISTED_DEBT.search(name):
        return None
    # what an ADR stands for ("the right to receive 20 Series B shares", "preferred shares", "10 units")
    # describes the foreign share, not the listing: judge only the words before it
    lead = ADR_WORDS.split(name, maxsplit=1)[0]
    if LISTED_EXTRA.search(lead) or (LISTED_PREF.search(lead) and not re.search(r"\bfund\b", lead, re.I)):
        return None                                   # a preferred-income fund is a fund, not a preferred
    if WHEN_ISSUED.search(name) and not re.fullmatch(r"[A-Z]+", act):
        return None
    head = strip_tail(name)
    return sym, tidy(head or name), "E" if is_fund_name(head) else "S", class_of(name[len(head):])


def parse_directory(text, symbol_col):
    """[{column: value}] for a pipe-delimited Nasdaq Trader file, without its timestamp trailer.
    The trailer is the file's last line, so a file without one was cut off on the way."""
    lines = [ln for ln in str(text or "").splitlines() if ln.strip()]
    if not lines or symbol_col not in lines[0].split("|"):
        raise ValueError(f"not a symbol directory file: no '{symbol_col}' column")
    if not lines[-1].startswith("File Creation Time"):
        raise ValueError(f"the symbol directory file is cut short: {len(lines) - 1} lines and no 'File Creation Time' at the end")
    head = [h.strip() for h in lines[0].split("|")]
    out = []
    for ln in lines[1:-1]:
        parts = ln.split("|")
        if len(parts) >= len(head):
            out.append({h: parts[i].strip() for i, h in enumerate(head)})
    return out


def read_directory(fetch=http_text):
    """The two files of the exchanges' own symbol directory, parsed: {"nasdaq": [...], "other": [...]}.
    Raises when either cannot be fetched, is not the directory, or is cut short."""
    return {"nasdaq": parse_directory(fetch(SYMDIR + "nasdaqlisted.txt"), "Symbol"),
            "other": parse_directory(fetch(SYMDIR + "otherlisted.txt"), "ACT Symbol")}


def listed_symbols(raw):
    """Every symbol in the directory, in Yahoo style: stocks, funds, preferreds, warrants, all of
    it except the exchanges' test issues. What is not in here is not listed in the US."""
    out = set()
    for r in raw["nasdaq"]:
        if r.get("Test Issue") != "Y" and r.get("Symbol"):
            out.add(r["Symbol"].replace(".", "-"))
    for r in raw["other"]:
        if r.get("Test Issue") != "Y" and r.get("ACT Symbol"):
            out.add(r["ACT Symbol"].replace("$", "-P").replace(".", "-"))
    return out


def nameless(raw):
    """The symbols whose exchange name is a description of the security and nothing else (three
    Fidelity, COtwo and Bitwise funds today): the caller may look their names up."""
    return sorted(r["ACT Symbol"].replace(".", "-") for r in raw["other"]
                  if r.get("Test Issue") != "Y" and NOT_A_NAME.fullmatch(r.get("Security Name", "").strip()))


def symbol_directory(fetch=http_text, *, raw=None, names=None, otc=None):
    """[[symbol in Yahoo style, clean name, "S" stock or ADR | "E" ETF or fund | "O" over the counter], ...]
    sorted by symbol. Raises when the exchange files cannot be had whole (see read_directory).

    Test issues, warrants, rights, units, preferreds, notes and when-issued lines are left out.
    raw is the result of read_directory() if the caller already has it. names ({symbol: full
    name}, from build_universe) replaces the exchange's wording for those symbols, which for the
    large companies is the cleaner one ("The Bank of Nova Scotia", not "Bank Nova Scotia Halifax
    Pfd 3"). otc ([[symbol, name]], same origin) is appended as kind "O". Two listings of one
    company never read the same: they get "(Class A)" where the exchange says so, else the
    letter that sets the ticker apart, "(A shares)"."""
    raw = raw or read_directory(fetch)
    names = names or {}
    found = {}
    for r in raw["nasdaq"]:
        if r.get("Test Issue") == "Y" or not re.fullmatch(r"[A-Z]+", r["Symbol"]):
            continue
        hit = nasdaq_listing(r["Symbol"], r.get("Security Name", ""), r.get("ETF", ""))
        if hit:
            found.setdefault(hit[0], hit)
    for r in raw["other"]:
        if r.get("Test Issue") == "Y" or not re.fullmatch(r"[A-Z]+(?:[.$][A-Z]*)?", r["ACT Symbol"]):
            continue
        hit = other_listing(r["ACT Symbol"], r.get("Security Name", ""), r.get("ETF", ""), r.get("NASDAQ Symbol", ""))
        if hit:
            found.setdefault(hit[0], hit)
    for sym, (_, name, kind, cls) in list(found.items()):
        better = names.get(sym)
        if isinstance(better, str) and better.strip():
            name = display_name(better, SYMBOL_NAME_MAX)
        elif NOT_A_NAME.fullmatch(name):
            name = sym                                  # no name is better than "ETF" for a name
        found[sym] = (sym, name, kind, cls)
    groups = {}
    for sym, name, kind, cls in found.values():
        groups.setdefault(name.lower(), []).append(sym)
    out = []
    for sym, name, kind, cls in found.values():
        peers = groups[name.lower()]
        if len(peers) > 1:
            base = next((p for p in peers if p != sym and sym.startswith(p) and "-" not in p), None)
            if cls:
                name = f"{name} ({cls})"
            elif "-" in sym:
                name = f"{name} ({sym.split('-', 1)[1]} shares)"      # BRK-A, HEI-A, PBR-A
            elif base:
                name = f"{name} ({sym[len(base):]} shares)"           # BBDO beside BBD, WLYB beside WLY
        out.append([sym, name, kind])
    for row in otc or []:
        if (isinstance(row, (list, tuple)) and len(row) >= 2 and isinstance(row[0], str) and isinstance(row[1], str)
                and row[0] and row[0] not in found):
            out.append([row[0], row[1] or row[0], "O"])
    out.sort(key=lambda r: r[0])
    return out


def lookup_names(symbols, source=None, limit=25):
    """{symbol: name} from Yahoo for a few symbols the exchange file has no name for. Never raises."""
    out = {}
    try:
        source = source or Yahoo()
        for sym in list(symbols)[:limit]:
            hit = resolve_symbol(sym, source, log=None)
            if hit and hit.get("name") and hit["name"] != sym:
                out[sym] = hit["name"]
    except Exception:
        pass
    return out


# ------------------------------------------------------------------------ main

def atomic_write(path, text):
    tmp = Path(str(path) + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)


def compact(obj):
    return json.dumps(obj, separators=(",", ":"), allow_nan=False, ensure_ascii=False)


def option(argv, name):
    """The value after `name` in argv, None when the option is absent. Raises ValueError when it has no value."""
    if name not in argv:
        return None
    i = argv.index(name)
    if i + 1 >= len(argv) or argv[i + 1].startswith("--"):
        raise ValueError(f"{name} needs a value")
    return argv[i + 1]


def main(argv):
    """python3 universe_data.py [--budget SECONDS] [--cold] [--out DIR]  |  --lookup SYMBOL"""
    try:
        sym, out_dir, budget = option(argv, "--lookup"), option(argv, "--out"), option(argv, "--budget")
        budget = BUDGET_S if budget is None else fin(budget)
        if budget is None or budget < 0:
            raise ValueError("--budget must be a number of seconds")
        here = Path(out_dir) if out_dir else Path(__file__).resolve().parent
        if sym is None:
            here.mkdir(parents=True, exist_ok=True)
            if not here.is_dir():
                raise ValueError(f"--out {here} is not a folder")
    except (ValueError, OSError) as e:
        print(f"universe: {e}")
        print(main.__doc__)
        return 2
    if sym is not None:
        hit = resolve_symbol(sym)
        print(json.dumps(hit, ensure_ascii=False))
        return 0 if hit else 1

    out_u, out_s = here / "universe.json", here / "symbols.json"
    prev = None
    if "--cold" not in argv and out_u.exists():
        try:
            prev = json.loads(out_u.read_text(encoding="utf-8"))
        except Exception as e:
            print(f"universe: could not read the previous file ({type(e).__name__}: {e}); starting cold")

    raw, t = None, time.time()
    try:
        raw = read_directory()
        if len(listed_symbols(raw)) < MIN_SYMBOLS:
            raise ValueError(f"only {len(listed_symbols(raw))} symbols: the directory files look cut short")
    except Exception as e:
        raw = None
        print(f"symbols: {type(e).__name__}: {e}; keeping the previous file")

    extras = {}
    u = build_universe(prev, budget_s=budget, listed=listed_symbols(raw) if raw else False, extras=extras)
    code = 0
    if not u["rows"]:
        print(f"universe: nothing to write ({u['stats'].get('error')})")
        code = 1
    else:
        try:
            atomic_write(out_u, compact(u))
            print(f"wrote {out_u} ({out_u.stat().st_size / 1024:.0f} KB, {len(u['rows'])} rows) in {time.time() - t:.1f}s")
            if u["stats"].get("notListed"):
                print(f"universe: left out, quoted by Yahoo but gone from the exchanges' directory: {', '.join(u['stats']['notListed'][:20])}")
        except Exception as e:
            print(f"universe: could not write {out_u} ({type(e).__name__}: {e}); keeping the previous file")
            code = 1

    if raw and not extras and out_s.exists():
        # no screen this run, so no company names and no over-the-counter list to go with the
        # exchanges' file: yesterday's symbols are the better list
        print("symbols: the universe could not be built; keeping the previous file")
    elif raw:
        try:
            names = dict(extras.get("names") or {})
            missing = [s for s in nameless(raw) if s not in names]
            if missing and extras:
                names.update(lookup_names(missing))
            directory = symbol_directory(raw=raw, names=names, otc=extras.get("otc"))
            atomic_write(out_s, compact(directory))
            print(f"wrote {out_s} ({out_s.stat().st_size / 1024:.0f} KB, {len(directory)} symbols)")
        except Exception as e:
            print(f"symbols: {type(e).__name__}: {e}; keeping the previous file")
    return code


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
