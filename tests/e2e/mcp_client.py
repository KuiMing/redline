"""Exercise the existing MCP client as a client only; Vitest owns the isolated Node or Worker server."""

import asyncio
import os

from mcp_server.redline_client import RedlineClient


async def smoke():
    client = RedlineClient(os.environ['REDLINE_BASE_URL'])
    try:
        room = await client.create_room('Host')
        game, red = room['game_id'], room['host_id']
        guest = await client.join_room(game, 'Guest')
        hk = guest['player_id']
        await client.choose_faction(game, red, 'red_army', '北京')
        # Unlike the browser, an MCP client can defer base selection until after /start.
        await client.choose_faction(game, hk, 'hong_kong')
        for player in (red, hk):
            await client.set_ready(game, player)
        await client.start_game(game, red)

        async def send(player, action, **payload):
            state, error = await client.send_action(game, player, action, payload)
            assert not error, (action, error)
            return state

        def guest_row(snapshot):
            return next(p for p in snapshot['players'] if p['id'] == hk)

        initial = await client.get_state(game, hk)
        assert initial['game_phase'] == 'base_selection'
        assert '香港城' in initial['pending_base_choices'][hk]['labels']
        before = await send(hk, 'set_base', town='香港城', label='香港城')
        assert before['game_phase'] == 'main' and before['current_player'] == 'Guest'
        assert guest_row(before)['base'] == '香港城'
        played = await send(hk, 'play_card', index=0, mode='resource')
        assert guest_row(before)['hand'] and '未知手牌' not in guest_row(before)['hand']
        assert guest_row(played)['hand'] == guest_row(before)['hand'][1:]
        await client.close_session(game, hk)
        resumed = await client.resume_room(game, hk, guest['resume_token'])
        assert resumed['player_id'] == hk
        state = await client.get_state(game, hk)
        assert guest_row(state)['hand'] == guest_row(played)['hand']

        # Keep just the active connection. A new owner needs its own projection, not
        # the previous viewer’s redacted choice or a cached pre-handoff message.
        viewer = hk
        advances = 0
        for _ in range(200):
            if state['game_phase'] == 'finished':
                break
            choice = state.get('pending_choice')
            current = {'Host': red, 'Guest': hk}[state['current_player']]
            owner = choice['player_id'] if choice else state.get('hk_base_relocation_player_id') or current
            if viewer != owner:
                if choice:
                    assert choice['choice_id'] is None
                    assert not any(choice[key] for key in ('cards', 'options', 'towns', 'targets'))
                await client.close_session(game, viewer)
                viewer = owner
                state = await client.get_state(game, owner)
            if choice:
                own = state['pending_choice']
                assert own['player_id'] == owner and own['choice_id']
                index = list(range(own['count'])) if own['type'] == 'multi_card_choice' else 0
                state = await send(owner, 'resolve_choice', index=index, choice_id=own['choice_id'])
            elif state.get('hk_free_base_relocation'):
                assert owner == hk
                # The event deck is sampled. If the relocation window opens, use a free destination.
                town = next(t for t in ('倫敦', '卡加利', '多倫多', '臺北') if not state['map']['towns'].get(t))
                state = await send(hk, 'relocate_base', town=town)
                assert not state['hk_free_base_relocation'] and guest_row(state)['base'] == town
                assert guest_row(state)['orgs'][town] == 1
            else:
                state = await send(owner, 'advance')
                advances += 1
        assert advances == 40
        assert state['game_phase'] == 'finished' and state['winner'] == 'red_army'
    finally:
        await client.aclose()


asyncio.run(smoke())
