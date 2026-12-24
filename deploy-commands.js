'use strict';

const { loadConfig } = require('./src/config');
const { commands } = require('./src/commands');
const { createDiscord } = require('./src/discord');

async function main() {
  if (process.argv.length > 2) {
    console.error('Set BOT_ENV_FILE and run npm run deploy without trailing arguments.');
    process.exitCode = 1;
    return;
  }
  const config = loadConfig();
  const deployed = await createDiscord(config).deploy(commands);
  console.log('Registered', deployed.length, 'commands for', config.guildId || 'global scope');
}

main().catch(error => {
  console.error('Registration failed', error.status ?? error.code ?? error.message);
  process.exitCode = 1;
});
