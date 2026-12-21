import { SlashCommandBuilder } from 'discord.js';
import { serverEmbed } from '../util.js';
import { serverAutocomplete } from './_shared.js';

export default {
  data: new SlashCommandBuilder()
    .setName('status')
    .setDescription('Live state and resource usage of a server')
    .addStringOption((o) => o.setName('server').setDescription('Server name or ID').setRequired(true).setAutocomplete(true)),

  autocomplete: serverAutocomplete,

  async execute(interaction, { ptero }) {
    const server = await ptero.resolveServer(interaction.options.getString('server', true));
    const res = await ptero.getResources(server.identifier);
    await interaction.editReply({ embeds: [serverEmbed(server, res)] });
  },
};
