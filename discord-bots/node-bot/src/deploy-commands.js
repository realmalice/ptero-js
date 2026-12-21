import { assertConfig } from './config.js';
import { loadCommands } from './commands/index.js';
import { registerCommands } from './register.js';

assertConfig(['token', 'clientId']);

const result = await registerCommands(await loadCommands());
console.log(`Registered ${result.count} command(s) ${result.scope}: ${result.names.join(', ')}`);
