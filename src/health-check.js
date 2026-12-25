const crypto = require('crypto');

const CLOUD_TIMEOUT_MS = 10000;
const STALE_AFTER_MS = 24 * 60 * 60 * 1000;
const FIXED_QUESTION = '请介绍一下你自己，以及你如何准备这次面试。';
const FIXED_ANSWER_SYSTEM = '你正在执行 blbe 的连接诊断。只用简体中文回答一句简短、自然的话。';
const EXPECTED_KEYWORDS = ['声音', '检测', '面试'];

function configurationSummary(settings = {}) {
  const keys = settings.apiKeys || {};
  return {
    provider: settings.provider || '', model: (settings.models || {})[settings.provider] || '',
    sttProvider: settings.sttProvider || '', sttModel: settings.sttModel || '',
    localWhisper: settings.localWhisper?.modelId || '',
    configured: Object.fromEntries(Object.keys(keys).map((name) => [name, Boolean(keys[name])]))
  };
}
function configurationHash(settings) {
  const keys = settings.apiKeys || {};
  return crypto.createHash('sha256').update(JSON.stringify({
    ...configurationSummary(settings), backend: 'display-media-loopback-v1', platform: process.platform, electron: process.versions.electron || '', answerLength: settings.answerLength, sttLanguage: settings.sttLanguage,
    baseUrl: settings.baseUrl, azureEndpoint: settings.azureEndpoint, minimaxRegion: settings.minimaxRegion,
    localWhisperOptions: settings.localWhisper,
    keyMaterial: Object.fromEntries(Object.entries(keys).map(([name, value]) => [name, crypto.createHash('sha256').update(String(value || '')).digest('hex')]))
  })).digest('hex');
}
function normalize(text) { return String(text || '').replace(/[\s，。！？、,.!?]/g, ''); }
function matchesKeywords(text, keywords = EXPECTED_KEYWORDS) {
  const normalized = normalize(text);
  return keywords.filter((word) => normalized.includes(normalize(word))).length >= 2;
}
function validAnswerFormat(text) {
  const parts = String(text || '').trim().split(/\n\s*\n/);
  if (parts.length !== 2) return false;
  const bullets = parts[0].split('\n');
  return bullets.length >= 2 && bullets.length <= 3 && bullets.every((line) => {
    const highlight = /^[-*]\s+\*\*([^*]+)\*\*/.exec(line);
    return Boolean(highlight?.[1].trim());
  }) &&
    Boolean(parts[1].trim()) && !/^(?:#|[-*] |\d+[.)])/m.test(parts[1]);
}
function historyState(record, settings, now = Date.now(), deviceChangedAt = 0) {
  const staleReason = !record.completedAt ? null
    : record.configHash !== configurationHash(settings) ? 'configuration'
    : Math.max(record.deviceChangedAt || 0, deviceChangedAt) > (record.startedAt || 0) ? 'device'
    : now - record.completedAt > STALE_AFTER_MS ? 'age' : null;
  return { ...record, stale: Boolean(staleReason), staleReason };
}
function safeFailureDetail(error) {
  if (error?.code === 'CONFIGURATION') return '尚未配置必需的服务，请填写密钥和模型。';
  if (error?.code === 'LOCAL_MODEL') return '本地模型未就绪，请检查运行时并完成模型下载；未调用云端。';
  if (error?.code === 'LOCAL_TIMEOUT') return '本地模型加载或转写超过预算，请检查模型后重试；未调用云端。';
  if (error?.code === 'LOCAL_LANGUAGE') return '当前本地模型只支持英文，无法验证中文；请选择多语言模型。';
  if (['ENOTFOUND', 'ECONNREFUSED', 'ECONNRESET', 'EAI_AGAIN'].includes(error?.code) || /fetch failed|network|connection error/i.test(error?.message || '')) return '网络连接失败，请检查网络或服务地址。';
  if (error?.code === 'TIMEOUT') return '检测超时，请检查网络、密钥或模型。';
  if (error?.status === 401 || error?.status === 403 || /invalid_api_key|authentication|unexpected server response: (401|403)/i.test(`${error?.code || error?.status || ''} ${error?.message || ''}`)) return '鉴权被拒绝，请检查密钥。';
  if (error?.status === 402 || error?.status === 429 || /RESOURCE_EXHAUSTED|insufficient_quota|rate_limit_exceeded/.test(error?.code || error?.status || '')) return '额度不足或请求受限。';
  if (error?.status === 404) return '模型不存在或不可用。';
  return '检测失败：请检查配置、网络或权限。';
}
function timed(task, signal, timeoutMs = CLOUD_TIMEOUT_MS) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
      fn(value);
    };
    const child = new AbortController();
    const timeout = timeoutMs === null ? null : setTimeout(() => { child.abort(); finish(reject, Object.assign(new Error('检测超时，请检查网络、密钥或模型。'), { code: 'TIMEOUT' })); }, timeoutMs);
    const abort = () => { child.abort(); finish(reject, Object.assign(new Error('检测已停止。'), { code: 'ABORTED' })); };
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) { abort(); return; }
    Promise.resolve().then(() => { child.signal.throwIfAborted(); return task(child.signal); }).then(
      (value) => finish(resolve, { value, elapsedMs: Date.now() - started }),
      (error) => finish(reject, error)
    );
  });
}
function item(id, label, status = 'pending', detail = '') { return { id, label, status, detail, elapsedMs: null }; }

function createHealthCheck({ adapters, onUpdate = () => {}, now = Date.now } = {}) {
  let runId = 0;
  let controller = null;
  let current = { runId: 0, running: false, startedAt: null, completedAt: null, configHash: null, items: [] };
  function publish() { onUpdate({ ...current, items: current.items.map((entry) => ({ ...entry })) }); }
  function update(id, patch, mine) {
    if (mine !== runId || controller?.signal.aborted) return;
    const index = current.items.findIndex((entry) => entry.id === id);
    if (index >= 0) current.items[index] = { ...current.items[index], ...patch };
    publish();
  }
  async function execute(spec, mine, signal) {
    if (!spec.applicable) return update(spec.id, { status: 'skipped', detail: spec.skipReason || '未配置 / 不适用' }, mine);
    update(spec.id, { status: 'running' }, mine);
    const started = Date.now();
    try {
      const { value, elapsedMs } = await timed((child) => spec.run(child), signal, spec.timeoutMs);
      if (mine !== runId || signal.aborted) return;
      const result = value || {};
      update(spec.id, { status: result.status || 'ok', detail: result.detail || '', elapsedMs: result.elapsedMs ?? elapsedMs, firstTokenMs: result.meta?.firstTokenMs, slow: result.slow ?? (!spec.interactive && elapsedMs > 3000), conditions: result.conditions }, mine);
    } catch (error) {
      if (mine !== runId || signal.aborted || error.code === 'ABORTED') return;
      update(spec.id, { status: 'failed', detail: safeFailureDetail(error.code === 'TIMEOUT' && spec.local ? { code: 'LOCAL_TIMEOUT' } : error), elapsedMs: Date.now() - started }, mine);
    }
  }
  return {
    state: () => ({ ...current, items: current.items.map((entry) => ({ ...entry })) }),
    updateItem(id, patch, expectedRunId = runId) { update(id, patch, expectedRunId); },
    stop() {
      if (!controller || !current.running) return;
      controller.abort();
      current.running = false;
      current.cancelled = true;
      current.completedAt = now();
      current.items = current.items.map((entry) => ['pending', 'running'].includes(entry.status) ? { ...entry, status: 'unverified', detail: '检测已停止，尚未验证。' } : entry);
      publish();
    },
    async start(settings, options = {}) {
      controller?.abort();
      const mine = ++runId;
      controller = new AbortController();
      const signal = controller.signal;
      const answerBackups = options.answerBackups || [];
      const sttBackups = options.sttBackups || [];
      const specs = [
        { id: 'auth', label: '网络和密钥', applicable: Boolean(options.authApplicable), run: (child) => adapters.auth(settings, child) },
        { id: 'answer', label: '回答模型', applicable: Boolean(options.answerApplicable), run: (child) => adapters.answer(settings, child) },
        ...answerBackups.map((model) => ({ id: `answer-backup:${model}`, label: `备用回答模型 · ${model}`, applicable: true, run: (child) => adapters.answerBackup(settings, model, child) })),
        ...(answerBackups.length ? [] : [{ id: 'answer-backup', label: '备用回答模型', applicable: false, skipReason: '未配置 / 不适用' }]),
        { id: 'transcription', label: '转写', applicable: Boolean(options.sttApplicable), local: options.local, timeoutMs: options.sttTimeoutMs, run: (child) => adapters.transcription(settings, child) },
        ...sttBackups.map((provider) => ({ id: `transcription-backup:${provider}`, label: `备用转写 · ${provider}`, applicable: true, local: options.local, timeoutMs: options.sttTimeoutMs, run: (child) => adapters.transcriptionBackup(settings, provider, child) })),
        ...(sttBackups.length ? [] : [{ id: 'transcription-backup', label: '备用转写', applicable: false, skipReason: '未配置 / 不适用' }]),
        { id: 'microphone', label: '麦克风授权与声音', applicable: true, interactive: true, timeoutMs: options.microphoneTimeoutMs, run: (child) => adapters.microphone(settings, child) },
        { id: 'permissions', label: '采集权限', applicable: true, run: (child) => adapters.permissions(settings, child) },
        { id: 'system-audio', label: '系统音频回采与转写', applicable: true, interactive: true, timeoutMs: options.systemAudioTimeoutMs, run: (child) => adapters.systemAudio(settings, child) }
      ];
      current = {
        runId: mine, running: true, startedAt: now(), completedAt: null, cancelled: false, configHash: configurationHash(settings),
        items: specs.map((spec) => item(spec.id, spec.label, spec.applicable ? 'pending' : 'skipped', spec.applicable ? '' : (spec.skipReason || '未配置 / 不适用')))
      };
      publish();
      for (const spec of specs) {
        if (signal.aborted || mine !== runId) break;
        await execute({ ...spec, timeoutMs: options.timeoutMs || spec.timeoutMs }, mine, signal);
      }
      if (mine === runId && !signal.aborted) {
        current.running = false;
        current.completedAt = now();
        publish();
      }
      return this.state();
    }
  };
}

module.exports = { CLOUD_TIMEOUT_MS, STALE_AFTER_MS, FIXED_QUESTION, FIXED_ANSWER_SYSTEM, EXPECTED_KEYWORDS, configurationSummary, configurationHash, matchesKeywords, validAnswerFormat, historyState, timed, safeFailureDetail, createHealthCheck };
