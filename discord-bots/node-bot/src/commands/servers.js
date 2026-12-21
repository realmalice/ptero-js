import { EmbedBuilder, SlashCommandBuilder } from 'discord.js';
import { serverAddress } from '../util.js';

export default {
  data: new SlashCommandBuilder().setName('servers').setDescription('List every server on the panel'),

  async execute(interaction, { ptero }) {
    const servers = await ptero.listServers({ force: true });
    if (!servers.length) return interaction.editReply('No servers found for this API key.');

    const lines = servers.slice(0, 40).map((s) => {
      const addr = serverAddress(s);
      const flag = s.is_suspended ? '⛔' : s.status === 'installing' ? '🛠️' : '•';
      return `${flag} **${s.name}** \`${s.identifier}\`${addr ? ` — \`${addr}\`` : ''}`;
    });
    const embed = new EmbedBuilder()
      .setTitle(`Servers (${servers.length})`)
      .setColor(0x5865f2)
      .setDescription(lines.join('\n').slice(0, 4000));
    await interaction.editReply({ embeds: [embed] });
  },
};
