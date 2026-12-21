import os
import sys

from dotenv import load_dotenv

load_dotenv()


def _ids(name: str) -> set[int]:
    return {int(x) for x in os.getenv(name, "").replace(" ", "").split(",") if x.strip().isdigit()}


TOKEN = os.getenv("DISCORD_TOKEN", "")
GUILD_ID = int(os.getenv("DISCORD_GUILD_ID") or 0) or None
PANEL_URL = os.getenv("PANEL_URL", "").rstrip("/")
API_KEY = os.getenv("PANEL_API_KEY", "")
ALLOWED_ROLE_IDS = _ids("ALLOWED_ROLE_IDS")
ALLOWED_USER_IDS = _ids("ALLOWED_USER_IDS")
STATUS_CHANNEL_ID = int(os.getenv("STATUS_CHANNEL_ID") or 0) or None
STATUS_INTERVAL = max(10, int(os.getenv("STATUS_INTERVAL_SECONDS") or 30))


def assert_config() -> None:
    missing = [n for n, v in {"DISCORD_TOKEN": TOKEN, "PANEL_URL": PANEL_URL, "PANEL_API_KEY": API_KEY}.items() if not v]
    if missing:
        sys.exit(f"Missing required settings in .env: {', '.join(missing)}")
