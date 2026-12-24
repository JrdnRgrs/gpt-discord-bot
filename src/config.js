'use strict';

const { readFileSync } = require('node:fs');
const { parseEnv } = require('node:util');

// Parse data without putting credentials or untrusted Node flags into process.env.
function readProfile(env = process.env) {
  let source;
  try {
    source = readFileSync(env.BOT_ENV_FILE || '.env', 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT' && !env.BOT_ENV_FILE) return env;
    throw new Error('Cannot read bot env file');
  }
  const profile = parseEnv(source);
  // Older dotenv kept interior quotes in single-line prompts. Node stops at
  // the first matching quote, silently losing the rest of some characters.
  for (const line of source.split(/\r?\n/)) {
    const match = /^\s*(personality_[\w-]+)\s*=\s*(["'])(.*)\2\s*$/.exec(line);
    if (match) profile[match[1]] = match[2] === '"' ? match[3].replaceAll('\\n', '\n') : match[3];
  }
  return { ...profile, ...env };
}

const VOICES = ['alloy', 'ash', 'ballad', 'coral', 'echo', 'sage', 'shimmer', 'verse', 'marin', 'cedar'];

function isValidName(name) {
  return typeof name === 'string' && /^[\p{L}\p{N}_-]{1,32}$/u.test(name) && name.toLowerCase() !== 'all';
}

function loadPersonalities(env) {
  let entries;
  if (env.PERSONALITIES_FILE) {
    // JSON parser errors may include private prompt text. Keep them out of logs.
    try {
      entries = JSON.parse(readFileSync(env.PERSONALITIES_FILE, 'utf8').replace(/^\uFEFF/, ''));
    } catch (error) {
      throw new Error(error instanceof SyntaxError
        ? 'PERSONALITIES_FILE contains invalid JSON'
        : 'Cannot read PERSONALITIES_FILE');
    }
  } else {
    entries = Object.keys(env)
      .filter(key => key.startsWith('personality_') && !key.endsWith('_thumbnail'))
      .map(key => ({
        name: key.slice('personality_'.length),
        prompt: env[key],
        thumbnail: env[key + '_thumbnail'] || undefined,
      }));
  }

  if (!Array.isArray(entries) || !entries.length) {
    throw new Error('Provide a nonempty array in PERSONALITIES_FILE or set personality_NAME');
  }
  const names = new Set();
  return entries.map((entry, index) => {
    const { name, prompt, thumbnail } = entry ?? {};
    const label = 'Personality #' + (index + 1);
    if (!isValidName(name) || names.has(name.toLowerCase())) {
      throw new Error(label + ' needs a unique name (1–32 letters, digits, underscores or hyphens, excluding "all")');
    }
    names.add(name.toLowerCase());
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 32000) {
      throw new Error(label + ' needs a nonempty prompt of up to 32000 characters');
    }
    if (thumbnail !== undefined && (typeof thumbnail !== 'string' || !URL.canParse(thumbnail)
        || !['http:', 'https:'].includes(new URL(thumbnail).protocol))) {
      throw new Error(label + ' needs an HTTP(S) thumbnail URL');
    }
    return { name, prompt: prompt.trim(), thumbnail };
  });
}

function loadConfig(env = readProfile()) {
  const required = (key, legacy) => {
    const value = (env[key] ?? (legacy && env[legacy]))?.trim();
    if (!value || value === 'DISCORD_BOT_TOKEN' || value === key) throw new Error('Missing ' + key);
    return value;
  };
  const bool = (key, fallback) => {
    const value = env[key]?.trim().toLowerCase();
    if (!value) return fallback;
    if (value !== 'true' && value !== 'false') throw new Error(key + ' must be true or false');
    return value === 'true';
  };
  const integer = (key, fallback, min, max, legacy) => {
    const value = (env[key] ?? (legacy && env[legacy]))?.trim();
    // Legacy zero disabled the budget. Migrate it to the bounded default.
    if (!value || (!env[key] && legacy && value === '0')) return fallback;
    if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > max) {
      throw new Error(key + ' must be an integer from ' + min + ' to ' + max);
    }
    return Number(value);
  };
  const id = (key, value) => {
    if (!/^\d{17,20}$/.test(value)) throw new Error(key + ' must contain Discord IDs');
    return value;
  };

  const applicationId = (env.APPLICATION_ID ?? env.CLIENT_ID)?.trim();
  const guildId = env.GUILD_ID?.trim();
  const adminIds = (env.ADMIN_IDS ?? env.ADMIN_ID ?? '').split(',').map(s => s.trim()).filter(Boolean);
  const caseMode = env.CASE_MODE?.trim().toLowerCase() || '';
  if (!['', 'upper', 'lower'].includes(caseMode)) throw new Error('CASE_MODE must be upper, lower or empty');
  const defaultVoice = env.DEFAULT_VOICE?.trim() || 'alloy';
  if (!VOICES.includes(defaultVoice)) throw new Error('Unknown DEFAULT_VOICE. Choose ' + VOICES.join(', '));

  const imageQuality = env.IMAGE_QUALITY?.trim().toLowerCase() || 'low';
  if (!['low', 'medium', 'high', 'auto'].includes(imageQuality)) {
    throw new Error('IMAGE_QUALITY must be low, medium, high or auto');
  }

  const personalities = loadPersonalities(env);
  const sharedCharacters = (env.SHARED_CHARACTERS ?? '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean);
  if (sharedCharacters.some(name => !personalities.some(p => p.name.toLowerCase() === name))) {
    throw new Error('SHARED_CHARACTERS must contain only configured character names');
  }
  return {
    discordToken: required('DISCORD_TOKEN', 'CLIENT_TOKEN'),
    openaiApiKey: required('OPENAI_API_KEY'),
    applicationId: applicationId ? id('APPLICATION_ID', applicationId) : undefined,
    guildId: guildId ? id('GUILD_ID', guildId) : undefined,
    adminIds: adminIds.map(value => id('ADMIN_IDS', value)),
    model: env.OPENAI_MODEL?.trim() || 'gpt-6-luna',
    maxOutputTokens: integer('MAX_OUTPUT_TOKENS', 1000, 16, 128000),
    historyTurns: env.HISTORY_TURNS?.trim()
      ? integer('HISTORY_TURNS', 5, 0, 500)
      : Math.floor(integer('MSG_LIMIT', 10, 0, 1000) / 2),
    tokenLimit: integer('TOKEN_LIMIT', 20000, 1, Number.MAX_SAFE_INTEGER, 'TOKEN_NUM'),
    tokenResetMs: integer('TOKEN_RESET_MS', 3600000, 1, Number.MAX_SAFE_INTEGER, 'TOKEN_RESET_TIME'),
    replyMode: bool('REPLY_MODE', true),
    embedResponse: bool('EMBED_RESPONSE', false),
    disabledReplies: bool('DISABLED_REPLIES', true),
    botReplies: bool('BOT_REPLIES', false),
    caseMode,
    imageEnabled: bool('IMAGE_ENABLED', false),
    imageModel: env.IMAGE_MODEL?.trim() || 'gpt-image-2.6-flare',
    imageQuality,
    imageLimit: integer('IMAGE_LIMIT', 10, 0, 10000),
    ttsEnabled: bool('TTS_ENABLED', true),
    ttsModel: env.TTS_MODEL?.trim() || 'gpt-realtime-2.1-mini',
    defaultVoice,
    personalities, sharedCharacters,
  };
}

module.exports = { readProfile, loadConfig, VOICES, isValidName };
