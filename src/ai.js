'use strict';

const { speak } = require('./speech');

const IMAGE_TOOL = {
  type: 'function',
  name: 'generate_image',
  description: 'Create and post one picture. Call only when the latest message asks you to make, draw or edit a picture.',
  strict: true,
  parameters: {
    type: 'object',
    properties: {
      prompt: { type: 'string', description: 'Complete visual description, or the change to make to the supplied image.' },
      edit: { type: 'boolean', description: 'True to use images supplied with the latest message as the source. False for a new picture.' },
      caption: { type: 'string', description: 'Short in-character line posted while the picture is being made.' },
    },
    required: ['prompt', 'edit', 'caption'],
    additionalProperties: false,
  },
};

function imageRequest(output) {
  const item = output.find(entry => entry.type === 'function_call' && entry.name === IMAGE_TOOL.name);
  if (!item) return;
  try {
    const { prompt, edit, caption } = JSON.parse(item.arguments);
    if (typeof prompt === 'string' && prompt.trim()) {
      return { prompt: prompt.trim(), edit: edit === true, caption: typeof caption === 'string' ? caption : '' };
    }
  } catch { /* Truncated arguments are treated as no request. */ }
}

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
    async chat({ prompt, input, allowImage = false }) {
      const result = await call('responses', {
        model: config.model, instructions: prompt, input,
        store: false, max_output_tokens: config.maxOutputTokens,
        ...(config.model === 'gpt-6-luna' && { reasoning: { effort: 'none' } }),
        ...(allowImage && { tools: [IMAGE_TOOL], parallel_tool_calls: false }),
      });
      const text = (result.output ?? [])
        .filter(item => item.type === 'message')
        .flatMap(item => item.content)
        .map(part => part.type === 'output_text' ? part.text : part.refusal)
        .filter(Boolean).join('\n');
      const image = imageRequest(result.output ?? []);
      return { text, tokens: result.usage?.total_tokens, ...(image && { image }) };
    },
    speak: (text, voice) => speak(config, text, voice),
    async image(prompt, sources = []) {
      const result = await call(sources.length ? 'images/edits' : 'images/generations', {
        model: config.imageModel, prompt, size: '1024x1024', output_format: 'png', n: 1,
        quality: config.imageQuality,
        ...(sources.length && { images: sources.map(url => ({ image_url: url })) }),
      }, 180000);
      const data = result.data?.[0]?.b64_json;
      if (!data) throw new Error('No image returned');
      return Buffer.from(data, 'base64');
    },
  };
}

module.exports = { createAI };
