const test = require('node:test');
const assert = require('node:assert/strict');
const { createHealthCheck, configurationSummary, configurationHash, matchesKeywords, safeFailureDetail } = require('../src/health-check');

test('runs applicable checks in order, records timing, and skips inapplicable backups', async () => {
  const updates = [];
  const check = createHealthCheck({
    onUpdate: (state) => updates.push(state),
    adapters: {
      auth: async () => ({ status: 'ok', detail: '鉴权有效' }),
      answer: async () => ({ text: '这是固定诊断回答。', firstTokenMs: 3 }),
      transcription: async () => ({ text: '你好，这是声音检测，现在开始模拟面试。' }),
      permissions: async () => ({ mic: 'unknown', system: 'unknown' }),
      microphone: async () => ({ status: 'unverified', detail: '请说话重试' }),
      systemAudio: async () => ({ status: 'unverified', detail: '请播放外部测试音源' })
    }
  });
  const state = await check.start({ provider: 'openai', model: 'gpt', sttProvider: 'openai', backupAnswerModels: [] }, { authApplicable: true, answerApplicable: true, sttApplicable: true });
  assert.equal(state.running, false);
  assert.deepEqual(state.items.slice(-3).map(item => item.id), ['microphone', 'permissions', 'system-audio']);
  assert.equal(state.items.find((item) => item.id === 'answer').status, 'ok');
  assert.equal(state.items.find((item) => item.id === 'answer-backup').status, 'skipped');
  assert.equal(state.items.find((item) => item.id === 'microphone').status, 'unverified');
  assert.ok(updates.some((update) => update.running));
});

test('cancellation prevents late results from overwriting a new run', async () => {
  let resolveOld;
  let calls = 0;
  const check = createHealthCheck({ adapters: {
    auth: () => ++calls === 1 ? new Promise((resolve) => { resolveOld = resolve; }) : Promise.resolve({ status: 'unverified' }),
    answer: async () => ({ text: '诊断回答' }), transcription: async () => ({ text: '声音检测 面试' }),
    permissions: async () => ({}), microphone: async () => ({ status: 'unverified' }), systemAudio: async () => ({ status: 'unverified' })
  } });
  const old = check.start({ provider: 'openai', sttProvider: 'openai' }, { authApplicable: true });
  await Promise.resolve();
  check.stop();
  const fresh = await check.start({ provider: 'openai', sttProvider: 'openai' }, { authApplicable: true });
  resolveOld({ status: 'ok' });
  await old;
  assert.equal(fresh.runId, check.state().runId);
  assert.notEqual(fresh.items.find((item) => item.id === 'auth').status, 'ok');
});

test('timeout aborts the provider work and stop publishes an inactive state immediately', async () => {
  let childSignal;
  const updates = [];
  const check = createHealthCheck({
    onUpdate: (state) => updates.push(state),
    adapters: {
      auth: (_settings, signal) => new Promise((_resolve, reject) => {
        childSignal = signal;
        signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { code: 'ABORTED' })), { once: true });
      }),
      answer: async () => ({}), transcription: async () => ({}), permissions: async () => ({}),
      microphone: async () => ({}), systemAudio: async () => ({})
    }
  });
  const result = await check.start({}, { authApplicable: true, timeoutMs: 5 });
  assert.equal(result.items.find((entry) => entry.id === 'auth').status, 'failed');
  assert.equal(childSignal.aborted, true);

  const pending = check.start({}, { authApplicable: true, timeoutMs: 1000 });
  await Promise.resolve();
  check.stop();
  assert.equal(check.state().running, false);
  assert.ok(check.state().completedAt, 'stopped runs retain an end timestamp');
  assert.equal(updates.at(-1).running, false);
  await pending;
});

test('configuration hashes exclude secrets and diagnostic text matches Chinese keywords', () => {
  const settings = { provider: 'openai', apiKeys: { openai: 'secret' }, resumeText: 'private', models: { openai: 'gpt' } };
  const hash = configurationHash(settings);
  assert.match(hash, /^[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(configurationSummary(settings)).includes('secret'), false);
  assert.equal(matchesKeywords('你好，这是声音检测，现在开始模拟面试。', ['声音', '检测', '面试']), true);
  assert.equal(safeFailureDetail({ status: 401 }), '鉴权被拒绝，请检查密钥。');
  assert.equal(safeFailureDetail({ status: 429 }), '额度不足或请求受限。');
});

test('answer validation requires bullet highlights and a spoken paragraph without a fixed length', () => {
  const { validAnswerFormat } = require('../src/health-check');
  assert.equal(validAnswerFormat('连接正常'), false);
  assert.equal(validAnswerFormat('- **准备**：了解职责。\n- **练习**：梳理案例。\n\n我会做好准备。'), true);
  assert.equal(validAnswerFormat('- **准备**：了解职责。\n- **练习**：梳理案例。'), false);
});

test('answer format accepts fully bold points without requiring trailing plain text', () => {
  const { validAnswerFormat } = require('../src/health-check');
  assert.equal(validAnswerFormat('- **软件工程背景**\n- **为这次面试做了准备**\n\n我是一名软件工程师。'), true);
  for (const text of [
    '- ** **\n- **准备**\n\n我的回答。',
    '- **背景**\n\n我的回答。',
    '- **一**\n- **二**\n- **三**\n- **四**\n\n我的回答。',
    '- **背景**\n- **准备**',
    '- **背景**\n- **准备**\n\n我的回答。\n\n额外段落。'
  ]) assert.equal(validAnswerFormat(text), false);
});

test('history freshness preserves results and distinguishes devices, age and configuration', () => {
  const { historyState, STALE_AFTER_MS } = require('../src/health-check');
  const settings = { provider: 'openai', apiKeys: { openai: 'one' } };
  const record = { startedAt: 100, completedAt: 200, configHash: configurationHash(settings), items: [{ status: 'ok' }] };
  assert.equal(historyState(record, settings, 300).stale, false);
  assert.equal(historyState(record, {...settings,apiKeys:{openai:'two'}}, 300).staleReason, 'configuration');
  assert.equal(historyState(record, settings, 300, 250).staleReason, 'device');
  assert.equal(historyState(record, settings, 201 + STALE_AFTER_MS).staleReason, 'age');
  assert.equal(record.items[0].status, 'ok');
});

test('manual retry waiting has no deadline but remains cancellable', async () => {
  const { timed } = require('../src/health-check');
  const controller = new AbortController();
  let child;
  const waiting = timed(signal => { child = signal; return new Promise(() => {}); }, controller.signal, null);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(child.aborted, false);
  controller.abort();
  await assert.rejects(waiting, error => error.code === 'ABORTED');
  assert.equal(child.aborted, true);
});
