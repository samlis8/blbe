// LLM factory — OpenAI, Anthropic, Gemini, and OpenAI-compatible APIs behind one streaming interface.
// stream({ system, turns:[{role,text}], imageDataUrl, maxTokens, onToken }) -> Promise<fullText>

const { createCompatibleClientOptions } = require('./openai-compatible');
const { OPENROUTER_API_BASE, openRouterFetch } = require('./openrouter');
const { streamReplicate } = require('./replicate');
const { DEFAULT_MODELS, OPENROUTER_BACKUP_MODELS, PROVIDER_LABELS } = require('./provider-config');

const CUSTOM_PROVIDER = 'custom';
// gemini-2.0-flash was Google's default here until it was deprecated (Feb 2026)
// and fully retired (Mar 3 2026) — every request against it now 404s with a
// generic "exception parsing response" body. gemini-2.5-flash is the model
// Google's own SDK examples standardize on and is documented as free-tier
// available, so it is the single default used everywhere in this file.
const CURRENT_GEMINI_DEFAULT = DEFAULT_MODELS.gemini;

// A live interview can't wait for a model to think first: thinking models took 10 s+ to the
// first word and could spend the whole token budget before answering (measured 2026-09-16).
const OPENROUTER_INSTANT_ANSWER = { reasoning: { enabled: false }, provider: { sort: 'latency' } };
// Fastest first word and the most natural spoken Chinese in side-by-side tests, served by several providers.
const FAST_OPENROUTER_MODEL = DEFAULT_MODELS.openrouter;

// Gemini model ids that Google has since deprecated/retired. A settings file
// saved before this fix can still have one of these persisted on disk, so
// createLLM migrates them at read time rather than only fixing the default —
// otherwise an existing user would keep re-hitting the same 404 forever.
const DEAD_GEMINI_MODEL_RE = /^gemini-(1\.0|1\.5|2\.0)(?:-|$)/i;

function normalizeProviderName(provider) {
  if (!provider) return 'provider';
  if (PROVIDER_LABELS[provider]) return PROVIDER_LABELS[provider];
  return provider.charAt(0).toUpperCase() + provider.slice(1);
}

// Pulled out so both the LLM and STT error paths (llm.js and stt.js) agree on
// what counts as a rate-limit/quota failure instead of drifting independently.
function isQuotaError(error) {
  const status = error && (error.status || error.statusCode || error.response?.status);
  const code = error && (error.code || error.error?.code);
  const rawMessage = (error && (error.message || String(error))) || '';
  const text = `${rawMessage} ${status || ''} ${code || ''}`.toLowerCase();
  return status === 429 || code === 429 || code === 'insufficient_quota' || code === 'rate_limit_exceeded' ||
    code === 'RESOURCE_EXHAUSTED' || /quota|billing|rate limit|exceeded your current quota|resource_exhausted|too many requests/i.test(text);
}

function isThinkingRequiredError(error) {
  return /reasoning is mandatory/i.test((error && error.message) || '');
}

function isNotFoundError(error) {
  const status = error && (error.status || error.statusCode || error.response?.status);
  const code = error && (error.code || error.error?.code);
  const rawMessage = (error && (error.message || String(error))) || '';
  const text = `${rawMessage} ${status || ''} ${code || ''}`.toLowerCase();
  return status === 404 || code === 404 || /\b404\b|is not found for api version|model not found/i.test(text);
}

// Gemini 429 bodies often carry a google.rpc.RetryInfo detail like
// {"retryDelay":"38s"} inside the JSON error text. Not every quota error has
// one (OpenAI/Anthropic don't), so this is best-effort and returns null when
// absent instead of guessing a wait time.
function extractRetryDelaySeconds(rawMessage) {
  const match = /retryDelay"?\s*:\s*"?(\d+(?:\.\d+)?)\s*s/i.exec(String(rawMessage || ''));
  if (!match) return null;
  const seconds = Number(match[1]);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}

function formatRetryWait(seconds) {
  if (seconds < 60) return `${Math.ceil(seconds)} 秒`;
  const minutes = Math.round(seconds / 60);
  return `${minutes} 分钟`;
}

function formatProviderErrorMessage(error, provider, model) {
  const label = normalizeProviderName(provider);
  const rawMessage = (error && (error.message || String(error))) || '';

  if (isQuotaError(error)) {
    const retrySeconds = extractRetryDelaySeconds(rawMessage);
    const waitHint = retrySeconds ? `请等待约 ${formatRetryWait(retrySeconds)}` : '请稍等片刻';
    return `${label} 免费额度已用完（429 Too Many Requests）。${waitHint}后再试，或为你的 ${label} 账号开通付费。也可以在设置中切换服务商或模型。`;
  }

  if (isThinkingRequiredError(error)) {
    return `${label} 模型“${model}”必须先深度思考，回答要等十几秒。请在设置的「连接」页换成 ${FAST_OPENROUTER_MODEL} 这类快速模型。`;
  }

  if (isNotFoundError(error)) {
    const modelHint = model ? `“${model}”` : '';
    return `${label} 模型${modelHint}不可用（404），可能已改名、已被服务商下线，或名称拼写有误。请打开设置，为 ${label} 选择一个当前可用的模型（或清空该字段以使用 blbe 的默认模型），然后再试。`;
  }

  return rawMessage || '模型返回了未知错误。';
}

function sanitizeTurns(turns) {
  const valid = new Set(['user', 'assistant']);
  return (turns || []).filter(t => valid.has(t.role)).map(t => ({ role: t.role, text: String(t.text || '') }));
}

// MiniMax is OpenAI-compatible and exposes two regional gateways. MiniMax-M3
// accepts image input, so it reuses the OpenAI screenshot path via baseURL.
const MINIMAX_BASE_URLS = {
  global_en: 'https://api.minimax.io/v1',
  cn_zh: 'https://api.minimaxi.com/v1'
};

function stripDataUrl(dataUrl) {
  const m = /^data:(.+?);base64,(.*)$/s.exec(dataUrl || '');
  return m ? { mime: m[1], b64: m[2] } : null;
}

function openAIChatMessages(system, turns, imageDataUrl) {
  const messages = [{ role: 'system', content: system }];
  turns.forEach((turn, index) => {
    const last = index === turns.length - 1;
    if (last && imageDataUrl && turn.role === 'user') {
      messages.push({
        role: 'user', content: [
          { type: 'text', text: turn.text },
          { type: 'image_url', image_url: { url: imageDataUrl } }
        ]
      });
    } else {
      messages.push({ role: turn.role, content: turn.text });
    }
  });
  return messages;
}

async function consumeOpenAIStream(stream, onToken, onUsage) {
  let full = '';
  for await (const part of stream) {
    if (part.usage) onUsage?.(part.usage);
    const text = part.choices?.[0]?.delta?.content;
    if (text) { full += text; onToken(text); }
  }
  return full;
}

async function streamOpenAI({ apiKey, baseURL, fetch, model, system, turns, imageDataUrl, maxTokens, onToken, onUsage, requestOptions, signal }) {
  const OpenAI = require('openai');
  const client = new OpenAI({ apiKey, ...(baseURL && { baseURL }), ...(fetch && { fetch }) });
  const messages = openAIChatMessages(system, turns, imageDataUrl);
  const stream = await client.chat.completions.create({ model, messages, stream: true, max_tokens: maxTokens, ...(onUsage ? { stream_options: { include_usage: true } } : {}), ...requestOptions }, { signal });
  return consumeOpenAIStream(stream, onToken, onUsage);
}

// Azure AI Foundry Models API (cognitiveservices.azure.com hosts) lives under
// {endpoint}/openai/v1 and authenticates with the `api-key` header.
function normalizeAzureBaseURL(raw) {
  let u = String(raw || '').trim().replace(/\/+$/, '').replace(/\/chat\/completions$/i, '');
  if (!u) return '';
  if (/cognitiveservices\.azure\.com/i.test(u) && !/\/openai\/v1$/i.test(u)) {
    u += '/openai/v1';
  }
  return u;
}

async function streamAzure({ apiKey, model, system, turns, imageDataUrl, maxTokens, onToken, endpoint, signal }) {
  const url = normalizeAzureBaseURL(endpoint);
  if (!url) throw new Error('缺少 Azure 端点。请在设置中填写 Azure AI Foundry 或 Azure OpenAI 端点。');
  const messages = openAIChatMessages(system, turns, imageDataUrl);
  const OpenAI = require('openai');
  let client;
  if (/openai\.azure\.com/i.test(url)) {
    client = new OpenAI.AzureOpenAI({ endpoint: url.replace(/\/openai$/i, ''), apiKey, apiVersion: '2024-10-21' });
  } else {
    // Foundry / OpenAI-compatible base: force the `api-key` header and drop the
    // Authorization header the SDK adds by default (those hosts don't take a Bearer key).
    const azureFetch = async (input, init) => {
      const headers = new Headers(init && init.headers);
      headers.set('api-key', apiKey);
      headers.delete('authorization');
      return fetch(input, { ...init, headers });
    };
    client = new OpenAI({ baseURL: url, apiKey, fetch: azureFetch });
  }
  const stream = await client.chat.completions.create({ model, messages, stream: true, max_completion_tokens: maxTokens }, { signal });
  return consumeOpenAIStream(stream, onToken);
}

async function streamAnthropic({ apiKey, model, system, turns, imageDataUrl, maxTokens, onToken, signal }) {
  const Anthropic = require('@anthropic-ai/sdk');
  const client = new Anthropic({ apiKey });
  const messages = turns.map((t, i) => {
    const last = i === turns.length - 1;
    if (last && imageDataUrl && t.role === 'user') {
      const img = stripDataUrl(imageDataUrl);
      const content = [];
      if (img) content.push({ type: 'image', source: { type: 'base64', media_type: img.mime, data: img.b64 } });
      content.push({ type: 'text', text: t.text });
      return { role: 'user', content };
    }
    return { role: t.role, content: t.text };
  });
  const stream = await client.messages.create({ model, max_tokens: maxTokens, system, messages, stream: true }, { signal });
  let full = '';
  for await (const ev of stream) {
    if (ev.type === 'content_block_delta' && ev.delta && ev.delta.type === 'text_delta') { full += ev.delta.text; onToken(ev.delta.text); }
  }
  return full;
}

async function streamGemini({ apiKey, model, system, turns, imageDataUrl, maxTokens, onToken, signal }) {
  const { GoogleGenAI } = require('@google/genai');
  const ai = new GoogleGenAI({ apiKey });
  const contents = turns.map((t, i) => {
    const last = i === turns.length - 1;
    const parts = [{ text: t.text }];
    if (last && imageDataUrl && t.role === 'user') {
      const img = stripDataUrl(imageDataUrl);
      if (img) parts.push({ inlineData: { mimeType: img.mime, data: img.b64 } });
    }
    return { role: t.role === 'assistant' ? 'model' : 'user', parts };
  });
  const stream = await ai.models.generateContentStream({
    model, contents, config: { systemInstruction: system, maxOutputTokens: maxTokens, abortSignal: signal }
  });
  let full = '';
  for await (const chunk of stream) {
    const t = chunk && chunk.text;
    if (t) { full += t; onToken(t); }
  }
  return full;
}

async function streamOllama({ apiKey, model, system, turns, imageDataUrl, maxTokens, onToken, signal }) {
  const baseUrl = apiKey || 'http://localhost:11434';
  const url = `${baseUrl.replace(/\/$/, '')}/api/chat`;

  const messages = [{ role: 'system', content: system }];
  turns.forEach((t, i) => {
    const last = i === turns.length - 1;
    if (last && imageDataUrl && t.role === 'user') {
      const img = stripDataUrl(imageDataUrl);
      if (img) {
        messages.push({ role: 'user', content: t.text, images: [img.b64] });
      } else {
        messages.push({ role: 'user', content: t.text });
      }
    } else {
      messages.push({ role: t.role, content: t.text });
    }
  });

  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, messages, stream: true }), signal
    });
  } catch (err) {
    throw new Error(`请求 Ollama 失败：${err.message}。请确认 Ollama 正在 ${baseUrl} 上运行。`);
  }

  if (!response.ok) {
    throw new Error(`Ollama API 出错：${response.status} ${response.statusText}`);
  }

  const decoder = new TextDecoder();
  let full = '';
  let buffer = '';
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop(); // keep incomplete line
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const data = JSON.parse(line);
        if (data.message && data.message.content) {
          full += data.message.content;
          onToken(data.message.content);
        }
      } catch (e) {
        // ignore
      }
    }
  }
  if (buffer.trim()) {
    try {
      const data = JSON.parse(buffer);
      if (data.message && data.message.content) {
        full += data.message.content;
        onToken(data.message.content);
      }
    } catch (e) { }
  }
  return full;
}

function createLLM(settings) {
  const provider = settings.provider;
  const keys = settings.apiKeys || {};
  let apiKey = keys[provider];
  let baseURL = '';
  let configurationError = '';
  const configuredModel = (settings.models || {})[provider];
  let model = typeof configuredModel === 'string' ? configuredModel.trim() : '';
  if (provider === 'gemini' && DEAD_GEMINI_MODEL_RE.test(model)) {
    model = CURRENT_GEMINI_DEFAULT;
  }
  if (!model) model = DEFAULT_MODELS[provider] || '';
  const minimaxRegion = settings.minimaxRegion || 'global_en';
  const endpoint = settings.azureEndpoint || '';

  if (provider === CUSTOM_PROVIDER) {
    try {
      const clientOptions = createCompatibleClientOptions(apiKey, settings.baseUrl);
      apiKey = clientOptions.apiKey;
      baseURL = clientOptions.baseURL;
    } catch (error) {
      configurationError = error.message;
    }
    if (!model && !configurationError) {
      configurationError = '请为自定义服务商填写回答模型。';
    }
  } else if (provider !== 'ollama' && !apiKey) {
    // Ollama is a local server: the field holds a URL, and no key is required.
    configurationError = `还没填写 ${normalizeProviderName(provider)} 的 API 密钥，请在设置的「连接」页填写。`;
  }

  // Azure needs a second credential: the resource endpoint.
  if (!configurationError && provider === 'azure' && !endpoint) {
    configurationError = '请在设置中填写 Azure AI Foundry 端点。';
  }

  const ready = !configurationError && !!model;
  const backupModels = Object.freeze(provider === 'openrouter'
    ? OPENROUTER_BACKUP_MODELS.filter((backup) => backup !== model)
    : []);
  // Enough for the key points plus a "detailed" (~300 字) spoken paragraph.
  const maxTokens = 900;

  function streamProvider(args) {
    if (provider === 'openai') return streamOpenAI(args);
    if (provider === CUSTOM_PROVIDER) return streamOpenAI(args);
    if (provider === 'ollama') return streamOllama(args);
    if (provider === 'openrouter') {
      const models = args.disableFallback ? [] : backupModels;
      const requestOptions = models.length ? { ...OPENROUTER_INSTANT_ANSWER, models } : OPENROUTER_INSTANT_ANSWER;
      return streamOpenAI({ ...args, baseURL: OPENROUTER_API_BASE, fetch: openRouterFetch, requestOptions });
    }
    if (provider === 'groq') return streamOpenAI({ ...args, baseURL: 'https://api.groq.com/openai/v1' });
    if (provider === 'minimax') return streamOpenAI({ ...args, baseURL: MINIMAX_BASE_URLS[minimaxRegion] || MINIMAX_BASE_URLS.global_en });
    if (provider === 'anthropic') return streamAnthropic(args);
    if (provider === 'gemini') return streamGemini(args);
    if (provider === 'azure') return streamAzure(args);
    if (provider === 'replicate') return streamReplicate(args);
    throw new Error('unknown provider: ' + provider);
  }

  return {
    provider, model, backupModels,
    ready,
    configurationError,
    async stream(params) {
      if (!ready) throw new Error(configurationError || `请先完成 ${provider} 服务商设置。`);
      const args = { apiKey, baseURL, endpoint, model, maxTokens, ...params, turns: sanitizeTurns(params.turns) };
      let text;
      try {
        text = await streamProvider(args);
      } catch (error) {
        throw Object.assign(new Error(formatProviderErrorMessage(error, provider, model)), {
          cause: error, status: error?.status || error?.statusCode || error?.response?.status, code: error?.code
        });
      }
      if (!text.trim()) {
        throw new Error(`${normalizeProviderName(provider)} 模型“${model}”没有返回回答，可能把输出额度都花在了思考上。请在设置的「连接」页换一个快速模型。`);
      }
      return text;
    }
  };
}

module.exports = { createLLM, formatProviderErrorMessage, isQuotaError, CURRENT_GEMINI_DEFAULT, OPENROUTER_BACKUP_MODELS };
