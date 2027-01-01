"""Compare immediate views, before the original scenario can mutate its earlier steps."""

import contextlib
import copy
import io
import json
import subprocess
import sys
from pathlib import Path
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
REPLAY = HERE.parents[1] / "replay"


def reference():
    recorded = json.loads((REPLAY / "random.json").read_text())
    runs = {}
    original = harness.capture_step
    for name, seed in SEEDS.items():
        steps = []

        def freeze(*args):
            current = original(*args)
            steps.append(copy.deepcopy(current))
            return current

        with patch.object(harness, "capture_step", freeze), contextlib.redirect_stdout(io.StringIO()):
            draws = record(name, seed)
        if draws != recorded[name]:
            raise ValueError(f"{name}: draws or shuffle order changed")
        runs[name] = json.loads(json.dumps(steps))
    return runs


def first_difference(a, b, path=""):
    if isinstance(a, dict) and isinstance(b, dict):
        for key in sorted(a.keys() | b.keys()):
            child = path + "." + key
            if key not in a or key not in b:
                return child, a.get(key, "<missing>"), b.get(key, "<missing>")
            if diff := first_difference(a[key], b[key], child):
                return diff
    elif isinstance(a, list) and isinstance(b, list):
        for i, (left, right) in enumerate(zip(a, b)):
            if diff := first_difference(left, right, f"{path}[{i}]"):
                return diff
        if len(a) != len(b):
            return path + ".length", len(a), len(b)
    elif a != b or isinstance(a, bool) != isinstance(b, bool):
        return path, a, b
    return None


def compare():
    runs = reference()
    original = runs["2p"]
    changed = copy.deepcopy(original)
    changed[1]["states"]["p1"]["turn"] += 1
    if first_difference(original, changed)[0] != "[1].states.p1.turn":
        raise AssertionError("Mismatch locator failed its negative control")
    output = subprocess.check_output(["node", "--import", "tsx", HERE / "replay.ts"], text=True)
    for line in output.splitlines():
        case = json.loads(line)
        name, actual = case["name"], case["steps"]
        mode = "restore" if case["reload"] else "continuous"
        expected = runs[name]
        diff = first_difference(expected, actual)
        yield dict(id=f"steps.{name}.{mode}", condition=name, action=mode,
                   source=f"scripts/tests/game_replay_scenario_{name}.py",
                   entry="tests/replay/scenarios.ts:runScenario",
                   expected=str(diff[1]) if diff else f"{len(expected)} immediate checkpoints",
                   actual=str(diff[2]) if diff else f"{len(actual)} immediate checkpoints",
                   status="different" if diff else "match",
                   evidence="steps/replay.ts: " + (diff[0] if diff else "all seats + diagnostic view; draws verified"))


if __name__ == "__main__":
    sys.dont_write_bytecode = True
    BASE = Path(sys.argv[1]).resolve()
    sys.path[:0] = [str(BASE), str(BASE / "scripts/tests"), str(REPLAY)]

    import game_replay_harness as harness
    from export_random import SEEDS, record

    # export_random normally imports the local server. Use its recorder, not that server.
    sys.path[:0] = [str(BASE), str(BASE / "scripts/tests")]
    import server.game
    import board

    if not Path(server.game.__file__).resolve().is_relative_to(BASE):
        raise RuntimeError("Wrong Python engine")

    print(json.dumps([*compare(), *board.compare(first_difference)], ensure_ascii=False))
