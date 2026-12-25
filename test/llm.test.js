const assert = require('node:assert/strict');
const test = require('node:test');
const Module = require('node:module');
const { OPTIONAL_API_KEY_PLACEHOLDER } = require('../src/openai-compatible');

let capturedClientOptions = null;
let capturedClientKind = null;
let capturedCompletionRequest = null;
let capturedCompletionOptions = null;
let streamedChunks = [{ choices: [{ delta: { content: 'ok' } }] }];
const originalModuleLoad = Module._load;

Module._load = function loadWithOpenAIStub(request, parent, isMain) {
  if (request === 'openai') {
    return class FakeOpenAI {
      constructor(clientOptions) {
        capturedClientKind = 'openai';
        capturedClientOptions = clientOptions;
        this.chat = {
          completions: {
            create: async (completionRequest, options) => {
              capturedCompletionRequest = completionRequest;
              capturedCompletionOptions = options;
              return streamedChunks;
            }
          }
        };
      }
      static AzureOpenAI = class FakeAzureOpenAI {
        constructor(clientOptions) {
          capturedClientKind = 'azure';
          capturedClientOptions = clientOptions;
          this.chat = {
            completions: {
              create: async (completionRequest, options) => {
                capturedCompletionRequest = completionRequest;
                capturedCompletionOptions = options;
                return streamedChunks;
              }
            }
          };
        }
      };
    };
  }
  return originalModuleLoad.call(this, request, parent, isMain);
};

const { createLLM, formatProviderErrorMessage, isQuotaError, CURRENT_GEMINI_DEFAULT } = require('../src/llm');
const { openRouterFetch } = require('../src/openrouter');

test.after(() => {
  Module._load = originalModuleLoad;
});

function createCustomSettings(overrides = {}) {
  return {
    provider: 'custom',
    baseUrl: 'http://127.0.0.1:18789/v1',
    apiKeys: { custom: 'gateway-token' },
    models: { custom: 'openclaw/default' },
    ...overrides
  };
}

test.beforeEach(() => {
  capturedClientOptions = null;
  capturedClientKind = null;
  capturedCompletionRequest = null;
  capturedCompletionOptions = null;
});

test('routes the Custom provider through the configured OpenAI-compatible endpoint', async () => {
  const receivedTokens = [];
  const llm = createLLM(createCustomSettings());

  assert.equal(llm.ready, true);
  assert.equal(llm.model, 'openclaw/default');

  const response = await llm.stream({
    system: 'Be concise.',
    turns: [{ role: 'user', text: 'Hello' }],
    onToken: (token) => receivedTokens.push(token)
  });

  assert.deepEqual(capturedClientOptions, {
    apiKey: 'gateway-token',
    baseURL: 'http://127.0.0.1:18789/v1'
  });
  assert.equal(capturedCompletionRequest.model, 'openclaw/default');
  assert.equal(response, 'ok');
  assert.deepEqual(receivedTokens, ['ok']);
});

test('forwards a session abort signal to OpenAI-compatible streams', async () => {
  const cancel = new AbortController();
  await createLLM(createCustomSettings()).stream({ system: '', turns: [], onToken: () => {}, signal: cancel.signal });
  assert.equal(capturedCompletionOptions.signal, cancel.signal);
});

test('allows an unauthenticated local Custom endpoint', async () => {
  const llm = createLLM(createCustomSettings({ apiKeys: { custom: '' } }));
  await llm.stream({ system: '', turns: [], onToken: () => {} });

  assert.equal(capturedClientOptions.apiKey, OPTIONAL_API_KEY_PLACEHOLDER);
});

test('does not apply the Custom Base URL to official OpenAI requests', async () => {
  const llm = createLLM({
    provider: 'openai',
    baseUrl: 'http://127.0.0.1:18789/v1',
    apiKeys: { openai: 'official-openai-key' },
    models: { openai: 'gpt-4o-mini' }
  });

  await llm.stream({ system: '', turns: [], onToken: () => {} });

  assert.deepEqual(capturedClientOptions, { apiKey: 'official-openai-key' });
});

test('OpenAI and Azure preserve the same message and image shape while keeping Azure auth separate', async () => {
  const request = {
    system: 'System rule',
    turns: [{ role: 'assistant', text: 'Earlier answer' }, { role: 'user', text: 'Question' }],
    imageDataUrl: 'data:image/png;base64,AA==', onToken: () => {}
  };
  const expectedMessages = [
    { role: 'system', content: 'System rule' },
    { role: 'assistant', content: 'Earlier answer' },
    { role: 'user', content: [{ type: 'text', text: 'Question' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } }] }
  ];
  await createLLM({ provider: 'openai', apiKeys: { openai: 'openai-key' }, models: {} }).stream(request);
  assert.equal(capturedClientKind, 'openai');
  assert.deepEqual(capturedCompletionRequest.messages, expectedMessages);
  assert.equal(capturedCompletionRequest.max_tokens, 900);

  await createLLM({ provider: 'azure', apiKeys: { azure: 'azure-key' }, azureEndpoint: 'https://resource.openai.azure.com/openai', models: {} }).stream(request);
  assert.equal(capturedClientKind, 'azure');
  assert.deepEqual(capturedClientOptions, { endpoint: 'https://resource.openai.azure.com', apiKey: 'azure-key', apiVersion: '2024-10-21' });
  assert.deepEqual(capturedCompletionRequest.messages, expectedMessages);
  assert.equal(capturedCompletionRequest.max_completion_tokens, 900);
  assert.equal('max_tokens' in capturedCompletionRequest, false);
});

test('Azure Foundry uses its endpoint with api-key instead of an Authorization token', async () => {
  const originalFetch = global.fetch;
  let sent;
  global.fetch = async (_url, init) => { sent = init; return { ok: true }; };
  try {
    await createLLM({ provider: 'azure', apiKeys: { azure: 'azure-key' }, azureEndpoint: 'https://project.cognitiveservices.azure.com', models: {} })
      .stream({ system: '', turns: [], onToken: () => {} });
    assert.equal(capturedClientKind, 'openai');
    assert.equal(capturedClientOptions.baseURL, 'https://project.cognitiveservices.azure.com/openai/v1');
    await capturedClientOptions.fetch('https://project.cognitiveservices.azure.com/openai/v1/chat/completions', { headers: { Authorization: 'Bearer should-not-send' } });
    const headers = new Headers(sent.headers);
    assert.equal(headers.get('api-key'), 'azure-key');
    assert.equal(headers.get('authorization'), null);
  } finally {
    global.fetch = originalFetch;
  }
});

test('reports incomplete Custom endpoint settings without making a request', () => {
  const llm = createLLM(createCustomSettings({ baseUrl: '' }));

  assert.equal(llm.ready, false);
  assert.match(llm.configurationError, /设置 Base URL/);
  assert.equal(capturedClientOptions, null);
});

test('requires a model for the Custom provider', () => {
  const llm = createLLM(createCustomSettings({
    models: { custom: '' }
  }));

  assert.equal(llm.ready, false);
  assert.match(llm.configurationError, /填写回答模型/);
});

test('routes OpenRouter through its fixed OpenAI-compatible endpoint with one key', async () => {
  const llm = createLLM({ provider: 'openrouter', apiKeys: { openrouter: 'or-key' }, models: {} });
  assert.equal(llm.ready, true);
  assert.equal(llm.model, 'deepseek/deepseek-v4.1-flash');
  await llm.stream({ system: 's', turns: [{ role: 'user', text: 'hi' }], onToken: () => {} });
  assert.equal(capturedClientOptions.apiKey, 'or-key');
  assert.equal(capturedClientOptions.baseURL, 'https://openrouter.ai/api/v1');
  assert.equal(capturedClientOptions.fetch, openRouterFetch, 'answers reuse the connection speech keeps warm');
  assert.deepEqual(llm.backupModels, ['qwen/qwen3.8-flash']);
  assert.equal(Object.isFrozen(llm.backupModels), true);
  assert.equal('apiKey' in llm, false);
  assert.equal('baseURL' in llm, false);
});

test('asks OpenRouter for an instant answer: no thinking, fastest provider', async () => {
  const llm = createLLM({ provider: 'openrouter', apiKeys: { openrouter: 'or-key' }, models: {} });
  await llm.stream({ system: 's', turns: [{ role: 'user', text: 'hi' }], onToken: () => {} });
  assert.deepEqual(capturedCompletionRequest.reasoning, { enabled: false });
  assert.deepEqual(capturedCompletionRequest.provider, { sort: 'latency' });
});

test('falls back to other fast models when the chosen one is rate-limited', async () => {
  await createLLM({ provider: 'openrouter', apiKeys: { openrouter: 'or-key' }, models: {} })
    .stream({ system: 's', turns: [{ role: 'user', text: 'hi' }], onToken: () => {} });
  assert.equal(capturedCompletionRequest.model, 'deepseek/deepseek-v4.1-flash');
  assert.deepEqual(capturedCompletionRequest.models, ['qwen/qwen3.8-flash']);

  await createLLM({ provider: 'openrouter', apiKeys: { openrouter: 'or-key' }, models: { openrouter: 'qwen/qwen3.8-flash' } })
    .stream({ system: 's', turns: [{ role: 'user', text: 'hi' }], onToken: () => {} });
  assert.equal(capturedCompletionRequest.models, undefined, 'omits fallback when the only backup is already the chosen model');
  assert.deepEqual(createLLM({ provider: 'openrouter', apiKeys: { openrouter: 'or-key' }, models: { openrouter: 'qwen/qwen3.8-flash' } }).backupModels, []);
});

test('keeps OpenRouter-only options out of other OpenAI-compatible requests', async () => {
  await createLLM(createCustomSettings()).stream({ system: 's', turns: [{ role: 'user', text: 'hi' }], onToken: () => {} });
  assert.equal('reasoning' in capturedCompletionRequest, false);
  assert.equal('provider' in capturedCompletionRequest, false);
});

test('reports an answer that came back empty instead of showing a blank card', async () => {
  streamedChunks = [{ choices: [{ delta: { reasoning: 'thinking…' } }] }];
  try {
    const llm = createLLM({ provider: 'openrouter', apiKeys: { openrouter: 'or-key' }, models: { openrouter: 'x/slow-thinker' } });
    await assert.rejects(
      llm.stream({ system: 's', turns: [{ role: 'user', text: 'hi' }], onToken: () => {} }),
      /“x\/slow-thinker”没有返回回答/
    );
  } finally {
    streamedChunks = [{ choices: [{ delta: { content: 'ok' } }] }];
  }
});

test('explains a model that refuses to answer without thinking', () => {
  const error = Object.assign(new Error('400 Reasoning is mandatory for this endpoint and cannot be disabled.'), { status: 400 });
  const message = formatProviderErrorMessage(error, 'openrouter', 'qwen/qwen3.8-max-0902');
  assert.match(message, /“qwen\/qwen3\.8-max-0902”必须先深度思考/);
  assert.match(message, /deepseek\/deepseek-v4\.1-flash/);
});

test('asks for the OpenRouter key by name when it is missing', () => {
  const llm = createLLM({ provider: 'openrouter', apiKeys: {}, models: {} });
  assert.equal(llm.ready, false);
  assert.equal(llm.configurationError, '还没填写 OpenRouter 的 API 密钥，请在设置的「连接」页填写。');
});

test('maps Replicate HTTP errors through the shared provider error formatter', async () => {
  const originalFetch = global.fetch;
  global.fetch = async () => ({ ok: false, status: 429, text: async () => 'try later' });
  try {
    await assert.rejects(
      createLLM({ provider: 'replicate', apiKeys: { replicate: 'r8_test_secret' }, models: {} })
        .stream({ system: '', turns: [], onToken: () => {} }),
      (error) => error.status === 429 && /Replicate 免费额度已用完/.test(error.message)
    );
  } finally {
    global.fetch = originalFetch;
  }
});

test('uses the persisted Replicate default when no model is configured', () => {
  const llm = createLLM({ provider: 'replicate', apiKeys: { replicate: 'r8_test_secret' }, models: {} });
  assert.equal(llm.model, 'qwen/qwen3-7-plus');
});

test('uses the persisted Ollama server URL for local chat requests', async () => {
  const originalFetch = global.fetch;
  let requestUrl;
  global.fetch = async (url) => {
    requestUrl = url;
    return {
      ok: true,
      body: (async function* () {
        yield new TextEncoder().encode('{"message":{"content":"ok"}}\n');
      })()
    };
  };
  try {
    const tokens = [];
    const result = await createLLM({
      provider: 'ollama', apiKeys: { ollama: 'http://127.0.0.1:11434/' }, models: { ollama: 'llama3.2' }
    }).stream({ system: '', turns: [{ role: 'user', text: 'hello' }], onToken: token => tokens.push(token) });
    assert.equal(requestUrl, 'http://127.0.0.1:11434/api/chat');
    assert.equal(result, 'ok');
    assert.deepEqual(tokens, ['ok']);
  } finally {
    global.fetch = originalFetch;
  }
});

// ---- MiniMax (PR #22) -----------------------------------------------------
// MiniMax is OpenAI-compatible and region-split, so these assert the regional
// gateway selection rather than any new transport.

function minimaxSettings(overrides) {
  return Object.assign({
    provider: 'minimax',
    apiKeys: { minimax: 'test-key' },
    models: { minimax: 'MiniMax-M3' }
  }, overrides || {});
}

test('uses the configured MiniMax model and reports readiness', () => {
  const llm = createLLM(minimaxSettings());
  assert.equal(llm.provider, 'minimax');
  assert.equal(llm.model, 'MiniMax-M3');
  assert.equal(llm.ready, true);
  assert.equal(createLLM(minimaxSettings({ models: {} })).model, 'MiniMax-M2.7');
});

test('routes MiniMax to the global OpenAI-compatible endpoint by default', async () => {
  capturedClientOptions = null;
  const llm = createLLM(minimaxSettings({ minimaxRegion: 'global_en' }));
  await llm.stream({ system: 's', turns: [{ role: 'user', text: 'hi' }], onToken: () => {} });
  assert.equal(capturedClientOptions.baseURL, 'https://api.minimax.io/v1');
  assert.equal(capturedClientOptions.apiKey, 'test-key');
});

test('routes MiniMax to the China endpoint when that region is selected', async () => {
  capturedClientOptions = null;
  const llm = createLLM(minimaxSettings({ minimaxRegion: 'cn_zh' }));
  await llm.stream({ system: 's', turns: [{ role: 'user', text: 'hi' }], onToken: () => {} });
  assert.equal(capturedClientOptions.baseURL, 'https://api.minimaxi.com/v1');
});

test('falls back to the global endpoint for an unknown region', async () => {
  capturedClientOptions = null;
  const llm = createLLM(minimaxSettings({ minimaxRegion: 'unknown' }));
  await llm.stream({ system: 's', turns: [{ role: 'user', text: 'hi' }], onToken: () => {} });
  assert.equal(capturedClientOptions.baseURL, 'https://api.minimax.io/v1');
});

// ---- Gemini 404/429 error mapping ------------------------------------------
// Reproduces the exact bug-report clusters: "Error: got status: 404 Not Found.
// {"error":{"message":"exception parsing response","code":404,"status":"Not
// Found"}}" (dead/misspelled model) and 429 quota exhaustion, and asserts they
// come out as actionable in-app messages instead of the raw provider JSON.

function geminiApiError({ status, body }) {
  const err = new Error(`got status: ${status}. ${JSON.stringify(body)}`);
  err.name = 'ApiError';
  err.status = status; // matches @google/genai's ApiError shape
  return err;
}

test('formatProviderErrorMessage: maps a Gemini 404 to an actionable "model unavailable" message', () => {
  const error = geminiApiError({
    status: 404,
    body: { error: { message: 'exception parsing response', code: 404, status: 'Not Found' } }
  });
  const message = formatProviderErrorMessage(error, 'gemini', 'gemini-2.0-flash');
  assert.match(message, /Gemini/);
  assert.match(message, /模型“gemini-2\.0-flash”/);
  assert.match(message, /不可用（404）/);
  assert.match(message, /设置/);
  assert.doesNotMatch(message, /exception parsing response/);
});

test('formatProviderErrorMessage: 404 message still works without a model id', () => {
  const error = geminiApiError({ status: 404, body: { error: { message: 'not found', code: 404 } } });
  const message = formatProviderErrorMessage(error, 'openai');
  assert.match(message, /OpenAI 模型不可用（404）/);
});

test('formatProviderErrorMessage: maps a Gemini 429 to a free-tier quota message', () => {
  const error = geminiApiError({
    status: 429,
    body: { error: { message: 'You exceeded your current quota', code: 429, status: 'RESOURCE_EXHAUSTED' } }
  });
  const message = formatProviderErrorMessage(error, 'gemini', 'gemini-2.5-flash');
  assert.match(message, /Gemini 免费额度已用完（429/);
  assert.match(message, /开通付费/);
  assert.doesNotMatch(message, /RESOURCE_EXHAUSTED/);
});

test('formatProviderErrorMessage: surfaces retry-after when the 429 body carries a RetryInfo delay', () => {
  const error = geminiApiError({
    status: 429,
    body: {
      error: {
        message: 'Resource exhausted',
        code: 429,
        status: 'RESOURCE_EXHAUSTED',
        details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '38s' }]
      }
    }
  });
  const message = formatProviderErrorMessage(error, 'gemini');
  assert.match(message, /请等待约 38 秒/);
});

test('formatProviderErrorMessage: 429 without a retry delay falls back to a generic wait hint', () => {
  const error = new Error('429 Too Many Requests');
  error.status = 429;
  const message = formatProviderErrorMessage(error, 'openai');
  assert.match(message, /请稍等片刻/);
});

test('formatProviderErrorMessage: an OpenAI-style quota 429 (no numeric status) is still recognized', () => {
  // Matches the literal text one of the bug reports pasted in.
  const error = new Error('429 You exceeded your current quota, please check your plan and billing details.');
  const message = formatProviderErrorMessage(error, 'openai');
  assert.match(message, /OpenAI 免费额度已用完/);
});

test('formatProviderErrorMessage: an unrecognized error passes its raw message through unchanged', () => {
  const error = new Error('socket hang up');
  assert.equal(formatProviderErrorMessage(error, 'anthropic'), 'socket hang up');
});

test('isQuotaError: agrees with formatProviderErrorMessage on what counts as quota', () => {
  assert.equal(isQuotaError(geminiApiError({ status: 429, body: {} })), true);
  assert.equal(isQuotaError(geminiApiError({ status: 404, body: {} })), false);
  assert.equal(isQuotaError(new Error('insufficient_quota')), true);
});

// ---- Gemini model selection / self-healing migration -----------------------

function geminiSettings(overrides) {
  return Object.assign({
    provider: 'gemini',
    apiKeys: { gemini: 'test-key' }
  }, overrides || {});
}

test('createLLM: falls back to CURRENT_GEMINI_DEFAULT when no model is configured', () => {
  const llm = createLLM(geminiSettings({ models: {} }));
  assert.equal(llm.model, CURRENT_GEMINI_DEFAULT);
  assert.equal(llm.ready, true);
});

test('createLLM: a fresh install (store.js DEFAULTS shape) resolves to the current default', () => {
  const llm = createLLM(geminiSettings({
    models: { gemini: 'gemini-2.5-flash' }
  }));
  assert.equal(llm.model, CURRENT_GEMINI_DEFAULT);
});

test('createLLM: self-heals a settings file saved with the retired gemini-2.0-flash default', () => {
  const llm = createLLM(geminiSettings({
    models: { gemini: 'gemini-2.0-flash' }
  }));
  assert.equal(llm.model, CURRENT_GEMINI_DEFAULT);
});

test('createLLM: self-heals a legacy gemini-1.5-* model saved before the 2.0-flash migration existed', () => {
  const llm = createLLM(geminiSettings({
    models: { gemini: 'gemini-1.5-flash' }
  }));
  assert.equal(llm.model, CURRENT_GEMINI_DEFAULT);
});

test('createLLM: leaves a user-chosen current Gemini model alone', () => {
  const llm = createLLM(geminiSettings({
    models: { gemini: 'gemini-3.5-flash' }
  }));
  assert.equal(llm.model, 'gemini-3.5-flash');
});
