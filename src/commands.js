'use strict';

const { VOICES, isValidName } = require('./config');

// Discord REST constants. Keep command deployment independent of the gateway client.
const GUILD = 0;
const STRING = 3;
const EPHEMERAL = 64;
const READ_MESSAGE_HISTORY = 1n << 16n;
const adminCommands = new Set([
  'disable', 'enable', 'reset', 'add-personality', 'token-reset', 'image', 'tts', 'sample', 'say',
]);

function command(name, description, ...options) {
  return { name, description, contexts: [GUILD], options };
}

function string(name, description, required = true, max_length = 4000) {
  return { type: STRING, name, description, required, max_length };
}

function speaker(required = false) {
  return {
    ...string('speaker', 'AI voice', required),
    choices: VOICES.map(value => ({ name: value, value })),
  };
}

const commands = [
  command('help', 'Show available commands and how to chat.'),
  command('personalities', 'List personality names in this server.'),
  command('token-count', 'Check shared chat token usage.'),
  command('speakers', 'List AI voices.'),
  command('disable', 'Pause the bot for non-admins in this server.'),
  command('enable', 'Resume the bot in this server.'),
  command('reset', 'Clear server-wide memory and remove temporary personalities.',
    string('personality', 'One personality name or all', true, 32)),
  command('add-personality', 'Add a temporary personality to this server.',
    string('name', 'Use letters, numbers, underscores or hyphens', true, 32),
    string('prompt', 'Describe the personality and how it should respond')),
  command('token-reset', 'Reset shared chat token usage across all servers.'),
  command('image', 'Generate an image.', string('prompt', 'Describe the image')),
  command('tts', 'Read text or a message from this channel aloud.',
    string('text_or_message_id', 'Text or a Discord message ID', true, 1500), speaker()),
  command('say', 'Read a recent reply from this bot aloud.',
    string('message_id_or_num_back', 'Message ID or position from 1 to 100, newest first', false, 20),
    speaker()),
  command('sample', 'Generate a short voice preview.', speaker(true)),
];

function messageText(message) {
  return message.content?.trim() || message.embeds?.[0]?.description?.trim();
}

async function speechText(interaction, voice) {
  const { options, commandName, client, channel, memberPermissions } = interaction;
  if (commandName === 'sample') return `This is a sample of the ${voice} voice.`;

  const say = commandName === 'say';
  const value = say ? options.getString('message_id_or_num_back')?.trim() ?? '1'
    : options.getString('text_or_message_id', true).trim();
  const isId = /^\d{17,20}$/.test(value);
  if (!say && !isId) return value;

  // Reading as the bot must not grant the caller access to historical messages.
  if (!memberPermissions?.has(READ_MESSAGE_HISTORY)) return;
  if (isId) {
    const message = await channel.messages.fetch(value);
    if (!say || message.author.id === client.user.id) return messageText(message);
    return;
  }
  if (!/^(?:[1-9]\d?|100)$/.test(value)) return;
  const recent = await channel.messages.fetch({ limit: 100 });
  const replies = [...recent.values()].filter(message =>
    message.author.id === client.user.id && !message.attachments.size && messageText(message));
  const reply = replies[Number(value) - 1];
  return reply && messageText(reply);
}

async function generate(interaction, config, ai) {
  const { commandName, options } = interaction;
  const image = commandName === 'image';
  const finish = payload => interaction.editReply({ ...payload, allowedMentions: { parse: [] } });
  await interaction.deferReply();
  try {
    if (image) {
      const prompt = options.getString('prompt').trim();
      if (!prompt) return finish({ content: 'Provide an image prompt.' });
      const attachment = await ai.image(prompt);
      return finish({ files: [{ attachment, name: 'image.png' }] });
    }

    const voice = options.getString('speaker') ?? config.defaultVoice;
    if (!VOICES.includes(voice)) return finish({ content: 'Choose a voice from /speakers.' });
    const text = await speechText(interaction, voice);
    if (!text || text.length > 1500) {
      return finish({ content: text ? 'Speech is limited to 1500 characters.'
        : 'No readable message found. Check the ID or position and Read Message History permission.' });
    }
    const attachment = await ai.speak(text, voice);
    return finish({
      content: `AI-generated speech (${voice})`,
      files: [{ attachment, name: `${voice}.wav` }],
    });
  } catch (error) {
    console.error('Media command failed', commandName, error.status ?? error.name);
    return finish({ content: 'Could not generate media. Check the input and bot permissions.' });
  }
}

function createCommands({ config, state, ai }) {
  return async function handle(interaction) {
    if (!interaction.isChatInputCommand()) return;
    const { commandName, guildId, options } = interaction;
    const reply = content => interaction.reply({
      content, flags: EPHEMERAL, allowedMentions: { parse: [] },
    });

    if (!guildId) return reply('Use this command in a server.');
    const admin = state.isAdmin(interaction);
    if (adminCommands.has(commandName) && !admin) return reply('Only bot admins can do that.');
    if (!state.allowed(interaction)) return reply('The bot is paused.');

    switch (commandName) {
      case 'help': {
        const available = commands.filter(cmd => admin || !adminCommands.has(cmd.name));
        return reply([
          'Address a personality by name or reply to its message.',
          ...available.map(cmd => `/${cmd.name} — ${cmd.description}`),
        ].join('\n'));
      }
      case 'personalities': {
        const names = state.personas(guildId).map(p => p.name).join(', ');
        return reply(names.length <= 2000 ? names : names.slice(0, 1999) + '…');
      }
      case 'enable':
      case 'disable':
        state.pause(guildId, commandName === 'disable');
        return reply(commandName === 'disable' ? 'Paused for non-admins.' : 'Resumed.');
      case 'add-personality': {
        const name = options.getString('name').trim();
        const prompt = options.getString('prompt').trim();
        if (!isValidName(name) || !prompt) return reply('Provide a valid name other than "all" and a prompt.');
        if (state.personas(guildId).some(p => p.name.toLowerCase() === name.toLowerCase())) {
          return reply('That personality already exists.');
        }
        state.add(guildId, { name, prompt });
        return reply(`Added ${name} until reset or restart.`);
      }
      case 'reset': {
        const name = options.getString('personality').trim().toLowerCase();
        const match = state.personas(guildId).find(p => p.name.toLowerCase() === name);
        if (name !== 'all' && !match) return reply('Unknown personality. Check /personalities.');
        state.reset(guildId, match?.name ?? null);
        return reply(`Reset ${match?.name ?? 'all personalities'} in this server.`);
      }
      case 'token-count': {
        const usage = state.usage();
        const limit = usage.resetAt ? ` of ${config.tokenLimit}, resets <t:${Math.ceil(usage.resetAt / 1000)}:R>` : '';
        return reply(`Shared chat tokens — users ${usage.user}${limit}, admins ${usage.admin}.`);
      }
      case 'token-reset':
        state.resetUsage();
        return reply('Reset shared chat token usage.');
      case 'speakers':
        return reply(`AI voices — ${VOICES.join(', ')}. Default voice — ${config.defaultVoice}.`);
      case 'image':
        if (!config.imageEnabled) return reply('Image generation is disabled.');
        return generate(interaction, config, ai);
      case 'tts':
      case 'say':
      case 'sample':
        if (!config.ttsEnabled) return reply('Speech generation is disabled.');
        return generate(interaction, config, ai);
      default:
        return reply('Unknown command. Check /help.');
    }
  };
}

module.exports = { commands, createCommands };
