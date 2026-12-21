# Pterodactyl Discord Bots — Node.js and Python

Two interchangeable Discord bots that control your game servers through the panel's **client API**. They work with **ptero-js**, Pterodactyl 1.x and Pterodactyl 2.0 (`/api/client` + `ptlc_` keys). Pick one language, or keep both and run whichever you like.

| Command | What it does |
|---|---|
| `/servers` | List every server with its address |
| `/status server` | State, CPU, RAM, disk, network, uptime |
| `/power server action` | start / stop / restart / kill (kill asks for confirmation) |
| `/console server command` | Send a console command to a running server |
| `/backup create server [name]` | Start a backup |
| `/backup list server` | Recent backups with status and size |
| *Status board* | Optional: one auto-updating message in a channel showing every server |

`server` autocompletes as you type. Replies are private (ephemeral) to the person who ran the command.

```
discord-ptero-bots/
├── node-bot/     discord.js v14   (Node 20+, 22 recommended)
├── python-bot/   discord.py 2.x   (Python 3.10+)
└── docker-compose.yml
```

---

## 1. Create the Discord application (both bots)

1. Go to <https://discord.com/developers/applications> → **New Application**.
2. **Bot** tab → **Reset Token** → copy it into `DISCORD_TOKEN`. No privileged intents are needed.
3. **General Information** → copy **Application ID** into `DISCORD_CLIENT_ID` (Node bot only).
4. **OAuth2 → URL Generator**: scopes `bot` + `applications.commands`; bot permissions `Send Messages` and `Embed Links`. Open the generated URL to invite the bot to your server.
5. Enable Developer Mode in Discord (Settings → Advanced), then right-click to copy your **server ID** (`DISCORD_GUILD_ID`), your **user ID** and any **role ID**.

## 2. Create the panel API key

In your panel: **Account → API Credentials → Create**. This must be a *client* key (starts with `ptlc_`). Put it in `PANEL_API_KEY`, and the panel address in `PANEL_URL` (e.g. `http://127.0.0.1:3000` for a default ptero-js install).

> **Security — read this.** The bot uses one panel account for everyone. Anybody who passes `ALLOWED_USER_IDS` / `ALLOWED_ROLE_IDS` can control every server that account can see, including running console commands. With both lists empty, nobody can use the bot. For least privilege, create a dedicated panel account and make it a subuser only on the servers the bot should manage. Never commit `.env`.

## 3a. Run the Node.js bot

```bash
cd node-bot
cp .env.example .env        # fill it in
npm install
npm run deploy              # registers the slash commands (re-run when you add/change commands)
npm start
```

Dev mode with auto-reload: `npm run dev`. Tests for the API client: `npm test`.

## 3b. Run the Python bot

```bash
cd python-bot
python3 -m venv .venv
source .venv/bin/activate   # Windows: .venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env        # fill it in
python bot.py               # syncs the slash commands on startup
```

## 4. Keep it running

**PM2** (the same process manager `ptero-js` installs):

```bash
cd node-bot   && pm2 start ecosystem.config.cjs
# or
cd python-bot && pm2 start ecosystem.config.cjs
pm2 save && pm2 startup
```

**Docker** (run only one profile per Discord token):

```bash
docker compose --profile node up -d --build      # or --profile python
docker compose logs -f
```

Inside a container, `localhost` is the container itself. If the panel runs on the same host, use `PANEL_URL=http://host.docker.internal:3000` (the compose file maps it for Linux) or your public URL.

## Live status board (optional)

Set `STATUS_CHANNEL_ID` to a channel the bot can post in. It posts one embed and edits it every `STATUS_INTERVAL_SECONDS` (minimum 10), showing up to 25 servers. The message ID is saved in `data/` so restarts reuse the same message.

## Troubleshooting

| Symptom | Fix |
|---|---|
| Slash commands don't appear | Set `DISCORD_GUILD_ID` (instant) — global commands can take up to an hour. Make sure the invite used the `applications.commands` scope. |
| "You are not allowed to use this bot" | Add your user ID or a role ID you hold to the allow-lists, then restart. |
| "Could not reach the panel" | Check `PANEL_URL` from the machine/container running the bot (`curl $PANEL_URL/api/client -H "Authorization: Bearer $PANEL_API_KEY"`). |
| HTTP 401 / 403 from the panel | Use a **client** key (`ptlc_…`), not an application key (`ptla_…`), and make sure the account can access the server. |
| `/console` says server is offline / 502 | The server must be running to accept console commands. |
| Status board silent | Check the channel ID and that the bot has **Send Messages** and **Embed Links** there; errors print as `[status-board]` in the logs. |

## Adding your own command

- **Node:** drop a file in `node-bot/src/commands/` that default-exports `{ data, execute, autocomplete? }`, then `npm run deploy`. It is picked up automatically.
- **Python:** add an `@app_commands.command` method to `cogs/servers.py` (or a new cog and load it in `bot.py`), then restart.

Both API wrappers (`pterodactyl.js`, `ptero.py`) already expose `request()` for any other `/api/client` endpoint (files, schedules, startup variables, network allocations).
