import { SlashCommandBuilder } from 'discord.js';
import { serverAutocomplete } from './_shared.js';

export default {
  data: new SlashCommandBuilder()
    .setName('console')
    .setDescription('Send a command to a running server\'s console')
    .addStringOption((o) => o.setName('server').setDescription('Server name or ID').setRequired(true).setAutocomplete(true))
    .addStringOption((o) => o.setName('command').setDescription('Command to run (no leading slash)').setRequired(true).setMaxLength(500)),

  autocomplete: serverAutocomplete,

  async execute(interaction, { ptero }) {
    const server = await ptero.resolveServer(interaction.options.getString('server', true));
    const command = interaction.options.getString('command', true);
    await ptero.sendCommand(server.identifier, command);
    await interaction.editReply(`📟 Sent to **${server.name}**:\n\`\`\`\n${command.replaceAll('`', "'")}\n\`\`\``);
  },
};
