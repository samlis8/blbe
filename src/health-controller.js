const fs = require('node:fs');
const { createHealthCheck, FIXED_QUESTION, matchesKeywords, validAnswerFormat, historyState, timed, safeFailureDetail } = require('./health-check');
const { requireWhisperModel } = require('./whisper-model-catalog');
const { MODES } = require('./prompts');
const llm = require('./llm');
const stt = require('./stt');
const streaming = require('./stt-streaming');
const openrouter = require('./openrouter');
const wav = require('./wav');
const language = require('./stt-language');

// Owns diagnostic runs, history and audio requests. Electron window/IPC ownership stays in main.
function createHealthController({ getSettings, saveSummary, send, hasWindow, notify, samplePlayer,
  localWhisperSession, isLocalModelDownloading, mediaAccessStatus, platform = process.platform, samplePath,
  services = {} }) {
  const { createLLM = llm.createLLM, createSTT = stt.createSTT, selectSegmentedProvider = stt.selectSegmentedProvider,
    createStreamingSTT = streaming.createStreamingSTT, OpenRouterTranscriptionSession = openrouter.OpenRouterTranscriptionSession,
    openRouterFetch = openrouter.openRouterFetch, resolveSttLanguage = language.resolveSttLanguage,
    rms16 = wav.rms16, wavToPcm = wav.wavToPcm } = services;
  const { OPENROUTER_STT_MODEL, OPENROUTER_STT_BACKUP_MODEL } = openrouter;
  const healthSamplePlayer = samplePlayer;
  const healthPcmWaiters = new Map();
  const healthPermissionMic = new Map();
  const healthPermissionMicVerified = new Map();
  const RMS_GATE = 180;
  let healthDeviceChangedAt = getSettings().healthCheck?.deviceChangedAt || 0;
  function safeHealthState(health) {
    return {
      runId: health.runId, running: health.running, startedAt: health.startedAt, completedAt: health.completedAt,
      configHash: health.configHash, cancelled: Boolean(health.cancelled), deviceChangedAt: healthDeviceChangedAt,
      items: (health.items || []).map(({ id, label, status, detail, elapsedMs, firstTokenMs, slow, conditions }) => ({ id, label, status, detail, elapsedMs, firstTokenMs, slow, conditions }))
    };
  }
  function currentHealth() {
    const live = healthCheck.state();
    // Saved run IDs belong to the previous process, not the current live event sequence.
    const record = live.runId ? live : { ...(getSettings().healthCheck || live), runId: 0, running: false };
    return historyState(safeHealthState(record), getSettings(), Date.now(), healthDeviceChangedAt);
  }
  function publishHealth(health) {
    const safe = historyState(safeHealthState(health), getSettings(), Date.now(), healthDeviceChangedAt);
    send('health:state', safe);
    if (!health.running) {
      notify('');
      healthSamplePlayer.stop();
      healthPermissionMic.clear();
      healthPermissionMicVerified.clear();
      if (health.completedAt) saveSummary(safe);
    }
  }
  function waitForHealthPcm(runId, channel, signal, retry = false) {
    return new Promise((resolve, reject) => {
      const key = `${runId}:${channel}`;
      const cleanup = () => { if (channel === 'them') healthSamplePlayer.stop(); healthPcmWaiters.delete(key); signal?.removeEventListener('abort', abort); };
      const abort = () => { cleanup(); send('health:capture-stop', { runId, channel }); reject(Object.assign(new Error('检测已停止。'), { code: 'ABORTED' })); };
      if (signal?.aborted) { abort(); return; }
      healthPcmWaiters.set(key, { resolve: (capture) => { cleanup(); resolve(capture); }, reject: abort });
      signal?.addEventListener('abort', abort, { once: true });
      if (hasWindow()) send('health:capture-request', { runId, channel, retry });
      else abort();
    });
  }

  async function healthStreamingTranscription(settings, pcm, signal) {
    let instance;
    let abort;
    try {
      return await new Promise((resolve, reject) => {
        let settled = false;
        const finish = (fn, value) => {
          if (settled) return;
          settled = true;
          signal?.removeEventListener('abort', abort);
          fn(value);
        };
        const streaming = createStreamingSTT(settings, 'health', {
          onTranscript: (_channel, text) => finish(resolve, text),
          onInterim() {},
          onStatusChange: (_channel, status) => {
            if (status !== 'connected' || settled) return;
            try {
              for (let offset = 0; offset < pcm.length; offset += 3200) instance.sendAudio(pcm.subarray(offset, offset + 3200));
              instance.finishAudio?.();
            } catch (error) { finish(reject, error); }
          },
          onError: (error) => finish(reject, Object.assign(new Error(error.message || '流式转写失败。'), { status: error.status, code: error.code }))
        });
        instance = streaming.type === 'streaming' ? streaming.instance : null;
        if (!instance) { finish(resolve, null); return; }
        abort = () => finish(reject, Object.assign(new Error('检测已停止。'), { code: 'ABORTED' }));
        if (signal?.aborted) { abort(); return; }
        signal?.addEventListener('abort', abort, { once: true });
        Promise.resolve(instance.connect()).catch((error) => finish(reject, error));
      });
    } finally {
      signal?.removeEventListener('abort', abort);
      instance?.disconnect();
    }
  }

  async function healthTranscription(settings, pcm, signal, onlyProvider) {
    if (onlyProvider === 'openrouter-backup') {
      const session = new OpenRouterTranscriptionSession({ apiKey: settings.apiKeys?.openrouter, language: resolveSttLanguage(settings), model: OPENROUTER_STT_BACKUP_MODEL, backupModel: null });
      await session.start();
      try { return await session.transcribe(pcm, { signal }); } finally { await session.stop(); }
    }
    const segmented = selectSegmentedProvider(settings);
    if (segmented === 'openrouter') {
      const session = new OpenRouterTranscriptionSession({ apiKey: settings.apiKeys?.openrouter, language: resolveSttLanguage(settings), model: OPENROUTER_STT_MODEL, backupModel: null });
      await session.start();
      try { return await session.transcribe(pcm, { signal }); } finally { await session.stop(); }
    }
    if (segmented === 'local') {
      let local;
      try { local = await localWhisperSession(settings, { diagnostic: true }); }
      catch (error) { throw Object.assign(new Error('本地模型未就绪'), { code: 'LOCAL_MODEL' }); }
      signal?.throwIfAborted();
      const session = local.sessionFactory(local.sessionOptions);
      const stop = () => session.stop({ force: true }).catch(() => {});
      signal?.addEventListener('abort', stop, { once: true });
      try {
        await session.start({ signal });
        signal?.throwIfAborted();
        return await session.transcribe(pcm);
      } finally {
        signal?.removeEventListener('abort', stop);
        await session.stop({ force: true });
      }
    }
    if (!onlyProvider) {
      const streamingText = await healthStreamingTranscription(settings, pcm, signal);
      if (streamingText !== null) return streamingText;
    }
    const stt = createSTT(settings, { onlyProvider: onlyProvider || createSTT(settings).providers[0] });
    if (!stt.available) throw Object.assign(new Error('没有可用的转写服务。'), { code: 'CONFIGURATION' });
    const result = await stt.transcribe(pcm, { signal });
    if (result.error) throw Object.assign(new Error(result.error.message), result.error);
    return result.text;
  }

  function healthAnswerArgs(settings, signal, onToken = () => {}) {
    return {
      system: MODES.answerThis.buildSystem('Candidate background for this diagnostic only:\n- Candidate: 检测用户\n- Experience: software engineering\n- Target role: software engineer', { answerLength: settings.answerLength }),
      turns: [{ role: 'user', text: MODES.answerThis.build({ transcript: [], userText: FIXED_QUESTION }) }],
      disableFallback: true, signal, onToken
    };
  }

  async function diagnoseAnswer(settings, signal) {
    const llm = createLLM(settings);
    if (!llm.ready) throw Object.assign(new Error(llm.configurationError), { code: 'CONFIGURATION' });
    let firstTokenMs = null;
    const started = Date.now();
    const text = await llm.stream(healthAnswerArgs(settings, signal, () => { if (firstTokenMs === null) firstTokenMs = Date.now() - started; }));
    return { status: firstTokenMs !== null && validAnswerFormat(text) ? 'ok' : 'failed', detail: !validAnswerFormat(text) ? '回答格式不符：需要 2–3 个加粗要点和一段口语回答，请检查模型。' : firstTokenMs === null ? '没有收到流式回答。' : `回答出字 ${(firstTokenMs / 1000).toFixed(1)} 秒`, meta: { firstTokenMs } };
  }

  const answerProbes = new WeakMap();
  function answerProbe(settings, signal) {
    if (!answerProbes.has(settings)) answerProbes.set(settings, diagnoseAnswer(settings, signal));
    return answerProbes.get(settings);
  }

  function captureFailure(name, channel = 'you') {
    if (channel === 'them' && platform === 'darwin') {
      const screen = mediaAccessStatus('screen');
      if (screen === 'denied' || screen === 'restricted') return { status: 'failed', detail: '系统音频采集所需的屏幕录制授权被拒绝。请在系统设置 → 隐私与安全性 → 屏幕与系统音频录制中允许 Blbe，重启应用后重试。' };
    }
    if (['NotAllowedError', 'PermissionDeniedError', 'SecurityError'].includes(name)) return { status: 'failed', detail: channel === 'them' ? '系统音频采集授权被拒绝，请检查系统录音/屏幕录制权限后重试。' : '麦克风授权被拒绝，请在系统隐私设置中允许麦克风访问。' };
    if (name === 'NotFoundError') return { status: 'failed', detail: '没有取得音轨，请检查音频设备和采集后端支持。' };
    return { status: 'unverified', detail: '未能完成采集，请检查设备后重试。' };
  }
  const healthCheck = createHealthCheck({
    onUpdate: publishHealth,
    adapters: {
      async auth(settings, signal) {
        if (!createLLM(settings).ready) throw Object.assign(new Error('配置未完成'), { code: 'CONFIGURATION' });
        if (settings.provider !== 'openrouter') {
          await answerProbe(settings, signal);
          return { status: 'ok', detail: '通过服务商适配器鉴权；额度未知。' };
        }
        const response = await openRouterFetch('https://openrouter.ai/api/v1/key', { headers: { Authorization: `Bearer ${settings.apiKeys?.openrouter || ''}` }, signal });
        if (!response.ok) throw Object.assign(new Error('密钥验证失败。'), { status: response.status });
        const body = await response.json();
        const remaining = body?.data?.limit_remaining;
        return { status: 'ok', detail: Number.isFinite(remaining) ? `余额 ≈$${remaining.toFixed(2)}` : '鉴权有效；额度未知。' };
      },
      async answer(settings, signal) {
        return settings.provider === 'openrouter' ? diagnoseAnswer(settings, signal) : answerProbe(settings, signal);
      },
      async answerBackup(settings, model, signal) {
        const clone = { ...settings, models: { ...(settings.models || {}), [settings.provider]: model } };
        return diagnoseAnswer(clone, signal);
      },
      async transcription(settings, signal) {
        if (settings.sttProvider === 'local') {
          if (isLocalModelDownloading(settings.localWhisper?.modelId)) return { status: 'unverified', detail: '当前本地模型正在下载，请完成下载后重新检测。' };
          if (requireWhisperModel(settings.localWhisper?.modelId || 'base.en').englishOnly) throw Object.assign(new Error('英文模型'), { code: 'LOCAL_LANGUAGE' });
          healthCheck.updateItem('transcription', { detail: '正在检查和加载本地模型（最多 30 秒，可停止）…' }, healthCheck.state().runId);
        }
        const pcm = wavToPcm(fs.readFileSync(samplePath));
        const text = await healthTranscription(settings, pcm, signal);
        if (!matchesKeywords(text)) return { status: 'failed', detail: '没有识别到预期中文关键词。' };
        return { status: 'ok', detail: '识别正确。' };
      },
      async transcriptionBackup(settings, provider, signal) {
        const pcm = wavToPcm(fs.readFileSync(samplePath));
        const text = await healthTranscription({ ...settings, sttProvider: provider }, pcm, signal, provider);
        return matchesKeywords(text) ? { status: 'ok', detail: '识别正确。' } : { status: 'failed', detail: '没有识别到预期中文关键词。' };
      },
      async permissions() {
        const mic = platform === 'darwin' ? mediaAccessStatus('microphone') : 'unknown';
        healthPermissionMic.set(healthCheck.state().runId, mic);
        if (mic === 'denied' || mic === 'restricted') return { status: 'failed', detail: '麦克风权限被拒绝。' };
        return { status: 'unverified', detail: mic === 'granted' ? '麦克风已授权；系统音频状态无法直接查询，需实际回采确认。' : '麦克风权限状态未知，需用实际采集确认。' };
      },
      async microphone(settings, signal) {
        const runId = healthCheck.state().runId;
        let retry = false;
        while (!signal.aborted) {
          const { pcm, activeFrames = 0, errorName, captureElapsedMs = 0 } = await waitForHealthPcm(runId, 'you', signal, retry);
          const verified = !errorName && rms16(pcm) >= RMS_GATE && activeFrames >= 3;
          healthPermissionMicVerified.set(runId, verified);
          if (verified) return { status: 'ok', detail: '收到有效麦克风声音。', elapsedMs: captureElapsedMs };
          healthCheck.updateItem('microphone', { status: errorName ? captureFailure(errorName).status : 'unverified', elapsedMs: captureElapsedMs, detail: errorName
            ? `${captureFailure(errorName).detail}请处理后点击重新检测。`
            : '10 秒内未检测到有效讲话，请点击下方按钮重新检测。' }, runId);
          retry = true;
        }
        signal.throwIfAborted();
      },
      async systemAudio(settings, signal) {
        const runId = healthCheck.state().runId;
        let retry = false;
        let conditions;
        let captureElapsedMs = 0;
        let transcriptionStartedAt = null;
        const attempt = async () => {
          const capture = await waitForHealthPcm(runId, 'them', signal, retry);
          const { pcm, sourceConfirmed, activeFrames = 0, errorName, bluetooth = 'unknown' } = capture;
          captureElapsedMs = capture.captureElapsedMs || 0;
          transcriptionStartedAt = null;
          conditions = { source: 'external', sourceConfirmed, muted: sourceConfirmed ? false : 'unknown', bluetooth };
          if (errorName) return captureFailure(errorName, 'them');
          if (!sourceConfirmed) return { status: 'unverified', detail: '请确认外部播放器正在播放测试音源，且系统输出没有静音。' };
          if (rms16(pcm) < RMS_GATE || activeFrames < 3) return { status: 'failed', detail: '已确认外部播放且未静音，但没有持续系统音频；检查输出设备、蓝牙连接和系统录音授权。' };
          transcriptionStartedAt = Date.now();
          const { value: text } = await timed((child) => healthTranscription(settings, pcm, child), signal, settings.sttProvider === 'local' ? 30000 : 10000);
          signal.throwIfAborted();
          if (!matchesKeywords(text)) return { status: 'failed', detail: '收到音频但未识别到测试关键词。' };
          const mic = healthPermissionMic.get(runId);
          if (healthPermissionMicVerified.get(runId) && mic !== 'denied' && mic !== 'restricted') {
            healthCheck.updateItem('permissions', { status: 'ok', detail: '麦克风和系统音频已通过实际采集确认。' }, runId);
          }
          return { status: 'ok', detail: '回采并识别到测试音源。' };
        };
        while (!signal.aborted) {
          let result;
          try { result = await attempt(); }
          catch (error) {
            signal.throwIfAborted();
            result = { status: 'failed', detail: safeFailureDetail(error) };
          }
          const transcriptionMs = transcriptionStartedAt === null ? 0 : Date.now() - transcriptionStartedAt;
          result = { ...result, conditions, elapsedMs: captureElapsedMs + transcriptionMs, slow: transcriptionMs > 3000 };
          if (result.status === 'ok') return result;
          healthCheck.updateItem('system-audio', result, runId);
          retry = true;
        }
        signal.throwIfAborted();
      }
    }
  });

  function stop() { healthCheck.stop(); healthSamplePlayer.stop(); }
  return {
    state: healthCheck.state,
    snapshot: currentHealth,
    start() {
      const settings = { ...getSettings(), resumeText: '', jobDescription: '', profileNotes: '', aiRules: '' };
      const llm = createLLM(settings);
      const segmented = selectSegmentedProvider(settings);
      const batch = createSTT(settings);
      const streaming = createStreamingSTT(settings, 'you', { onTranscript() {}, onInterim() {}, onError() {}, onStatusChange() {} });
      const sttBackups = segmented === 'openrouter' ? ['openrouter-backup'] : (segmented ? [] : batch.providers.slice(streaming.type === 'streaming' ? 0 : 1));
      healthCheck.start(settings, {
        authApplicable: true, answerApplicable: true, sttApplicable: true,
        answerBackups: llm.ready ? (llm.backupModels || []) : [],
        microphoneTimeoutMs: null, sttBackups, local: segmented === 'local', sttTimeoutMs: segmented === 'local' ? 30000 : undefined, systemAudioTimeoutMs: null
      });
      return currentHealth();
    },
    stop,
    deviceChanged() {
      stop();
      healthDeviceChangedAt = Date.now();
      const saved = getSettings().healthCheck;
      if (saved) saveSummary({ ...saved, deviceChangedAt: healthDeviceChangedAt });
      send('health:state', currentHealth());
    },
    acceptPcm(payload) {
      if (!healthCheck.state().running) return;
      const waiter = healthPcmWaiters.get(`${payload?.runId}:${payload?.channel}`);
      if (!waiter || !payload?.arrayBuffer || !['you', 'them'].includes(payload.channel)) return;
      const pcm = Buffer.from(payload.arrayBuffer);
      if (pcm.length % 2 || pcm.length > 16000 * 2 * 15) return;
      waiter.resolve({ pcm, captureElapsedMs: Number.isFinite(payload.captureElapsedMs) ? Math.max(0, Math.min(60000, payload.captureElapsedMs)) : 0, sourceConfirmed: payload.sourceConfirmed === true, activeFrames: Number(payload.activeFrames) || 0,
        errorName: ['NotAllowedError', 'PermissionDeniedError', 'SecurityError', 'NotFoundError', 'NotReadableError', 'UnknownError'].includes(payload.errorName) ? payload.errorName : null,
        bluetooth: ['yes', 'no'].includes(payload.bluetooth) ? payload.bluetooth : 'unknown' });
    }
  };
}

module.exports = { createHealthController };
