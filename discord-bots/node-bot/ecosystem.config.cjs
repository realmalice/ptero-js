// pm2 start ecosystem.config.cjs   (same process manager ptero-js uses)
module.exports = {
  apps: [
    {
      name: 'ptero-discord-node',
      script: 'src/index.js',
      cwd: __dirname,
      autorestart: true,
      max_restarts: 20,
      restart_delay: 5000,
      env: { NODE_ENV: 'production' },
    },
  ],
};
