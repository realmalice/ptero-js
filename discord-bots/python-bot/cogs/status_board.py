from __future__ import annotations

import asyncio
import json
from pathlib import Path

import discord
from discord.ext import commands, tasks

import config
from util import format_bytes, format_uptime, state_info

FILE = Path("data/status-board.json")


class StatusBoard(commands.Cog):
    """Keeps one message updated with every server's state (needs STATUS_CHANNEL_ID)."""

    def __init__(self, bot: commands.Bot):
        self.bot = bot
        self.message_id: int | None = None
        try:
            self.message_id = json.loads(FILE.read_text()).get("messageId")
        except Exception:
            pass
        if config.STATUS_CHANNEL_ID:
            self.update.change_interval(seconds=config.STATUS_INTERVAL)
            self.update.start()

    def cog_unload(self):
        self.update.cancel()

    async def build_embed(self) -> discord.Embed:
        servers = (await self.bot.ptero.list_servers(force=True))[:25]
        results = await asyncio.gather(*(self.bot.ptero.get_resources(s["identifier"]) for s in servers), return_exceptions=True)
        embed = discord.Embed(title="Server status", color=0x5865F2, timestamp=discord.utils.utcnow())
        for s, r in zip(servers, results):
            if isinstance(r, BaseException):
                embed.add_field(name=f"⚪ {s['name']}", value="Unavailable")
                continue
            emoji, _, label = state_info(r["state"])
            value = label if r["state"] == "offline" else (
                f"{label}\nCPU {r['cpu_absolute']:.0f}% · RAM {format_bytes(r['memory_bytes'])}\nUp {format_uptime(r.get('uptime'))}"
            )
            embed.add_field(name=f"{emoji} {s['name']}"[:256], value=value)
        if not servers:
            embed.description = "No servers found."
        return embed

    @tasks.loop(seconds=30)
    async def update(self):
        try:
            channel = self.bot.get_channel(config.STATUS_CHANNEL_ID) or await self.bot.fetch_channel(config.STATUS_CHANNEL_ID)
            embed = await self.build_embed()
            if self.message_id:
                try:
                    msg = await channel.fetch_message(self.message_id)
                    return await msg.edit(embed=embed)
                except discord.NotFound:
                    self.message_id = None  # deleted — post a new one
            msg = await channel.send(embed=embed)
            self.message_id = msg.id
            FILE.parent.mkdir(exist_ok=True)
            FILE.write_text(json.dumps({"messageId": msg.id}))
        except Exception as exc:  # keep the loop alive
            print(f"[status-board] {exc}")

    @update.before_loop
    async def _wait(self):
        await self.bot.wait_until_ready()


async def setup(bot: commands.Bot):
    await bot.add_cog(StatusBoard(bot))
