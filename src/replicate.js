// Replicate's prediction API is not OpenAI-compatible. This small adapter keeps
// the app's streaming LLM contract without adding the Replicate SDK.

const { setTimeout: delay } = require('node:timers/promises');
const { DEFAULT_MODELS } = require('./provider-config');

const REPLICATE_API_BASE = 'https://api.replicate.com/v1';
const DEFAULT_REPLICATE_MODEL = DEFAULT_MODELS.replicate;

function redactApiKey(message, apiKey) {
  return String(message || '').split(apiKey).join('[redacted]');
}

function parseModel(model) {
  const value = String(model || '').trim();
  const match = /^([^/\s:]+)\/([^/\s:]+)(?::([^\s/]+))?$/.exec(value);
  if (!match) throw new Error('Replicate 模型格式应为 owner/name 或 owner/name:version。');
  return { owner: match[1], name: match[2], version: match[3] || '' };
}

function plainPrompt(system, turns) {
  const systemText = String(system || '').trim();
  const prefix = systemText ? `System: ${systemText}\n\n` : '';
  return prefix + (turns || []).map((turn) => {
    const role = turn.role === 'assistant' ? 'Assistant' : 'User';
    return `${role}: ${String(turn.text || '')}`;
  }).join('\n\n');
}

function llama3InstructPrompt(system, turns) {
  const message = (role, text) =>
    `<|start_header_id|>${role}<|end_header_id|>\n\n${String(text || '').trim()}<|eot_id|>`;
  let prompt = '<|begin_of_text|>';
  if (String(system || '').trim()) prompt += message('system', system);
  return prompt + (turns || []).map((turn) => {
    const role = turn.role === 'assistant' ? 'assistant' : 'user';
    return message(role, turn.text);
  }).join('') + '<|start_header_id|>assistant<|end_header_id|>\n\n';
}

function isLlama3Instruct({ owner, name }) {
  return owner === 'meta' && /^meta-llama-3-(?:8b|70b)-instruct$/.test(name);
}

function outputText(output) {
  if (typeof output === 'string') return output;
  if (Array.isArray(output) && output.every((part) => typeof part === 'string')) return output.join('');
  return '';
}

async function responseError(response, apiKey, action) {
  let detail = '';
  try { detail = redactApiKey(await response.text(), apiKey).slice(0, 300); } catch (_) { }
  const suffix = detail ? `：${detail}` : '';
  return Object.assign(new Error(`Replicate ${action}失败（HTTP ${response.status}）${suffix}`), { status: response.status });
}

function parseSseEvent(block) {
  let event = 'message';
  const data = [];
  for (const line of block.split(/\r?\n/)) {
    if (line.startsWith('event:')) event = line.slice(6).trim();
    if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
  }
  return { event, data: data.join('\n') };
}

function streamUrl(prediction) {
  try {
    const url = new URL(prediction?.urls?.stream);
    // Predictions also use regional hosts such as stream-b.svc.rno3.c.replicate.net.
    const trusted = ['stream.replicate.com', 'streaming.api.replicate.com'].includes(url.hostname) ||
      url.hostname.endsWith('.replicate.net');
    return trusted && url.protocol === 'https:' && !url.username && !url.password && !url.port ? url.href : '';
  } catch (_) {
    return '';
  }
}

function cancelUrl(prediction) {
  const id = prediction && prediction.id;
  return id ? `${REPLICATE_API_BASE}/predictions/${encodeURIComponent(id)}/cancel` : '';
}

function terminalStatus(status) {
  return ['succeeded', 'successful', 'failed', 'canceled'].includes(status);
}

async function streamReplicate({ apiKey, model, system, turns, imageDataUrl, maxTokens, onToken, signal, fetchImpl = fetch }) {
  if (imageDataUrl) {
    throw new Error('Replicate 当前回答模型只支持文本输入，不能同时发送截图。请换用支持图片的服务商。');
  }
  const parsedModel = parseModel(model);
  // Qwen3.7's SSE can replay partial prefixes with new event IDs. Its final
  // prediction output is canonical; do not attempt to deduplicate natural text.
  const finalOutputOnly = parsedModel.owner === 'qwen' && parsedModel.name === 'qwen3-7-plus';
  const headers = { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' };
  // The live schema for Llama 3's current Replicate version exposes only
  // `prompt`, `max_tokens`, and `prompt_template: {prompt}`. Format the full
  // chat dialog ourselves so Blbe's system instructions are not discarded.
  const input = isLlama3Instruct(parsedModel)
    ? { prompt: llama3InstructPrompt(system, turns), prompt_template: '{prompt}', max_tokens: maxTokens }
    : { prompt: plainPrompt(system, turns), max_tokens: maxTokens };
  const url = parsedModel.version
    ? `${REPLICATE_API_BASE}/predictions`
    : `${REPLICATE_API_BASE}/models/${encodeURIComponent(parsedModel.owner)}/${encodeURIComponent(parsedModel.name)}/predictions`;
  const body = parsedModel.version
    ? { version: `${parsedModel.owner}/${parsedModel.name}:${parsedModel.version}`, input, stream: true }
    : { input, stream: true };

  if (finalOutputOnly) {
    delete body.stream;
    headers.Prefer = 'wait=5';
  }

  if (signal?.aborted) throw signal.reason || new Error('Replicate 请求已取消。');
  const createResponse = await fetchImpl(url, { method: 'POST', headers, body: JSON.stringify(body), signal });
  if (!createResponse.ok) throw await responseError(createResponse, apiKey, '预测请求');
  const prediction = await createResponse.json();
  if (terminalStatus(prediction.status)) {
    if (prediction.status === 'failed') throw new Error(`Replicate 预测失败：${redactApiKey(prediction.error || '未知错误', apiKey)}`);
    if (prediction.status === 'canceled') throw new Error('Replicate 预测已取消。');
    const text = outputText(prediction.output);
    if (text) onToken(text);
    return text;
  }

  const urlForStream = streamUrl(prediction);
  let canceled = false;
  let completed = false;
  let cancelPromise;
  const cancel = () => {
    if (!canceled) {
      canceled = true;
      const urlForCancel = cancelUrl(prediction);
      cancelPromise = urlForCancel
        ? fetchImpl(urlForCancel, {
          method: 'POST', headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(5000), redirect: 'error'
        }).catch(() => {})
        : Promise.resolve();
    }
    return cancelPromise;
  };
  if (signal?.aborted) {
    void cancel();
    throw signal.reason || new Error('Replicate 请求已取消。');
  }
  if (!finalOutputOnly && !urlForStream) {
    void cancel();
    throw new Error('Replicate 模型没有提供文本流输出。请选择支持流式文本输出的模型。');
  }
  const onAbort = () => { void cancel(); };
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    if (finalOutputOnly) {
      if (!prediction.id) throw new Error('Replicate 没有返回预测 ID。');
      const predictionUrl = `${REPLICATE_API_BASE}/predictions/${encodeURIComponent(prediction.id)}`;
      while (true) {
        const response = await fetchImpl(predictionUrl, { headers, signal, redirect: 'error' });
        if (!response.ok) throw await responseError(response, apiKey, '预测查询');
        const result = await response.json();
        if (terminalStatus(result.status)) {
          completed = true;
          if (result.status === 'failed') throw new Error(`Replicate 预测失败：${redactApiKey(result.error || '未知错误', apiKey)}`);
          if (result.status === 'canceled') throw new Error('Replicate 预测已取消。');
          signal?.throwIfAborted();
          const text = outputText(result.output);
          if (text) onToken(text);
          return text;
        }
        await delay(500, undefined, { signal });
      }
    }
    const streamResponse = await fetchImpl(urlForStream, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'text/event-stream' }, signal, redirect: 'error'
    });
    if (!streamResponse.ok) throw await responseError(streamResponse, apiKey, '流式请求');
    if (!streamResponse.body) throw new Error('Replicate 没有返回流式响应。');

    const decoder = new TextDecoder();
    let buffered = '';
    let full = '';
    for await (const chunk of streamResponse.body) {
      buffered += decoder.decode(chunk, { stream: true });
      const events = buffered.split(/\r?\n\r?\n/);
      buffered = events.pop();
      for (const rawEvent of events) {
        const { event, data } = parseSseEvent(rawEvent);
        if (event === 'output' && data) {
          full += data;
          onToken(data);
        } else if (event === 'error') {
          let detail = data;
          try { detail = JSON.parse(data).detail || data; } catch (_) { }
          throw new Error(`Replicate 预测失败：${redactApiKey(detail, apiKey)}`);
        } else if (event === 'done') {
          let reason = '';
          try { reason = JSON.parse(data).reason || ''; } catch (_) { }
          if (reason === 'canceled') throw new Error('Replicate 预测已取消。');
          if (reason === 'error') throw new Error('Replicate 预测失败。');
          completed = true;
          return full;
        }
      }
    }
    if (!completed) throw new Error('Replicate 流式响应在完成前断开。');
    return full;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    if (!completed) void cancel();
  }
}

module.exports = { DEFAULT_REPLICATE_MODEL, REPLICATE_API_BASE, streamReplicate };
