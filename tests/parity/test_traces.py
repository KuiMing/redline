"""Negative controls for intentional differences that can hide later trace changes."""

from copy import deepcopy
import json

import pytest

from acceptance import HISTORY, read_rows
from effects.run import documented_change
from steps import board
from steps.run import first_difference


def both(trace):
    return {mode: deepcopy(trace) for mode in ('live', 'restore')}


@pytest.fixture
def empty_supply(monkeypatch):
    def frame(count):
        return dict(label='return' if count else 'init', zones=[[], ['思想家']],
                    extra=dict(zone='static_supply', name='宣傳家', count=count) if count else {},
                    states={seat: {'static_purchase_supply': {'宣傳家': count, '思想家': 15}}
                            for seat in ('a', 'r', '__public__')})

    case = next(c for c in board.fixtures() if c['name'] == 'empty-supply')
    original = [frame(0), frame(2)]
    runs = both([frame(0), frame(1)])
    monkeypatch.setattr(board, 'fixtures', lambda: [case])
    monkeypatch.setattr(board, 'play', lambda c: original)
    monkeypatch.setattr(board.subprocess, 'check_output', lambda *args, **kwargs: json.dumps([runs]))

    def compare():
        row, = board.compare(first_difference)
        return row

    return runs, compare


def test_empty_supply_keeps_historical_row(empty_supply):
    _, compare = empty_supply
    row = next(r for r in read_rows(HISTORY / 'parity.csv') if r['id'] == 'board.empty-supply')
    assert compare() == row


@pytest.mark.parametrize('modes', [('live',), ('restore',), ('live', 'restore')])
@pytest.mark.parametrize('field', ['zone', 'other_card', 'wrong_count', 'missing_view', 'boolean'])
def test_empty_supply_rejects_drift_after_first_difference(empty_supply, modes, field):
    runs, compare = empty_supply
    for mode in modes:
        after = runs[mode][1]
        if field == 'zone':
            after['zones'][0].append('思想家')
        elif field == 'other_card':
            after['states']['r']['static_purchase_supply']['思想家'] -= 1
        elif field == 'wrong_count':
            after['states']['a']['static_purchase_supply']['宣傳家'] = 2
        elif field == 'missing_view':
            del after['states']['__public__']
        else:
            after['extra']['count'] = True
    assert compare()['status'] == 'different'


def test_effects_supply_checks_follow_up_and_both_modes():
    def step(count):
        return dict(supply={'宣傳家': count}, result={'success': True}, seats={'a': {'towns': {}}})

    original = [step(0), step(2), step(2)]
    runs = both([step(0), step(1), step(1)])
    assert documented_change(original, runs, '宣傳家')
    assert not documented_change(original, {'live': runs['live']}, '宣傳家')
    runs['restore'][2]['seats']['a']['towns']['北京'] = 1
    assert not documented_change(original, runs, '宣傳家')


@pytest.mark.parametrize('change', ['extra_log', 'wrong_error', 'shared_charge', 'restore_choice'])
def test_effects_rejection_allows_only_the_original_log(change):
    name = '北國奧援'
    initial = dict(supply={}, support=[1], result=None,
                   seats={p: dict(logs=[], choice=None, hand=[name]) for p in 'abc'})
    rejected = deepcopy(initial)
    del rejected['support']
    rejected['result'] = dict(error='No legal target for interactive support card', no_legal_target=True, card_name=name)
    runs = both([initial, rejected])
    for seat in rejected['seats'].values():
        seat['logs'].append(f'[Turn 1] A could not play {name}: no legal target')
    original = [initial, rejected]
    assert documented_change(original, runs, name)
    if change == 'extra_log':
        rejected['seats']['c']['logs'].append('extra')
    elif change == 'restore_choice':
        runs['restore'][1]['seats']['b']['choice'] = {'town': '廣州'}
    else:
        for trace in (original, *runs.values()):
            if change == 'wrong_error':
                trace[1]['result']['error'] = 'wrong reason'
            else:
                trace[1]['seats']['a']['hand'].clear()
    assert not documented_change(original, runs, name)
