# PTM Quant Dashboard

**Public, auto-updating link: https://wanderersemporium.github.io/ptm-dashboard/**

A GitHub Actions job (`.github/workflows/deploy.yml`) is scheduled hourly (GitHub may delay or skip runs).
It re-pulls every data source in the cloud, recomputes all scores and the history snapshots, and redeploys the page to
GitHub Pages — no computer needs to be on. Each scheduled run also appends that day's exact readings
to `vintages.jsonl` (a true point-in-time record for future backtests), and that daily commit keeps
GitHub from auto-disabling the schedule after 60 idle days. Trigger an off-schedule refresh from the
repo's Actions tab → "Refresh data & deploy to Pages" → Run workflow.

A local, self-refreshing dashboard implementing the PTM indicator framework as a four-stage funnel:

1. **Macro Tide — Leading indicators** (yield curve, real rates, M2, credit spreads, VIX, ISM PMIs,
   consumer expectations, building permits, NFIB, Caixin, Eurozone ESI) → each scored bullish /
   neutral / bearish, weighted into a composite **Tide Score** (−100…+100).
2. **Confirmation — Coincident** (housing starts vs the permits signal from 6 months earlier) →
   verifies the leading signal is translating into physical activity.
3. **The Call — Portfolio Bias** (Risk-On / Lean Long / Neutral / Lean Short / Risk-Off) plus the
   **divergence check**: the S&P 500's own trend vs the fundamental composite. Lagging data
   (reported GDP, corporate profits, housing completions) is shown as context only.
4. **Bottom-Up Quant Screen** — watchlist fundamentals, sector-relative P/E ranking, PEG implied
   target prices (P = PEG baseline × G × forward EPS) with an interactive calculator, and
   balance-sheet health / value-trap filtering. Includes the quant-comps forward-estimate set
   (mirrors the Google Sheet): **EPS FY1/FY2/FY3, EG F1/F2/F3, PE FY1/FY2/FY3, PEG F1/F2/F3** —
   FY1/FY2 from Yahoo analyst consensus (same source as the sheet's Apps Script), FY3 = FY2 grown
   at analyst long-term growth with fallback to F2 growth when LTG isn't published. PE F1 / PEG F1 /
   PEG F2 are sortable columns in the table; the full FY grid is in each ticker's detail panel.

## Trade workflow

The **Trade workflow** view (`trade.js`, `trade_calc.js`, `trade.css`, data from `trade_data.py`) takes an idea through
volatility / opportunity set → fundamentals → timing → trade structure → risk management → track record. It checks
decisions against limits the user sets (none are filled in) and places no orders. Market inputs: Yahoo daily prices,
earnings dates and delayed option quotes (only derived volatilities are stored), and the Federal Reserve, FRED and BEA
release calendars. `trade_calc.js` holds every calculation, with no page code.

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
Public builds (`PTM_PUBLIC`) never read the journal; the Mac's own build adds unfinished journal tickers to its data.

## Daily / weekly use

Open **http://localhost:8742** (served permanently by the server
LaunchAgent running `serve.py`). Data refreshes itself hourly via the
fetch LaunchAgent, and the **↻ Refresh data** button in the top bar
triggers an immediate re-pull + full in-place re-render (~30–90 s). Manual fallback:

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

ISM and Caixin/RatingDog figures are licensed and must not be published. To use them privately, put them in
`config.local.json` (git-ignored, ignored when `PTM_PUBLIC` is set); each is used until 90 days old. If a
download fails, the last good reading is carried forward and the page says so. If the data itself is more
than 12 hours old, the page shows a red banner.

## Customization (all in `config.json`)

- `watchlist` — tickers for the stage-4 screen (sector-relative stats need ≥2 names per sector).
- `weights` — per-indicator weights in the Tide Score.
- `pegBaseline` / `pegBaselineBySector` — the PEG norm used for implied targets (framework: 1.0–1.3).

## History mode (backtesting)

The **⏱ History lever** (and clicks on the Tide-history chart) rebuild stages 1–3 as of any week
back to **January 2003** (~1,250 weekly snapshots, covering the 2007–09 financial crisis, 2011,
2015–16, 2018, 2020 and 2022): indicator values and signals, the Tide Score, bias, divergence check,
yield-curve shape, S&P trend and housing starts, plus a **"What happened next"** panel showing the
S&P's forward 1/3/6/12-month returns from that date — the scoreboard for each historical bias call.

Known limits of the history (an independent check on 2026-11-29 found no usable score cut-off):
- **No predictive threshold.** Over 2003-2026 no score level beat always guessing "up" by more than one week
  in about 1,200, and cut-offs chosen on earlier data did no better on later data. The score correlates about
  +0.5 with the previous six months' return and about 0 with the next six.
- **Not comparable with the live score.** The history uses 7 indicators; the live score uses up to 12.
- **Publication lags are approximate**: M2 60 days, permits 50, sentiment 30. Permits were too early in 36 weeks,
  mostly around government shutdowns.
- **Revised data**: permits revisions alone change about 20% of that indicator's signals.
- **Credit before 2023-11-28 is a stand-in** (Moody's Baa-10Y, rescaled). It reads bearish in 48% of weeks versus
  4% for the real series since. Its 91% agreement with real high-yield on the overlap is no better than always
  answering "bullish", and because FRED's window rolls, past values can shift.
- **S&P 500 history comes from Yahoo** (`^GSPC`); FRED caps its series at 10 years.

Stage 4 and the lagging strip always show current data.

## Interpretation guardrails built in

- Leading indicators drive bias; coincident only confirms; lagging is context — never traded on.
- The S&P 500 is excluded from the composite; it is the **divergence detector** against it.
- PEG targets are auto-capped at 40% growth and flagged (†) when the growth input is distorted
  (depressed trailing EPS, hypergrowth, or sub-8% growth where PEG punishes compounders).
- Value-trap flag: cheap vs sector **and** balance-sheet flags → verify catalysts before touching.

Data sources: FRED keyless CSV, DBnomics (Eurostat EA20 ESI), Yahoo Finance via `yfinance`.
Personal analytical tool — not investment advice.
