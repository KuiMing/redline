"""Player WebSocket views identify the active seat, even for identical names."""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from fastapi.testclient import TestClient

from server import main
from server.game import Game


def _receive(ws, viewer, active, error=None):
    frame = ws.receive_json()
    assert frame.get('error') == error
    assert frame['current_player'] == 'Sam'
    assert frame['current_player_id'] == active
    players = {p['id']: p for p in frame['players']}
    assert players[active]['name'] == 'Sam'
    assert '未知手牌' not in players[viewer]['hand']
    opponent = next(p for pid, p in players.items() if pid != viewer)
    assert set(opponent['hand']) == {'未知手牌'}


def test_same_name_turn_id_on_first_frame_refusals_handoff_and_reconnect(monkeypatch):
    # Keep random interactive events from blocking the normal turn handoff.
    monkeypatch.setattr(Game, '_draw_event_deck_cards', lambda game: [game._event_by_name('quiet_times')])
    with TestClient(main.app) as client:
        created = client.post('/create', json={'name': 'Sam'}).json()
        game_id, host = created['game_id'], created['host_id']
        joined = client.post('/join', json={'game_id': game_id, 'name': 'Sam'}).json()
        guest = joined['player_id']
        tokens = {host: created['resume_token'], guest: joined['resume_token']}
        for pid, faction, base in [(host, 'red_army', '北京'), (guest, 'taiwan_green', '臺北')]:
            seat = {'game_id': game_id, 'player_id': pid, 'resume_token': tokens[pid]}
            choice = {**seat, 'faction_id': faction, 'base_name': base}
            assert client.post('/choose-faction', json=choice).json()['success']
            assert client.post('/ready', json={**seat, 'ready': True}).json()['success']
        start = {'game_id': game_id, 'player_id': host, 'resume_token': tokens[host]}
        assert client.post('/start', json=start).json()['success']
        game = main.manager.get_game(game_id)
        assert 'current_player_id' not in game.state()

        def connect(pid):
            return client.websocket_connect(f'/ws/{game_id}/{pid}', subprotocols=[tokens[pid]])

        with connect(host) as red, connect(guest) as green:
            _receive(red, host, guest)
            _receive(green, guest, guest)
            red.send_json({'action': 'advance'})
            _receive(red, host, guest, 'Not your turn')
            assert game.current_player().id == guest
            green.send_json({'action': 'cancel_choice'})
            _receive(green, guest, guest, 'Missing pending choice id')
            green.send_json({'action': 'set_base', 'town': '北京'})
            _receive(green, guest, guest, 'Not in BASE_SELECTION phase')
            red.send_json({'action': 'ack_ai_red_army'})
            _receive(red, host, guest)

            green.send_json({'action': 'advance'})
            _receive(green, guest, host)
            _receive(red, host, host)
            assert game.current_player().id == host

        with connect(guest) as reconnected:
            _receive(reconnected, guest, host)
            reconnected.send_json({'action': 'advance'})
            _receive(reconnected, guest, host, 'Not your turn')
