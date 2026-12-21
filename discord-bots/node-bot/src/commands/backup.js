import { EmbedBuilder, SlashCommandBuilder } from 'discord.js';
import { formatBytes } from '../util.js';
import { serverAutocomplete } from './_shared.js';

const serverOption = (o) =>
  o.setName('server').setDescription('Server name or ID').setRequired(true).setAutocomplete(true);

export default {
  data: new SlashCommandBuilder()
    .setName('backup')
    .setDescription('Manage server backups')
    .addSubcommand((s) =>
      s
        .setName('create')
        .setDescription('Start a new backup')
        .addStringOption(serverOption)
        .addStringOption((o) => o.setName('name').setDescription('Optional backup name').setMaxLength(100)),
    )
    .addSubcommand((s) => s.setName('list').setDescription('Show recent backups').addStringOption(serverOption)),

  autocomplete: serverAutocomplete,

  async execute(interaction, { ptero }) {
    const server = await ptero.resolveServer(interaction.options.getString('server', true));
    const sub = interaction.options.getSubcommand();

    if (sub === 'create') {
      const backup = await ptero.createBackup(server.identifier, interaction.options.getString('name'));
      return interaction.editReply(`💾 Backup **${backup.name}** started for **${server.name}**. Use \`/backup list\` to check when it finishes.`);
    }

    const backups = (await ptero.listBackups(server.identifier))
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
      .slice(0, 10);
    if (!backups.length) return interaction.editReply(`No backups for **${server.name}** yet.`);

    const lines = backups.map((b) => {
      const status = b.completed_at ? (b.is_successful ? '✅' : '❌') : '⏳';
      const ts = Math.floor(new Date(b.created_at).getTime() / 1000);
      return `${status} **${b.name}** — ${formatBytes(b.bytes)}${b.is_locked ? ' 🔒' : ''} — <t:${ts}:R>`;
    });
    await interaction.editReply({
      embeds: [new EmbedBuilder().setTitle(`Backups — ${server.name}`).setColor(0x5865f2).setDescription(lines.join('\n'))],
    });
  },
};
