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
    takeImage: () => true,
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

test('cast sees attributed exchanges in order, only in that room and only as quoted user input', async () => {
  const { receive, requests, state } = fixture({ sharedCharacters: ['bob', 'zoë'], historyTurns: 5 });
  await receive('ordinary chatter');
  await receive('Bob first');
  await receive('Zoë second', { author: { username: 'Ana', id: '2' } });
  await receive('Bob third');
  assert.equal(requests.length, 3);
  assert.deepEqual(requests[2].input.map(m => m.role), ['user', 'assistant', 'user', 'user']);
  assert.deepEqual(JSON.parse(requests[2].input[2].content), {
    addressedTo: 'Zoë', message: 'Ana: Zoë second', reply: 'Answer',
  });
  assert.equal(requests[2].input[3].content, 'Tom: Bob third');
  assert.doesNotMatch(requests[2].prompt, /Ana|second/);
  await receive('Zoë elsewhere', { channelId: 'elsewhere' });
  assert.equal(requests.at(-1).input.length, 1);
  state.reset('guild', 'BOB');
  await receive('Zoë again');
  assert.equal(requests.at(-1).input.length, 3);
  state.reset('guild', null);
  await receive('Bob again');
  assert.equal(requests.at(-1).input.length, 1);
});

test('cast bounds excerpts, omits image URLs and respects opt-out and zero history', async () => {
  const { receive, requests, config } = fixture({ sharedCharacters: ['bob', 'zoë'], historyTurns: 6 });
  await receive('Bob oldest');
  for (let i = 0; i < 4; i++) await receive('Bob ' + 'x'.repeat(500), {
    attachments: new Map([['1', { contentType: 'image/png', url: 'https://private.invalid' }]]),
  });
  await receive('Zoë');
  const { input } = requests.at(-1);
  assert.equal(input.length, 5);
  assert.equal(JSON.parse(input[0].content).message.length, 400);
  assert.doesNotMatch(JSON.stringify(input), /oldest|private/);
  const solo = fixture({ ...config, sharedCharacters: ['bob'] });
  await solo.receive('Bob');
  await solo.receive('Zoë');
  await solo.receive('Bob');
  assert.deepEqual(solo.requests.map(r => r.input.length), [1, 1, 3]);
  const off = fixture({ ...config, historyTurns: 0 });
  await off.receive('Bob');
  await off.receive('Zoë');
  assert.equal(off.requests.at(-1).input.length, 1);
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

function imageFixture(edit, overrides) {
  const f = fixture({ imageEnabled: true, ...overrides });
  const drawn = [];
  f.ai.chat = async request => {
    f.requests.push(request);
    return { text: '', tokens: 1, image: { prompt: 'a cat', edit, caption: 'On it' } };
  };
  f.ai.image = async (...args) => { drawn.push(args); return Buffer.from('png'); };
  return { ...f, drawn };
}
const photo = url => new Map([['1', { contentType: 'image/png', url }]]);

test('posts requested pictures after the caption and edits the picture being replied to', async () => {
  const { receive, requests, sent, drawn } = imageFixture(true);
  await receive('Bob draw a cat');
  assert.deepEqual(drawn, [['a cat', []]]);
  assert.equal(requests[0].allowImage, true);
  assert.equal(sent[0].content, 'On it');
  assert.equal(sent[1].files[0].name, 'image.png');
  assert.deepEqual(sent[1].allowedMentions, { parse: [], repliedUser: false });
  await receive('put him in a boat', {
    reference: { messageId: '2', channelId: 'room' },
    fetchReference: async () => ({ attachments: photo('https://example.org/cat.png') }),
  });
  assert.deepEqual(drawn[1], ['a cat', ['https://example.org/cat.png']]);
  assert.match(requests[1].input[1].content, /posted an image: a cat/);
  assert.equal(requests[1].input[2].content[1].image_url, 'https://example.org/cat.png');
});

test('attached pictures win, and unavailable or cross-channel references are ignored', async () => {
  const { receive, drawn } = imageFixture(true);
  const fetchReference = async () => { throw new Error('deleted'); };
  await receive('Bob boat', { attachments: photo('https://example.org/me.png'), reference: { messageId: 'x', channelId: 'room' }, fetchReference });
  await receive('Bob boat', { reference: { messageId: 'x', channelId: 'room' }, fetchReference });
  await receive('Bob boat', { reference: { messageId: 'x', channelId: 'secret' },
    fetchReference: async () => ({ attachments: photo('https://example.org/secret.png') }) });
  assert.deepEqual(drawn.map(d => d[1]), [['https://example.org/me.png'], [], []]);
});

test('image limit, provider failure and reset never post a picture', async () => {
  const { receive, sent, drawn, ai, state } = imageFixture(false);
  state.takeImage = () => false;
  await receive('Bob draw');
  assert.equal(drawn.length, 0);
  assert.match(sent.at(-1).content, /image limit/);
  state.takeImage = () => true;
  ai.image = async () => { throw new Error('refused'); };
  await receive('Bob draw');
  assert.match(sent.at(-1).content, /Could not make that image/);
  ai.image = async () => { state.reset('guild'); return Buffer.from('late'); };
  await receive('Bob draw');
  assert.equal(sent.at(-1).content, 'On it');
  assert.ok(sent.every(m => !m.files));
});
