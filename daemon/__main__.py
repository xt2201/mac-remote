"""Entry point for `python -m daemon` (used directly by launchd without a bash wrapper)."""

from __future__ import annotations

import uvicorn

from daemon.config import WS_MAX_MESSAGE_BYTES, load_settings


def main() -> None:
    cfg = load_settings()
    cfg.validate()
    uvicorn.run(
        "daemon.server:app",
        host=cfg.host,
        port=cfg.port,
        server_header=False,
        ws_max_size=WS_MAX_MESSAGE_BYTES,
    )


if __name__ == "__main__":
    main()
