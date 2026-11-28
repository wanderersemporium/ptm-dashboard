# PTM Quant Dashboard

**Public, auto-updating link: https://wanderersemporium.github.io/ptm-dashboard/**

A GitHub Actions job (`.github/workflows/deploy.yml`) re-pulls every data source in the cloud each
morning at ~6:30am ET, recomputes all scores and the history snapshots, and redeploys the page to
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

## Daily / weekly use

Open **http://localhost:8742** (served permanently by the `com.jeremiah.ptm-dashboard.server`
LaunchAgent running `serve.py`). Data refreshes itself hourly via the
`com.jeremiah.ptm-dashboard.fetch` LaunchAgent, and the **↻ Refresh data** button in the top bar
triggers an immediate re-pull + full in-place re-render (~30–90 s). Manual fallback:

```bash
cd ptm-dashboard
python3 fetch_data.py    # pull everything, recompute scores → data.json + data.js
python3 serve.py         # serve + /refresh endpoint on 127.0.0.1:8742
```

Note: this folder lives in iCloud-synced Documents; `serve.py` and `fetch_data.py` automatically
re-materialize any file iCloud evicts (`brctl download`) so the automation never trips on
"Optimize Mac Storage".

## Monthly maintenance — manual inputs

ISM, NFIB, and Caixin are licensed series with no free machine-readable feed. Update them in
`config.json → manualInputs` after each release (values + `asOf` date):

| Input | Source | Typical release |
|---|---|---|
| ISM Manufacturing PMI (+ New Orders, Inventories) | ismworld.org | 1st business day |
| ISM Services PMI | ismworld.org | 3rd business day |
| NFIB Small Business Optimism | nfib.com | ~2nd Tuesday |
| Caixin Manufacturing PMI | Caixin / S&P Global press release | 1st business day |
| UMich Index of Consumer Expectations (optional — live UMCSENT proxy used if null) | sca.isr.umich.edu | mid-month prelim |

**Staleness is handled automatically**: manual entries older than 45 days get half weight; older
than 90 days they are excluded from the composite (shown grayed with a STALE badge). The dashboard
never silently trades on dead data. The Eurozone ESI comes live from DBnomics; if that mirror lags
(>150 days), it too is excluded — you can override it manually via `manualInputs.esi_override`.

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

How the history stays honest (also stated in the UI):
- **No look-ahead on monthly data**: M2 (60 days), building permits and housing starts (50 days) and
  consumer sentiment (30 days) are lagged by their usual publication delay, so a snapshot only uses
  numbers that were public that day.
- **Credit spreads before late 2023 use a stand-in**: FRED serves only 3 trailing years of the licensed
  ICE BofA high-yield series, so earlier weeks use Moody's Baa–10Y spread (FRED `BAA10Y`, since 1986)
  rescaled to high-yield units by matching the two series' volatility over the overlap. Checked
  against 13 known stress/calm episodes 2007–2022 (12 correct) and 91% agreement with the real
  high-yield signal where both exist; it reads a little bearish in some calm years (notably 2012–14).
  The card shows a **STAND-IN** badge whenever the proxy is in use.
- **S&P 500 history comes from Yahoo** (`^GSPC`, since 2001); FRED caps its series at 10 years.
- Reconstructions use today's *revised* series, not point-in-time vintages (market-price series don't
  revise; M2/permits/sentiment revise modestly) — `vintages.jsonl` now records true daily readings
  going forward. Manual indicators have no stored history; weights renormalize over what's available.
- The live dashboard and the history engine share the same signal functions (`sig_*` in
  `fetch_data.py`), so their scoring rules can't drift apart.

Stage 4 and the lagging strip always show current data.

## Interpretation guardrails built in

- Leading indicators drive bias; coincident only confirms; lagging is context — never traded on.
- The S&P 500 is excluded from the composite; it is the **divergence detector** against it.
- PEG targets are auto-capped at 40% growth and flagged (†) when the growth input is distorted
  (depressed trailing EPS, hypergrowth, or sub-8% growth where PEG punishes compounders).
- Value-trap flag: cheap vs sector **and** balance-sheet flags → verify catalysts before touching.

Data sources: FRED keyless CSV, DBnomics (Eurostat EA20 ESI), Yahoo Finance via `yfinance`.
Personal analytical tool — not investment advice.
