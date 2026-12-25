const assert = require('node:assert/strict');
const test = require('node:test');

const { DEFAULT_REPLICATE_MODEL, streamReplicate } = require('../src/replicate');

function response({ ok = true, status = 200, statusText = 'OK', json, text = '', body } = {}) {
  return {
    ok,
    status,
    statusText,
    json: async () => json,
    text: async () => text,
    body
  };
}

async function* chunks(...values) {
  for (const value of values) yield new TextEncoder().encode(value);
}

test('the default Qwen model sends instructions and user text using its live input schema', async () => {
  assert.equal(DEFAULT_REPLICATE_MODEL, 'qwen/qwen3-7-plus');
  let request;
  const text = await streamReplicate({ apiKey: 'test-token', model: DEFAULT_REPLICATE_MODEL,
    system: '用中文回答', turns: [{ role: 'user', text: '介绍你的项目' }], maxTokens: 900, onToken() {},
    fetchImpl: async (url, init) => {
      request = { url, body: JSON.parse(init.body) };
      return response({ json: { status: 'succeeded', output: ['参考回答'] } });
    }
  });
  assert.equal(request.url, 'https://api.replicate.com/v1/models/qwen/qwen3-7-plus/predictions');
  assert.deepEqual(request.body.input, { prompt: 'System: 用中文回答\n\nUser: 介绍你的项目', max_tokens: 900 });
  assert.equal(text, '参考回答');
});

test('creates a streaming prediction with the documented Llama text input schema', async () => {
  const calls = [];
  const tokens = [];
  const text = await streamReplicate({
    apiKey: 'r8_test_secret',
    model: 'meta/meta-llama-3-8b-instruct',
    system: 'Answer in Chinese.',
    turns: [{ role: 'user', text: 'Hello' }, { role: 'assistant', text: 'Hi' }, { role: 'user', text: 'Question' }],
    maxTokens: 123,
    onToken: (token) => tokens.push(token),
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      if (calls.length === 1) {
        return response({ json: { id: 'prediction-1', urls: { stream: 'https://stream.replicate.com/prediction-1', cancel: 'https://api.replicate.test/cancel' } } });
      }
      return response({ body: chunks('event: output\ndata: 你', '好\n\nevent: done\ndata: {}\n\n') });
    }
  });

  assert.equal(calls[0].url, 'https://api.replicate.com/v1/models/meta/meta-llama-3-8b-instruct/predictions');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer r8_test_secret');
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    input: {
      prompt: '<|begin_of_text|><|start_header_id|>system<|end_header_id|>\n\nAnswer in Chinese.<|eot_id|><|start_header_id|>user<|end_header_id|>\n\nHello<|eot_id|><|start_header_id|>assistant<|end_header_id|>\n\nHi<|eot_id|><|start_header_id|>user<|end_header_id|>\n\nQuestion<|eot_id|><|start_header_id|>assistant<|end_header_id|>\n\n',
      prompt_template: '{prompt}',
      max_tokens: 123
    },
    stream: true
  });
  assert.equal(calls[1].init.headers.Accept, 'text/event-stream');
  assert.equal(text, '你好');
  assert.deepEqual(tokens, ['你好']);
});

test('accepts the regional Replicate stream endpoint returned by the live API', async () => {
  const calls = [];
  const text = await streamReplicate({ apiKey: 'test-token', model: 'qwen/qwen3-235b-a22b-instruct-2507',
    system: '', turns: [], maxTokens: 10, onToken() {},
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      if (calls.length === 1) return response({ json: { id: 'prediction-1',
        urls: { stream: 'https://stream-b.svc.rno3.c.replicate.net/v1/streams/test' } } });
      return response({ body: chunks('event: output\ndata: connected\n\nevent: done\ndata: {}\n\n') });
    }
  });
  assert.equal(text, 'connected');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url, 'https://stream-b.svc.rno3.c.replicate.net/v1/streams/test');
  assert.equal(calls[1].init.redirect, 'error');
});

test('rejects look-alike regional hosts, credentials, insecure URLs and unexpected ports', async () => {
  for (const stream of ['https://replicate.net.attacker.example/stream', 'https://evilreplicate.net/stream',
    'http://stream-b.svc.rno3.c.replicate.net/stream', 'https://user:pass@stream.replicate.com/stream',
    'https://stream-b.svc.rno3.c.replicate.net:8443/stream']) {
    const calls = [];
    await assert.rejects(streamReplicate({ apiKey: 'test-token', model: 'qwen/qwen3-235b-a22b-instruct-2507',
      system: '', turns: [], maxTokens: 10, onToken() {}, fetchImpl: async (url) => {
        calls.push(url);
        return response({ json: { id: 'prediction-1', urls: { stream } } });
      } }), /没有提供文本流输出/);
    assert.equal(calls.length, 2);
    assert.ok(calls.every(url => url.startsWith('https://api.replicate.com/')));
  }
});

test('uses the version prediction endpoint when the configured model includes :version', async () => {
  const calls = [];
  await streamReplicate({
    apiKey: 'r8_test_secret',
    model: 'meta/meta-llama-3-70b-instruct:version123',
    system: 'Follow the system instruction.',
    turns: [{ role: 'user', text: 'Hello' }],
    maxTokens: 10,
    onToken: () => {},
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return response({ json: { status: 'succeeded', output: ['done'] } });
    }
  });
  assert.equal(calls[0].url, 'https://api.replicate.com/v1/predictions');
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.version, 'meta/meta-llama-3-70b-instruct:version123');
  assert.equal(body.input.prompt_template, '{prompt}');
  assert.match(body.input.prompt, /^<\|begin_of_text\|><\|start_header_id\|>system<\|end_header_id\|>\n\nFollow the system instruction\.<\|eot_id\|>/);
});

test('rejects unsupported image input before it creates a prediction', async () => {
  await assert.rejects(
    streamReplicate({
      apiKey: 'r8_test_secret', model: DEFAULT_REPLICATE_MODEL, system: '', turns: [], maxTokens: 10,
      imageDataUrl: 'data:image/png;base64,AA==', onToken: () => {},
      fetchImpl: async () => assert.fail('fetch must not be called')
    }),
    /只支持文本输入/
  );
});

test('does not create a prediction when its signal is already aborted', async () => {
  const abort = new AbortController();
  abort.abort(new Error('session stopped'));
  await assert.rejects(
    streamReplicate({
      apiKey: 'r8_test_secret', model: DEFAULT_REPLICATE_MODEL, system: '', turns: [], maxTokens: 10,
      signal: abort.signal, onToken: () => {}, fetchImpl: async () => assert.fail('fetch must not be called')
    }),
    /session stopped/
  );
});

test('does not send credentials to an untrusted stream URL and cancels that prediction', async () => {
  const calls = [];
  await assert.rejects(
    streamReplicate({
      apiKey: 'r8_test_secret', model: 'qwen/qwen3-235b-a22b-instruct-2507', system: '', turns: [], maxTokens: 10, onToken: () => {},
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        return response({ json: { id: 'prediction-1', urls: { stream: 'https://attacker.example/stream' } } });
      }
    }),
    /没有提供文本流输出/
  );
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url, 'https://api.replicate.com/v1/predictions/prediction-1/cancel');
  assert.equal(calls[1].init.headers.Authorization, 'Bearer r8_test_secret');
});

test('cancels a prediction that returns no stream URL', async () => {
  const calls = [];
  await assert.rejects(
    streamReplicate({
      apiKey: 'r8_test_secret', model: 'qwen/qwen3-235b-a22b-instruct-2507', system: '', turns: [], maxTokens: 10, onToken: () => {},
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        return response({ json: { id: 'prediction-1', urls: {} } });
      }
    }),
    /没有提供文本流输出/
  );
  assert.equal(calls[1].url, 'https://api.replicate.com/v1/predictions/prediction-1/cancel');
});

test('cancels a created prediction after the caller aborts', async () => {
  const calls = [];
  const abort = new AbortController();
  let releaseStream;
  const pendingStream = new Promise((resolve) => { releaseStream = resolve; });
  const running = streamReplicate({
    apiKey: 'r8_test_secret', model: 'qwen/qwen3-235b-a22b-instruct-2507', system: '', turns: [], maxTokens: 10,
    signal: abort.signal, onToken: () => {},
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      if (calls.length === 1) return response({ json: { id: 'prediction-1', urls: { stream: 'https://stream.replicate.com/prediction-1', cancel: 'https://api.replicate.com/v1/predictions/prediction-1/cancel' } } });
      if (calls.length === 2) {
        await pendingStream;
        throw abort.signal.reason;
      }
      return response({ json: { status: 'canceled' } });
    }
  });
  await new Promise((resolve) => setImmediate(resolve));
  abort.abort(new Error('session stopped'));
  releaseStream();
  await assert.rejects(running, /session stopped/);
  assert.equal(calls[2].url, 'https://api.replicate.com/v1/predictions/prediction-1/cancel');
  assert.equal(calls[2].init.method, 'POST');
  assert.equal(calls[2].init.headers.Authorization, 'Bearer r8_test_secret');
});

test('finishes on the SSE done event without waiting for the remote stream to close', async () => {
  let closed = false;
  async function* hangingStream() {
    try {
      yield new TextEncoder().encode('event: output\ndata: done\n\nevent: done\ndata: {}\n\n');
      await new Promise(() => {});
    } finally {
      closed = true;
    }
  }
  const text = await Promise.race([
    streamReplicate({
      apiKey: 'r8_test_secret', model: 'qwen/qwen3-235b-a22b-instruct-2507', system: '', turns: [], maxTokens: 10, onToken: () => {},
      fetchImpl: async (_url, init) => init.headers.Accept
        ? response({ body: hangingStream() })
        : response({ json: { id: 'prediction-1', urls: { stream: 'https://stream.replicate.com/prediction-1' } } })
    }),
    new Promise((_, reject) => setImmediate(() => reject(new Error('stream did not finish on done'))))
  ]);
  assert.equal(text, 'done');
  assert.equal(closed, true);
});

test('cancels a prediction when the SSE reports an error or ends early', async (t) => {
  for (const [name, body, expected] of [
    ['error', chunks('event: error\ndata: {"detail":"model failed"}\n\n'), /model failed/],
    ['early EOF', chunks('event: output\ndata: partial\n\n'), /完成前断开/]
  ]) {
    await t.test(name, async () => {
      const calls = [];
      await assert.rejects(
        streamReplicate({
          apiKey: 'r8_test_secret', model: 'qwen/qwen3-235b-a22b-instruct-2507', system: '', turns: [], maxTokens: 10, onToken: () => {},
          fetchImpl: async (url, init) => {
            calls.push({ url, init });
            if (calls.length === 1) return response({ json: { id: 'prediction-1', urls: { stream: 'https://stream.replicate.com/prediction-1' } } });
            if (calls.length === 2) return response({ body });
            return response({ json: { status: 'canceled' } });
          }
        }),
        expected
      );
      assert.equal(calls[2].url, 'https://api.replicate.com/v1/predictions/prediction-1/cancel');
    });
  }
});

test('does not include the API key in provider errors', async () => {
  await assert.rejects(
    streamReplicate({
      apiKey: 'r8_test_secret', model: DEFAULT_REPLICATE_MODEL, system: '', turns: [], maxTokens: 10, onToken: () => {},
      fetchImpl: async () => response({ ok: false, status: 401, statusText: 'Unauthorized', text: 'bad token r8_test_secret' })
    }),
    (error) => error.message.includes('HTTP 401') && !error.message.includes('r8_test_secret')
  );
});

test('preserves an HTTP status for the LLM error mapper', async () => {
  await assert.rejects(
    streamReplicate({
      apiKey: 'r8_test_secret', model: DEFAULT_REPLICATE_MODEL, system: '', turns: [], maxTokens: 10, onToken: () => {},
      fetchImpl: async () => response({ ok: false, status: 429, statusText: 'Too Many Requests', text: 'try later' })
    }),
    (error) => error.status === 429
  );
});

test('surfaces a terminal failed prediction without opening a stream or cancelling it', async () => {
  let requests = 0;
  await assert.rejects(
    streamReplicate({
      apiKey: 'r8_test_secret', model: DEFAULT_REPLICATE_MODEL, system: '', turns: [], maxTokens: 10, onToken: () => {},
      fetchImpl: async () => {
        requests += 1;
        return response({ json: { status: 'failed', error: 'model rejected the prompt' } });
      }
    }),
    /model rejected the prompt/
  );
  assert.equal(requests, 1);
});

test('Qwen3.7 emits only the canonical completed output, not repeated SSE fragments', async () => {
  const calls = [];
  const tokens = [];
  const text = await streamReplicate({
    apiKey: 'test-token', model: DEFAULT_REPLICATE_MODEL, turns: [], maxTokens: 100,
    onToken: token => tokens.push(token),
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      if (url.includes('stream.replicate.com')) {
        return response({ body: chunks('event: output\ndata: 回答\n\nevent: output\ndata: 回答完整\n\nevent: done\ndata: {}\n\n') });
      }
      return response({ json: calls.length === 1
        ? { id: 'qwen-1', status: 'processing', urls: { stream: 'https://stream.replicate.com/qwen-1' } }
        : { id: 'qwen-1', status: 'succeeded', output: ['回答', '完整'] } });
    }
  });
  assert.equal(text, '回答完整');
  assert.deepEqual(tokens, ['回答完整']);
  assert.equal(calls[1].url, 'https://api.replicate.com/v1/predictions/qwen-1');
  assert.equal(JSON.parse(calls[0].init.body).stream, undefined);
});

test('Qwen3.7 polling cancels promptly when the caller aborts between queries', async () => {
  const abort = new AbortController();
  const calls = [];
  await assert.rejects(streamReplicate({
    apiKey: 'test-token', model: DEFAULT_REPLICATE_MODEL, turns: [], maxTokens: 100,
    signal: abort.signal, onToken: () => assert.fail('partial output must not be emitted'),
    fetchImpl: async (url, init) => {
      calls.push(url);
      if (url.endsWith('/cancel')) return response();
      if (init.method === 'POST') return response({ json: { id: 'qwen-1', status: 'processing' } });
      abort.abort();
      return response({ json: { id: 'qwen-1', status: 'processing', output: ['partial'] } });
    }
  }), { name: 'AbortError' });
  assert.equal(calls.filter(url => url.endsWith('/cancel')).length, 1);
});

test('Qwen3.7 polling surfaces a terminal failure without emitting partial output', async () => {
  const calls = [];
  await assert.rejects(streamReplicate({
    apiKey: 'test-token', model: DEFAULT_REPLICATE_MODEL, turns: [], maxTokens: 100,
    onToken: () => assert.fail('failed output must not be emitted'),
    fetchImpl: async (url, init) => {
      calls.push(url);
      return response({ json: init.method === 'POST'
        ? { id: 'qwen-1', status: 'processing' }
        : { status: 'failed', output: ['partial'], error: 'upstream failed' } });
    }
  }), /upstream failed/);
  assert.equal(calls.length, 2);
});

test('Qwen3.7 does not emit a success response that races with cancellation', async () => {
  const abort = new AbortController();
  await assert.rejects(streamReplicate({
    apiKey: 'test-token', model: DEFAULT_REPLICATE_MODEL, turns: [], maxTokens: 100,
    signal: abort.signal, onToken: () => assert.fail('cancelled output must not be emitted'),
    fetchImpl: async (url, init) => {
      if (url.endsWith('/cancel')) return response();
      if (init.method === 'POST') return response({ json: { id: 'qwen-1', status: 'processing' } });
      abort.abort();
      return response({ json: { status: 'succeeded', output: ['late answer'] } });
    }
  }), { name: 'AbortError' });
});
