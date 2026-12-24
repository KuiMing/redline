"""Write a fresh cross-engine comparison to stdout, never to the baseline."""

import ast
from collections import Counter
import csv
import json
from pathlib import Path
import subprocess
import sys

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
RECORD = ROOT / 'docs/records/typescript-parity'
BASE = '83ed2f6e8dfee3bf34ef312326752f96dfb2d5a7'
TARGET = 'c6820d81aaebc8fc22d4845dbe3b90ecb7cae099'
FIELDS = 'id condition action source entry expected actual status evidence'.split()


def imports_server(path):
    for node in ast.walk(ast.parse(path.read_text(encoding='utf-8'))):
        if isinstance(node, ast.ImportFrom):
            names = [node.module or '']
        elif isinstance(node, ast.Import):
            names = [item.name for item in node.names]
        else:
            continue
        if any(name == 'server' or name.startswith('server.') for name in names):
            return 'yes'
    return 'no'


def check_sources(baseline):
    revision = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=baseline, text=True).strip()
    if revision != BASE or baseline == ROOT:
        raise ValueError(f'Use an isolated Python checkout at {BASE}')
    subprocess.run(['git', 'diff', '--exit-code', BASE, '--', 'server', 'data', 'red_army_policy',
                    'scripts/tests'], cwd=baseline, check=True, stdout=sys.stderr)
    subprocess.run(['git', 'diff', '--exit-code', TARGET, '--', 'packages', 'apps', 'static', 'data',
                    'tests/replay', 'scripts/tests/fixtures'], cwd=ROOT, check=True, stdout=sys.stderr)
    with (RECORD / 'sources.csv').open(encoding='utf-8', newline='') as f:
        inventory = list(csv.DictReader(f))
    expected = {p.name: imports_server(p) for p in (baseline / 'scripts/tests').glob('test_*.py')}
    if len(inventory) != len(expected) or {r['python_test']: r['imports_server'] for r in inventory} != expected:
        raise ValueError('Python test inventory is stale')
    print('Source files:', len(expected), 'direct imports:', Counter(expected.values()), file=sys.stderr)


def main(baseline):
    if not __debug__:
        raise RuntimeError('Do not disable case assertions with -O')
    check_sources(baseline)
    rows = []
    seen = set()
    for suite in ('steps', 'victory', 'effects', 'events', 'ai', 'transport'):
        # Each scenario family has a private Python module cache and random stream.
        payload = subprocess.check_output(['uv', 'run', '--frozen', 'python', HERE / suite / 'run.py', baseline],
                                          cwd=ROOT, text=True)
        results = json.loads(payload)
        if not results:
            raise ValueError(f'{suite}: no observations')
        for item in results:
            if set(item) != set(FIELDS) or not all(isinstance(v, str) and v.strip() for v in item.values()):
                raise ValueError(f'{suite}: incomplete evidence for {item.get("id")}')
            if item['id'] in seen or item['status'] not in {'match', 'intentional', 'different', 'unverified'}:
                raise ValueError(f'{suite}: duplicate ID or invalid status: {item["id"]}')
            seen.add(item['id'])
        rows.extend(results)
        print(suite, len(results), Counter(item['status'] for item in results), file=sys.stderr)
    print('Total', len(rows), Counter(item['status'] for item in rows), file=sys.stderr)
    writer = csv.DictWriter(sys.stdout, FIELDS, lineterminator='\n')
    writer.writeheader()
    writer.writerows(rows)


if __name__ == '__main__':
    main(Path(sys.argv[1]).resolve())
