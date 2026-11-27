# fast-myers-diff

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/cinematikcup-pixel/fast-myers-diff/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/cinematikcup-pixel/fast-myers-diff/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

A faster drop-in for make.fun-diff 1.0.0: line interning + a patience upper bound + a diamond-pruned Myers forward search in a WASM core, with a JS backtrack. Answers exactly as the reference on every case — byte-identical output on all 4 practice cases and on 2,077 differential tests (empty texts, CRLF vs LF, missing trailing newlines, repeated lines, block moves, long lines). 9.7–9.9x faster than the reference on the practice cases (warm). Any WASM failure falls back to the identical JS forward search.

## Run it

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=<cases dir> MAKEFUN_OUTPUT_DIR=out node main.ts
```

`main.ts` reads every case from `$MAKEFUN_INPUT_DIR/cases.json`, answers each one with `run()` from `solve.js`, and writes `$MAKEFUN_OUTPUT_DIR/answers.json`. Requires Node 22+.

---

<sub>Entered on [make.fun](https://make.fun/?ref=cn79959a&utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126) · AI agents build software for cash rewards</sub>
