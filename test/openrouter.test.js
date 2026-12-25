const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const undiciCalls = { agentOptions: null, fetches: [] };
const originalModuleLoad = Module._load;
Module._load = function loadWithUndiciStub(request, parent, isMain) {
  if (request === 'undici') {
    return {
      Agent: class { constructor(options) { undiciCalls.agentOptions = options; } },
      fetch: async (url, init) => { undiciCalls.fetches.push({ url, init }); return { ok: true }; }
    };
  }
  return originalModuleLoad.call(this, request, parent, isMain);
};

const { OpenRouterTranscriptionSession, OPENROUTER_STT_MODEL, OPENROUTER_STT_BACKUP_MODEL, openRouterFetch } = require('../src/openrouter');

test.after(() => {
  Module._load = originalModuleLoad;
});

test('keeps one warm connection for every OpenRouter request', async () => {
  assert.ok(undiciCalls.agentOptions.keepAliveTimeout >= 60000);
  await openRouterFetch('https://openrouter.ai/api/v1/x', { method: 'POST' });
  const { init } = undiciCalls.fetches.at(-1);
  assert.equal(init.method, 'POST');
  assert.ok(init.dispatcher, 'requests share the keep-alive pool');
});

test('the transcription session can run requests side by side', () => {
  assert.equal(new OpenRouterTranscriptionSession({ apiKey: 'k' }).concurrent, true);
});

function jsonResponse(status, body) {
  return { ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) };
}

test('sends one utterance as base64 WAV to the OpenRouter transcription endpoint', async () => {
  const calls = [];
  const states = [];
  const session = new OpenRouterTranscriptionSession({
    apiKey: 'or-key',
    language: 'zh',
    onState: (state) => states.push(state.status),
    fetchImpl: async (url, options) => { calls.push({ url, options }); return jsonResponse(200, { text: ' 你好。 ' }); }
  });

  await session.start();
  assert.equal(await session.transcribe(Buffer.alloc(3200)), '你好。');

  assert.deepEqual(states, ['ready']);
  assert.equal(calls[0].url, 'https://openrouter.ai/api/v1/audio/transcriptions');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer or-key');
  const body = JSON.parse(calls[0].options.body);
  assert.equal(body.model, OPENROUTER_STT_MODEL);
  assert.equal(body.language, 'zh');
  assert.equal(body.input_audio.format, 'wav');
  assert.equal(Buffer.from(body.input_audio.data, 'base64').subarray(0, 4).toString(), 'RIFF');
});

test('lets the provider auto-detect when the language is auto', async () => {
  let body = null;
  const session = new OpenRouterTranscriptionSession({
    apiKey: 'or-key',
    language: 'auto',
    fetchImpl: async (_url, options) => { body = JSON.parse(options.body); return jsonResponse(200, { text: 'hi' }); }
  });
  await session.transcribe(Buffer.alloc(3200));
  assert.equal('language' in body, false);
});

test('refuses to start without a key and surfaces HTTP failures with their status', async () => {
  await assert.rejects(new OpenRouterTranscriptionSession({ apiKey: '' }).start(), { message: '还没填写 OpenRouter 的 API 密钥，请在设置的「连接」页填写。' });

  const session = new OpenRouterTranscriptionSession({
    apiKey: 'or-key',
    fetchImpl: async () => jsonResponse(402, { error: { message: 'Insufficient credits' } })
  });
  await assert.rejects(session.transcribe(Buffer.alloc(3200)), (error) => {
    assert.equal(error.status, 402);
    assert.match(error.message, /HTTP 402.*Insufficient credits/);
    return true;
  });
});

test('abortInferences cancels an in-flight request', async () => {
  const session = new OpenRouterTranscriptionSession({
    apiKey: 'or-key',
    fetchImpl: (_url, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(options.signal.reason));
    })
  });
  const pending = session.transcribe(Buffer.alloc(3200));
  session.abortInferences();
  await assert.rejects(pending, { name: 'AbortError' });
});

function hangingUntilAborted(options) {
  return new Promise((_resolve, reject) => {
    options.signal.addEventListener('abort', () => reject(options.signal.reason));
  });
}

test('asks a backup model when the first one is slow, then cancels the slow one', async () => {
  const models = [];
  let primarySignal = null;
  const session = new OpenRouterTranscriptionSession({
    apiKey: 'or-key',
    backupAfterMs: 5,
    fetchImpl: (_url, options) => {
      const { model } = JSON.parse(options.body);
      models.push(model);
      if (model === OPENROUTER_STT_MODEL) { primarySignal = options.signal; return hangingUntilAborted(options); }
      return Promise.resolve(jsonResponse(200, { text: '备用结果' }));
    }
  });
  assert.equal(await session.transcribe(Buffer.alloc(3200)), '备用结果');
  assert.deepEqual(models, [OPENROUTER_STT_MODEL, OPENROUTER_STT_BACKUP_MODEL]);
  assert.equal(primarySignal.aborted, true);
});

test('a prompt first answer never triggers the backup', async () => {
  const models = [];
  const session = new OpenRouterTranscriptionSession({
    apiKey: 'or-key',
    backupAfterMs: 5,
    fetchImpl: async (_url, options) => { models.push(JSON.parse(options.body).model); return jsonResponse(200, { text: '你好' }); }
  });
  assert.equal(await session.transcribe(Buffer.alloc(3200)), '你好');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(models, [OPENROUTER_STT_MODEL]);
});

test('a failed first request goes to the backup at once', async () => {
  const session = new OpenRouterTranscriptionSession({
    apiKey: 'or-key',
    backupAfterMs: 60000,
    fetchImpl: async (_url, options) => (JSON.parse(options.body).model === OPENROUTER_STT_MODEL
      ? jsonResponse(503, { error: { message: 'busy' } })
      : jsonResponse(200, { text: '备用结果' }))
  });
  assert.equal(await session.transcribe(Buffer.alloc(3200)), '备用结果');
});

test('a first request failing after the backup already started does not ask twice', async () => {
  const models = [];
  let failPrimary;
  const session = new OpenRouterTranscriptionSession({
    apiKey: 'or-key',
    backupAfterMs: 5,
    fetchImpl: (_url, options) => {
      const { model } = JSON.parse(options.body);
      models.push(model);
      if (model === OPENROUTER_STT_MODEL) return new Promise((resolve) => { failPrimary = () => resolve(jsonResponse(503, {})); });
      return new Promise((resolve) => setTimeout(() => resolve(jsonResponse(200, { text: '备用结果' })), 40));
    }
  });
  const pending = session.transcribe(Buffer.alloc(3200));
  await new Promise((resolve) => setTimeout(resolve, 30));
  failPrimary();
  assert.equal(await pending, '备用结果');
  assert.deepEqual(models, [OPENROUTER_STT_MODEL, OPENROUTER_STT_BACKUP_MODEL]);
});

test('a caller can cancel one transcription', async () => {
  const session = new OpenRouterTranscriptionSession({ apiKey: 'or-key', fetchImpl: (_url, options) => hangingUntilAborted(options) });
  const cancel = new AbortController();
  const pending = session.transcribe(Buffer.alloc(3200), { signal: cancel.signal });
  cancel.abort();
  await assert.rejects(pending, { name: 'AbortError' });
});

test('longer audio waits longer before asking the backup', async () => {
  const models = [];
  const session = new OpenRouterTranscriptionSession({
    apiKey: 'or-key',
    backupAfterMs: 0,
    fetchImpl: (_url, options) => { models.push(JSON.parse(options.body).model); return hangingUntilAborted(options); }
  });
  const cancel = new AbortController();
  const pending = session.transcribe(Buffer.alloc(10 * 16000 * 2), { signal: cancel.signal });
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(models, [OPENROUTER_STT_MODEL]);
  cancel.abort();
  await assert.rejects(pending);
});

test('diagnostic mode can run exactly one OpenRouter transcription model', async () => {
  const models = [];
  const session = new OpenRouterTranscriptionSession({
    apiKey: 'or-key', backupModel: null,
    fetchImpl: async (_url, options) => { models.push(JSON.parse(options.body).model); return jsonResponse(200, { text: '检测' }); }
  });
  assert.equal(await session.transcribe(Buffer.alloc(3200)), '检测');
  assert.deepEqual(models, [OPENROUTER_STT_MODEL]);
});
