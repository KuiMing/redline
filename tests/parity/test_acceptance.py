"""Negative controls for the port gate. Never edit the reference CSV."""

import subprocess

import pytest

from acceptance import FIELDS, HISTORY, assess, check_coverage, indexed, read_rows
from audit import require_checkout


@pytest.fixture
def reference():
    rows = indexed(read_rows(HISTORY / 'parity.csv'))
    return {key: rows[key] for key in ('victory.tie.two', 'board.spy-shared', 'node.late')}


def test_missing_and_duplicate_cases(reference):
    rows = list(reference.values())
    assert assess([row.copy() for row in rows[1:]], reference) == ['victory.tie.two: missing case']
    with pytest.raises(ValueError, match='board.spy-shared: duplicate case'):
        assess([*rows, rows[1]], reference)


@pytest.mark.parametrize('key, field, value', [
    ('board.spy-shared', 'actual', 'wrong target'),
    ('victory.tie.two', 'actual', 'T2 finished/end winner=P3 co=P1 checks=1'),
    ('node.late', 'actual', 'accepted'),
    ('node.late', 'status', 'unverified'),
    ('victory.tie.two', 'evidence', 'restore[3].winner'),
])
def test_changed_result_reports_first_field_and_evidence(reference, key, field, value):
    observed = {name: row.copy() for name, row in reference.items()}
    observed[key][field] = value
    failure, = assess(observed.values(), reference)
    assert failure.startswith(key + ':')
    assert field in failure or 'unverified' in failure
    assert observed[key]['verdict'] == 'failed'
    assert observed[key][field] == value


def test_unreviewed_difference_fails(reference):
    row = {**reference['node.late'], 'id': 'new', 'status': 'different'}
    assert 'new: unexpected case' in assess([row], reference)


def test_unverified_behaviors_and_shared_stalls_are_not_successes(tmp_path):
    source = tmp_path / 'test_probe.py'
    source.write_text('async def test_move(): pass\ndef test_start(): pass\n')
    item = dict(python_test=source.name, assertions='test_move', behavior='move', entry='game',
                evidence='board.rail', status='gap', reason='not tested')
    failures = check_coverage([source], [item])
    assert any('test_move' in s and 'unverified' in s for s in failures)
    assert any('test_start' in s and 'missing' in s for s in failures)
    item.update(status='covered', reason='port')
    failures = check_coverage([source], [item])
    assert any('unknown test: board.rail' in s for s in failures)
    assert any('unknown entry: game' in s for s in failures)
    data = 'advance; stalled, actor:red'
    row = dict.fromkeys(FIELDS, 'probe') | dict(status='match', expected=data, actual=data)
    assert assess([row.copy()], {'probe': row}) == ['probe: both engines stalled']


def test_full_manifest_is_consistent():
    from acceptance import requirements
    required = requirements()
    rows = [{field: row[field] for field in FIELDS} for row in required.values()]
    assert not assess(rows, required)
    assert all(row['verdict'] == 'intentional' for row in rows if row['status'] == 'different')
    assert sum(row['id'].startswith('victory.') and row['id'].endswith('.exact') for row in rows) == 61


def test_checkout_pin_rejects_short_sha_and_uncommitted_inputs(tmp_path, monkeypatch):
    sha = 'a' * 40
    responses = {'--show-toplevel': str(tmp_path), 'HEAD': sha, '--untracked-files=all': ''}
    monkeypatch.setattr(subprocess, 'check_output', lambda args, **kwargs: responses[args[-1]])
    require_checkout(tmp_path, sha)
    for wrong in (sha[:7], 'b' * 40):
        with pytest.raises(ValueError, match='full SHA'):
            require_checkout(tmp_path, wrong)
    for status in (' M', 'M ', '??'):
        responses['--untracked-files=all'] = status + ' game.ts'
        with pytest.raises(ValueError, match='game.ts'):
            require_checkout(tmp_path, sha)
