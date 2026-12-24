'use strict';

function createState(config, now = Date.now) {
  const admins = new Set(config.adminIds);
  const paused = new Set();
  const additions = new Map();
  const resetListeners = new Set();
  let userQueue = Promise.resolve();
  let counters;
  let images;

  function isAdmin(event) {
    return admins.has(event.user?.id ?? event.author?.id);
  }

  function allowed(event) {
    return isAdmin(event) || !paused.has(event.guildId);
  }

  function pause(guildId, value) {
    if (value) paused.add(guildId);
    else paused.delete(guildId);
  }

  function personas(guildId) {
    return config.personalities.concat(additions.get(guildId) ?? []);
  }

  function add(guildId, persona) {
    if (!additions.has(guildId)) additions.set(guildId, []);
    additions.get(guildId).push(persona);
  }

  function reset(guildId, name = null) {
    const remaining = name && additions.get(guildId)?.filter(p => p.name.toLowerCase() !== name.toLowerCase());
    if (remaining?.length) additions.set(guildId, remaining);
    else additions.delete(guildId);
    for (const notify of resetListeners) notify(guildId, name);
  }

  function resetUsage() {
    counters = { user: 0, admin: 0, resetAt: now() + config.tokenResetMs };
    images = 0;
  }
  resetUsage();

  function rollWindow() {
    const elapsed = now() - counters.resetAt;
    if (elapsed < 0) return;
    const periods = 1 + Math.floor(elapsed / config.tokenResetMs);
    counters = { user: 0, admin: 0, resetAt: counters.resetAt + periods * config.tokenResetMs };
    images = 0;
  }

  async function generateChat(event, generate, admin) {
    // Recheck after waiting. A moderator may have paused the server in the meantime.
    if (!allowed(event)) throw Object.assign(new Error('Bot paused'), { code: 'PAUSED' });
    rollWindow();
    if (!admin && counters.user >= config.tokenLimit) {
      throw Object.assign(new Error('Chat token limit reached'), { code: 'TOKEN_LIMIT' });
    }

    const result = await generate();
    // Charge the window in which usage becomes known, including calls crossing a reset.
    rollWindow();
    if (!Number.isSafeInteger(result.tokens) || result.tokens <= 0) {
      if (!admin) counters.user = config.tokenLimit;
      throw new Error('Missing chat token usage');
    }
    counters[admin ? 'admin' : 'user'] += result.tokens;
    return result;
  }

  function runChat(event, generate) {
    if (isAdmin(event)) return generateChat(event, generate, true);
    // Only one user request may cross the shared threshold. Return failures to
    // their caller while keeping the queue available for the next request.
    const task = userQueue.then(() => generateChat(event, generate, false));
    userQueue = task.then(() => {}, () => {});
    return task;
  }

  // Count attempts, including failures, so retries cannot run up the bill.
  function takeImage(event) {
    if (isAdmin(event)) return true;
    rollWindow();
    if (images >= config.imageLimit) return false;
    images++;
    return true;
  }

  return {
    takeImage, isAdmin, allowed, pause, personas, add, reset, resetUsage, runChat,
    onReset(listener) { resetListeners.add(listener); },
    usage() {
      rollWindow();
      return { ...counters };
    },
  };
}

module.exports = { createState };
