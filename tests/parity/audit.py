"""Write a fresh cross-engine comparison to stdout, never to the baseline."""

import argparse
import ast
from collections import Counter
import csv
import json
from pathlib import Path
import subprocess
import sys

from acceptance import FIELDS, HISTORY, PORT, assess, check_coverage, read_rows, requirements

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
BASE = '83ed2f6e8dfee3bf34ef312326752f96dfb2d5a7'
TARGET = 'c6820d81aaebc8fc22d4845dbe3b90ecb7cae099'
AUDIT_COMMIT = '23322ad747a4e8f03a65f4f84546da5b30b74fdd'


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


def require_checkout(path, revision):
    def git(*args):
        return subprocess.check_output(['git', *args], cwd=path, text=True).strip()

    if Path(git('rev-parse', '--show-toplevel')).resolve() != path or git('rev-parse', 'HEAD') != revision:
        raise ValueError(f'{path}: expected checkout at full SHA {revision}')
    dirty = git('status', '--porcelain', '--untracked-files=all')
    if dirty:
        raise ValueError(f'{path}: uncommitted inputs: {dirty.splitlines()[0]}')


def check_sources(baseline, target):
    if baseline == ROOT:
        raise ValueError(f'Use an isolated Python checkout at {BASE}')
    require_checkout(baseline, BASE)
    if target is not None:
        require_checkout(ROOT, target)
        subprocess.run(['git', 'diff', '--exit-code', AUDIT_COMMIT, '--', 'docs/records/typescript-parity',
                        'scripts/tests/fixtures', 'tests/replay', 'data'], cwd=ROOT, check=True, stdout=sys.stderr)
        print(f'Python: {BASE} TypeScript: {target}', file=sys.stderr)
    else:
        subprocess.run(['git', 'diff', '--exit-code', TARGET, '--', 'packages', 'apps', 'static', 'data',
                        'tests/replay', 'scripts/tests/fixtures'], cwd=ROOT, check=True, stdout=sys.stderr)
    inventory = read_rows(HISTORY / 'sources.csv')
    expected = {p.name: imports_server(p) for p in (baseline / 'scripts/tests').glob('test_*.py')}
    if len(inventory) != len(expected) or {r['python_test']: r['imports_server'] for r in inventory} != expected:
        raise ValueError('Python test inventory is stale')
    print('Source files:', len(expected), 'direct imports:', Counter(expected.values()), file=sys.stderr)


def main(baseline, target):
    if not __debug__:
        raise RuntimeError('Do not disable case assertions with -O')
    check_sources(baseline, target)
    if target is not None:
        subprocess.run(['node', '--import', 'tsx', 'apps/worker/build.ts'], cwd=ROOT, check=True, stdout=sys.stderr)
    rows = []
    seen = set()
    for suite in ('steps', 'victory', 'effects', 'events', 'ai', 'transport'):
        # Each scenario family has a private Python module cache and random stream.
        command = [sys.executable, HERE / suite / 'run.py', baseline]
        if target is not None:
            command.append('--port')
        payload = subprocess.check_output(command, cwd=ROOT, text=True)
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
    failures = []
    fields = FIELDS
    if target is not None:
        require_checkout(ROOT, target)
        require_checkout(baseline, BASE)
        failures = assess(rows, requirements())
        coverage = read_rows(PORT / 'coverage.csv')
        failures += check_coverage((baseline / 'scripts/tests').glob('test_*.py'), coverage, seen)
        print('Source assertions:', Counter(row['status'] for row in coverage), file=sys.stderr)
        fields = FIELDS + ['verdict', 'reason']
        print('Verdicts:', Counter(row['verdict'] for row in rows), file=sys.stderr)
    writer = csv.DictWriter(sys.stdout, fields, lineterminator='\n')
    writer.writeheader()
    writer.writerows(rows)
    if failures:
        raise SystemExit('\n'.join(failures))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('baseline', type=Path, help=f'isolated Python checkout at {BASE}')
    parser.add_argument('--target', help='check the clean current commit (full SHA) instead of the historical audit')
    args = parser.parse_args()
    main(args.baseline.resolve(), args.target)
