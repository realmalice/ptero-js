import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, SlashCommandBuilder } from 'discord.js';
import { serverAutocomplete } from './_shared.js';

const ICON = { start: '▶️', stop: '⏹️', restart: '🔄', kill: '💀' };

export default {
  data: new SlashCommandBuilder()
    .setName('power')
    .setDescription('Start, stop, restart or kill a server')
    .addStringOption((o) => o.setName('server').setDescription('Server name or ID').setRequired(true).setAutocomplete(true))
    .addStringOption((o) =>
      o
        .setName('action')
        .setDescription('Power action')
        .setRequired(true)
        .addChoices(
          { name: 'start', value: 'start' },
          { name: 'stop', value: 'stop' },
          { name: 'restart', value: 'restart' },
          { name: 'kill (force)', value: 'kill' },
        ),
    ),

  autocomplete: serverAutocomplete,

  async execute(interaction, { ptero }) {
    const server = await ptero.resolveServer(interaction.options.getString('server', true));
    const action = interaction.options.getString('action', true);

    // Killing can corrupt world/save data, so ask first.
    if (action === 'kill') {
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('confirm').setLabel('Yes, kill it').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId('cancel').setLabel('Cancel').setStyle(ButtonStyle.Secondary),
      );
      const msg = await interaction.editReply({
        content: `⚠️ Force-kill **${server.name}**? Unsaved data may be lost.`,
        components: [row],
      });
      try {
        const click = await msg.awaitMessageComponent({
          componentType: ComponentType.Button,
          filter: (i) => i.user.id === interaction.user.id,
          time: 30_000,
        });
        if (click.customId !== 'confirm') {
          return click.update({ content: 'Cancelled.', components: [] });
        }
        await click.deferUpdate();
      } catch {
        return interaction.editReply({ content: 'Timed out — nothing was done.', components: [] });
      }
    }

    await ptero.power(server.identifier, action);
    await interaction.editReply({ content: `${ICON[action]} Sent **${action}** to **${server.name}**.`, components: [] });
  },
};
