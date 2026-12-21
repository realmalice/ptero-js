from __future__ import annotations

from typing import Optional

import discord
from discord import app_commands
from discord.ext import commands

import config
from ptero import POWER_SIGNALS
from util import format_bytes, is_authorized, server_address, server_embed

ICON = {"start": "▶️", "stop": "⏹️", "restart": "🔄", "kill": "💀"}


async def server_autocomplete(interaction: discord.Interaction, current: str) -> list[app_commands.Choice[str]]:
    """Suggests servers as you type. Must never raise."""
    if not is_authorized(interaction):
        return []
    try:
        servers = await interaction.client.ptero.list_servers()
    except Exception:
        return []
    q = current.lower()
    return [
        app_commands.Choice(name=f"{s['name']} ({s['identifier']})"[:100], value=s["identifier"])
        for s in servers
        if q in s["name"].lower() or q in s["identifier"].lower()
    ][:25]


class ConfirmKill(discord.ui.View):
    def __init__(self, user_id: int):
        super().__init__(timeout=30)
        self.user_id = user_id
        self.confirmed: bool | None = None

    async def interaction_check(self, interaction: discord.Interaction) -> bool:
        return interaction.user.id == self.user_id

    @discord.ui.button(label="Yes, kill it", style=discord.ButtonStyle.danger)
    async def yes(self, interaction: discord.Interaction, _: discord.ui.Button):
        self.confirmed = True
        await interaction.response.defer()
        self.stop()

    @discord.ui.button(label="Cancel", style=discord.ButtonStyle.secondary)
    async def no(self, interaction: discord.Interaction, _: discord.ui.Button):
        self.confirmed = False
        await interaction.response.defer()
        self.stop()


class Servers(commands.Cog):
    def __init__(self, bot: commands.Bot):
        self.bot = bot

    @property
    def ptero(self):
        return self.bot.ptero

    @app_commands.command(name="servers", description="List every server on the panel")
    async def servers(self, interaction: discord.Interaction):
        await interaction.response.defer(ephemeral=True)
        servers = await self.ptero.list_servers(force=True)
        if not servers:
            return await interaction.edit_original_response(content="No servers found for this API key.")
        lines = []
        for s in servers[:40]:
            flag = "⛔" if s.get("is_suspended") else "🛠️" if s.get("status") == "installing" else "•"
            addr = server_address(s)
            lines.append(f"{flag} **{s['name']}** `{s['identifier']}`" + (f" — `{addr}`" if addr else ""))
        embed = discord.Embed(title=f"Servers ({len(servers)})", color=0x5865F2, description="\n".join(lines)[:4000])
        await interaction.edit_original_response(embed=embed)

    @app_commands.command(name="status", description="Live state and resource usage of a server")
    @app_commands.describe(server="Server name or ID")
    @app_commands.autocomplete(server=server_autocomplete)
    async def status(self, interaction: discord.Interaction, server: str):
        await interaction.response.defer(ephemeral=True)
        srv = await self.ptero.resolve_server(server)
        res = await self.ptero.get_resources(srv["identifier"])
        await interaction.edit_original_response(embed=server_embed(srv, res))

    @app_commands.command(name="power", description="Start, stop, restart or kill a server")
    @app_commands.describe(server="Server name or ID", action="Power action")
    @app_commands.autocomplete(server=server_autocomplete)
    @app_commands.choices(action=[app_commands.Choice(name=a if a != "kill" else "kill (force)", value=a) for a in POWER_SIGNALS])
    async def power(self, interaction: discord.Interaction, server: str, action: app_commands.Choice[str]):
        await interaction.response.defer(ephemeral=True)
        srv = await self.ptero.resolve_server(server)
        signal = action.value

        # Killing can corrupt world/save data, so ask first.
        if signal == "kill":
            view = ConfirmKill(interaction.user.id)
            await interaction.edit_original_response(
                content=f"⚠️ Force-kill **{srv['name']}**? Unsaved data may be lost.", view=view
            )
            await view.wait()
            if not view.confirmed:
                msg = "Cancelled." if view.confirmed is False else "Timed out — nothing was done."
                return await interaction.edit_original_response(content=msg, view=None)

        await self.ptero.power(srv["identifier"], signal)
        await interaction.edit_original_response(content=f"{ICON[signal]} Sent **{signal}** to **{srv['name']}**.", view=None)

    @app_commands.command(name="console", description="Send a command to a running server's console")
    @app_commands.describe(server="Server name or ID", command="Command to run (no leading slash)")
    @app_commands.autocomplete(server=server_autocomplete)
    async def console(self, interaction: discord.Interaction, server: str, command: app_commands.Range[str, 1, 500]):
        await interaction.response.defer(ephemeral=True)
        srv = await self.ptero.resolve_server(server)
        await self.ptero.send_command(srv["identifier"], command)
        safe = command.replace("`", "'")
        await interaction.edit_original_response(content=f"📟 Sent to **{srv['name']}**:\n```\n{safe}\n```")

    backup = app_commands.Group(name="backup", description="Manage server backups")

    @backup.command(name="create", description="Start a new backup")
    @app_commands.describe(server="Server name or ID", name="Optional backup name")
    @app_commands.autocomplete(server=server_autocomplete)
    async def backup_create(self, interaction: discord.Interaction, server: str, name: Optional[app_commands.Range[str, 1, 100]] = None):
        await interaction.response.defer(ephemeral=True)
        srv = await self.ptero.resolve_server(server)
        b = await self.ptero.create_backup(srv["identifier"], name)
        await interaction.edit_original_response(
            content=f"💾 Backup **{b['name']}** started for **{srv['name']}**. Use `/backup list` to check when it finishes."
        )

    @backup.command(name="list", description="Show recent backups")
    @app_commands.describe(server="Server name or ID")
    @app_commands.autocomplete(server=server_autocomplete)
    async def backup_list(self, interaction: discord.Interaction, server: str):
        await interaction.response.defer(ephemeral=True)
        srv = await self.ptero.resolve_server(server)
        backups = sorted(await self.ptero.list_backups(srv["identifier"]), key=lambda b: b["created_at"], reverse=True)[:10]
        if not backups:
            return await interaction.edit_original_response(content=f"No backups for **{srv['name']}** yet.")
        lines = []
        for b in backups:
            status = ("✅" if b.get("is_successful") else "❌") if b.get("completed_at") else "⏳"
            ts = int(discord.utils.parse_time(b["created_at"]).timestamp())
            lines.append(f"{status} **{b['name']}** — {format_bytes(b.get('bytes'))}{' 🔒' if b.get('is_locked') else ''} — <t:{ts}:R>")
        embed = discord.Embed(title=f"Backups — {srv['name']}", color=0x5865F2, description="\n".join(lines))
        await interaction.edit_original_response(embed=embed)


async def setup(bot: commands.Bot):
    await bot.add_cog(Servers(bot))
