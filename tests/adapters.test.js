'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createAI } = require('../src/ai');
const { createDiscord } = require('../src/discord');
const { commands } = require('../src/commands');
const { wire } = require('../index');
const { loadConfig } = require('../src/config');

const config = loadConfig({
  DISCORD_TOKEN: 'fake-discord', OPENAI_API_KEY: 'fake-ai', personality_Jeff: 'Be Jeff',
  GUILD_ID: '111111111111111111',
});

test('Responses uses instructions, text and image input, avoids remote state and reads total usage', async () => {
  const input = [{ role: 'user', content: [{ type: 'input_image', image_url: 'https://example.org/a.png' }] }];
  const ai = createAI(config, async (url, init) => {
    assert.equal(url, 'https://api.openai.com/v1/responses');
    assert.equal(init.headers.Authorization, 'Bearer fake-ai');
    assert.deepEqual(JSON.parse(init.body), {
      model: config.model, input, instructions: 'Be Jeff', store: false,
      max_output_tokens: 1000, reasoning: { effort: 'none' },
    });
    return Response.json({
      output: [{ type: 'reasoning' }, { type: 'message', content: [{ type: 'output_text', text: 'ok' }] }],
      usage: { total_tokens: 45 },
    });
  });
  assert.deepEqual(await ai.chat({ prompt: 'Be Jeff', input }), { text: 'ok', tokens: 45 });
});

test('image endpoint returns a buffer and provider errors do not echo response bodies', async () => {
  const ai = createAI(config, async (url, init) => {
    assert.ok(url.endsWith('/images/generations'));
    assert.equal(JSON.parse(init.body).output_format, 'png');
    return Response.json({ data: [{ b64_json: 'YQ==' }] });
  });
  assert.deepEqual(await ai.image('cat'), Buffer.from('a'));
  const denied = createAI(config, async () => new Response('private data', { status: 401 }));
  await assert.rejects(denied.check(), { status: 401, message: 'OpenAI request failed' });
});

test('registration discovers app, respects scope, and never overwrites mismatched application', async () => {
  const puts = [];
  async function request(url, init) {
    assert.equal(init.headers.Authorization, 'Bot fake-discord');
    if (init.method === 'GET') return Response.json({ id: 'app' });
    assert.equal(init.method, 'PUT');
    puts.push({ url, body: JSON.parse(init.body) });
    return Response.json([]);
  }
  await assert.rejects(createDiscord({ ...config, applicationId: 'other' }, request).deploy(commands));
  assert.equal(puts.length, 0);
  await createDiscord(config, request).deploy(commands);
  await createDiscord({ ...config, guildId: undefined }, request).deploy(commands);
  assert.ok(puts[0].url.endsWith('/applications/app/guilds/' + config.guildId + '/commands'));
  assert.ok(puts[0].body.every(c => !('contexts' in c)));
  assert.ok(puts[1].url.endsWith('/applications/app/commands'));
  assert.deepEqual(puts[1].body, commands);
});

test('gateway filters both events by guild and connects real chat, state and commands', async () => {
  const handlers = {};
  const client = { on(event, fn) { handlers[event] = fn; }, once() {}, user: { id: 'bot' } };
  const events = { MessageCreate: 'message', InteractionCreate: 'command' };
  const replies = [];
  const reply = async payload => ({ id: String(replies.push(payload.content)) });
  wire(client, events, config, { chat: async () => ({ text: 'hey', tokens: 80 }) });
  const message = { content: 'Jeff', client, reply, author: { id: 'user' }, channelId: 'one',
    attachments: new Map(), channel: { sendTyping: async () => {} } };
  const command = { isChatInputCommand: () => true, user: message.author, commandName: 'token-count', reply };
  await handlers.message({ ...message, guildId: 'other' });
  await handlers.command({ ...command, guildId: 'other' });
  assert.deepEqual(replies, []);
  await handlers.message({ ...message, guildId: config.guildId });
  await handlers.command({ ...command, guildId: config.guildId });
  assert.equal(replies[0], 'hey');
  assert.match(replies[1], /users 80 of 20000/);
});

test('chat offers the image tool only when allowed and tolerates truncated arguments', async () => {
  let args = JSON.stringify({ prompt: ' a cat ', edit: false, caption: 'Cat time' });
  const bodies = [];
  const ai = createAI(config, async (url, init) => {
    bodies.push(JSON.parse(init.body));
    return Response.json({ output: [{ type: 'function_call', name: 'generate_image', arguments: args }], usage: { total_tokens: 9 } });
  });
  assert.deepEqual(await ai.chat({ prompt: 'p', input: [], allowImage: true }),
    { text: '', tokens: 9, image: { prompt: 'a cat', edit: false, caption: 'Cat time' } });
  assert.equal(bodies[0].tools[0].name, 'generate_image');
  args = '{"prompt":"a c';
  assert.deepEqual(await ai.chat({ prompt: 'p', input: [] }), { text: '', tokens: 9 });
  assert.equal(bodies[1].tools, undefined);
});

test('image edits send source URLs at the configured quality', async () => {
  const ai = createAI(config, async (url, init) => {
    assert.ok(url.endsWith('/images/edits'));
    const body = JSON.parse(init.body);
    assert.deepEqual(body.images, [{ image_url: 'https://example.org/a.png' }]);
    assert.equal(body.quality, 'low');
    return Response.json({ data: [{ b64_json: 'YQ==' }] });
  });
  assert.deepEqual(await ai.image('boat', ['https://example.org/a.png']), Buffer.from('a'));
});
