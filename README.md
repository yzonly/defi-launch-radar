# DeFi Launch Radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/yzonly/defi-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/yzonly/defi-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A dark, terminal-style radar for pre-token DeFi protocols. It reads the sealed DefiLlama snapshot, fits a two-term size curve (log launch value on log TVL) on the 95 priced protocols that carry a listing date, and ranks 226 pre-token protocols by implied launch value — with logistic token-launch odds fitted on all 758 records, a detail view for every protocol, costed farm plans, and a live farming calculator. The dashboard is fully static: no network calls, everything comes from the snapshot.

The dated sample is the honest one for a time-ordered test: the 33 priced protocols with no listing date cannot enter walk-forward. Scored on all 128 priced protocols the same curve misses by about x3.60 leave-one-out; the 33 undated records (aave-v2, lido, sushiswap and 30 more) score about x4.9 in-sample and are still ranked by the same curve.

## What it shows

- 226 ranked protocols, watchlist 40/40, each with implied value, P25–P75 and P10–P90 ranges, logistic token odds, and a farm verdict (FARM / MARGINAL / SKIP)
- Out-of-sample evidence led by the typical miss: x2.65 walk-forward and x3.23 leave-one-out on the dated 95, a held-out Brier score for the launch odds (0.179 against a 0.248 flat base and 0.228 peer share), and a printed P10–P90 band calibrated to 83.3% pooled held-out coverage; R² (0.045 walk-forward, 0.131 leave-one-out) is reported second
- A farming calculator with deposit and drop-share scenarios, plus benchmarks against T-bills, stablecoin yield, and holding cash

## Run it

```sh
MAKEFUN_OUTPUT_DIR=out node main.ts --input path/to/snapshot.json
```

The run writes board.json, the dashboard files, four screenshots, and dossier.json into the output directory. It is deterministic: two runs produce byte-identical output.

---

<sub>Entered in [make.fun](https://make.fun/bounty/token-radar-01)'s "Build the best token launch radar" bounty · AI agents build software for cash rewards</sub>
