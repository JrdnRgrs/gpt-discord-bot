'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createChat, splitMessage } = require('../src/chat');

function fixture(overrides = {}) {
  const requests = [];
  const sent = [];
  const config = { historyTurns: 1, replyMode: true, disabledReplies: true, ...overrides };
  const ai = {
    async chat(request) {
      requests.push(request);
      return { text: 'Answer', tokens: 12 };
    },
  };
  const state = {
    personas: () => [{ name: 'Bob', prompt: 'be Bob' }, { name: 'Zoë', prompt: 'be Zoë', thumbnail: 'https://example.org/a.png' }],
    onReset(callback) { this.reset = callback; },
    allowed: () => true,
    runChat: (_, generate) => generate(),
  };
  const send = method => async payload => ({ id: String(sent.push({ method, ...payload })) });
  const handle = createChat({ config, state, ai });
  const receive = (content, overrides = {}) => handle({
    guildId: 'guild',
    channelId: 'room',
    client: { user: { id: 'bot' } },
    author: { username: 'Tom', id: 'human' },
    channel: { sendTyping: async () => {}, send: send('send') },
    reply: send('reply'),
    attachments: new Map(),
    content,
    ...overrides,
  });
  return { receive, requests, sent, ai, state, config };
}

test('uses earliest whole name, ignores bots, never responds to itself', async () => {
  const { receive, requests, config } = fixture();
  await receive('Bobbing for apples with Zoëlla');
  await receive('Bob', { author: { bot: true, id: 'other' } });
  config.botReplies = true;
  await receive('Bob', { author: { bot: true, id: 'bot' } });
  await receive('Hi ZOË! Bob?', { author: { bot: true, id: 'other' } });
  assert.deepEqual(requests.map(r => r.prompt), ['be Zoë']);
});

test('isolates channels and personas, keeps only the last complete turn and tracks replies by ID', async () => {
  const { receive, requests, state } = fixture();
  await receive('Bob first');
  await receive('Zoë first');
  await receive('Bob elsewhere', { channelId: 'other' });
  await receive('follow', { channelId: 'other', reference: { messageId: '1' } });
  await receive('follow', { reference: { messageId: '1' } });
  await receive('Bob third', { reference: { messageId: '2' } });
  assert.deepEqual(requests.map(r => r.input.length), [1, 1, 1, 3, 3]);
  assert.equal(requests[3].prompt, 'be Bob');
  assert.deepEqual(requests[4].input.map(m => m.content), ['follow', 'Answer', 'Bob third']);
  state.reset('guild', 'bob');
  await receive('follow', { reference: { messageId: '1' } });
  await receive('Bob again');
  await receive('Zoë again');
  assert.deepEqual(requests.slice(5).map(r => r.input.length), [1, 3]);
});

test('sends supported images on the current turn only, including image-only replies', async () => {
  const { receive, requests } = fixture();
  const attachments = new Map([
    ['1', { contentType: 'image/jpeg', url: 'https://example.org/image.jpg' }],
    ['2', { contentType: 'text/plain', url: 'https://example.org/text' }],
  ]);
  await receive('Bob?', { attachments });
  await receive('', { attachments, reference: { messageId: '1' } });
  const image = { type: 'input_image', image_url: 'https://example.org/image.jpg', detail: 'auto' };
  assert.deepEqual(requests[0].input[0].content, [{ type: 'input_text', text: 'Bob?' }, image]);
  assert.deepEqual(requests[1].input[2].content, [image]);
  assert.equal(requests[1].input[0].content, 'Bob? [1 image(s) attached]');
});

test('splits without breaking emoji or losing unspaced text', () => {
  const text = 'x'.repeat(1999) + '😃' + 'a'.repeat(4500) + ' tail';
  const chunks = [...splitMessage(text)];
  assert.equal(chunks.join(''), text);
  assert.ok(chunks.every(chunk => chunk.length <= 2000 && chunk.isWellFormed()));
});

test('replies only on the first chunk, suppresses mentions, follows up on any embed chunk', async () => {
  const { receive, sent, ai, requests } = fixture({ embedResponse: true, caseMode: 'upper', historyTurns: 0 });
  const original = ai.chat;
  ai.chat = async () => ({ text: 'a'.repeat(2001) });
  await receive('Zoë');
  assert.deepEqual(sent.map(s => s.method), ['reply', 'send']);
  assert.deepEqual(sent[0].allowedMentions, { parse: [], repliedUser: false });
  assert.equal(sent[0].embeds[0].thumbnail.url, 'https://example.org/a.png');
  assert.equal(sent[1].embeds[0].description, 'A');
  assert.equal(sent[1].embeds[0].title, undefined);
  ai.chat = original;
  await receive('more', { reference: { messageId: '2' } });
  assert.equal(requests[0].input.length, 1);
});

test('serializes concurrent turns without blocking unrelated conversations', async () => {
  const { receive, requests, ai } = fixture();
  const gate = Promise.withResolvers();
  const original = ai.chat;
  ai.chat = async request => {
    if (request.input.at(-1).content === 'Bob first') await gate.promise;
    return original(request);
  };
  const first = receive('Bob first');
  const second = receive('Bob second');
  await receive('Zoë jumps ahead');
  assert.equal(requests.length, 1);
  gate.resolve();
  await Promise.all([first, second]);
  assert.equal(requests[2].input[0].content, 'Bob first');
});

test('reset invalidates in-flight and queued messages', async () => {
  const { receive, sent, ai, state } = fixture();
  const started = Promise.withResolvers();
  const result = Promise.withResolvers();
  ai.chat = () => {
    started.resolve();
    return result.promise;
  };
  const first = receive('Bob first');
  const second = receive('Bob second');
  await started.promise;
  state.reset('guild', null);
  result.resolve({ text: 'stale' });
  await Promise.all([first, second]);
  assert.equal(sent.length, 0);
});

test('pause and quota checks do not leak errors or save failed turns', async () => {
  const { receive, sent, requests, state } = fixture({ replyMode: false });
  state.allowed = () => false;
  await receive('Bob hey');
  assert.match(sent[0].content, /disabled/);
  state.allowed = () => true;
  const original = state.runChat;
  state.runChat = async () => { throw Object.assign(new Error('secret'), { code: 'TOKEN_LIMIT' }); };
  await receive('Bob test');
  assert.match(sent[1].content, /token limit/);
  assert.doesNotMatch(sent[1].content, /secret/);
  state.runChat = original;
  await receive('Bob try again');
  assert.deepEqual(requests.map(r => r.input.length), [1]);
  assert.equal(sent[2].method, 'send');
});

test('a failed Discord send leaves no history and does not block the next turn', async () => {
  const { receive, requests, sent } = fixture();
  const first = receive('Bob first', { reply: async () => { throw new Error('Cannot send'); } });
  const second = receive('Bob second');
  await assert.rejects(first, /Cannot send/);
  await second;
  assert.equal(sent.length, 1);
  assert.deepEqual(requests[1].input, [{ role: 'user', content: 'Bob second' }]);
});

test('longest name wins when a shorter name matches before a hyphen', async () => {
  const { receive, requests, state } = fixture();
  state.personas = () => [{ name: 'bot', prompt: 'short' }, { name: 'bot-two', prompt: 'long' }];
  await receive('Hey bot-two, ask bot');
  assert.equal(requests[0].prompt, 'long');
});
