# Complete games without Python

Target: `c6820d81aaebc8fc22d4845dbe3b90ecb7cae099`, Node.js v26.15.1. The runner starts `apps/local/main.ts` and the regular `apps/worker/index.ts` bundle in local Miniflare/workerd on separate `127.0.0.1` ports. It uses public HTTP lobby requests and authenticated WebSocket actions, not UI clicks, test routes, storage access, seeded deals or accelerated timers. No Python server, MCP client or browser runs.

## Verification

All six scenarios passed twice with fresh deals. No actions were rejected and all seat results agreed. Cells show `winner · final turn · revision` for the second run. P1 is Miao in the first two scenarios. All co-winner lists were empty.

| Seats | Market | Red Army | Node | Local Worker |
| --- | --- | --- | --- | --- |
| 2 | `sample_53` | Built-in AI | P1 · 10 · 163 | P1 · 17 · 302 |
| 3 | `all_cards` | Human | P1 · 10 · 106 | P1 · 9 · 97 |
| 4 | `sample_53` | Human | red_army · 21 · 98 | red_army · 21 · 90 |

## Rerun

From the repository root with dependencies installed and `REDLINE_E2E` unset, run `node --import tsx tests/parity/games/run.ts`. If Worker assets are missing or stale, first run `npx -y pnpm@10.34.10 build:worker` separately. The audit used the existing build and limited `PATH` to Node:

```sh
scratch=$(mktemp -d)
mkdir "$scratch/bin"
ln -s "$(command -v node)" "$scratch/bin/node"
TMPDIR="$scratch" PATH="$scratch/bin" node --import tsx tests/parity/games/run.ts
```

Allow several minutes for the built-in AI. The runner checks each seat's initial configuration and every revision. It fails on rejected actions, stalled AI, missed frames, or disagreement on the final phase, turn, winner, co-winners or organizations. Miao must hold at least nine towns including 貴陽, 重慶, 昆明 and 長沙. Red Army survival must settle after round 20 (`turn: 21`). The AI game allows either winner.

## Evidence

[The six transcripts for the table](../../../docs/records/typescript-parity/games/) are stored as `<runtime>-<seats>.jsonl`. Each rerun writes a new set to the private directory it prints. Read in order: configuration, actions by revision, public AI reports (`after` links to a revision), then each human socket's result and the final roster. The AI has no player socket; its outcome follows from the public roster and winner. Room credentials and live choice IDs are not saved. For a new deal, rerun the strategy rather than resending old indices: public games reshuffle and choices need fresh IDs. These transcripts document play, not deterministic replay or Python equivalence.
