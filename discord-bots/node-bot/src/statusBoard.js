import { EmbedBuilder } from 'discord.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { config } from './config.js';
import { formatBytes, formatUptime, stateInfo } from './util.js';

const FILE = 'data/status-board.json';

function loadMessageId() {
  try {
    return JSON.parse(readFileSync(FILE, 'utf8')).messageId ?? null;
  } catch {
    return null;
  }
}
function saveMessageId(messageId) {
  mkdirSync('data', { recursive: true });
  writeFileSync(FILE, JSON.stringify({ messageId }));
}

async function buildEmbed(ptero) {
  const servers = (await ptero.listServers({ force: true })).slice(0, 25);
  const results = await Promise.allSettled(servers.map((s) => ptero.getResources(s.identifier)));

  const embed = new EmbedBuilder().setTitle('Server status').setColor(0x5865f2).setTimestamp();
  servers.forEach((s, i) => {
    const r = results[i];
    if (r.status !== 'fulfilled') {
      embed.addFields({ name: `⚪ ${s.name}`, value: 'Unavailable', inline: true });
      return;
    }
    const info = stateInfo(r.value.state);
    const value =
      r.value.state === 'offline'
        ? info.label
        : `${info.label}\nCPU ${r.value.cpu_absolute.toFixed(0)}% · RAM ${formatBytes(r.value.memory_bytes)}\nUp ${formatUptime(r.value.uptime)}`;
    embed.addFields({ name: `${info.emoji} ${s.name}`.slice(0, 256), value, inline: true });
  });
  if (!servers.length) embed.setDescription('No servers found.');
  return embed;
}

export function startStatusBoard(client, ptero) {
  if (!config.statusChannelId) return;
  let messageId = loadMessageId();
  let busy = false;

  async function tick() {
    if (busy) return;
    busy = true;
    try {
      const channel = await client.channels.fetch(config.statusChannelId);
      if (!channel?.isTextBased()) throw new Error('STATUS_CHANNEL_ID is not a text channel');
      const payload = { embeds: [await buildEmbed(ptero)] };

      if (messageId) {
        try {
          await (await channel.messages.fetch(messageId)).edit(payload);
          return;
        } catch {
          messageId = null; // message was deleted — post a new one
        }
      }
      const msg = await channel.send(payload);
      messageId = msg.id;
      saveMessageId(messageId);
    } catch (err) {
      console.error('[status-board]', err.message);
    } finally {
      busy = false;
    }
  }

  tick();
  setInterval(tick, config.statusIntervalSeconds * 1000);
  console.log(`[status-board] updating #${config.statusChannelId} every ${config.statusIntervalSeconds}s`);
}
