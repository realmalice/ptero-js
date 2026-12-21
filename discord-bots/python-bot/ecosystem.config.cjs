// pm2 start ecosystem.config.cjs   (create the venv first: python3 -m venv .venv && .venv/bin/pip install -r requirements.txt)
module.exports = {
  apps: [
    {
      name: 'ptero-discord-python',
      script: 'bot.py',
      interpreter: './.venv/bin/python',
      cwd: __dirname,
      autorestart: true,
      max_restarts: 20,
      restart_delay: 5000,
    },
  ],
};
