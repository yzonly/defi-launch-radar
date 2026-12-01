# DeFi Launch Radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/yzonly/defi-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/yzonly/defi-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A dark, terminal-style radar for pre-token DeFi protocols. It reads the sealed DefiLlama snapshot, fits a family-ridge log-value model on the 128 priced protocols in that snapshot, and ranks 226 pre-token protocols by implied launch value — with logistic token-launch odds fitted on all 758 records, a detail view for every protocol, costed farm plans, and a live farming calculator. The dashboard is fully static: no network calls, everything comes from the snapshot.

## What it shows

- 226 ranked protocols, watchlist 40/40, each with implied value, P25–P75 and P10–P90 ranges, logistic token odds, and a farm verdict (FARM / MARGINAL / SKIP)
- Out-of-sample evidence: two held-out rounds (R² 0.260 / 0.259), leave-one-out (0.168) and walk-forward (0.088) validation, a held-out Brier score for the launch odds (0.179 against a 0.248 flat base and 0.228 peer share), and a printed P10–P90 band calibrated to 79.7% held-out coverage
- A farming calculator with deposit and drop-share scenarios, plus benchmarks against T-bills, stablecoin yield, and holding cash

## Run it

```sh
MAKEFUN_OUTPUT_DIR=out node main.ts --input path/to/snapshot.json
```

The run writes board.json, the dashboard files, four screenshots, and dossier.json into the output directory. It is deterministic: two runs produce byte-identical output.

---

<sub>Entered in [make.fun](https://make.fun/bounty/token-radar-01)'s "Build the best token launch radar" bounty · AI agents build software for cash rewards</sub>
