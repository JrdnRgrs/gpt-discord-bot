'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { mkdtempSync, writeFileSync, rmSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { loadConfig } = require('../src/config');

const env = { DISCORD_TOKEN: 'test', OPENAI_API_KEY: 'test', personality_Frank: 'Hello' };

test('JSON overrides legacy personalities and uses current default models', () => {
  const c = loadConfig({ ...env, PERSONALITIES_FILE: join(__dirname, '../personalities.example.json') });
  assert.deepEqual(c.personalities.map(p => p.name), ['Jeff', 'Frank']);
  assert.equal(c.model, 'gpt-6-luna');
  assert.equal(c.ttsModel, 'gpt-realtime-2.1-mini');
  assert.equal(c.imageModel, 'gpt-image-2.6-flare');
  assert.equal(c.imageQuality, 'low');
  assert.equal(c.imageLimit, 10);
  assert.equal(c.imageEnabled, false);
});

test('legacy Pi config pairs thumbnails by name and applies a default budget for zero limits', () => {
  const c = loadConfig({
    CLIENT_TOKEN: 'test', OPENAI_API_KEY: 'test', ADMIN_ID: '123456789012345678',
    personality_Frank_thumbnail: 'https://example.org/f.png', personality_Frank: 'Hello',
    TOKEN_NUM: '0', TOKEN_RESET_TIME: '0', MSG_LIMIT: '100', REPLY_MODE: 'false', IS_IMG_ENABLED: 'true',
  });
  assert.deepEqual(c.personalities, [{ name: 'Frank', prompt: 'Hello', thumbnail: 'https://example.org/f.png' }]);
  assert.equal(c.tokenLimit, 20000);
  assert.equal(c.tokenResetMs, 3600000);
  assert.equal(c.historyTurns, 50);
  assert.equal(c.replyMode, false);
  assert.equal(c.imageEnabled, false);
  assert.deepEqual(c.adminIds, ['123456789012345678']);
});

test('shared cast is opt-in and only accepts configured characters', () => {
  assert.deepEqual(loadConfig(env).sharedCharacters, []);
  assert.deepEqual(loadConfig({ ...env, SHARED_CHARACTERS: ' Frank, BOB ', personality_Bob: 'Hi' }).sharedCharacters, ['frank', 'bob']);
  assert.throws(() => loadConfig({ ...env, SHARED_CHARACTERS: 'unknown' }), /SHARED_CHARACTERS/);
});

test('explicit values override legacy settings and permit zero history', () => {
  const c = loadConfig({ ...env, HISTORY_TURNS: '0', MSG_LIMIT: '10', TOKEN_LIMIT: '50', TOKEN_NUM: '10' });
  assert.equal(c.historyTurns, 0);
  assert.equal(c.tokenLimit, 50);
});

test('reject invalid settings, ambiguous personalities and missing credentials', () => {
  for (const [key, value] of Object.entries({
    DISCORD_TOKEN: '', OPENAI_API_KEY: '', TOKEN_LIMIT: '0', HISTORY_TURNS: '-1', TOKEN_RESET_MS: '5m',
    ADMIN_IDS: 'abc', REPLY_MODE: 'yes', CASE_MODE: 'none', DEFAULT_VOICE: 'rocket',
    personality_frank: 'duplicate', personality_all: 'reserved', personality_Frank: ' ',
    personality_Frank_thumbnail: 'file:///private',
  })) {
    assert.throws(() => loadConfig({ ...env, [key]: value }), /Missing|must|Unknown|Personality/, key);
  }
});

test('invalid JSON never prints private prompt data', t => {
  const dir = mkdtempSync(join(tmpdir(), 'bot-config-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'test.json');
  writeFileSync(file, '[private prompt]');
  assert.throws(() => loadConfig({ ...env, PERSONALITIES_FILE: file }), /^Error: PERSONALITIES_FILE contains invalid JSON$/);
});

test('profile parsing preserves nested quotes and gives explicit environment priority', t => {
  const { readProfile } = require('../src/config');
  const dir = mkdtempSync(join(tmpdir(), 'bot-profile-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'bot.env');
  writeFileSync(file, 'CLIENT_TOKEN=old\r\npersonality_Vin="Say ""hello"" and continue."\r\n');
  const profile = readProfile({ BOT_ENV_FILE: file, CLIENT_TOKEN: 'new' });
  assert.equal(profile.personality_Vin, 'Say ""hello"" and continue.');
  assert.equal(profile.CLIENT_TOKEN, 'new');
});

test('image quality and limit are validated', () => {
  const env = { DISCORD_TOKEN: 'a', OPENAI_API_KEY: 'b', personality_Bob: 'be Bob' };
  const c = loadConfig({ ...env, IMAGE_QUALITY: 'HIGH', IMAGE_LIMIT: '0' });
  assert.deepEqual([c.imageQuality, c.imageLimit], ['high', 0]);
  assert.throws(() => loadConfig({ ...env, IMAGE_QUALITY: 'best' }), /IMAGE_QUALITY/);
  assert.throws(() => loadConfig({ ...env, IMAGE_LIMIT: '-1' }), /IMAGE_LIMIT/);
});
