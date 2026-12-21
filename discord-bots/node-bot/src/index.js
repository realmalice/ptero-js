import { Client, Events, GatewayIntentBits } from 'discord.js';
import { assertConfig, config } from './config.js';
import { loadCommands } from './commands/index.js';
import { PteroClient } from './pterodactyl.js';
import { registerCommands } from './register.js';
import { startStatusBoard } from './statusBoard.js';
import { EPHEMERAL, errorMessage, isAuthorized } from './util.js';

assertConfig();

const ptero = new PteroClient(config.panelUrl, config.apiKey);
const commands = await loadCommands();
const client = new Client({ intents: [GatewayIntentBits.Guilds] });

client.once(Events.ClientReady, async (c) => {
  console.log(`Logged in as ${c.user.tag} — ${commands.size} commands loaded`);
  // Register slash commands on every start so the bot works when run from the panel
  // (no separate `npm run deploy` step). Set AUTO_DEPLOY=0 to skip.
  if (process.env.AUTO_DEPLOY !== '0') {
    try {
      const r = await registerCommands(commands);
      console.log(`Registered ${r.count} slash command(s) ${r.scope}`);
    } catch (err) {
      console.error(`Command registration failed: ${err.message}`);
    }
  }
  try {
    const servers = await ptero.listServers({ force: true });
    console.log(`Panel OK: ${servers.length} server(s) visible`);
  } catch (err) {
    console.error(`Panel check failed: ${err.message}`);
  }
  startStatusBoard(c, ptero);
});

client.on(Events.InteractionCreate, async (interaction) => {
  try {
    if (interaction.isAutocomplete()) {
      if (!isAuthorized(interaction)) return interaction.respond([]);
      return await commands.get(interaction.commandName)?.autocomplete?.(interaction, ptero);
    }
    if (!interaction.isChatInputCommand()) return;

    const command = commands.get(interaction.commandName);
    if (!command) return;

    if (!isAuthorized(interaction)) {
      return interaction.reply({ content: '🚫 You are not allowed to use this bot.', flags: EPHEMERAL });
    }

    await interaction.deferReply({ flags: EPHEMERAL });
    await command.execute(interaction, { ptero, client });
  } catch (err) {
    if (err?.name !== 'PteroError') console.error(`[${interaction.commandName ?? 'interaction'}]`, err);
    if (interaction.isRepliable()) {
      const content = errorMessage(err);
      try {
        if (interaction.deferred || interaction.replied) await interaction.editReply({ content, components: [], embeds: [] });
        else await interaction.reply({ content, flags: EPHEMERAL });
      } catch {
        /* interaction expired */
      }
    }
  }
});

process.on('unhandledRejection', (err) => console.error('Unhandled rejection:', err));
process.on('SIGINT', () => client.destroy().finally(() => process.exit(0)));
process.on('SIGTERM', () => client.destroy().finally(() => process.exit(0)));

await client.login(config.token);
