"""Regenerate random.json: uv run --no-project python -B tests/replay/export_random.py"""

import json
import random
import sys
from importlib import import_module
from pathlib import Path
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
TESTS = ROOT / 'scripts' / 'tests'
sys.path[:0] = [str(ROOT), str(TESTS)]

from game_replay_harness import diff_steps, run_scenario

SEEDS = {
    '2p': 20260510,
    'faction_abilities': 99001,
    'generic_activated_abilities': 77001,
    'red_army_actions': 55001,
}


def record(name, seed):
    scenario = import_module(f'game_replay_scenario_{name}').scenario
    decisions = []
    shuffle, sample, choice, randrange = random.shuffle, random.sample, random.choice, random.randrange

    # Draw positions, not values: a deck can contain many identical cards.
    def shuffled(values):
        indices = list(range(len(values)))
        shuffle(indices)
        decisions.append(['shuffle', len(values), indices])
        values[:] = [values[i] for i in indices]

    def sampled(values, count):
        indices = sample(range(len(values)), count)
        decisions.append(['sample', len(values), indices])
        return [values[i] for i in indices]

    def chosen(values):
        index = choice(range(len(values)))
        decisions.append(['choice', len(values), [index]])
        return values[index]

    def ranged(limit):
        index = randrange(limit)
        decisions.append(['randrange', limit, [index]])
        return index

    with patch.multiple(random, shuffle=shuffled, sample=sampled, choice=chosen, randrange=ranged):
        steps = run_scenario(scenario, seed)

    fixture = TESTS / 'fixtures' / f'game_replay_{name}_baseline.json'
    diff = diff_steps(json.loads(fixture.read_text(encoding='utf-8')), steps)
    if diff:
        raise ValueError(f'{name}: {diff}')
    print(f'{name}: {len(steps)} checkpoints verified, {len(decisions)} random calls')
    return decisions


if __name__ == '__main__':
    groups = []
    for name, seed in SEEDS.items():
        calls = ',\n    '.join(json.dumps(call, separators=(',', ':')) for call in record(name, seed))
        groups.append(f'  "{name}": [\n    {calls}\n  ]')
    (HERE / 'random.json').write_text('{\n' + ',\n'.join(groups) + '\n}\n', encoding='utf-8')
