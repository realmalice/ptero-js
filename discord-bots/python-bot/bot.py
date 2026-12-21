from __future__ import annotations

import logging

import discord
from discord import app_commands
from discord.ext import commands

import config
from ptero import PteroClient, PteroError
from util import error_message, is_authorized

config.assert_config()
log = logging.getLogger("ptero-bot")


class GuardedTree(app_commands.CommandTree):
    """Every slash command goes through the allow-list and shared error handling."""

    async def interaction_check(self, interaction: discord.Interaction) -> bool:
        if is_authorized(interaction):
            return True
        await interaction.response.send_message("🚫 You are not allowed to use this bot.", ephemeral=True)
        return False

    async def on_error(self, interaction: discord.Interaction, error: app_commands.AppCommandError) -> None:
        if isinstance(error, app_commands.CheckFailure):
            return
        original = getattr(error, "original", error)
        if not isinstance(original, PteroError):
            log.exception("Unhandled error in /%s", interaction.command.qualified_name if interaction.command else "?", exc_info=original)
        content = error_message(original)
        try:
            if interaction.response.is_done():
                await interaction.edit_original_response(content=content, embed=None, view=None)
            else:
                await interaction.response.send_message(content, ephemeral=True)
        except discord.HTTPException:
            pass  # interaction expired


class PteroBot(commands.Bot):
    def __init__(self):
        super().__init__(command_prefix=commands.when_mentioned, intents=discord.Intents.default(), tree_cls=GuardedTree)
        self.ptero = PteroClient(config.PANEL_URL, config.API_KEY)

    async def setup_hook(self):
        await self.ptero.start()
        await self.load_extension("cogs.servers")
        await self.load_extension("cogs.status_board")

        if config.GUILD_ID:  # instant registration in one guild
            guild = discord.Object(id=config.GUILD_ID)
            self.tree.copy_global_to(guild=guild)
            synced = await self.tree.sync(guild=guild)
        else:
            synced = await self.tree.sync()
        log.info("Synced %d command(s): %s", len(synced), ", ".join("/" + c.name for c in synced))

    async def on_ready(self):
        log.info("Logged in as %s", self.user)
        try:
            servers = await self.ptero.list_servers(force=True)
            log.info("Panel OK: %d server(s) visible", len(servers))
        except PteroError as exc:
            log.error("Panel check failed: %s", exc)

    async def close(self):
        await self.ptero.close()
        await super().close()


if __name__ == "__main__":
    PteroBot().run(config.TOKEN, log_level=logging.INFO)
