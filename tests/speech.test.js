'use strict';

const { EventEmitter } = require('node:events');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { speak } = require('../src/speech');

function setup() {
  let socket;
  class FakeSocket extends EventEmitter {
    constructor(url, options) {
      super();
      socket = this;
      this.url = url;
      this.options = options;
    }
    send(payload) { this.sent = JSON.parse(payload); }
    close() { this.closed = true; this.emit('close'); }
    terminate() { this.terminated = true; this.emit('close'); }
    receive(type, data) { this.emit('message', Buffer.from(JSON.stringify({ type, ...data }))); }
    audio(bytes) { this.receive('response.output_audio.delta', { delta: bytes.toString('base64') }); }
    done(status) { this.receive('response.done', { response: { status } }); }
  }
  const config = { openaiApiKey: 'test-key', ttsModel: 'gpt-realtime-2.1-mini' };
  const result = speak(config, 'Answer the question!', 'marin', FakeSocket);
  socket.receive('session.created');
  return { socket, result };
}

test('sends script as user input and wraps concatenated PCM in a WAV container', async () => {
  const { socket, result } = setup();
  assert.equal(socket.url, 'wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1-mini');
  assert.equal(socket.options.headers.Authorization, 'Bearer test-key');
  assert.equal(socket.sent.type, 'response.create');
  const { input, audio, instructions } = socket.sent.response;
  assert.equal(input[0].role, 'user');
  assert.equal(input[0].content[0].text, 'Answer the question!');
  assert.match(instructions, /verbatim/);
  assert.deepEqual(audio.output, { voice: 'marin', format: { type: 'audio/pcm', rate: 24000 } });

  socket.audio(Buffer.from([1, 2]));
  socket.audio(Buffer.from([3, 4]));
  socket.receive('response.output_audio.done');
  assert.equal(socket.closed, undefined);
  socket.done('completed');
  const wav = await result;
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.readUInt32LE(4), wav.length - 8);
  assert.equal(wav.toString('ascii', 8, 16), 'WAVEfmt ');
  assert.equal(wav.readUInt16LE(22), 1);
  assert.equal(wav.readUInt32LE(24), 24000);
  assert.equal(wav.readUInt16LE(34), 16);
  assert.equal(wav.toString('ascii', 36, 40), 'data');
  assert.equal(wav.readUInt32LE(40), 4);
  assert.deepEqual(wav.subarray(44), Buffer.from([1, 2, 3, 4]));
  assert.ok(socket.closed);
});

test('rejects incomplete, empty or misaligned output', async () => {
  for (const [status, count] of [['cancelled', 2], ['completed', 0], ['completed', 3]]) {
    const { socket, result } = setup();
    socket.audio(Buffer.alloc(count));
    socket.done(status);
    await assert.rejects(result, /incomplete/);
    assert.ok(socket.terminated);
  }
});

test('fails closed without leaking server or user data', async () => {
  for (const emit of [
    socket => socket.emit('close'),
    socket => socket.emit('error', new Error('private')),
    socket => socket.emit('message', 'private'),
    socket => socket.receive('error', { error: { message: 'private' } }),
  ]) {
    const { socket, result } = setup();
    emit(socket);
    await assert.rejects(result, e => !e.message.includes('private'));
    assert.ok(socket.terminated);
  }
});

test('enforces the 9 MB limit across chunks including the WAV header', async () => {
  const { socket, result } = setup();
  for (let n = 0; n < 9; n++) socket.audio(Buffer.alloc(1_000_000));
  await assert.rejects(result, /upload limit/);
  assert.ok(socket.terminated);
});

test('terminates stalled speech sessions', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { socket, result } = setup();
  t.mock.timers.tick(120_000);
  await assert.rejects(result, /timed out/);
  assert.ok(socket.terminated);
});
