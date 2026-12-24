'use strict';

function createDiscord(config, request = fetch) {
  async function call(path, body) {
    const response = await request('https://discord.com/api/v10/' + path, {
      method: body ? 'PUT' : 'GET',
      headers: {
        Authorization: 'Bot ' + config.discordToken,
        'Content-Type': 'application/json',
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw Object.assign(new Error('Discord request failed'), { status: response.status });
    }
    return response.json();
  }

  async function check() {
    const app = await call('oauth2/applications/@me');
    if (!app.id || (config.applicationId && app.id !== config.applicationId)) {
      throw Object.assign(new Error('Application ID mismatch'), { code: 'APPLICATION_ID_MISMATCH' });
    }
    return app;
  }

  async function deploy(commands) {
    const app = await check();
    const scope = config.guildId ? '/guilds/' + config.guildId : '';
    const body = scope ? commands.map(({ contexts, ...cmd }) => cmd) : commands;
    return call('applications/' + app.id + scope + '/commands', body);
  }

  return { check, deploy };
}

module.exports = { createDiscord };
