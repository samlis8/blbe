const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const originalModuleLoad = Module._load;
let openAIRequests = 0;
let geminiRequests = 0;
let rateLimited = true;
const prompts = [];

Module._load = function loadWithSttStubs(request, parent, isMain) {
  if (request === 'openai') {
    class FakeOpenAI {
      constructor() {
        this.audio = { transcriptions: { create: async (input) => {
          openAIRequests += 1;
          prompts.push(input.prompt);
          if (!rateLimited) return { text: "current transcript" };
          throw Object.assign(new Error('rate limit'), { status: 429 });
        } } };
      }
    }
    FakeOpenAI.toFile = async () => ({});
    return FakeOpenAI;
  }
  if (request === '@google/genai') {
    return { GoogleGenAI: class FakeGemini {
      constructor() {
        this.models = { generateContent: async () => {
          geminiRequests += 1;
          return { text: '备用服务商的转写结果' };
        } };
      }
    } };
  }
  return originalModuleLoad.call(this, request, parent, isMain);
};

const { createSTT } = require('../src/stt');

test.after(() => { Module._load = originalModuleLoad; });

test('keeps Custom chat credentials separate from speech-to-text providers', async () => {
  const speechToText = createSTT({
    apiKeys: {
      custom: 'gateway-token'
    }
  });

  assert.equal(speechToText.available, false);
  assert.deepEqual(speechToText.providers, []);
  assert.deepEqual(await speechToText.transcribe(Buffer.alloc(6400)), { text: '' });
});

test('auto mode skips a rate-limited provider and uses a healthy fallback', async () => {
  openAIRequests = 0;
  geminiRequests = 0;
  const speechToText = createSTT({
    sttProvider: 'auto',
    apiKeys: { openai: 'openai-key', gemini: 'gemini-key' }
  });

  const result = await speechToText.transcribe(Buffer.alloc(6400, 1));

  assert.deepEqual(result, { text: '备用服务商的转写结果', provider: 'gemini' });
  assert.equal(openAIRequests, 1);
  assert.equal(geminiRequests, 1);

  const next = await speechToText.transcribe(Buffer.alloc(6400, 1));
  assert.deepEqual(next, { text: '备用服务商的转写结果', provider: 'gemini' });
  assert.equal(openAIRequests, 1, 'the rate-limited provider remains in its own cooldown');
  assert.equal(geminiRequests, 2);
});


test('vocabulary refresh preserves provider cooldown and takes effect after recovery', async t => {
  const originalNow = Date.now;
  let now = originalNow();
  Date.now = () => now;
  t.after(() => { Date.now = originalNow; rateLimited = true; });
  openAIRequests = 0;
  prompts.length = 0;
  rateLimited = true;
  const settings = { sttProvider: 'openai', apiKeys: { openai: 'fixture' }, resumeText: 'OldCompany' };
  const session = createSTT(settings);
  await session.transcribe(Buffer.alloc(6400, 1));
  session.updateVocabulary({ ...settings, resumeText: 'NewCompany', jobDescription: 'NewRole' });
  await session.transcribe(Buffer.alloc(6400, 1));
  assert.equal(openAIRequests, 1, 'profile changes must not bypass cooldown');
  now += 30001;
  rateLimited = false;
  const result = await session.transcribe(Buffer.alloc(6400, 1));
  assert.equal(result.text, 'current transcript');
  assert.equal(openAIRequests, 2);
  assert.match(prompts.at(-1), /NewCompany/);
  assert.match(prompts.at(-1), /NewRole/);
  assert.doesNotMatch(prompts.at(-1), /OldCompany/);
});
