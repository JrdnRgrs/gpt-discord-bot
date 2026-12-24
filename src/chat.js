'use strict';

const MAX_CONVERSATIONS = 500;
const MAX_REPLY_IDS = 2000;
const NO_MENTIONS = { parse: [], repliedUser: false };

function findPersona(text, personas) {
  let first;
  let position = Infinity;
  for (const persona of personas) {
    const name = persona.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(`(?<![\\p{L}\\p{M}\\p{N}_])${name}(?![\\p{L}\\p{M}\\p{N}_])`, 'iu');
    const index = text.search(pattern);
    if (index !== -1 && (index < position || (index === position && persona.name.length > first.name.length))) {
      first = persona;
      position = index;
    }
  }
  return first;
}

// Keep words together when practical. Discord limits are in UTF-16 code units.
function* splitMessage(text) {
  while (text.length > 2000) {
    let end = text.lastIndexOf('\n', 1999) + 1;
    if (end < 1000) end = text.lastIndexOf(' ', 1999) + 1;
    if (end < 1000) end = /[\uD800-\uDBFF]/.test(text[1999]) ? 1999 : 2000;
    yield text.slice(0, end);
    text = text.slice(end);
  }
  if (text) yield text;
}

function userTurn(message) {
  const images = [];
  for (const file of message.attachments.values()) {
    if (/^image\/(png|jpeg|webp)$/i.test(file.contentType)) {
      images.push({ type: 'input_image', image_url: file.url, detail: 'auto' });
      if (images.length === 4) break;
    }
  }
  // Signed CDN URLs expire. Keep only a marker for subsequent turns.
  const text = message.content.trim();
  const memory = images.length ? `${text} [${images.length} image(s) attached]`.trim() : text;
  const content = text && images.length ? [{ type: 'input_text', text }, ...images] : images;
  return { current: { role: 'user', content: images.length ? content : text }, memory };
}

function createChat({ config, state, ai }) {
  const conversations = new Map();
  const replies = new Map();

  state.onReset((guildId, name) => {
    for (const cache of [conversations, replies]) {
      for (const [id, entry] of cache) {
        if (entry.guildId === guildId && (!name || entry.name.toLowerCase() === name.toLowerCase())) {
          cache.delete(id);
        }
      }
    }
  });

  function send(message, payload, first = true) {
    const options = { ...payload, allowedMentions: NO_MENTIONS };
    return first && config.replyMode
      ? message.reply({ ...options, failIfNotExists: false })
      : message.channel.send(options);
  }

  async function respond(message, persona, conversation, key) {
    // Reset invalidates the old queue as well as the saved history.
    const current = () => conversations.get(key) === conversation;
    if (!current()) return;
    const turn = userTurn(message);
    if (!turn.memory) return;
    const input = [...conversation.history, turn.current];
    let text;
    try {
      const result = await state.runChat(message, () => {
        if (!current()) throw new Error('Conversation reset');
        message.channel.sendTyping().catch(() => {});
        return ai.chat({ prompt: persona.prompt, input });
      });
      text = result.text.trim();
      if (!text) throw new Error('Empty response');
    } catch (error) {
      if (!current()) return;
      if (error.code === 'PAUSED') {
        if (config.disabledReplies) await send(message, { content: 'The bot is disabled.' });
      } else if (error.code === 'TOKEN_LIMIT') {
        await send(message, { content: 'The token limit has been reached. Try again later.' });
      } else {
        console.error('Chat request failed', error.status ?? 'unknown status');
        await send(message, { content: 'Could not generate a reply. Try again later.' });
      }
      return;
    }

    const output = config.caseMode === 'upper' ? text.toUpperCase()
      : config.caseMode === 'lower' ? text.toLowerCase() : text;
    let first = true;
    for (const chunk of splitMessage(output)) {
      if (!current()) return;
      if (!chunk.trim()) continue;
      let payload = { content: chunk };
      if (config.embedResponse) {
        const embed = { color: 0x0099ff, description: chunk, footer: { text: message.author.username } };
        if (first) {
          embed.title = `${persona.name} says:`;
          if (persona.thumbnail) embed.thumbnail = { url: persona.thumbnail };
        }
        payload = { embeds: [embed] };
      }
      const sent = await send(message, payload, first);
      if (!current()) return;
      replies.set(sent.id, { guildId: message.guildId, channelId: message.channelId, name: persona.name });
      if (replies.size > MAX_REPLY_IDS) replies.delete(replies.keys().next().value);
      first = false;
    }
    if (config.historyTurns > 0) {
      conversation.history.push({ role: 'user', content: turn.memory }, { role: 'assistant', content: text });
      if (conversation.history.length > 2 * config.historyTurns) conversation.history.splice(0, 2);
    }
  }

  return async function handle(message) {
    const { guildId, channelId, author } = message;
    if (!guildId) return;
    if (author.id === message.client.user.id || (author.bot && !config.botReplies)) return;

    const personas = state.personas(guildId);
    let persona = findPersona(message.content, personas);
    const reply = replies.get(message.reference?.messageId);
    if (!persona && reply?.channelId === channelId && reply.guildId === guildId) {
      persona = personas.find(p => p.name === reply.name);
    }
    if (!persona) return;
    if (!state.allowed(message)) {
      if (config.disabledReplies) await send(message, { content: 'The bot is disabled.' });
      return;
    }

    // Discord channel IDs are globally unique. Evict the oldest idle conversation.
    const key = `${channelId}:${persona.name}`;
    const conversation = conversations.get(key) ?? { guildId, name: persona.name, history: [] };
    conversations.delete(key);
    if (conversations.size >= MAX_CONVERSATIONS) {
      const idle = [...conversations].find(([, entry]) => !entry.pending);
      if (!idle) return;
      conversations.delete(idle[0]);
    }
    conversations.set(key, conversation);

    // Serialize only this conversation. A failed Discord send must not poison later turns.
    const previous = conversation.pending;
    const task = Promise.resolve(previous)
      .catch(() => {})
      .then(() => respond(message, persona, conversation, key));
    conversation.pending = task;
    try {
      await task;
    } finally {
      if (conversation.pending === task) conversation.pending = null;
    }
  };
}

module.exports = { createChat, splitMessage };
