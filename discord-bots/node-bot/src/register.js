import { REST, Routes } from 'discord.js';
import { config } from './config.js';

/** Registers slash commands: instantly in DISCORD_GUILD_ID if set, otherwise globally. */
export async function registerCommands(commands) {
  const body = [...commands.values()].map((c) => c.data.toJSON());
  const rest = new REST({ version: '10' }).setToken(config.token);
  const route = config.guildId
    ? Routes.applicationGuildCommands(config.clientId, config.guildId)
    : Routes.applicationCommands(config.clientId);
  await rest.put(route, { body });
  return { count: body.length, names: body.map((c) => '/' + c.name), scope: config.guildId ? `guild ${config.guildId}` : 'globally' };
}
