"""Read and resolve the Node fixture's 情報網 picker through the MCP gameplay tools."""

import asyncio
import json
import os
import sys

from mcp_server.context import AppContext
from mcp_server.redline_client import RedlineClient
from mcp_server.rules_data import RulesCatalog
from mcp_server.tools import gameplay


async def resolve_recipients(game_id):
    client = RedlineClient(os.environ["REDLINE_BASE_URL"])
    try:
        ctx = AppContext(client, RulesCatalog(client))
        state = await gameplay.get_state(ctx, game_id, "p1", resume_token="seat-p1")
        entry, = state["legal_actions"]["actions"]
        print(json.dumps(entry))
        result = await gameplay.resolve_pending_choice(ctx, game_id, "p1", entry["choice_id"], indices=[2, 0])
        assert result["ok"], result.get("error")
    finally:
        await client.aclose()


asyncio.run(resolve_recipients(sys.argv[1]))
