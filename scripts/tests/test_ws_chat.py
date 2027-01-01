"""Room chat is a socket event, not a game action or a saved player view."""
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from fastapi.testclient import TestClient

from server import main
from server.game import Game


def _room(monkeypatch):
    game = Game([("a", "Actor"), ("b", "Betty")], factions={"a": "taiwan_green", "b": "red_army"})
    game.current_player_index = 0
    monkeypatch.setitem(main.manager.games, game.id, game)
    monkeypatch.setitem(main.manager.connections, game.id, {})
    monkeypatch.setitem(main.lobby_player_credentials, game.id, {
        "a": {"resume_token": "token-a"}, "b": {"resume_token": "token-b"},
    })
    return game


def test_chat_is_ephemeral_and_isolated_even_with_shared_seats_and_matching_ids(monkeypatch):
    game = _room(monkeypatch)
    other = _room(monkeypatch)
    with TestClient(main.app) as client:
        def connect(room, pid, chat=True):
            protocols = [f"token-{pid}"]
            if chat:
                protocols.append("redline.chat.v1")
            return client.websocket_connect(f"/ws/{room.id}/{pid}", subprotocols=protocols)

        with (
            connect(game, "a") as actor,
            connect(game, "b") as sender,
            connect(game, "b") as tab,
            connect(other, "b") as outsider,
            connect(game, "b", chat=False) as legacy,
        ):
            sockets = (sender, actor, tab, outsider, legacy)
            initial = [ws.receive_json() for ws in sockets]
            assert initial[0]["current_player_id"] == "a"
            sender.send_json({"action": "chat"})
            for text in (None, 3, False, {}, ["hello"], "", " \t　", "🙂" * 241):
                sender.send_json({"action": "chat", "text": text})
            sender.send_text(r'{"action":"chat","text":"\ud800"}')
            text = "🙂" * 240
            sender.send_json({
                "action": "chat", "text": f"  {text}\n", "name": "Actor", "player_id": "a",
                "game_id": other.id, "resume_token": "secret", "hand": ["secret"],
            })
            expected = {"type": "chat", "player_id": "b", "name": "Betty", "text": text}
            # A no-op ack on the sender is processed only after its relay completes.
            for ws, before in zip(sockets, initial):
                ws.send_json({"action": "ack_ai_red_army"})
                if ws not in (outsider, legacy):
                    assert ws.receive_json() == expected
                assert ws.receive_json() == before
            with connect(game, "b") as rejoined:
                assert rejoined.receive_json() == initial[0]


def test_only_authenticated_human_seats_can_use_chat(monkeypatch):
    game = _room(monkeypatch)
    with TestClient(main.app) as client:
        for pid, protocols in [("b", []), ("b", ["token-a"]), ("unknown", ["token-a"])]:
            with client.websocket_connect(f"/ws/{game.id}/{pid}", subprotocols=protocols) as ws:
                assert ws.receive_json() == {"error": "Resume authentication failed"}
                assert ws.receive()["code"] == 1008
        assert not main.manager.connections[game.id]

        # Legacy test setups allow tokenless gameplay, not authenticated chat.
        monkeypatch.delitem(main.lobby_player_credentials, game.id)
        with client.websocket_connect(f"/ws/{game.id}/b") as ws:
            initial = ws.receive_json()
            ws.send_json({"action": "chat", "text": "not authenticated"})
            ws.send_json({"action": "ack_ai_red_army"})
            assert ws.receive_json() == initial
