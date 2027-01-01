import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import pytest
from fastapi.testclient import TestClient

from server import main
from conftest import host_token


def create_four_player_room(client):
    created = client.post('/create', json={'name': 'Host', 'device_id': 'red-rule-host'}).json()
    game_id = created['game_id']
    player_ids = [created['host_id']]
    for index in range(1, 4):
        joined = client.post('/join', json={
            'game_id': game_id,
            'name': f'Player {index + 1}',
            'device_id': f'red-rule-device-{index}',
        }).json()
        player_ids.append(joined['player_id'])
    return game_id, player_ids


def test_room_without_red_army_cannot_start_even_when_everyone_is_ready():
    client = TestClient(main.app)
    created = client.post('/create', json={'name': 'Host', 'device_id': 'no-red-host'}).json()
    game_id = created['game_id']
    host_id = created['host_id']
    guest = client.post('/join', json={
        'game_id': game_id,
        'name': 'Guest',
        'device_id': 'no-red-guest',
    }).json()
    guest_id = guest['player_id']

    main.lobby_factions[game_id] = {host_id: 'liberals', guest_id: 'hong_kong'}
    main.lobby_ready[game_id] = {host_id: True, guest_id: True}

    result = client.post('/start', json={'game_id': game_id, 'player_id': host_id, 'resume_token': host_token(game_id, host_id)}).json()

    assert result == {'error': '必須有且只能有一名玩家選擇紅軍，才能啟動行動'}
    assert main.manager.games.get(game_id) is None


def test_last_seat_is_forced_to_choose_red_army_when_room_has_no_red_army():
    client = TestClient(main.app)
    game_id, player_ids = create_four_player_room(client)
    last_player_id = player_ids[-1]
    main.lobby_factions[game_id] = {
        player_ids[0]: 'liberals',
        player_ids[1]: 'hong_kong',
        player_ids[2]: 'taiwan_green',
    }

    lobby_state = client.get(f'/lobby/{game_id}').json()
    rejected = client.post('/choose-faction', json={
        'game_id': game_id,
        'player_id': last_player_id,
        'resume_token': host_token(game_id, last_player_id),
        'faction_id': 'mongol',
        'base_name': '烏蘭巴托',
    }).json()
    accepted = client.post('/choose-faction', json={
        'game_id': game_id,
        'player_id': last_player_id,
        'resume_token': host_token(game_id, last_player_id),
        'faction_id': 'red_army',
        'base_name': '北京',
    }).json()

    assert lobby_state['required_faction_by_player'] == {last_player_id: 'red_army'}
    assert rejected == {'error': '房間尚無紅軍；最後一個席位只能選擇紅軍'}
    assert accepted['success'] is True
    assert main.lobby_factions[game_id][last_player_id] == 'red_army'
    assert client.get(f'/lobby/{game_id}').json()['required_faction_by_player'] == {}


def test_last_seat_can_choose_another_faction_when_red_army_already_exists():
    client = TestClient(main.app)
    game_id, player_ids = create_four_player_room(client)
    last_player_id = player_ids[-1]
    main.lobby_factions[game_id] = {
        player_ids[0]: 'red_army',
        player_ids[1]: 'hong_kong',
        player_ids[2]: 'taiwan_green',
    }

    lobby_state = client.get(f'/lobby/{game_id}').json()
    accepted = client.post('/choose-faction', json={
        'game_id': game_id,
        'player_id': last_player_id,
        'resume_token': host_token(game_id, last_player_id),
        'faction_id': 'mongol',
        'base_name': '烏蘭巴托',
    }).json()

    assert lobby_state['required_faction_by_player'] == {}
    assert accepted['success'] is True
    assert main.lobby_factions[game_id][last_player_id] == 'mongol'


def _seat(game_id, player_id):
    return {'game_id': game_id, 'player_id': player_id, 'resume_token': host_token(game_id, player_id)}


def _choose_and_ready(client, seat, faction, base=None):
    choice = {**seat, 'faction_id': faction}
    if base is not None:
        choice['base_name'] = base
    assert client.post('/choose-faction', json=choice).json()['success']
    assert client.post('/ready', json={**seat, 'ready': True}).json()['success']


@pytest.mark.parametrize('ai_red', [True, False], ids=['ai', 'fourth-seat'])
def test_beijing_is_reserved_before_red_chooses_and_rejection_preserves_ready_seat(ai_red):
    client = TestClient(main.app)
    if ai_red:
        room = client.post('/create', json={'ai_red_army': True}).json()
        game_id, players = room['game_id'], [room['host_id']]
    else:
        game_id, players = create_four_player_room(client)
    host = _seat(game_id, players[0])
    _choose_and_ready(client, host, 'manchuria', '東京')
    before = client.get(f'/lobby/{game_id}').json()

    rejected = client.post('/choose-faction', json={
        **host, 'faction_id': 'liberals', 'base_name': '北京',
    }).json()
    assert rejected == {'error': '北京是紅軍唯一的起始基地，請選擇其他城鎮'}
    assert client.get(f'/lobby/{game_id}').json() == before

    _choose_and_ready(client, host, 'liberals', '丹東')
    if not ai_red:
        _choose_and_ready(client, _seat(game_id, players[1]), 'taiwan_green', '臺北')
        _choose_and_ready(client, _seat(game_id, players[2]), 'manchuria', '東京')
        _choose_and_ready(client, _seat(game_id, players[3]), 'red_army', '北京')
    assert client.post('/start', json=host).json()['success']
    game = main.manager.get_game(game_id)
    assert game.game_phase == 'main' and not game.pending_base_choices
    assert game.players[0].base == '丹東'
    red = game.players[-1]
    assert red.id == (game.ai_red_army_player_id if ai_red else players[3])
    assert (red.faction_id, red.base) == ('red_army', '北京')


def _room_with_deferred_bases(client, ai_red):
    room = client.post('/create').json()
    game_id = room['game_id']
    host = _seat(game_id, room['host_id'])
    _choose_and_ready(client, host, 'liberals')
    if ai_red:
        assert client.post('/ai-red-army', json={**host, 'enabled': True}).json()['success']
    else:
        guest = client.post('/join', json={'game_id': game_id, 'name': 'Red'}).json()
        _choose_and_ready(client, _seat(game_id, guest['player_id']), 'red_army')
    return host


@pytest.mark.parametrize('ai_red', [True, False], ids=['ai', 'human'])
def test_start_rechecks_reserved_base_without_changing_a_conflicting_lobby(ai_red):
    client = TestClient(main.app)
    host = _room_with_deferred_bases(client, ai_red)
    game_id = host['game_id']
    # Simulate a choice saved before the reservation was enforced.
    main.lobby_bases[game_id][host['player_id']] = '北京'
    before = client.get(f'/lobby/{game_id}').json()

    rejected = client.post('/start', json=host).json()
    assert rejected == {'error': '北京是紅軍唯一的起始基地，請選擇其他城鎮'}
    assert main.manager.get_game(game_id) is None
    assert client.get(f'/lobby/{game_id}').json() == before


@pytest.mark.parametrize('ai_red', [True, False], ids=['ai', 'human'])
def test_deferred_choice_keeps_beijing_for_red_and_allows_another_town(ai_red):
    client = TestClient(main.app)
    host = _room_with_deferred_bases(client, ai_red)
    game_id, player_id = host['game_id'], host['player_id']
    assert client.post('/start', json=host).json()['success']
    with client.websocket_connect(f'/ws/{game_id}/{player_id}', subprotocols=[host['resume_token']]) as ws:
        initial = ws.receive_json()
        assert initial['game_phase'] == 'base_selection'
        assert initial['current_player_id'] == player_id
        assert initial['players'][-1]['base'] == '北京'
        assert list(initial['pending_base_choices']) == [player_id]
        choices = initial['pending_base_choices'][player_id]['resolved']
        towns = {town for group in choices.values() for town in group}
        assert '北京' not in towns and '上海' in towns

        ws.send_json({'action': 'set_base', 'town': '北京'})
        rejected = ws.receive_json()
        assert rejected['error']
        assert rejected['current_player_id'] == player_id
        assert rejected['pending_base_choices'] == initial['pending_base_choices']
        assert rejected['players'] == initial['players']
        ws.send_json({'action': 'set_base', 'town': '上海'})
        started = ws.receive_json()
        assert started['game_phase'] == 'main' and not started['pending_base_choices']
        assert started['current_player_id'] == player_id
        assert [p['base'] for p in started['players']] == ['上海', '北京']
