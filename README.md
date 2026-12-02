# Nonogram Solver — Line Deduction, Full Probing, Counted Work

[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/honoka-citle/nonogram-solver-20261202/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/honoka-citle/nonogram-solver-20261202/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

An entry for the make.fun bounty [Build the best nonogram solver, 2 December 2026](https://make.fun/bounty/nonogram-solver-01-run-20261202): one program that answers a set of 10 nonogram puzzles (15×17 up to 65×69) with a grid satisfying every row and column clue, in one 60-second run.

## How it works

`main.ts` (Node 22, standard library only) reads each `/input/<id>/puzzle.txt`, solves the puzzle, and writes `/output/<id>/solution.txt`.

- **Exact line deduction.** Each row and column is solved on its own by dynamic programming over block placements (forward/backward feasibility tables): a cell is settled only when every placement that fits the clue and the known cells agrees on it. Lines are re-run to a fixed point, following only the lines a change dirtied.
- **Full probing.** When line deduction stalls, every unknown cell — most constrained lines first — is tried both ways on a copy. A value that contradicts rules itself out; cells both trials settle the same way are kept. Probing repeats until a full pass moves nothing.
- **Search.** If probing still stalls, the solver branches on an unknown cell of the line with the fewest unknowns left, and recurses with probing at every node.
- **Counted work, never the clock.** The set shares one budget of 800,000 line deductions, allocated per puzzle by size, smallest puzzles first. The program never reads the wall clock, so two runs on the same set produce byte-identical output.

On the kit's practice set it solves the six smaller puzzles (600,000 of 1,000,000 points) deterministically in about half the wall budget; the four 60-plus puzzles are answered with the best grid the budget reached.

Run it locally on the practice set:

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## Licence

MIT — see [LICENSE](LICENSE).
