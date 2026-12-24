'use strict';

const { loadConfig } = require('./src/config');
const { createDiscord } = require('./src/discord');
const { createAI } = require('./src/ai');
const { createState } = require('./src/state');
const { createChat } = require('./src/chat');
const { createCommands } = require('./src/commands');

function report(label, error) {
  console.error(label, error.status ?? error.cause?.code ?? error.code ?? error.name);
}

function wire(client, events, config, ai) {
  const context = { config, ai, state: createState(config) };
  function listen(event, handler) {
    client.on(event, item => {
      if (config.guildId && config.guildId !== item.guildId) return;
      return handler(item).catch(error => report(event, error));
    });
  }
  listen(events.MessageCreate, createChat(context));
  listen(events.InteractionCreate, createCommands(context));
  client.on(events.Error, error => report('Discord client error', error));
  client.on(events.ShardError, error => report('Discord shard error', error));
  client.once(events.ClientReady, bot => console.log('Discord connected as', bot.user.tag));
}

async function main(args) {
  let config;
  try {
    config = loadConfig();
  } catch (error) {
    console.error('Configuration error:', error.message);
    process.exitCode = 1;
    return;
  }
  console.log(config.personalities.length, 'personalities,', config.model, 'chat,',
    config.historyTurns, 'history turns,', config.tokenLimit, 'shared user tokens per window');
  if (!config.adminIds.length) console.warn('No ADMIN_IDS configured. Admin commands unavailable.');
  if (config.botReplies) console.warn('BOT_REPLIES enabled. Other bots can cause reply loops.');
  const ai = createAI(config);
  if (args.length === 1 && args[0] === '--check') return;
  if (args.length === 1 && args[0] === '--doctor') {
    const checks = { Discord: createDiscord(config).check(), 'OpenAI model': ai.check() };
    await Promise.all(Object.entries(checks).map(async ([name, pending]) => {
      try {
        await pending;
        console.log(name, 'OK');
      } catch (error) {
        report(name + ' check failed', error);
        process.exitCode = 1;
      }
    }));
    return;
  }
  if (args.length) throw new Error('Unexpected arguments');

  const { Client, Events, GatewayIntentBits: intents } = require('discord.js');
  const client = new Client({
    intents: [intents.Guilds, intents.GuildMessages, intents.MessageContent],
    allowedMentions: { parse: [], repliedUser: false },
  });
  wire(client, Events, config, ai);
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => client.destroy());
  }
  await client.login(config.discordToken);
}

if (require.main === module) {
  main(process.argv.slice(2)).catch(error => {
    report('Startup failed', error);
    process.exitCode = 1;
  });
}

module.exports = { wire };
