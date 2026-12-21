import { REST, Routes } from 'discord.js';
import { assertConfig, config } from './config.js';
import { loadCommands } from './commands/index.js';

assertConfig(['token', 'clientId']);

const commands = await loadCommands();
const body = [...commands.values()].map((c) => c.data.toJSON());
const rest = new REST({ version: '10' }).setToken(config.token);

const route = config.guildId
  ? Routes.applicationGuildCommands(config.clientId, config.guildId)
  : Routes.applicationCommands(config.clientId);

await rest.put(route, { body });
console.log(`Registered ${body.length} command(s) ${config.guildId ? `in guild ${config.guildId}` : 'globally'}: ${body.map((c) => '/' + c.name).join(', ')}`);
