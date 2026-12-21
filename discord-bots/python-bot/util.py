from __future__ import annotations

import math

import discord

import config
from ptero import PteroError

STATE = {
    "running": ("🟢", 0x57F287, "Running"),
    "starting": ("🟡", 0xFEE75C, "Starting"),
    "stopping": ("🟠", 0xFEE75C, "Stopping"),
    "offline": ("🔴", 0xED4245, "Offline"),
}


def state_info(state: str | None) -> tuple[str, int, str]:
    return STATE.get(state or "", ("⚪", 0x99AAB5, state or "Unknown"))


def format_bytes(n: float | int | None) -> str:
    if not n:
        return "0 B"
    units = ["B", "KiB", "MiB", "GiB", "TiB"]
    i = min(len(units) - 1, int(math.log(n, 1024)))
    return f"{n / 1024 ** i:.{0 if i == 0 else 1}f} {units[i]}"


def format_uptime(ms: int | None) -> str:
    if not ms:
        return "—"
    s = ms // 1000
    d, h, m = s // 86400, s % 86400 // 3600, s % 3600 // 60
    return " ".join(p for p in (f"{d}d" if d else "", f"{h}h" if d or h else "", f"{m}m") if p)


def limit(value, unit: str = "") -> str:
    """A limit of 0 means unlimited in Pterodactyl."""
    return "∞" if not value else f"{value}{unit}"


def is_authorized(interaction: discord.Interaction) -> bool:
    if interaction.user.id in config.ALLOWED_USER_IDS:
        return True
    roles = getattr(interaction.user, "roles", [])
    return any(r.id in config.ALLOWED_ROLE_IDS for r in roles)


def server_address(server: dict) -> str | None:
    for a in (server.get("relationships", {}).get("allocations", {}) or {}).get("data", []):
        attrs = a["attributes"]
        if attrs.get("is_default"):
            return f"{attrs.get('ip_alias') or attrs['ip']}:{attrs['port']}"
    return None


def server_embed(server: dict, res: dict | None) -> discord.Embed:
    emoji, color, label = state_info(res["state"] if res else None)
    lim = server.get("limits") or {}
    embed = discord.Embed(title=f"{emoji} {server['name']}", color=color)
    embed.set_footer(text=f"ID {server['identifier']}")
    if server.get("description"):
        embed.description = server["description"][:200]
    addr = server_address(server)
    embed.add_field(name="State", value="⛔ Suspended" if server.get("is_suspended") else label)
    embed.add_field(name="Node", value=str(server.get("node") or "—"))
    embed.add_field(name="Address", value=f"`{addr}`" if addr else "—")
    if res:
        mem_cap = format_bytes(lim["memory"] * 1024 * 1024) if lim.get("memory") else "∞"
        disk_cap = format_bytes(lim["disk"] * 1024 * 1024) if lim.get("disk") else "∞"
        embed.add_field(name="CPU", value=f"{res.get('cpu_absolute', 0):.1f}% / {limit(lim.get('cpu'), '%')}")
        embed.add_field(name="Memory", value=f"{format_bytes(res.get('memory_bytes'))} / {mem_cap}")
        embed.add_field(name="Disk", value=f"{format_bytes(res.get('disk_bytes'))} / {disk_cap}")
        embed.add_field(
            name="Network",
            value=f"⬇ {format_bytes(res.get('network_rx_bytes'))}  ⬆ {format_bytes(res.get('network_tx_bytes'))}",
        )
        embed.add_field(name="Uptime", value=format_uptime(res.get("uptime")))
    return embed


def error_message(exc: BaseException) -> str:
    return f"❌ {exc}" if isinstance(exc, PteroError) else "❌ Something went wrong. Check the bot logs."
