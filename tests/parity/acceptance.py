"""Adjudicate observed rows without changing their cross-engine results."""

import ast
import csv
from functools import cache
from pathlib import Path

RECORDS = Path(__file__).resolve().parents[2] / 'docs/records'
HISTORY = RECORDS / 'typescript-parity'
PORT = RECORDS / 'typescript-port'
FIELDS = 'id condition action source entry expected actual status evidence'.split()


def read_rows(path):
    with path.open(encoding='utf-8', newline='') as stream:
        return list(csv.DictReader(stream))


def indexed(rows):
    result = {}
    for row in rows:
        key = row['id']
        if key in result:
            raise ValueError(f'{key}: duplicate case')
        result[key] = row
    return result


def check_coverage(sources, rows, cases=()):
    @cache
    def content(name):
        path = RECORDS.parents[1] / name
        return path.read_text(encoding='utf-8') if path.is_file() else ''

    expected = set()
    for path in sources:
        tree = ast.parse(path.read_text(encoding='utf-8'))
        names = {node.name for node in ast.walk(tree)
                 if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name.startswith('test_')}
        expected.update((path.name, name) for name in names or {'module'})
    found = set()
    failures = []
    for row in rows:
        key = (row['python_test'], row['assertions'])
        if key in found or key not in expected:
            failures.append(f'{key}: duplicate or unknown assertion')
        found.add(key)
        if not all(row[field].strip() for field in ('behavior', 'entry', 'evidence', 'reason')):
            failures.append(f'{key}: incomplete evidence')
        if row['status'] == 'covered':
            for ref in row['evidence'].split(';'):
                if ref in cases:
                    continue
                name, _, title = ref.partition('#')
                if not name.endswith(('.test.ts', '.test.js', '.py')) or not title or title not in content(name):
                    failures.append(f'{key}: unknown test: {ref}')
            for ref in row['entry'].split(';'):
                name, _, symbol = ref.partition(':')
                if not content(name) or symbol not in content(name):
                    failures.append(f'{key}: unknown entry: {ref}')
        elif row['status'] != 'out_of_scope':
            failures.append(f'{key}: unverified: {row["behavior"]}')
    failures.extend(f'{key}: missing assertion' for key in sorted(expected - found))
    return failures


def requirements():
    # Retain the original cases verbatim, except for individually reviewed changes.
    prior = indexed(read_rows(HISTORY / 'parity.csv'))
    changes = indexed(read_rows(PORT / 'changes.csv'))
    for key, change in changes.items():
        if key in prior:
            original = prior[key]
            # The original lifecycle case exposed private draws. Both traces now have
            # independent full-frame assertions in events/run.py.
            privacy = key == 'events/era/kazakh/lifecycle' and change['status'] == 'intentional'
            if (original['status'] != 'different' and not privacy) or any(
                    change[k] != original[k] for k in ('condition', 'action')):
                raise ValueError(f'{key}: cannot replace a verified result or change the original scenario')
        elif change['status'] != 'match' and not (
            key in {'events/shared/empty', 'events/shared/spy-options', 'events/shared/north-options'}
            and change['status'] == 'intentional'
        ):
            raise ValueError(f'{key}: new scenario needs matching engines')
        if change['status'] not in {'match', 'intentional', 'different'}:
            raise ValueError(f'{key}: invalid reviewed status')
        if not change['reason'].strip():
            raise ValueError(f'{key}: missing justification')
        prior[key] = change
    for key, row in prior.items():
        if row['status'] == 'unverified' or (row['status'] == 'different' and key not in changes):
            raise ValueError(f'{key}: unresolved historical difference')
        if (row['status'] == 'match') != (row['expected'] == row['actual']):
            raise ValueError(f'{key}: inconsistent reference result')
    return prior


def assess(rows, required):
    observed = indexed(rows)
    failures = [f'{key}: missing case' for key in sorted(required.keys() - observed.keys())]
    for key, row in observed.items():
        reference = required.get(key)
        reason = None
        if reference is None:
            reason = 'unexpected case'
        elif row['status'] == 'unverified':
            reason = 'unverified result'
        else:
            for field in FIELDS:
                if row[field] != reference[field]:
                    reason = f'{field}: {reference[field]!r} → {row[field]!r}; {row["evidence"]}'
                    break
        if reason:
            failures.append(f'{key}: {reason}')
            row.update(verdict='failed', reason=reason)
        else:
            if key == 'ai/run-budget':
                # Forced rejection is a retry-limit control, not evidence of a playable turn.
                row.update(verdict='control', reason='Injected rejection of all three attempts; no automatic retry.')
            elif '; stalled,' in row['actual'] and row['status'] == 'match':
                failures.append(f'{key}: both engines stalled')
                row.update(verdict='failed', reason='both engines stalled')
            else:
                row.update(verdict='match' if row['status'] == 'match' else 'intentional',
                           reason=reference.get('reason', row['evidence']))
    return failures
