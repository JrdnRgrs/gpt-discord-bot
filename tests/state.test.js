'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createState } = require('../src/state');

const user = { guildId: 'a', author: { id: 'user' } };
const admin = { guildId: 'a', user: { id: 'owner' } };
const elsewhere = { guildId: 'b', author: { id: 'another' } };
const reply = tokens => async () => ({ text: 'response', tokens });

function fixture() {
  let time = 0;
  const state = createState({
    adminIds: ['owner'], personalities: [{ name: 'Bot', prompt: 'hello' }],
    tokenResetMs: 1000, tokenLimit: 100,
  }, () => time);
  return { state, advance(ms) { time += ms; } };
}

test('only configured IDs bypass the guild pause for messages and commands', async () => {
  const { state } = fixture();
  state.pause('a', true);
  assert.equal(state.allowed(admin), true);
  assert.equal(state.isAdmin({ author: admin.user }), true);
  assert.equal(state.allowed({ ...user, memberPermissions: { has: () => true } }), false);
  assert.equal(state.allowed(elsewhere), true);
  await assert.rejects(state.runChat(user, reply(10)), { code: 'PAUSED' });
  state.pause('a', false);
  assert.equal(state.allowed(user), true);
});

test('temporary personalities and reset events are scoped by guild', () => {
  const { state } = fixture();
  const events = [];
  state.onReset((guild, name) => events.push([guild, name]));
  state.add('a', { name: 'Alice' });
  state.add('a', { name: 'Bob' });
  state.add('b', { name: 'Alice' });
  state.reset('a', 'alice');
  assert.deepEqual(state.personas('a').map(p => p.name), ['Bot', 'Bob']);
  state.reset('a', null);
  assert.deepEqual(state.personas('a').map(p => p.name), ['Bot']);
  assert.deepEqual(state.personas('b').map(p => p.name), ['Bot', 'Alice']);
  assert.deepEqual(events, [['a', 'alice'], ['a', null]]);
});

test('fixed windows roll over both counters at the boundary and across skipped periods', async () => {
  const { state, advance } = fixture();
  await state.runChat(user, reply(100));
  await state.runChat(admin, reply(201));
  advance(999);
  await assert.rejects(state.runChat(elsewhere, reply(1)), { code: 'TOKEN_LIMIT' });
  assert.deepEqual(state.usage(), { admin: 201, user: 100, resetAt: 1000 });
  advance(1);
  assert.deepEqual(state.usage(), { admin: 0, user: 0, resetAt: 2000 });
  await state.runChat(elsewhere, reply(20));
  advance(3350);
  assert.deepEqual(state.usage(), { admin: 0, user: 0, resetAt: 5000 });
});

test('concurrent calls cannot bypass the shared budget, admins proceed independently', async () => {
  const { state } = fixture();
  const gate = Promise.withResolvers();
  const first = state.runChat(user, () => gate.promise);
  let called = false;
  const second = state.runChat(elsewhere, () => { called = true; return reply(1)(); });
  await state.runChat(admin, reply(77));
  gate.resolve({ text: 'ok', tokens: 110 });
  await first;
  await assert.rejects(second, { code: 'TOKEN_LIMIT' });
  assert.equal(called, false);
  assert.deepEqual(state.usage(), { admin: 77, user: 110, resetAt: 1000 });
});

test('failed calls leave queue usable, and paused users are checked when dequeued', async () => {
  const { state } = fixture();
  await assert.rejects(state.runChat(user, async () => { throw new Error('offline'); }), /offline/);
  const queued = state.runChat(user, reply(10));
  state.pause('a', true);
  await assert.rejects(queued, { code: 'PAUSED' });
  await state.runChat(elsewhere, reply(50));
  assert.equal(state.usage().user, 50);
});

test('missing usage blocks more user calls until usage reset', async () => {
  const { state, advance } = fixture();
  await assert.rejects(state.runChat(user, reply(undefined)), /usage/);
  await assert.rejects(state.runChat(user, reply(1)), { code: 'TOKEN_LIMIT' });
  advance(250);
  state.resetUsage();
  await state.runChat(user, reply(12));
  assert.deepEqual(state.usage(), { admin: 0, user: 12, resetAt: 1250 });
});

test('commands reset real chat history and report usage without resetting it', async () => {
  const { createChat } = require('../src/chat');
  const { createCommands } = require('../src/commands');
  const { state } = fixture();
  const config = { historyTurns: 1, tokenLimit: 100 };
  const turns = [];
  const ai = { chat: async ({ input }) => {
    turns.push(input.length);
    return { text: 'ok', tokens: 10 };
  } };
  const chat = createChat({ config, state, ai });
  const command = createCommands({ config, state, ai });
  const message = {
    ...user, channelId: 'room', content: 'Bot?', attachments: new Map(),
    client: { user: { id: 'bot' } },
    channel: {
      sendTyping: async () => {},
      send: async () => ({ id: String(turns.length) }),
    },
  };
  const invoke = commandName => command({
    ...admin, commandName, isChatInputCommand: () => true, options: { getString: () => 'Bot' },
    reply: payload => payload.content,
  });
  await chat(message);
  await chat(message);
  await invoke('reset');
  await chat(message);
  assert.deepEqual(turns, [1, 3, 1]);
  assert.match(await invoke('token-count'), /users 30 of 100/);
});

test('image limit is shared by users, bypassed by admins and cleared by window or reset', () => {
  let time = 0;
  const state = createState({ adminIds: ['admin'], personalities: [], tokenLimit: 100, tokenResetMs: 1000, imageLimit: 1 }, () => time);
  const take = id => state.takeImage({ author: { id } });
  assert.deepEqual([take('a'), take('b'), take('admin')], [true, false, true]);
  time = 1000;
  assert.deepEqual([take('b'), take('a')], [true, false]);
  state.resetUsage();
  assert.equal(take('a'), true);
});
