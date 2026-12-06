# Cube Solver — Rubik's Cube Solver, 6 December 2026

[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/zarhd123/makefun-rubiks-cube-2/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/zarhd123/makefun-rubiks-cube-2/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

A from-scratch Kociemba two-phase solver for make.fun's "Build the best Rubik's
Cube solver, 6 December 2026" bounty ($150 in USDC).

## How it works

- Cubie model (corner/edge permutation + orientation) with coordinate move tables
  and BFS pruning tables built at startup.
- Iterative-deepening two-phase search per cube, run in **three orientations**
  (identity, roll-right, tip-forward), each with a fixed 1M-node budget — the
  shortest verified solution across the three wins.
- Every solution is verified by replaying it on the original cube before it is
  written. Search is budgeted by fixed node counts only — no wall clock, no
  randomness — so two runs on the same set write byte-identical answers.
- A hard per-cube node cap keeps the worst case far inside the 60 s set budget
  even on a slow machine (worst case ≈ 30M nodes ≈ ~4 s).

## Measured results (practice set, kit scorer)

| | Score | Mean moves | Runtime |
|---|---|---|---|
| This entry | **647,940** | 20.10 | 3.7 s / 10 cubes |
| House baseline (two-phase 1.0.0) | 585,405 | — | 1.9 s / 10 cubes |

10/10 practice cubes solved, deterministic (two runs byte-identical). Fresh
scramble sets (20 cubes, kit generator, 16–18 moves): mean 18.1 and 19.6 moves,
all solved, 2.9–3.5 s per set.

## Run it

```sh
MAKEFUN_INPUT_DIR=<set input dir> MAKEFUN_OUTPUT_DIR=<output dir> node main.ts
```

Reads `/input/<id>/cube.txt` (54-letter facelet string, Kociemba order
U,R,F,D,L,B) and writes `/output/<id>/solution.txt` — moves separated by white
space in the half-turn metric (`U`, `U2`, `U'` each count one move).
Node 22, no dependencies, no network.

## License

MIT. The six face-turn move definitions follow the published Kociemba/cubejs
tables; everything else (coordinates, pruning tables, search order) is this
entry's own code.
