FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install --omit=dev
COPY src ./src
ENV NODE_ENV=production
# Registers slash commands, then starts the bot.
CMD ["sh", "-c", "node src/deploy-commands.js && node src/index.js"]
