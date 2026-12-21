import { readdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const dir = path.dirname(fileURLToPath(import.meta.url));

/** Loads every non-underscore .js file in this folder as a command module. */
export async function loadCommands() {
  const commands = new Map();
  for (const file of readdirSync(dir)) {
    if (!file.endsWith('.js') || file.startsWith('_') || file === 'index.js') continue;
    const mod = (await import(pathToFileURL(path.join(dir, file)).href)).default;
    if (!mod?.data || !mod?.execute) {
      console.warn(`Skipping ${file}: missing "data" or "execute"`);
      continue;
    }
    commands.set(mod.data.name, mod);
  }
  return commands;
}
