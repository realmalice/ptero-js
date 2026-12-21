import 'dotenv/config';

const list = (v) =>
  (v || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

export const config = {
  token: process.env.DISCORD_TOKEN,
  clientId: process.env.DISCORD_CLIENT_ID,
  guildId: process.env.DISCORD_GUILD_ID || null,
  panelUrl: (process.env.PANEL_URL || '').replace(/\/+$/, ''),
  apiKey: process.env.PANEL_API_KEY,
  allowedRoleIds: list(process.env.ALLOWED_ROLE_IDS),
  allowedUserIds: list(process.env.ALLOWED_USER_IDS),
  statusChannelId: process.env.STATUS_CHANNEL_ID || null,
  statusIntervalSeconds: Math.max(10, Number(process.env.STATUS_INTERVAL_SECONDS) || 30),
};

export function assertConfig(required = ['token', 'clientId', 'panelUrl', 'apiKey']) {
  const missing = required.filter((k) => !config[k]);
  if (missing.length) {
    console.error(`Missing required settings in .env: ${missing.join(', ')}`);
    process.exit(1);
  }
}
