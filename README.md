# Quant Dashboard

**Public, auto-updating link: https://wanderersemporium.github.io/ptm-dashboard/**

A GitHub Actions job (`.github/workflows/deploy.yml`) is scheduled hourly (GitHub may delay or skip runs).
It re-pulls every data source in the cloud, recomputes all scores and the history snapshots, and redeploys the page to
GitHub Pages — no computer needs to be on. Each scheduled run also appends that day's exact readings
to `vintages.jsonl` (a true point-in-time record for future backtests), and that daily commit keeps
GitHub from auto-disabling the schedule after 60 idle days. Trigger an off-schedule refresh from the
repo's Actions tab → "Refresh data & deploy to Pages" → Run workflow.

A local, self-refreshing dashboard that works from the big picture down to single stocks, as a four-stage funnel:

1. **The Price of Money** (weekly): Fed watch, the real 10-year yield, the yield curve, corporate credit, the VIX
   alongside, and M2 as a check on the rest.
2. **Businesses and Consumers** (monthly): the two ISM surveys (figures typed in by the owner, private; the public
   page shows a Fed-survey stand-in for manufacturing), the two side by side, consumer sentiment, and household
   capacity each quarter.
3. **The View and Your Call**: every row on one board, what the owner expects (growth, earnings, market, volatility,
   liquidity), and the owner's recorded call: net long, neutral or net short.
4. **Bottom-Up Quant Screen** — your list of tickers against each company's industry: P/E ranking
   ("what the market pays most for"), earnings growth this fiscal year and next against the group,
   PEG, a price calculator (P = PEG × growth % × EPS) and balance-sheet health / value-trap flags.
   Everything is on the fiscal-year basis: **FY0** is the last reported fiscal year, **FY1/FY2** are
   analyst averages for the year in progress and the next, growth FY1 = FY1 vs FY0, growth FY2 =
   FY2 vs FY1, PEG = P/E ÷ growth %. FY3 = FY2 grown at the analysts' long-term rate (FY2's rate
   when none is published). The same calculations drive the trade workflow, so the two always agree.

## Finding ideas: one industry at a time

Stage 4 opens with **Find the outliers in one industry** (`screen.js`, figures from `TC.screenGroup`). Pick any of
the ~140 industries in the whole-market file and a lens:

- **Long lens**, in this order: P/E above the group this year, and next year, growth ahead of the group in both
  years, no bigger than about $10B. A PEG above 1, growth speeding up and a falling P/E are shown as confirmation only.
- **Short lens**: $20B or more, P/E below the group in both years, growth behind the group and turning down.

A strip counts how many companies survive each step; a chart places every company by P/E against the group
(across) and growth against the group (up); the table is ranked by P/E, with the group's average as its first row.
**Leave out** removes a company whose figures skew the average, and **Median** swaps the yardstick; both choices
are saved with your trades and apply in the trade workflow too. What survives is an outlier worth more work,
never a trade.

## The macro checklist and your call

Stages 1 and 2 (`macro.js`, arithmetic in `macro_calc.js`, data from `macro_data.py`) are a checklist of eleven rows.
Each row has a tick, how often it is due, a miniature, the reading in a few words and the owner's own one-tap read,
and opens to the full picture. A tick means looked at, never passed. Reads, notes, survey figures, expectations and
calls are private: kept with the trade journal, never in `data.json`, this repository or the published site.

The investment philosophy sets no score or weighting, and no level switches the bias by itself. The call is the
owner's judgment, recorded with its date together with what was read and expected that day. The page reminds after
a week. The old **Tide Score**, market stress, housing, small business, China and euro-area readings and the lagging
strip are in a closed drawer at the foot of stage 3, labelled as this dashboard's own; none of them feeds the call.

Lines on the checklist that are this dashboard's own, and say so where they appear: the 4, 13 and 52-week windows; the percent rank (share of other values below) and
interpolated percentiles; which lens a row sits in; the two-year high and low of a survey; 58 as "near 60"; the
months-in-a-row count; the VIX reading words; the weekly schedule of rows; the market P/E (all US-listed companies
over $3B). Credit spreads by rating are licensed and appear only on the private copy; Moody's Aaa/Baa is the public
stand-in. Real yield is the 10-year minus CPI over the year, matched by calendar month: a month whose year-ago CPI
was never published (October 2026 against October 2025) has no figure.

Known gaps: the VIX reading rules, building-permit rules, commodity prices and international money markets are not
known here, so there are no rows for them. No survey history is shipped: it has to be typed or pasted in.

## Company guidance

Where a company gives its own EPS or revenue forecast in its latest earnings press release, `guidance_data.py`
reads it from the filing at the SEC (8-K, item 2.02) and the page sets it beside the analysts' range: the company's
range, what it said before, and where analysts sit. It is read by a program that prefers silence to a wrong number,
so "none found" is common: many companies give no figures in the release, or only on the call. Each popup links to
the filing. GAAP figures are not set beside analysts' adjusted ones, organic revenue is not set beside reported
revenue, and guidance from a release more than about four months old is shown as old. No free source of
structured company guidance exists; the paid ones do not allow public display.
The SEC serves filings only to automated tools that declare who runs them. The owner's declaration is kept privately,
in `~/.config/quant-dashboard/sec-user-agent` on the Mac and the repository secret `SEC_USER_AGENT` for public builds,
never in this code; without it there is no guidance. Accuracy, measured on 105 randomly drawn companies the
reader had never seen (hand-labelled from their releases, each label checked by a second reader): 58 of 61 figures it
read were right, about 41% of the figures companies gave were read at all. Two of the three errors gave a fiscal year
an end date a year late; the page now hides any figure whose period and end date disagree, which hid those two and none
of the 297 hand-labelled figures. "None found" therefore means only that this program found none.

## Your list and the whole market

There is no fixed watchlist. Both views show **your list**: search any US-listed ticker or company
name and add it; remove one with ✕. Until you change it, the list is the starting set in `config.json`.

- `universe_data.py` builds the **whole-market file** about once a day: every US-listed company over
  $3B (about 1,700), each with its Yahoo industry and sector, market value, price and the three
  fiscal-year EPS figures. It rides inside `data.json` (`universe`). Any company in it can be added
  and screened at once, on any device, and every industry's comparison group comes from it.
- `symbols.json` lists every US-listed ticker and name (stocks and funds, about 12,000) for the
  search box. It is rebuilt weekly and loaded only when the search box is used.
- On the Mac, adding a ticker also fetches its full detail (price history, options, earnings dates,
  balance sheet) within seconds, and the hourly update keeps every ticker in your list current.
- On the public page a ticker outside the starting list shows the market-file basics only. Your list
  is saved with your trades: private, on the device where you made it, never in this repository.

## Trade workflow

The **Trade workflow** view (`trade.js`, `trade_calc.js`, `trade.css`, data from `trade_data.py`) takes an idea through
volatility / opportunity set → fundamentals → timing → trade structure → risk management → track record. It checks
decisions against limits the user sets (none are filled in) and places no orders. Market inputs: Yahoo daily prices,
earnings dates and delayed option quotes (only derived volatilities are stored), and the Federal Reserve, FRED and BEA
release calendars. `trade_calc.js` holds every calculation, with no page code.

At the top of every idea are **ten parts** (macro call, evidence read, a reason, the market on its side, a catalyst
inside the dates, timing "now", a structure that reaches the catalyst, expected to beat or lag both sector and market,
size and profile, conviction). Side and reason cannot be passed over; timing ends in "put it on now" or "wait", and
waiting ideas are listed with what would make them timely. An idea without a catalyst is recorded as an exception.
The portfolio and the sizing step describe the **shape of the book**: both sides present, longs and shorts the right
way round in size, pairs in one industry, one theme, and the book beside the owner's call. A position is drawn against
the S&P 500 and its sector's fund (a stand-in for its narrow group). Only finished real trades count as a track record.

**Short ideas** get two extra questions (what is behind the earnings drop, and how far along its decline the stock
is: only the middle of a decline is worth being short) and four head-checks shown as ticks and crosses: the
business is weakening, the stock is mid-decline, shorts can get out (days to cover), and no dividend falls due
inside the trade.

**Long and short setups.** The Fundamentals step compares each company's earnings growth, this fiscal year and next,
with the average of its industry (every US-listed company above $3B in the same Yahoo industry, or its sector when the
industry has fewer than five). `fund_data.py` collects the numbers; `trade_calc.js` names the growth profile and marks
each reading for or against a long or a short. Growth is measured from the last reported fiscal year, on the analysts'
adjusted basis. In an average one company counts for at most ±100%, and P/E uses only estimates quoted in dollars.

**Show the work.** Every line of macro and micro evidence opens a picture of how its number was reached
(`trade_show.js`): the inputs, the comparison, and the rule that scores it.

Trades are private and never enter the repo or the published site. On the Mac (http://localhost:8742) `serve.py`
saves them in `~/Library/Application Support/ptm-dashboard-journal/` with a second copy in
`ptm-dashboard-journal-copy/`, the previous version, a dated copy for each day of changes (400 days, then one a month
for good), and automatic recovery from the newest good copy. On the public page they stay in that browser.
Public builds (`PTM_PUBLIC`) never read the journal; the Mac's own build adds your list and unfinished journal tickers to its data.

## Daily / weekly use

Open **http://localhost:8742** (served permanently by the server
LaunchAgent running `serve.py`). Data refreshes itself hourly via the
fetch LaunchAgent, and the **↻ Refresh data** button in the top bar
triggers an immediate re-pull + full in-place re-render (about a minute; up to four when the
daily whole-market file is due). Everything but the market file is saved before its long download starts. Manual fallback:

```bash
cd ptm-dashboard
python3 fetch_data.py    # pull everything, recompute scores → data.json + data.js
python3 serve.py         # serve + /refresh endpoint on 127.0.0.1:8742
```

Note: this folder lives in iCloud-synced Documents; `serve.py` and `fetch_data.py` automatically
re-materialize any file iCloud evicts (`brctl download`) so the automation never trips on
"Optimize Mac Storage".

## Inputs: all automatic

| Input | Automatic source | Notes |
|---|---|---|
| Eurozone ESI | Eurostat API | follows euro-area code changes (EA20, EA21, ...) |
| NFIB optimism | NFIB Research Center data service | unadjusted; same signal as the adjusted headline in 67 of 70 months, 2021-01 to 2026-10 |
| China PMI | official NBS PMI, via OECD/FRED | not the Caixin/RatingDog survey, which can read differently |
| ISM Manufacturing | New York + Philadelphia Fed surveys | stand-in: same side of 50 as ISM in 10 of 12 months, same signal in 7 of 11 |
| ISM Services | none | no free survey tracks it closely enough; left out of the public score |

ISM and Caixin/RatingDog figures are licensed and must not be published. Type ISM and consumer figures into the
checklist rows (kept with the trade journal). For the tally, put them in `config.local.json` (git-ignored, ignored when `PTM_PUBLIC` is set); each is used until 90 days old. If a
download fails, the last good reading is carried forward and the page says so. If the data itself is more
than 12 hours old, the page shows a red banner.

## Customization (all in `config.json`)

- `watchlist` — the starting list, and the tickers the public page carries full detail for.
- `weights` — per-indicator weights in the Tide Score.

## History mode (backtesting)

The **⏱ History lever** replays any week back to **January 2003** (~1,250 weekly snapshots): every checklist row is
redrawn from what was public by that date (today's revised figures, cut at that week, with approximate publication
lags), and so are the tally, trend and housing in the drawer. **Study date** jumps to dates worth replaying, opening
on the Friday before. Nothing can be recorded while replaying, captions that would give away what came later are
left out, and what followed stays hidden behind a button.

Known limits of the history (an independent check on 2026-11-29 found no usable score cut-off):
- **No predictive threshold.** Over 2003-2026 no score level beat always guessing "up" by more than one week
  in about 1,200, and cut-offs chosen on earlier data did no better on later data. The score correlates about
  +0.5 with the previous six months' return and about 0 with the next six.
- **Not comparable with the live score.** The history uses 7 indicators; the live score uses up to 12.
- **Publication lags are approximate.** The tally uses M2 60 days, permits 50, sentiment 30; permits were too early
  in 36 weeks, mostly around government shutdowns. The checklist uses the latest usual release day of each figure,
  checked against ALFRED's release dates for 2002 to 2026, with the shutdown months listed one by one
  (`macro_calc.js`), so it never shows CPI, GDP, PCE, M2 or sentiment early; it can show them a few days late.
- **Revised data**: permits revisions alone change about 20% of that indicator's signals.
- **Credit before 2023-11-28 is a stand-in** (Moody's Baa-10Y, rescaled). It reads bearish in 48% of weeks versus
  4% for the real series since. Its 91% agreement with real high-yield on the overlap is no better than always
  answering "bullish", and because FRED's window rolls, past values can shift.
- **S&P 500 history comes from Yahoo** (`^GSPC`); FRED caps its series at 10 years.

Stage 4, your call and expectations, and the lagging strip always show current data.

## Interpretation guardrails built in

- Leading indicators inform the call; coincident only confirms; lagging is context, never traded on.
- The S&P 500 is not part of the tally; its own trend is shown beside it.
- "Price at a PEG of 1" (next year's growth % × next year's EPS) is a what-if, not a forecast, and is
  flagged (†) when tiny or negative earnings distort the growth figure.
- Value-trap warning: earnings falling this year with a recovery forecast for next, in a stock already half
  or more below its three-year high. The question it raises is whether next year's number is real.
- A P/E premium or discount is read as what the market likes or dislikes, never as dear or cheap. What-if
  prices (PEG of 1, "if the P/E holds", a company's own guidance at today's PEG) are never scored as evidence.
- Lines that are this dashboard's own, not part of the investment philosophy, say so where they appear: the 2-point and 3%
  "same as the group" bands, 5% as too little growth to call a long, 10% as too little growth for a PEG to be
  carried into a price, and the balance-sheet pass/fail lines.

Data sources: FRED keyless CSV, DBnomics (Eurostat EA20 ESI), Yahoo Finance via `yfinance`.
Personal analytical tool — not investment advice.
