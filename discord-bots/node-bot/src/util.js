import { EmbedBuilder, MessageFlags } from 'discord.js';
import { config } from './config.js';

export const EPHEMERAL = MessageFlags.Ephemeral;

export const STATE = {
  running: { emoji: '🟢', color: 0x57f287, label: 'Running' },
  starting: { emoji: '🟡', color: 0xfee75c, label: 'Starting' },
  stopping: { emoji: '🟠', color: 0xfee75c, label: 'Stopping' },
  offline: { emoji: '🔴', color: 0xed4245, label: 'Offline' },
};
export const stateInfo = (s) => STATE[s] ?? { emoji: '⚪', color: 0x99aab5, label: s || 'Unknown' };

export function formatBytes(bytes) {
  if (!bytes) return '0 B';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export function formatUptime(ms) {
  if (!ms) return '—';
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return [d && `${d}d`, (d || h) && `${h}h`, `${m}m`].filter(Boolean).join(' ');
}

/** Limit value 0 means "unlimited" in Pterodactyl. */
export const limit = (value, unit = '') => (Number(value) === 0 ? '∞' : `${value}${unit}`);

export function isAuthorized(interaction) {
  const { allowedUserIds, allowedRoleIds } = config;
  if (allowedUserIds.includes(interaction.user.id)) return true;
  const roles = interaction.member?.roles?.cache;
  return Boolean(roles && allowedRoleIds.some((id) => roles.has(id)));
}

export function serverAddress(server) {
  const alloc = server.relationships?.allocations?.data?.map((a) => a.attributes).find((a) => a.is_default);
  return alloc ? `${alloc.ip_alias || alloc.ip}:${alloc.port}` : null;
}

export function serverEmbed(server, res) {
  const info = stateInfo(res?.state);
  const lim = server.limits ?? {};
  const embed = new EmbedBuilder()
    .setTitle(`${info.emoji} ${server.name}`)
    .setColor(info.color)
    .setFooter({ text: `ID ${server.identifier}` });
  if (server.description) embed.setDescription(server.description.slice(0, 200));

  const addr = serverAddress(server);
  embed.addFields(
    { name: 'State', value: server.is_suspended ? '⛔ Suspended' : info.label, inline: true },
    { name: 'Node', value: String(server.node ?? '—'), inline: true },
    { name: 'Address', value: addr ? `\`${addr}\`` : '—', inline: true },
  );
  if (res) {
    embed.addFields(
      { name: 'CPU', value: `${res.cpu_absolute?.toFixed(1) ?? 0}% / ${limit(lim.cpu, '%')}`, inline: true },
      { name: 'Memory', value: `${formatBytes(res.memory_bytes)} / ${lim.memory ? formatBytes(lim.memory * 1024 * 1024) : '∞'}`, inline: true },
      { name: 'Disk', value: `${formatBytes(res.disk_bytes)} / ${lim.disk ? formatBytes(lim.disk * 1024 * 1024) : '∞'}`, inline: true },
      { name: 'Network', value: `⬇ ${formatBytes(res.network_rx_bytes)}  ⬆ ${formatBytes(res.network_tx_bytes)}`, inline: true },
      { name: 'Uptime', value: formatUptime(res.uptime), inline: true },
    );
  }
  return embed;
}

export function errorMessage(err) {
  return `❌ ${err?.name === 'PteroError' ? err.message : 'Something went wrong. Check the bot logs.'}`;
}
