'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { commands, createCommands } = require('../src/commands');

function setup({ admin = true, readable = true, messages = [], config = {} } = {}) {
  const calls = [];
  const state = {
    isAdmin: () => admin,
    allowed: () => true,
    personas: () => [{ name: 'Ada', prompt: 'hidden' }],
    add: (...args) => calls.push(['add', ...args]),
    reset: (...args) => calls.push(['reset', ...args]),
    pause: (...args) => calls.push(['pause', ...args]),
    resetUsage: () => calls.push(['resetUsage']),
    usage: () => ({ user: 50, admin: 200, resetAt: 60000 }),
  };
  const ai = {
    speak: (text, voice) => { calls.push(['speak', text, voice]); return Buffer.from('wav'); },
    image: prompt => { calls.push(['image', prompt]); return Buffer.from('png'); },
  };
  const handle = createCommands({
    config: { ttsEnabled: true, defaultVoice: 'cedar', tokenLimit: 100, ...config }, state, ai,
  });
  const run = (commandName, options = {}) => handle({
    commandName, guildId: 'guild', client: { user: { id: 'bot' } },
    isChatInputCommand: () => true,
    options: { getString: key => options[key] ?? null },
    memberPermissions: { has: permission => readable && permission === 65536n },
    channel: { messages: { fetch: arg => {
      calls.push(['fetch', arg]);
      return typeof arg === 'string' ? messages.find(m => m.id === arg) : messages;
    } } },
    reply: payload => payload,
    deferReply: () => { calls.push(['defer']); },
    editReply: payload => payload,
  });
  return { run, calls, state, ai };
}

test('registration contains guild-only commands with required options first', () => {
  assert.equal(new Set(commands.map(c => c.name)).size, commands.length);
  for (const command of commands) {
    assert.deepEqual(command.contexts, [0]);
    const required = command.options.map(o => o.required);
    assert.deepEqual(required, required.toSorted().reverse());
  }
});

test('all mutations and paid media require a bot admin at execution', async () => {
  const { run, calls } = setup({ admin: false });
  for (const command of ['disable', 'enable', 'reset', 'add-personality', 'token-reset', 'image', 'tts', 'say', 'sample']) {
    const result = await run(command);
    assert.equal(result.flags, 64);
    assert.match(result.content, /admins/);
  }
  assert.deepEqual(calls, []);
  assert.equal((await run('personalities')).content, 'Ada');
  assert.doesNotMatch((await run('help')).content, /token-reset/);
});

test('reset names match exactly, ignoring case, and additions reject collisions', async () => {
  const { run, calls } = setup();
  for (const name of ['ada', 'all', '']) await run('add-personality', { name, prompt: 'prompt' });
  await run('add-personality', { name: 'Lin', prompt: 'hello' });
  for (const personality of ['adam', 'ADA', 'ALL']) await run('reset', { personality });
  assert.deepEqual(calls, [
    ['add', 'guild', { name: 'Lin', prompt: 'hello' }],
    ['reset', 'guild', 'Ada'], ['reset', 'guild', null],
  ]);
});

test('usage reports the shared limit and Discord reset timestamp', async () => {
  const { run } = setup();
  assert.match((await run('token-count')).content, /50 of 100.*<t:60:R>.*200/);
});

test('image is opt-in and generated only after deferral', async () => {
  const disabled = setup();
  await disabled.run('image');
  assert.deepEqual(disabled.calls, []);
  const { run, calls } = setup({ config: { imageEnabled: true } });
  const result = await run('image', { prompt: 'a tree' });
  assert.deepEqual(calls, [['defer'], ['image', 'a tree']]);
  assert.equal(result.files[0].name, 'image.png');
});

test('say reads only this bot’s recent replies, including embeds', async () => {
  const { run, calls } = setup({ messages: [
    { author: { id: 'other' }, content: 'ignore' },
    { author: { id: 'bot' }, content: 'audio', attachments: new Set(['a']) },
    { author: { id: 'bot' }, embeds: [{ description: 'hello' }], attachments: new Set() },
  ] });
  const result = await run('say');
  assert.deepEqual(calls, [['defer'], ['fetch', { limit: 100 }], ['speak', 'hello', 'cedar']]);
  assert.match(result.content, /AI-generated/);
  assert.equal(result.files[0].name, 'cedar.wav');
});

test('tts distinguishes numeric text from message IDs and enforces history permissions', async () => {
  const id = '123456789012345678';
  const { run, calls } = setup({ readable: false });
  await run('tts', { text_or_message_id: id });
  await run('tts', { text_or_message_id: '2026', speaker: 'ash' });
  await run('tts', { text_or_message_id: 'a'.repeat(1501) });
  assert.deepEqual(calls, [['defer'], ['defer'], ['speak', '2026', 'ash'], ['defer']]);

  const allowed = setup({ messages: [{ id, author: { id: 'someone' }, content: 'test' }] });
  await allowed.run('say', { message_id_or_num_back: id });
  await allowed.run('tts', { text_or_message_id: id });
  assert.deepEqual(allowed.calls, [
    ['defer'], ['fetch', id], ['defer'], ['fetch', id], ['speak', 'test', 'cedar'],
  ]);
});
