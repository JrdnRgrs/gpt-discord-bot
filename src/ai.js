'use strict';

const { speak } = require('./speech');

function createAI(config, request = fetch) {
  async function call(path, body, timeout = 60000) {
    const response = await request('https://api.openai.com/v1/' + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: 'Bearer ' + config.openaiApiKey,
        'Content-Type': 'application/json',
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    });
    // Provider errors can echo user messages or key fragments.
    if (!response.ok) {
      await response.body?.cancel();
      throw Object.assign(new Error('OpenAI request failed'), { status: response.status });
    }
    return response.json();
  }

  return {
    check: () => call('models/' + encodeURIComponent(config.model)),
    async chat({ prompt, input }) {
      const result = await call('responses', {
        model: config.model, instructions: prompt, input,
        store: false, max_output_tokens: config.maxOutputTokens,
        ...(config.model === 'gpt-6-luna' && { reasoning: { effort: 'none' } }),
      });
      const text = (result.output ?? [])
        .filter(item => item.type === 'message')
        .flatMap(item => item.content)
        .map(part => part.type === 'output_text' ? part.text : part.refusal)
        .filter(Boolean).join('\n');
      return { text, tokens: result.usage?.total_tokens };
    },
    speak: (text, voice) => speak(config, text, voice),
    async image(prompt) {
      const result = await call('images/generations', {
        model: config.imageModel, prompt, size: '1024x1024', output_format: 'png', n: 1,
      }, 180000);
      const data = result.data?.[0]?.b64_json;
      if (!data) throw new Error('No image returned');
      return Buffer.from(data, 'base64');
    },
  };
}

module.exports = { createAI };
