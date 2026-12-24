'use strict';

const { writeFileSync } = require('node:fs');
const { loadConfig } = require('./config');

try {
  const { personalities } = loadConfig();
  writeFileSync('personalities.json', JSON.stringify(personalities, null, 2) + '\n', {
    flag: 'wx', mode: 0o600,
  });
  console.log('Exported', personalities.length, 'personalities. Set PERSONALITIES_FILE after review.');
} catch (error) {
  console.error('Export failed:', error.code ?? error.message);
  process.exitCode = 1;
}
