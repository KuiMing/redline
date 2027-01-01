"""Serve only the reference version, on a loopback port held for this process."""

import asyncio
from contextlib import redirect_stdout
import io
import os
from pathlib import Path
import socket
import sys

import uvicorn


async def main():
    root = Path.cwd()
    baseline = Path(sys.argv[1]).resolve()
    sys.path.insert(0, str(baseline))
    os.chdir(baseline)  # FastAPI resolves static/ relative to cwd.
    os.environ["ENABLE_TEST_ROUTES"] = "false"
    from server.main import app

    server = uvicorn.Server(uvicorn.Config(app, log_level="error", access_log=False))
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        url = f"http://127.0.0.1:{listener.getsockname()[1]}"
        task = asyncio.create_task(server.serve(sockets=[listener]))
        try:
            while not server.started:
                if task.done():
                    await task
                    raise RuntimeError("Python server did not start")
                await asyncio.sleep(0.05)
            client = await asyncio.create_subprocess_exec(
                "node", "--import", "tsx", "tests/parity/transport/compare.ts", url, cwd=root)
            if await client.wait():
                raise RuntimeError("HTTP/WS comparison failed")
        finally:
            server.should_exit = True
            await task


if __name__ == "__main__":
    # The reference prints normal WS disconnects. Only the Node child emits JSON.
    with redirect_stdout(io.StringIO()):
        asyncio.run(main())
