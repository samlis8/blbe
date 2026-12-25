const { app, BrowserWindow, ipcMain, globalShortcut, screen, session, desktopCapturer, shell, dialog, systemPreferences } = require('electron');
const fs = require('node:fs');
const path = require('path');
const { createHealthSamplePlayer } = require('./src/health-sample-player');
const os = require('os');
const store = require('./src/store');
const { createIpcBoundary, panelSettings, validateSettingsPatch, allowedExternalUrl } = require('./src/ipc-policy');
const { createSTT, selectSegmentedProvider, speechSettingsKey } = require('./src/stt');
const { parseDocumentFile } = require('./src/resume');
const { createLLM } = require('./src/llm');
const { MODES } = require('./src/prompts');
const { rms16 } = require('./src/wav');
const { createStreamingSTT } = require('./src/stt-streaming');
const { AdaptiveVAD, AudioRingBuffer } = require('./src/vad');
const { buildInterviewContext } = require('./src/interview-context');
const { startAppLink, stopAppLink, recordEvent, appLinkConsentState, revokeAppLinkCaller } = require('./src/applink');

// macOS system-audio loopback (the "them" channel via getDisplayMedia) does not
// start on Electron 31–38 unless these Chromium features are enabled; without
// them getDisplayMedia rejects with "Error starting capture" and meeting audio
// silently never works. Electron 39+ wires this up itself, where this is a
// harmless no-op. Must run before app is ready.
if (process.platform === 'darwin') {
  app.commandLine.appendSwitch('enable-features', 'MacLoopbackAudioForScreenShare,MacSckSystemAudioLoopbackOverride');
}
const { WhisperModelManager } = require('./src/whisper-model-manager');
const { requireWhisperModel } = require('./src/whisper-model-catalog');
const { locateWhisperRuntime } = require('./src/whisper-runtime');
const { WhisperServerSession } = require('./src/whisper-server-session');
const { SegmentedTranscriber } = require('./src/segmented-transcriber');
const { OpenRouterTranscriptionSession } = require('./src/openrouter');
const { resolveSttLanguage, transcriptionLeadIn } = require('./src/stt-language');
const { SHORTCUTS, canTogglePause, canAnswerNow, createTray } = require('./src/tray');
const { createFeatureQueue, normalizeAsk } = require('./src/feature-queue');
const { buildOutputRequests, streamInterviewOutputs } = require('./src/interview-outputs');
const { createSessionHistory } = require('./src/session-history');
const { buildQuestionRequest, buildEvaluationRequest, parseEvaluation } = require('./src/mock-interview-prompts');
const { createHealthController } = require('./src/health-controller');
const { createCaptureController } = require('./src/capture-controller');
const { DIRECTIONS, boundsFromCard, clampBounds, resizeBounds, restoreBounds, validCard } = require('./src/window-bounds');

let win = null;
let settingsWin = null;
let tray = null;
// Which global shortcuts blbe actually holds. `globalShortcut.register` returns
// false when another application already owns the combination, and nothing used
// to look at that — so the only symptom was a key that did nothing. Iris reads
// this and can say which key is taken instead of guessing from a screenshot.
const shortcutState = { pause: false, panel: false, answer: false, history: false, mockInterview: false, settings: false };
let pendingPanelShortcuts = [];
const isMac = process.platform === 'darwin';
const isWindows = process.platform === 'win32';

// -------- Windows version helpers --------
// WDA_EXCLUDEFROMCAPTURE (setContentProtection) requires Windows 10 build 19041+.
// os.release() returns the NT kernel version e.g. "10.0.19041" or "10.0.22000" (Win11).
function getWindowsBuild() {
  if (!isWindows) return 0;
  const parts = os.release().split('.').map(Number);
  return parts[2] || 0; // third segment is the build number
}
const WIN_BUILD = getWindowsBuild();
const WIN_SUPPORTS_CONTENT_PROTECTION = !isWindows || WIN_BUILD >= 19041;

let permWin = null;
const ipc = createIpcBoundary(ipcMain, () => ({ panel: win, settings: settingsWin, permissions: permWin }), __dirname);

// -------- capture / transcript state --------
// revision counts published app states, so the panel can drop ones that arrive out of order.
const state = { capturing: false, busy: false, paused: false, error: null, errorSource: null, startedAt: null, transcribing: { you: false, them: false }, revision: 0 };
let sessionId = 1;
let activeLLMAbort = null;
let mockInterviewAbort = null;
let mockInterviewRun = 0;
let mockInterviewState = { active: false, phase: 'idle', questionNumber: 0, totalQuestions: 5,
  question: '', pairs: [], evaluation: null, error: '', retryAction: '' };
let sttDisabled = false; // set when the key can't reach any speech model (stops retry spam)
let batchSTT = null;
const buffers = { you: [], them: [] };
const transcript = []; // { channel, text, ts } — capped at MAX_TRANSCRIPT_TURNS
const MAX_TRANSCRIPT_TURNS = 200; // ~30–40 minutes of conversation at normal pace
const FLUSH_MS = 900;
const MIN_BYTES = Math.floor(16000 * 2 * 0.12); // ~0.12s
const RMS_GATE = 180;
let flushTimer = null;
let whisperModelManager = null;
let segmentedTranscriber = null;
let segmentedProvider = null; // 'local' | 'openrouter' while segmentedTranscriber runs
let activeWhisperModelId = null;
let settingsRevision = 0;
let nextAnswerId = 1;
let activeAnswer = null;
const answerItems = [];
const archiveTranscript = [];
let archiveLimitReached = false;
let archiveTranscriptChars = 0;
const MAX_ARCHIVE_CHARS = 4 * 1024 * 1024;
const sessionHistory = createSessionHistory({ directory: path.join(app.getPath('userData'), 'session-history') });
const healthSamplePlayer = createHealthSamplePlayer({ onError(error) {
  if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send('health:sample-error', { message: error.message });
} });

function saveBackgroundSettings(patch) {
  try { return store.setSettings(patch); }
  catch (error) {
    recordEvent({ level: 'error', event: 'settings_save_failed', msg: error.message });
    send('panel:notice', { message: error.message });
    return null;
  }
}

const healthCheck = createHealthController({
  getSettings: () => store.getSettings(),
  saveSummary: summary => saveBackgroundSettings({ healthCheck: summary }),
  send: (channel, data) => { if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send(channel, data); },
  hasWindow: () => Boolean(settingsWin && !settingsWin.isDestroyed()),
  notify: message => send('panel:notice', { message }),
  samplePlayer: healthSamplePlayer,
  localWhisperSession,
  isLocalModelDownloading: modelId => whisperModelManager?.activeDownload?.modelId === modelId,
  mediaAccessStatus: type => systemPreferences.getMediaAccessStatus(type),
  platform: process.platform,
  samplePath: path.join(__dirname, 'assets', 'health-check', 'sample-zh.wav')
});

// -------- streaming STT state --------
let streamingSTT = { you: null, them: null }; // streaming STT instances per channel
let streamingMode = false; // true when using WebSocket streaming STT
const vad = {
  you: new AdaptiveVAD({
    onsetThreshold: 220,
    offsetThreshold: 130,
    silenceFrames: 18,       // ~540ms silence before end
    onSpeechStart: () => send('vad:state', { channel: 'you', speaking: true }),
    onSpeechEnd: (dur) => send('vad:state', { channel: 'you', speaking: false, durationMs: dur }),
    onSpeechCancel: () => send('vad:state', { channel: 'you', speaking: false, durationMs: 0 })
  }),
  them: new AdaptiveVAD({
    onsetThreshold: 200,
    offsetThreshold: 120,
    silenceFrames: 20,       // ~600ms for remote audio (more forgiving)
    onSpeechStart: () => send('vad:state', { channel: 'them', speaking: true }),
    onSpeechEnd: (dur) => send('vad:state', { channel: 'them', speaking: false, durationMs: dur }),
    onSpeechCancel: () => send('vad:state', { channel: 'them', speaking: false, durationMs: 0 })
  })
};
// Pre-speech ring buffers (300ms) so we never clip the start of a word
const ringBuffers = {
  you: new AudioRingBuffer(300, 16000),
  them: new AudioRingBuffer(300, 16000)
};

function pushTranscript(turn) {
  transcript.push(turn);
  if (transcript.length > MAX_TRANSCRIPT_TURNS) transcript.splice(0, transcript.length - MAX_TRANSCRIPT_TURNS);
}

function pushArchiveTranscript(turn) {
  if (archiveTranscriptChars + turn.text.length > MAX_ARCHIVE_CHARS) {
    if (!archiveLimitReached) {
      archiveLimitReached = true;
      send('panel:notice', { message: '本次面试历史已达到 4 MiB 上限；请先保存当前内容后开始新面试。' });
    }
    return;
  }
  archiveTranscript.push({ ...turn });
  archiveTranscriptChars += turn.text.length;
}

function send(channel, data = {}) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, { ...data, sessionId });
}

function broadcast(channel, data) {
  for (const target of [win, settingsWin]) {
    if (target && !target.isDestroyed()) target.webContents.send(channel, data);
  }
}

const shouldProtect = !process.env.BLBE_NO_PROTECT;

function currentAppState() {
  const llm = createLLM(store.getSettings());
  return {
    ready: llm.ready,
    setupMessage: llm.configurationError || '',
    capturing: state.capturing,
    paused: state.paused,
    error: state.error,
    protected: shouldProtect && WIN_SUPPORTS_CONTENT_PROTECTION,
    startedAt: state.startedAt,
    sessionId,
    revision: state.revision
  };
}

// What the menu bar and the global shortcuts decide on: app state plus panel visibility.
function trayView(appState) {
  return { ...appState, panelVisible: !!(win && !win.isDestroyed() && win.isVisible()) };
}

function publishAppState() {
  state.revision += 1;
  const appState = currentAppState();
  send('app:state', appState);
  if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send('app:state', appState);
  if (tray) tray.update(trayView(appState));
}

// The only writer of the error the panel and the menu bar show. Its source
// ('transcription' | 'capture') decides what may clear it: a new transcript proves
// transcription works again, not that the microphone or system audio came back.
function setError(message, source = null) {
  state.error = message;
  state.errorSource = source;
}

function reportTranscriptionError(message) {
  setError(message, 'transcription');
  publishAppState();
}

function reportCaptureError(message) {
  setError(message, 'capture');
  publishAppState();
}

function clearTranscriptionError() {
  if (state.errorSource !== 'transcription') return;
  setError(null);
  publishAppState();
}

function getWhisperRuntime() {
  return locateWhisperRuntime({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appPath: app.getAppPath(),
    platform: process.platform,
    architecture: process.arch,
    environment: process.env
  });
}

function publishTranscript(channel, text, expectedSession = sessionId) {
  if (expectedSession !== sessionId) return;
  if (!text || !text.trim()) return;
  const turn = { channel, text: text.trim(), ts: Date.now() };
  const inMockInterview = mockInterviewState.active;
  const mockAnswer = inMockInterview && channel === 'you';
  if (!inMockInterview) pushTranscript(turn);
  if (!mockAnswer) pushArchiveTranscript(turn);
  send('transcript', turn);
  clearTranscriptionError();
}

function isCurrentSession(expectedSession) {
  return expectedSession === sessionId;
}

async function localWhisperSession(settings, { diagnostic = false } = {}) {
  if (!whisperModelManager) throw new Error('本地 Whisper 模型管理器还没准备好。');
  const localSettings = settings.localWhisper || {};
  const model = requireWhisperModel(localSettings.modelId || 'base.en');
  const language = model.englishOnly ? 'en' : resolveSttLanguage(settings);
  const runtime = getWhisperRuntime();
  if (!runtime.available) throw new Error(runtime.message);
  if (!diagnostic) activeWhisperModelId = model.id;
  const modelPath = await whisperModelManager.verifyInstalledModel(model.id).catch((error) => {
    if (error.code === 'ENOENT') {
      throw new Error(`请先在 设置 → 连接 → 本地模型 下载 ${model.id} 模型，再开始收听。`);
    }
    throw error;
  });
  return {
    sessionFactory: (options) => new WhisperServerSession(options),
    sessionOptions: {
      executablePath: runtime.executablePath,
      runtimeDirectory: runtime.runtimeDirectory,
      modelPath,
      language,
      prompt: transcriptionLeadIn(language),
      threads: Number(localSettings.threads) || 0,
      tinydiarize: model.tinydiarize
    }
  };
}

async function openRouterSession(settings) {
  return {
    sessionFactory: (options) => new OpenRouterTranscriptionSession(options),
    sessionOptions: { apiKey: (settings.apiKeys || {}).openrouter, language: resolveSttLanguage(settings) }
  };
}

// Speech-to-text providers that SegmentedTranscriber drives utterance by utterance.
const SEGMENTED_STT = {
  local: { name: '本地转写', note: '音频没有发送到云端。', createSession: localWhisperSession },
  openrouter: { name: 'OpenRouter 转写', note: '', createSession: openRouterSession }
};

async function startSegmentedTranscription(provider, settings, expectedSession) {
  const { name, note, createSession } = SEGMENTED_STT[provider];
  let transcriber = null;
  try {
    const { sessionFactory, sessionOptions } = await createSession(settings);
    if (!isCurrentSession(expectedSession) || !captureController.desired) {
      throw Object.assign(new Error('capture start superseded'), { code: 'STARTUP_CANCELLED' });
    }
    transcriber = new SegmentedTranscriber({
      sessionFactory,
      sessionOptions,
      onTranscript: (channel, text) => publishTranscript(channel, text, expectedSession),
      onSpeechState: (channel, speaking, durationMs) => {
        if (!isCurrentSession(expectedSession)) return;
        send('vad:state', { channel, speaking, durationMs });
      },
      onStatus: (status) => {
        if (!isCurrentSession(expectedSession)) return;
        send('stt:status', { provider, ...status });
        if (status.status === 'backpressure' || status.status === 'backoff') {
          send('panel:notice', { message: status.message });
        }
      },
      onError: (error) => {
        if (!isCurrentSession(expectedSession)) return;
        sttDisabled = error.fatal === true;
        console.log(`[${provider}-stt] error`, error && error.message);
        send('stt:status', { provider, status: 'error' });
        reportTranscriptionError(`${name}出错：${error.message}。${note}`);
      }
    });

    segmentedTranscriber = transcriber;
    segmentedProvider = provider;
    await transcriber.start();
    if (!isCurrentSession(expectedSession) || !captureController.desired) {
      await transcriber.forceStop().catch(() => {});
      throw Object.assign(new Error('capture start superseded'), { code: 'STARTUP_CANCELLED' });
    }
  } catch (error) {
    if (segmentedTranscriber === transcriber) {
      segmentedTranscriber = null;
      segmentedProvider = null;
    }
    if (isCurrentSession(expectedSession)) activeWhisperModelId = null;
    if (transcriber) await transcriber.forceStop().catch(() => {});
    throw error;
  }
}

async function getWhisperOverview() {
  if (!whisperModelManager) throw new Error('本地 Whisper 模型管理器还没准备好。');
  const runtime = getWhisperRuntime();
  const models = await whisperModelManager.listModels();
  return {
    runtime: {
      available: runtime.available,
      version: runtime.version,
      target: runtime.target,
      message: runtime.message || null
    },
    models
  };
}

// -------- window --------
function saveWindowPosition() {
  if (!win || win.isDestroyed()) return;
  const [x, y] = win.getPosition();
  saveBackgroundSettings({ windowX: x, windowY: y });
}

function saveWindowBounds() {
  if (!win || win.isDestroyed()) return;
  const { x, y, width, height } = win.getBounds();
  saveBackgroundSettings({ windowX: x, windowY: y, windowWidth: width, windowHeight: height });
}

function savedWindowDisplay(settings) {
  if (!Number.isFinite(settings.windowX) || !Number.isFinite(settings.windowY)) return screen.getPrimaryDisplay();
  const width = Number.isFinite(settings.windowWidth) && settings.windowWidth > 0 ? settings.windowWidth : 600;
  const height = Number.isFinite(settings.windowHeight) && settings.windowHeight > 0 ? settings.windowHeight : 600;
  return screen.getDisplayMatching({ x: settings.windowX, y: settings.windowY, width, height }) || screen.getPrimaryDisplay();
}

function clampPanelToDisplay() {
  if (!win || win.isDestroyed()) return;
  const bounds = win.getBounds();
  const display = screen.getDisplayMatching(bounds) || screen.getPrimaryDisplay();
  const next = clampBounds(bounds, display.workArea);
  if (next.x !== bounds.x || next.y !== bounds.y || next.width !== bounds.width || next.height !== bounds.height) win.setBounds(next);
  const settings = store.getSettings();
  if (hasSavedWindowSize(settings)) saveWindowBounds();
  else saveWindowPosition();
}

function hasSavedWindowSize(settings = store.getSettings()) {
  return Number.isFinite(settings.windowWidth) && settings.windowWidth > 0 &&
    Number.isFinite(settings.windowHeight) && settings.windowHeight > 0;
}

function createWindow() {
  const savedSettings = store.getSettings();
  const { workArea } = savedWindowDisplay(savedSettings);
  // Room for bilingual answer columns and the shadow; saved user sizes still take precedence.
  const W = 740;
  const H = Math.round(Math.min(720, workArea.height * 0.7));
  const defaults = { x: Math.round(workArea.x + (workArea.width - W) / 2), y: workArea.y + 6, width: W, height: H };
  const initialBounds = restoreBounds(savedSettings, defaults, workArea);

  const winOptions = {
    width: initialBounds.width,
    height: initialBounds.height,
    x: initialBounds.x,
    y: initialBounds.y,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: true,
    skipTaskbar: true,
    alwaysOnTop: true,
    fullscreenable: false,
    // The panel is never the active window; without this the first click only activates it.
    acceptFirstMouse: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      additionalArguments: ['--blbe-window=panel'],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  };

  // Fix 1: On Windows, set type:'toolbar' which sets WS_EX_TOOLWINDOW.
  // This removes the window from Alt+Tab AND the taskbar entirely.
  // On macOS, this is not needed (dock hiding + Mission Control handle it).
  if (isMac) {
    winOptions.type = 'panel';
  } else if (isWindows) {
    winOptions.type = 'toolbar';
  }

  win = new BrowserWindow(winOptions);

  // Fix 2: Only call setContentProtection if the OS supports it.
  // On Windows, WDA_EXCLUDEFROMCAPTURE requires build 19041+ (Windows 10 May 2020 Update).
  // On older builds we skip it silently to avoid a no-op and send a warning to the renderer.
  if (shouldProtect) {
    if (WIN_SUPPORTS_CONTENT_PROTECTION) {
      win.setContentProtection(true);
    } else {
      // Will notify the renderer after it loads
      console.log(`[blbe] Windows build ${WIN_BUILD} < 19041 — setContentProtection not supported. Window may appear in screen shares.`);
    }
  }

  win.setAlwaysOnTop(true, 'screen-saver', 1);
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  if (isMac && typeof win.setHiddenInMissionControl === 'function') win.setHiddenInMissionControl(true);

  win.loadFile(path.join(__dirname, 'renderer', 'panel', 'index.html'));

  let moveSaveTimer = null;
  win.on('moved', () => {
    clearTimeout(moveSaveTimer);
    moveSaveTimer = setTimeout(saveWindowPosition, 500);
  });

  win.setTitle('Microsoft Edge Update'); // set before load

  win.webContents.on('did-finish-load', () => {
    win.showInactive();
    win.setTitle('Microsoft Edge Update');
    for (const action of pendingPanelShortcuts.splice(0)) send('panel:shortcut', { action });
    // Warn about missing content protection on old Windows builds
    if (isWindows && shouldProtect && !WIN_SUPPORTS_CONTENT_PROTECTION) {
      console.log(`[blbe] Windows build ${WIN_BUILD} cannot hide the panel from screen shares.`);
    }
    publishAppState();
    if (currentAppState().ready) startListeningIfReady();
    else openSettingsWindow();
  });
  win.webContents.on('render-process-gone', (_e, d) => {
    console.log('[blbe] renderer gone', JSON.stringify(d));
    recordEvent({ level: 'fatal', event: 'renderer_gone', code: d && d.reason, msg: 'renderer process ended: ' + JSON.stringify(d), frame: 'BrowserWindow' });
  });
}

function openSettingsWindow() {
  if (settingsWin && !settingsWin.isDestroyed()) {
    settingsWin.show();
    settingsWin.focus();
    app.focus({ steal: true });
    return;
  }
  settingsWin = new BrowserWindow({
    width: 780,
    height: 600,
    minWidth: 640,
    minHeight: 480,
    title: 'blbe 设置',
    backgroundColor: '#1c1d22',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      additionalArguments: ['--blbe-window=settings'],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  settingsWin.loadFile(path.join(__dirname, 'renderer', 'settings', 'index.html'));
  settingsWin.once('ready-to-show', () => {
    settingsWin.show();
    app.focus({ steal: true });
  });
  settingsWin.on('closed', () => { healthCheck.stop(); settingsWin = null; });
}

// -------- STT flushing (batch mode fallback) --------
async function flushChannel(channel, expectedSession = sessionId) {
  if (!isCurrentSession(expectedSession)) return;
  if (state.transcribing[channel]) return;
  if (sttDisabled) {
    buffers[channel] = [];
    return;
  }
  const chunks = buffers[channel];
  if (!chunks.length) return;
  const pcm = Buffer.concat(chunks);
  buffers[channel] = [];
  if (pcm.length < MIN_BYTES) return;
  if (rms16(pcm) < RMS_GATE) return; // silence gate

  state.transcribing[channel] = true;
  try {
    const settings = store.getSettings();
    const stt = batchSTT || (batchSTT = createSTT(settings));
    stt.updateVocabulary?.(settings);
    if (!stt.available) {
      if (!sttDisabled) { sttDisabled = true; reportTranscriptionError('还没有可用的听写服务。请在设置的「连接」页选择听写方式并填写密钥。'); }
      return;
    }
    const res = await stt.transcribe(pcm);
    if (!isCurrentSession(expectedSession)) return;
    if (res.error) {
      handleSttError(res.error, settings);
      return;
    }
    if (res.text && res.text.trim() && res.text.trim().length > 1 && !/^[?!.,;:\-…]+$/.test(res.text.trim())) {
      publishTranscript(channel, res.text, expectedSession);
    }
  } catch (e) {
    console.log('[stt] error', e && e.message);
    recordEvent({ level: 'error', event: 'stt_failed', msg: e && e.message ? e.message : String(e), frame: 'flushChannel', context: { channel } });
  } finally {
    if (isCurrentSession(expectedSession)) state.transcribing[channel] = false;
  }
}

function handleSttError(err, settings) {
  console.log('[stt] error', err.provider, err.status, err.code, err.message);
  // Recorded before the early return, because the second and hundredth
  // occurrence still tell you the state blbe is stuck in.
  recordEvent({
    level: 'error',
    event: 'stt_rejected',
    code: err.code || (err.status ? 'http_' + err.status : null),
    msg: err.message,
    frame: 'handleSttError',
    context: { provider: err.provider, status: err.status || null, alreadyDisabled: sttDisabled },
  });
  if (sttDisabled) return;
  const isQuota = err.status === 429 || err.code === 'RESOURCE_EXHAUSTED' || (err.message && err.message.includes('Quota exceeded'));
  if (isQuota || err.temporary) {
    if (err.code !== 'STT_COOLDOWN') {
      reportTranscriptionError(`转写暂时受到 ${err.provider} 的额度或频率限制，30 秒后会自动重试。`);
    }
    return;
  }
  const noAccess = err.status === 403 || err.status === 401 || err.code === 'model_not_found' || err.code === 'CONFIGURATION';
  if (noAccess) {
    sttDisabled = true; // stop retrying only permanent configuration failures
    reportTranscriptionError(`转写已关闭：${err.provider} 的密钥被拒绝或转写配置无效。请在设置中更新后再试。`);
  } else {
    reportTranscriptionError('转写出错（' + err.provider + '）：' + err.message);
  }
}

function startFlushLoop(expectedSession = sessionId) {
  if (flushTimer) return;
  flushTimer = setInterval(() => { flushChannel('you', expectedSession); flushChannel('them', expectedSession); }, FLUSH_MS);
}
function stopFlushLoop() { if (flushTimer) { clearInterval(flushTimer); flushTimer = null; } }

// -------- streaming STT setup --------
function initStreamingSTT(expectedSession = sessionId) {
  const settings = store.getSettings();
  streamingMode = false;

  ['you', 'them'].forEach((channel) => {
    const sttInstance = createStreamingSTT(settings, channel, {
      onTranscript: (ch, text) => publishTranscript(ch, text, expectedSession),
      onInterim: () => {},
      onError: (err) => {
        if (!isCurrentSession(expectedSession)) return;
        console.log('[streaming-stt] error', err.provider, err.message);
        const batchFallbackAvailable = createSTT(settings).available;
        stopStreamingSTT(); // close WebSockets and clear keep-alive intervals
        if (batchFallbackAvailable) {
          reportTranscriptionError(`流式转写（${err.provider}）出错：${err.message}。已切换到批量模式。`);
          startFlushLoop(expectedSession);
        } else if (!sttDisabled) {
          sttDisabled = true;
          reportTranscriptionError(`转写已停止（${err.provider}）：${err.message}。所选服务商不支持切换到批量模式。`);
        }
        streamingMode = false;
      },
      onStatusChange: (ch, status) => {
        if (!isCurrentSession(expectedSession)) return;
        send('stt:status', { channel: ch, status });
        if (status === 'connected') {
          console.log(`[streaming-stt] ${ch} channel connected`);
        }
      }
    });

    if (sttInstance.type === 'streaming' && sttInstance.instance) {
      streamingMode = true;
      streamingSTT[channel] = sttInstance.instance;
      sttInstance.instance.connect();
    }
  });

  return streamingMode;
}

function stopStreamingSTT() {
  ['you', 'them'].forEach((channel) => {
    if (streamingSTT[channel]) {
      streamingSTT[channel].disconnect();
      streamingSTT[channel] = null;
    }
  });
  streamingMode = false;
}

// -------- audio routing (streaming or batch) --------
function routeAudio(channel, pcmBuffer) {
  const buf = Buffer.from(pcmBuffer);

  if (segmentedTranscriber) {
    segmentedTranscriber.push(channel, buf);
    return;
  }

  // Always run through VAD for speech state detection
  vad[channel].processChunk(buf);

  // Keep pre-speech buffer
  ringBuffers[channel].write(buf);

  if (streamingMode && streamingSTT[channel]) {
    // Streaming mode: send raw PCM directly to the WebSocket
    streamingSTT[channel].sendAudio(pcmBuffer);
  } else {
    // Batch mode: accumulate in buffers for periodic flush
    buffers[channel].push(buf);
  }
}

// -------- capture toggle --------
// Mic + system audio are both captured in the RENDERER (getUserMedia for the mic,
// getDisplayMedia loopback for system audio) so they run inside blbe's own process
// and use blbe's own Screen-Recording grant — no separate helper binary to authorize.
async function setCapturing(active, { force = false, expectedSession = sessionId } = {}) {
  if (!isCurrentSession(expectedSession)) return state.capturing;
  if (active === state.capturing && !force) return state.capturing;

  if (active) {
    sttDisabled = false; // reset on re-enable
    batchSTT = null;
    const settings = store.getSettings();
    const segmented = selectSegmentedProvider(settings);
    if (segmented) {
      try {
        await startSegmentedTranscription(segmented, settings, expectedSession);
        if (!isCurrentSession(expectedSession)) return state.capturing;
        // A capture error is reported again by the panel if audio.start() still fails.
        setError(null);
        state.capturing = true;
        state.startedAt = Date.now();
        console.log('[blbe] capture started, mode:', segmented);
        send('capture:state', { active: true, mode: segmented });
        return true;
      } catch (error) {
        if (!isCurrentSession(expectedSession)) return state.capturing;
        state.capturing = false;
        captureController.startFailed();
        if (error.code === 'STARTUP_CANCELLED') {
          send('stt:status', { provider: segmented, status: 'off' });
          send('capture:state', { active: false, mode: segmented });
          return false;
        }
        const { name, note } = SEGMENTED_STT[segmented];
        send('stt:status', { provider: segmented, status: 'error' });
        reportTranscriptionError(`${name}无法启动：${error.message} ${note}`.trim());
        send('capture:state', { active: false, mode: segmented });
        return false;
      }
    }

    setError(null);
    state.capturing = true;
    state.startedAt = Date.now();
    // Try streaming first, fall back to batch
    const streaming = initStreamingSTT(expectedSession);
    if (!streaming) {
      startFlushLoop(expectedSession);
    }
    console.log('[blbe] capture started, mode:', streaming ? 'streaming' : 'batch');
    send('capture:state', { active: true, mode: streaming ? 'streaming' : 'batch' });
    return true;
  }

  state.capturing = false;
  state.startedAt = null;
  console.log('[blbe] capture stopped');
  stopFlushLoop();
  stopStreamingSTT();
  batchSTT = null;
  buffers.you = []; buffers.them = [];
  vad.you.reset(); vad.them.reset();
  ringBuffers.you.clear(); ringBuffers.them.clear();
  const stoppingTranscriber = segmentedTranscriber;
  const stoppingProvider = segmentedProvider;
  segmentedTranscriber = null;
  segmentedProvider = null;
  send('capture:state', { active: false, mode: stoppingProvider || 'off' });
  // Show "stopped" now; draining the last transcripts can take a few seconds.
  publishAppState();
  if (stoppingTranscriber) {
    send('stt:status', { provider: stoppingProvider, status: 'stopping' });
    try {
      await (force ? stoppingTranscriber.forceStop() : stoppingTranscriber.stop());
    } catch (error) {
      console.log(`[${stoppingProvider}-stt] stop error`, error && error.message);
    } finally {
      activeWhisperModelId = null;
    }
  }
  return false;
}

const captureController = createCaptureController({
  state, getSession: () => sessionId,
  isHealthRunning: () => healthCheck.state().running,
  isReady: () => createLLM(store.getSettings()).ready,
  apply: setCapturing,
  cancelStartup: () => { if (segmentedTranscriber) segmentedTranscriber.forceStop().catch(() => {}); },
  beforeStart: () => healthSamplePlayer.stop(),
  clearError: () => setError(null), publish: publishAppState,
  notify: message => send('panel:notice', { message })
});
const requestCapture = captureController.request;
const setPaused = captureController.setPaused;
const startListeningIfReady = captureController.ensureListening;

function togglePause() {
  setPaused(!state.paused);
}

function togglePanel() {
  if (!win || win.isDestroyed()) return;
  if (win.isVisible()) win.hide();
  else win.showInactive();
  publishAppState();
}

function activatePanelShortcut(action) {
  if (!win || win.isDestroyed()) return;
  if (!win.isVisible()) win.showInactive();
  if (win.webContents.isLoadingMainFrame()) {
    pendingPanelShortcuts.push(action);
    return;
  }
  send('panel:shortcut', { action });
}

function answerNow() {
  if (mockInterviewState.active) return;
  send('answer:now', {});
}

function resetSession() {
  cancelMockInterview();
  const healthWasRunning = healthCheck.state().running;
  healthCheck.stop();
  const nextSession = ++sessionId;
  if (activeAnswer) {
    send('llm:stopped', { id: activeAnswer.id, reason: 'session-reset' });
    settleOutputs(activeAnswer, 'stopped');
    activeAnswer.status = 'stopped';
  }
  activeLLMAbort?.abort();
  activeLLMAbort = null;
  featureQueue.reset();
  transcript.length = 0;
  archiveTranscript.length = 0;
  archiveTranscriptChars = 0;
  archiveLimitReached = false;
  answerItems.length = 0;
  activeAnswer = null;
  buffers.you = [];
  buffers.them = [];
  state.transcribing.you = false;
  state.transcribing.them = false;
  state.busy = false;
  state.paused = healthWasRunning;
  state.startedAt = null;
  setError(null);
  send('session:reset', {});
  publishAppState();
  requestCapture(false, { force: true, expectedSession: nextSession }).finally(() => {
    if (isCurrentSession(nextSession) && !state.paused) startListeningIfReady();
  });
}

// -------- feature runner --------
function findAnswerItem(id) {
  return answerItems.find((item) => item.id === id) || null;
}

function snapshotItem(item) {
  const outputStatus = (status) => ['streaming', 'waiting', 'generating'].includes(status) ? 'stopped' : status;
  const itemStatus = ['streaming', 'waiting', 'generating'].includes(item.status) ? 'stopped' : item.status;
  return {
    id: item.id,
    question: item.question,
    source: item.source,
    outputs: Object.fromEntries(Object.entries(item.outputs).map(([name, output]) => [name, {
      raw: output.raw || '', status: outputStatus(output.status || 'stopped'), ...(output.error ? { error: output.error } : {})
    }])),
    status: itemStatus
  };
}

function settleOutputs(item, status, error) {
  for (const output of Object.values(item.outputs)) {
    if (['streaming', 'waiting', 'generating'].includes(output.status)) {
      output.status = status;
      if (error) output.error = error;
    }
  }
}

function stopActiveAnswer(reason) {
  if (!activeAnswer) return;
  const stopped = activeAnswer;
  activeLLMAbort?.abort();
  send('llm:stopped', { id: stopped.id, reason });
  settleOutputs(stopped, 'stopped');
  stopped.status = 'stopped';
  activeAnswer = null;
  state.busy = false;
}

async function runFeature({ mode, text: userText, source, rewrite }, { isCurrent = () => true } = {}) {
  if (!MODES[mode] && mode !== 'translate') return;
  const expectedSession = sessionId;
  const abort = new AbortController();
  activeLLMAbort = abort;
  const id = nextAnswerId++;
  state.busy = true;
  try {
    const settings = store.getSettings();
    const requests = buildOutputRequests({ mode, text: userText, source, transcript, settings, contextBlock: buildInterviewContext(settings), rewrite });
    if (!requests.length) {
      send('panel:notice', { message: settings.translationEnabled === false
        ? '中文翻译已关闭，可在设置中开启。' : '还没有可翻译的对方发言。' });
      send('llm:done', { id, skipped: true, ok: true });
      return;
    }
    const item = {
      id,
      question: mode === 'answerThis'
        ? (rewrite?.kind === 'explain' ? `词句解释：${rewrite.term}` : (userText || ''))
        : (requests.find(request => request.output === 'translation')?.turns[0].text || ''),
      source,
      outputs: Object.fromEntries(requests.map(request => [request.output, { raw: '', status: request.dependsOn ? 'waiting' : 'streaming' }])),
      status: 'streaming'
    };
    answerItems.push(item);
    activeAnswer = item;
    const llm = createLLM(settings);
    send('llm:start', { id, question: item.question || null, source,
      outputs: requests.map(request => request.output), waitingOutputs: requests.filter(request => request.dependsOn).map(request => request.output) });

    if (!llm.ready) {
      settleOutputs(item, 'error', llm.configurationError || '请先在设置里连接 AI。');
      item.status = 'error';
      send('llm:error', { id, message: llm.configurationError || '请先在设置里连接 AI。' });
      return;
    }

    const ok = await streamInterviewOutputs({ llm, requests, signal: abort.signal,
      emit: (event, payload) => {
        if (abort.signal.aborted || !isCurrent() || !isCurrentSession(expectedSession) || activeAnswer !== item) return;
        const output = item.outputs[payload.output];
        if (event === 'llm:output-start' && output) output.status = 'streaming';
        if (event === 'llm:token' && output) output.raw += payload.text || '';
        if (event === 'llm:output-done' && output) output.status = 'done';
        if (event === 'llm:output-error' && output) { output.status = 'error'; output.error = payload.message; }
        if (event === 'llm:output-error') recordEvent({ level: 'error', event: 'llm_failed', msg: payload.message,
          frame: 'runFeature', context: { mode, output: payload.output, provider: settings.provider } });
        send(event, { ...payload, id });
      }
    });
    if (!abort.signal.aborted && isCurrent() && isCurrentSession(expectedSession) && activeAnswer === item) {
      item.status = ok ? 'done' : 'error';
      send('llm:done', { id, ok });
    }
  } catch (e) {
    if (abort.signal.aborted || !isCurrent() || !isCurrentSession(expectedSession)) return;
    if (activeAnswer?.id === id) {
      activeAnswer.status = 'error';
      settleOutputs(activeAnswer, 'error', e && e.message ? e.message : String(e));
    }
    recordEvent({ level: 'error', event: 'llm_failed', msg: e && e.message ? e.message : String(e), frame: 'runFeature', context: { mode, provider: store.getSettings().provider } });
    send('llm:error', { id, message: e && e.message ? e.message : String(e) });
  } finally {
    if (activeLLMAbort === abort) {
      activeLLMAbort = null;
      if (activeAnswer?.id === id) activeAnswer = null;
      state.busy = false;
    }
  }
}

const featureQueue = createFeatureQueue(runFeature, { abortCurrent: () => activeLLMAbort?.abort() });

function mockInterviewSnapshot() {
  return { ...mockInterviewState, pairs: mockInterviewState.pairs.map(pair => ({ ...pair })) };
}

function publishMockInterview() {
  send('mock-interview:state', mockInterviewSnapshot());
}

function cancelMockInterview() {
  mockInterviewRun += 1;
  mockInterviewAbort?.abort();
  mockInterviewAbort = null;
  mockInterviewState = { active: false, phase: 'idle', questionNumber: 0, totalQuestions: 5,
    question: '', pairs: [], evaluation: null, error: '', retryAction: '' };
  publishMockInterview();
}

async function streamMockInterviewRequest(request, kind, run) {
  const settings = store.getSettings();
  const llm = createLLM(settings);
  if (!llm.ready) throw new Error(llm.configurationError || '请先在设置中连接 AI。');
  const abort = new AbortController();
  mockInterviewAbort = abort;
  let timeout;
  try {
    const response = await Promise.race([
      llm.stream({ system: request.system, turns: [{ role: 'user', text: request.user }], signal: abort.signal,
        ...(kind === 'score' ? { maxTokens: 3000 } : {}),
        onToken: text => { if (run === mockInterviewRun && !abort.signal.aborted) send('mock-interview:token', { kind, text }); } }),
      new Promise((_, reject) => { timeout = setTimeout(() => { abort.abort(); reject(new Error('模型响应超时，请重试。')); }, 120000); })
    ]);
    if (run !== mockInterviewRun || abort.signal.aborted) return '';
    return response;
  } finally {
    clearTimeout(timeout);
    if (mockInterviewAbort === abort) mockInterviewAbort = null;
  }
}

async function generateMockQuestion(run) {
  mockInterviewState.phase = 'questioning';
  mockInterviewState.question = '';
  mockInterviewState.error = '';
  mockInterviewState.retryAction = '';
  publishMockInterview();
  const settings = store.getSettings();
  const request = buildQuestionRequest({ contextBlock: buildInterviewContext(settings), history: mockInterviewState.pairs,
    questionNumber: mockInterviewState.questionNumber, totalQuestions: mockInterviewState.totalQuestions });
  try {
    const question = (await streamMockInterviewRequest(request, 'question', run)).trim();
    if (!question || run !== mockInterviewRun) return;
    mockInterviewState.question = question;
    mockInterviewState.phase = 'answering';
    publishTranscript('them', question);
    publishMockInterview();
  } catch (error) {
    if (run !== mockInterviewRun) return;
    mockInterviewState.phase = 'error';
    mockInterviewState.error = error.message || '面试问题生成失败，请重试。';
    mockInterviewState.retryAction = 'question';
    publishMockInterview();
  }
}

async function scoreMockInterview(run) {
  mockInterviewState.phase = 'scoring';
  mockInterviewState.error = '';
  mockInterviewState.retryAction = '';
  publishMockInterview();
  const request = buildEvaluationRequest({ contextBlock: buildInterviewContext(store.getSettings()), pairs: mockInterviewState.pairs });
  try {
    const raw = await streamMockInterviewRequest(request, 'score', run);
    if (run !== mockInterviewRun) return;
    const evaluation = parseEvaluation(raw, mockInterviewState.pairs.length);
    mockInterviewState.evaluation = evaluation;
    mockInterviewState.phase = 'complete';
    const summary = [
      `模拟面试评分：${evaluation.overallScore}/100`,
      ...evaluation.dimensions.map(item => `${item.name} ${item.score}分：${item.feedback}`),
      `优点：${evaluation.strengths.join('；')}`,
      `改进建议：${evaluation.improvements.join('；')}`,
      evaluation.summary
    ].join('\n');
    publishTranscript('them', summary);
    publishMockInterview();
  } catch (error) {
    if (run !== mockInterviewRun) return;
    mockInterviewState.phase = 'error';
    mockInterviewState.error = error.message || '评分生成失败，请重试。';
    mockInterviewState.retryAction = 'score';
    publishMockInterview();
  }
}

async function startMockInterview(payload) {
  if (payload?.sessionId !== sessionId) return;
  mockInterviewRun += 1;
  const run = mockInterviewRun;
  mockInterviewAbort?.abort();
  mockInterviewState = { active: true, phase: 'idle', questionNumber: 1, totalQuestions: 5,
    question: '', pairs: [], evaluation: null, error: '', retryAction: '' };
  publishMockInterview();
  const settings = store.getSettings();
  const llm = createLLM(settings);
  const setupError = !String(settings.resumeText || '').trim()
    ? '请先在「设置 → 我的资料」中填写简历。'
    : !llm.ready ? llm.configurationError || '请先在设置中连接 AI。' : '';
  if (setupError) {
    mockInterviewState.phase = 'error';
    mockInterviewState.error = setupError;
    mockInterviewState.retryAction = 'start';
    publishMockInterview();
    return;
  }
  stopActiveAnswer('mock-interview-started');
  featureQueue.stop();
  mockInterviewState.phase = 'questioning';
  publishMockInterview();
  await generateMockQuestion(run);
}

async function nextMockInterviewQuestion(payload) {
  if (payload?.sessionId !== sessionId || !mockInterviewState.active || mockInterviewState.phase !== 'answering') return;
  const answer = typeof payload.answer === 'string' ? payload.answer.trim() : '';
  if (!answer || answer.length > 20000) throw new Error('请填写本题回答（最多 20000 个字符）。');
  const question = mockInterviewState.question;
  const answerTurn = { channel: 'you', text: answer, ts: Date.now() };
  pushArchiveTranscript(answerTurn);
  mockInterviewState.pairs = [...mockInterviewState.pairs, { question, answer }];
  if (mockInterviewState.pairs.length >= mockInterviewState.totalQuestions) {
    await scoreMockInterview(mockInterviewRun);
    return;
  }
  mockInterviewState.questionNumber = mockInterviewState.pairs.length + 1;
  await generateMockQuestion(mockInterviewRun);
}

async function retryMockInterview(payload) {
  if (payload?.sessionId !== sessionId || !mockInterviewState.active || mockInterviewState.phase !== 'error') return;
  const run = mockInterviewRun;
  if (mockInterviewState.retryAction === 'score') await scoreMockInterview(run);
  else await generateMockQuestion(run);
}

function validateRevision(payload) {
  if (!payload || !Number.isInteger(payload.id) || !['shorter', 'example', 'explain'].includes(payload.kind)) {
    throw new Error('修改回答请求无效。');
  }
  if (payload.kind === 'explain') {
    if (typeof payload.term !== 'string' || !payload.term.trim() || payload.term.trim().length > 200) {
      throw new Error('请填写不超过 200 个字符的待解释词语。');
    }
  } else if (payload.term !== undefined) {
    throw new Error('该修改方式不接受词语。');
  }
  return { id: payload.id, kind: payload.kind, ...(payload.kind === 'explain' ? { term: payload.term.trim() } : {}) };
}

function completedAnswerText(item) {
  if (!item) return '';
  for (const name of ['answer', 'englishAnswer']) {
    const output = item.outputs[name];
    if (output?.status === 'done' && output.raw.trim()) return output.raw;
  }
  return '';
}

function historySnapshot(title) {
  if (archiveLimitReached) throw new Error('本次面试历史超过 4 MiB 上限，请开始新面试后再保存。');
  return {
    title: typeof title === 'string' ? title : '',
    transcript: archiveTranscript.map(turn => ({ ...turn })),
    items: answerItems.map(snapshotItem)
  };
}

function historyMarkdown(record) {
  const outputLabels = { translation: '中文翻译', answer: '中文参考回答', englishAnswer: '英文参考回答' };
  const lines = [`# ${record.title}`, '', `保存时间：${new Date(record.savedAt).toLocaleString()}`];
  if (record.transcript.length) {
    lines.push('', '## 转写');
    for (const turn of record.transcript) lines.push('', `### ${turn.channel === 'them' ? '对方' : '我方'}`, '', turn.text);
  }
  if (record.items.length) {
    lines.push('', '## 问题与参考回答');
    for (const [index, item] of record.items.entries()) {
      lines.push('', `### ${index + 1}. ${item.question || '未命名问题'}`);
      for (const [name, output] of Object.entries(item.outputs)) {
        lines.push('', `#### ${outputLabels[name] || name}`, '', output.raw || output.error || '无内容');
      }
    }
  }
  return `${lines.join('\n')}\n`;
}

function restoreHistory(record) {
  const nextSession = ++sessionId;
  if (activeAnswer) {
    send('llm:stopped', { id: activeAnswer.id, reason: 'session-reset' });
    settleOutputs(activeAnswer, 'stopped');
    activeAnswer.status = 'stopped';
  }
  activeLLMAbort?.abort();
  activeLLMAbort = null;
  featureQueue.reset();
  state.paused = true;
  state.busy = false;
  state.startedAt = null;
  setError(null);
  transcript.length = 0;
  transcript.push(...record.transcript.slice(-MAX_TRANSCRIPT_TURNS).map(turn => ({ ...turn })));
  archiveTranscript.length = 0;
  archiveTranscript.push(...record.transcript.map(turn => ({ ...turn })));
  archiveTranscriptChars = archiveTranscript.reduce((total, turn) => total + turn.text.length, 0);
  archiveLimitReached = false;
  answerItems.length = 0;
  answerItems.push(...record.items.map(item => ({ ...snapshotItem(item) })));
  activeAnswer = null;
  nextAnswerId = Math.max(nextAnswerId, ...answerItems.map(item => item.id + 1));
  buffers.you = [];
  buffers.them = [];
  state.transcribing.you = false;
  state.transcribing.them = false;
  return requestCapture(false, { force: true, expectedSession: nextSession }).then(() => {
    if (!isCurrentSession(nextSession)) return false;
    send('session:reset', {});
    send('session:restored', { recordId: record.id, title: record.title,
      items: answerItems.map(snapshotItem), transcript: archiveTranscript.map(turn => ({ ...turn })) });
    publishAppState();
    return true;
  });
}

// -------- IPC --------
function settingsSnapshot() { return { ...store.getSettings(), revision: settingsRevision }; }
ipc.handle('settings:get', (event) => ipc.roleOf(event) === 'panel' ? panelSettings(store.getSettings()) : settingsSnapshot());
ipc.handle('health:get', () => healthCheck.snapshot());
ipc.handle('health:start', async () => {
  if (state.capturing || captureController.desired || !state.paused) throw new Error('先暂停收听再检测。');
  if (healthCheck.state().running) return healthCheck.snapshot();
  return healthCheck.start();
});
ipc.on('health:stop', () => { healthCheck.stop(); });
ipc.handle('health:open-sample', async () => {
  if (state.capturing || captureController.desired || !state.paused) throw new Error('先暂停收听再播放测试音源。');
  const sample = path.join(__dirname, 'assets', 'health-check', 'sample-zh.wav');
  if (process.platform === 'darwin') {
    await healthSamplePlayer.play(sample);
    return { mode: 'playing' };
  }
  const error = await shell.openPath(sample);
  if (error) throw new Error('无法打开测试音源。');
  return { mode: 'opened' };
});
ipc.on('health:device-changed', (event) => {
  if (event.sender !== settingsWin?.webContents && event.sender !== win?.webContents) return;
  healthCheck.deviceChanged();
});
ipc.on('health:pcm', (event, payload) => {
  if (event.sender !== settingsWin?.webContents || !healthCheck.state().running) return;
  healthCheck.acceptPcm(payload);
});
ipc.handle('settings:set', async (_e, patch) => {
  const before = speechSettingsKey(store.getSettings());
  const settings = store.setSettings(validateSettingsPatch(patch));
  settingsRevision += 1;
  const speechSettingsChanged = speechSettingsKey(settings) !== before;
  if (speechSettingsChanged) {
    sttDisabled = false;
    batchSTT = null;
  }
  send('settings:changed', panelSettings(settings));
  if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send('health:state', healthCheck.snapshot());
  // Only a change to what STT actually reads needs the running session to restart —
  // an LLM key or unrelated preference save must not drop a live capture.
  if (captureController.desired && speechSettingsChanged) {
    requestCapture(false).then(startListeningIfReady).catch(error => reportCaptureError(`无法重新启动收听：${error.message}`));
  }
  publishAppState();
  startListeningIfReady();
  return settingsSnapshot();
});
ipc.handle('app:state', () => currentAppState());
ipc.on('settings:open', () => openSettingsWindow());
ipc.on('panel:toggle-pause', () => togglePause());
// The card can only ask to hide while it is on screen; showing it again is the menu bar's or the shortcut's job.
ipc.on('panel:hide', () => { if (win && !win.isDestroyed() && win.isVisible()) togglePanel(); });
ipc.on('capture:error', (_e, payload) => {
  if (payload?.sessionId === sessionId) reportCaptureError(String(payload.message || ''));
});
ipc.handle('whisper:models', () => getWhisperOverview());
ipc.handle('whisper:model-download', async (_event, modelId) => {
  if (!whisperModelManager) throw new Error('本地 Whisper 模型管理器还没准备好。');
  const result = await whisperModelManager.download(modelId, (progress) => broadcast('whisper:download-progress', progress));
  broadcast('whisper:models-changed', { modelId });
  return result;
});
ipc.handle('whisper:model-cancel', (_event, modelId) => {
  if (!whisperModelManager) return false;
  return whisperModelManager.cancelDownload(modelId);
});
ipc.handle('whisper:model-delete', async (_event, modelId) => {
  requireWhisperModel(modelId);
  if (activeWhisperModelId === modelId) {
    throw new Error('请先停止收听，再删除正在使用的模型。');
  }
  const result = await whisperModelManager.deleteModel(modelId);
  broadcast('whisper:models-changed', { modelId });
  return result;
});
ipc.handle('whisper:model-import', async (_event, modelId) => {
  if (!whisperModelManager) throw new Error('本地 Whisper 模型管理器还没准备好。');
  requireWhisperModel(modelId);
  if (activeWhisperModelId === modelId) {
    throw new Error('请先停止收听，再替换正在使用的模型。');
  }
  const selection = await dialog.showOpenDialog(settingsWin || win, {
    title: `导入 ggml-${modelId}.bin`,
    properties: ['openFile'],
    filters: [{ name: 'whisper.cpp 模型', extensions: ['bin'] }]
  });
  if (selection.canceled || !selection.filePaths[0]) return { cancelled: true };
  const result = await whisperModelManager.importModel(modelId, selection.filePaths[0]);
  broadcast('whisper:models-changed', { modelId });
  return result;
});
ipc.on('ask', (_e, payload) => {
  if (payload?.sessionId !== sessionId) return;
  if (mockInterviewState.active) return;
  const ask = normalizeAsk(payload);
  if (ask?.priority) stopActiveAnswer('superseded');
  if (ask && featureQueue.enqueue(ask) === -1) {
    send('panel:notice', { message: '待处理问题过多，本次问题未加入队列，请稍后重新提交。' });
  }
});
ipc.handle('mock-interview:start', (_e, payload) => startMockInterview(payload));
ipc.handle('mock-interview:next', (_e, payload) => nextMockInterviewQuestion(payload));
ipc.handle('mock-interview:retry', (_e, payload) => retryMockInterview(payload));
ipc.handle('mock-interview:cancel', (_e, payload) => {
  if (payload?.sessionId !== sessionId) return;
  cancelMockInterview();
});
ipc.on('answer:stop', (_e, payload) => {
  if (payload?.sessionId !== sessionId) return;
  stopActiveAnswer('user');
  featureQueue.stop();
  publishAppState();
});
ipc.on('answer:revise', (_e, payload) => {
  if (payload?.sessionId !== sessionId) return;
  let revision;
  try { revision = validateRevision(payload); }
  catch (error) { send('panel:notice', { message: error.message }); return; }
  const item = findAnswerItem(revision.id);
  const original = completedAnswerText(item);
  if (!item || !original) { send('panel:notice', { message: '只能修改已完成的参考回答。' }); return; }
  stopActiveAnswer('superseded');
  featureQueue.enqueue({ mode: 'answerThis', text: item.question, source: 'typed', priority: true,
    rewrite: { kind: revision.kind, original, ...(revision.term ? { term: revision.term } : {}) } });
});
ipc.handle('session:save', (_e, payload) => {
  if (payload?.sessionId !== sessionId) throw new Error('会话已过期，请刷新后重试。');
  return sessionHistory.save(historySnapshot(payload.title));
});
ipc.handle('session:list', (_e, payload = {}) => {
  if (typeof payload.query !== 'undefined' && (typeof payload.query !== 'string' || payload.query.length > 200)) {
    throw new Error('历史搜索内容无效。');
  }
  return sessionHistory.list(payload.query || '');
});
ipc.handle('session:get', (_e, payload) => sessionHistory.get(payload?.id));
ipc.handle('session:restore', async (_e, payload) => {
  if (payload?.sessionId !== sessionId) throw new Error('会话已过期，请刷新后重试。');
  const record = sessionHistory.get(payload.id);
  if (record.transcript.reduce((total, turn) => total + turn.text.length, 0) > MAX_ARCHIVE_CHARS) {
    throw new Error('历史记录超过当前会话可恢复的 4 MiB 上限。');
  }
  await restoreHistory(record);
  return { recordId: record.id };
});
ipc.handle('session:export', async (_e, payload) => {
  const record = sessionHistory.get(payload?.id);
  const choice = await dialog.showSaveDialog(win, {
    title: '导出面试历史', defaultPath: `blbe-interview-${record.id}.md`,
    properties: ['showOverwriteConfirmation'], filters: [{ name: 'Markdown', extensions: ['md'] }]
  });
  if (choice.canceled || !choice.filePath) return { canceled: true };
  try { fs.writeFileSync(choice.filePath, historyMarkdown(record), { encoding: 'utf8', mode: 0o600 }); }
  catch (error) { throw new Error(`导出历史记录失败（${error.code || 'IO_ERROR'}）。`); }
  return { canceled: false, filePath: choice.filePath };
});
ipc.handle('session:delete', (_e, payload) => {
  sessionHistory.delete(payload?.id);
  return { deleted: true };
});
ipc.on('mic:pcm', (_e, payload) => {
  if (state.capturing && payload?.sessionId === sessionId && payload.arrayBuffer) routeAudio('you', payload.arrayBuffer);
});
ipc.on('system:pcm', (_e, payload) => {
  if (state.capturing && payload?.sessionId === sessionId && payload.arrayBuffer) routeAudio('them', payload.arrayBuffer);
});
ipc.on('mouse:ignore', (_e, v) => { if (win) win.setIgnoreMouseEvents(!!v, { forward: true }); });
ipc.on('window:interaction', (_e, v) => {
  if (win && !win.isDestroyed()) win.setAlwaysOnTop(true, v ? 'floating' : 'screen-saver', v ? 0 : 1);
});

// The panel is dragged by hand (see renderer/panel/window-drag.js): the window follows the
// cursor from where the press started. Screen coordinates come from here, not the page.
let windowDrag = null;
let windowResize = null;
ipc.on('window:drag', (_e, phase) => {
  if (!win || win.isDestroyed()) return;
  const cursor = screen.getCursorScreenPoint();
  if (phase === 'start') {
    const [x, y] = win.getPosition();
    windowDrag = { cursor, x, y };
    windowResize = null;
    return;
  }
  if (!windowDrag) return;
  // Also on release: the last move events can be coalesced away, and the card should land where the pointer is.
  const bounds = win.getBounds();
  const display = screen.getDisplayNearestPoint(cursor) || screen.getPrimaryDisplay();
  const next = clampBounds({
    x: windowDrag.x + cursor.x - windowDrag.cursor.x,
    y: windowDrag.y + cursor.y - windowDrag.cursor.y,
    width: bounds.width,
    height: bounds.height
  }, display.workArea);
  if (next.width !== bounds.width || next.height !== bounds.height) {
    win.setBounds(next);
  } else if (next.x !== bounds.x || next.y !== bounds.y) {
    win.setPosition(next.x, next.y);
  }
  if (phase === 'end') {
    windowDrag = null;
    if (hasSavedWindowSize()) saveWindowBounds();
    else saveWindowPosition();
  }
});

ipc.on('window:resize', (_e, phase, payload) => {
  if (!win || win.isDestroyed() || !['start', 'move', 'end'].includes(phase)) return;
  const cursor = screen.getCursorScreenPoint();
  if (phase === 'start') {
    if (!payload || !DIRECTIONS.has(payload.direction)) return;
    const outerBounds = win.getBounds();
    if (!validCard(payload.card, outerBounds)) return;
    const visibleBounds = boundsFromCard(outerBounds, payload.card);
    if (!visibleBounds) return;
    const display = screen.getDisplayMatching(visibleBounds) || screen.getPrimaryDisplay();
    const startBounds = clampBounds(visibleBounds, display.workArea);
    windowDrag = null;
    windowResize = { cursor, bounds: startBounds, direction: payload.direction, workArea: display.workArea, resized: false };
    return;
  }
  if (!windowResize) return;
  const delta = { x: cursor.x - windowResize.cursor.x, y: cursor.y - windowResize.cursor.y };
  const becameFixed = !windowResize.resized && (delta.x !== 0 || delta.y !== 0);
  if (becameFixed) {
    windowResize.resized = true;
  }
  const next = resizeBounds(windowResize.bounds, delta, windowResize.direction, windowResize.workArea);
  if (windowResize.resized && next) {
    const current = win.getBounds();
    if (next.x !== current.x || next.y !== current.y || next.width !== current.width || next.height !== current.height) {
      win.setBounds(next);
    }
  }
  if (becameFixed) send('window:fixed-size');
  if (phase === 'end') {
    const resized = windowResize.resized;
    windowResize = null;
    if (resized) saveWindowBounds();
    else saveWindowPosition();
  }
});
ipc.on('open-pane', (_e, url) => { if (allowedExternalUrl(url)) shell.openExternal(url).catch(() => {}); });
ipc.on('app:quit', () => app.quit());
ipc.on('log', (_e, msg) => console.log('[renderer]', msg));
// -------- resume / job-description file import --------
// The dialog runs in MAIN and is filtered to pdf/docx; the renderer never supplies a path.
// The parsed text is RETURNED to the renderer, which drops it into the existing
// #resume-text / #job-description textareas so settings keep a single source of truth.
async function pickAndParseDocument() {
  const res = await dialog.showOpenDialog(settingsWin || win, {
    properties: ['openFile'],
    filters: [{ name: '简历 / 职位描述', extensions: ['pdf', 'docx'] }]
  });
  if (res.canceled || !res.filePaths.length) return null;
  const filePath = res.filePaths[0];
  const text = await parseDocumentFile(filePath);
  return { fileName: path.basename(filePath), text };
}
ipc.handle('profile:pickDocument', async () => {
  try {
    const picked = await pickAndParseDocument();
    if (!picked) return { canceled: true };
    return { canceled: false, fileName: picked.fileName, text: picked.text };
  } catch (e) {
    return { canceled: false, error: (e && e.message) || String(e) };
  }
});
ipc.handle('applink:state', () => appLinkConsentState());
ipc.handle('applink:revoke', (_e, callerId) => revokeAppLinkCaller(callerId));

// -------- permissions IPC --------
ipc.handle('permissions:check', () => getPermissionStatus());
ipc.handle('permissions:request', () => requestPermissions());
ipc.on('permissions:continue', async () => {
  const status = await getPermissionStatus();
  if (status.mic === 'granted' && status.screen === 'granted') {
    if (permWin) { permWin.close(); permWin = null; }
    launchApp();
  }
});

// -------- shortcuts --------
function registerShortcuts() {
  shortcutState.pause = globalShortcut.register(SHORTCUTS.pause, () => {
    if (canTogglePause(trayView(currentAppState()))) togglePause();
  });
  shortcutState.panel = globalShortcut.register(SHORTCUTS.panel, togglePanel);
  shortcutState.answer = globalShortcut.register(SHORTCUTS.answer, () => {
    if (canAnswerNow(trayView(currentAppState()))) answerNow();
  });
  shortcutState.history = globalShortcut.register(SHORTCUTS.history, () => activatePanelShortcut('history'));
  shortcutState.mockInterview = globalShortcut.register(SHORTCUTS.mockInterview, () => activatePanelShortcut('mock-interview'));
  shortcutState.settings = globalShortcut.register(SHORTCUTS.settings, openSettingsWindow);
  for (const [name, wasRegistered] of Object.entries(shortcutState)) {
    if (!wasRegistered) {
      recordEvent({ level: 'warn', event: 'shortcut_unavailable', msg: 'another application holds the ' + name + ' shortcut', frame: 'registerShortcuts', context: { shortcut: name } });
    }
  }
}

// -------- permissions --------
// systemPreferences.getMediaAccessStatus('screen') is unreliable: it can return
// 'not-determined' or 'denied' even after the user has granted Screen Recording,
// especially in dev mode (unsigned / no proper app bundle).  As a fallback we
// actually attempt a capture and inspect the thumbnail — if it contains any
// non-zero pixel data, macOS is giving us real screen content, i.e. granted.
async function verifyScreenAccess() {
  const sysStatus = systemPreferences.getMediaAccessStatus('screen');
  if (sysStatus === 'granted') return 'granted';

  // Fallback: try an actual capture and check the thumbnail for real pixels.
  try {
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: 16, height: 16 },
    });
    if (sources.length > 0) {
      const bmp = sources[0].thumbnail.toBitmap();
      // toBitmap() returns raw RGBA bytes; any non-zero byte means real content
      if (bmp && bmp.some(byte => byte !== 0)) return 'granted';
    }
  } catch (_) {}

  return sysStatus;  // return the original system status if fallback didn't help
}

async function getPermissionStatus() {
  if (process.platform !== 'darwin') return { mic: 'granted', screen: 'granted' };
  return {
    mic: systemPreferences.getMediaAccessStatus('microphone'),
    screen: await verifyScreenAccess(),
  };
}

async function requestPermissions() {
  if (process.platform !== 'darwin') return true;

  // Trigger the macOS microphone permission dialog (first-use only)
  const micStatus = systemPreferences.getMediaAccessStatus('microphone');
  if (micStatus !== 'granted') {
    await systemPreferences.askForMediaAccess('microphone');
  }

  // Trigger the macOS screen-recording permission dialog (first-use only).
  // There is no askForMediaAccess('screen'), but attempting to enumerate
  // sources via desktopCapturer will cause macOS to prompt the user.
  const screenStatus = await verifyScreenAccess();
  if (screenStatus !== 'granted') {
    try { await desktopCapturer.getSources({ types: ['screen'] }); } catch (_) {}
  }

  const status = await getPermissionStatus();
  return status.mic === 'granted' && status.screen === 'granted';
}

function createPermissionsWindow() {
  const { workArea } = screen.getPrimaryDisplay();
  const W = 500, H = 540;
  permWin = new BrowserWindow({
    width: W,
    height: H,
    x: Math.round(workArea.x + (workArea.width - W) / 2),
    y: Math.round(workArea.y + (workArea.height - H) / 2),
    frame: false,
    transparent: true,
    hasShadow: true,
    resizable: false,
    skipTaskbar: false,
    fullscreenable: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      additionalArguments: ['--blbe-window=permissions'],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    }
  });
  permWin.loadFile(path.join(__dirname, 'renderer', 'permissions.html'));
  permWin.webContents.on('did-finish-load', () => permWin.show());
}

// -------- launch (called after permissions are confirmed) --------
function launchApp() {
  if (tray) return;
  screen.on('display-removed', clampPanelToDisplay);
  screen.on('display-metrics-changed', clampPanelToDisplay);
  if (isMac && app.dock) app.dock.hide();

  whisperModelManager = new WhisperModelManager({ userDataPath: app.getPath('userData') });

  const allowMedia = (permission) => permission === 'media' || permission === 'microphone' || permission === 'audioCapture' || permission === 'display-capture' || permission === 'screen';
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(allowMedia(permission)));
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => allowMedia(permission));

  // System-audio loopback for getDisplayMedia: hand back a screen source with 'loopback'
  // audio so the renderer can capture what's playing (Zoom/Meet) using blbe's own grant.
  session.defaultSession.setDisplayMediaRequestHandler((_request, callback) => {
    desktopCapturer.getSources({ types: ['screen'] }).then((sources) => {
      if (!sources.length) return callback();
      const request = { video: sources[0] };
      if (isWindows) request.audio = true;
      else request.audio = 'loopback';
      callback(request);
    }).catch(() => callback());
  }, { useSystemPicker: false });

  // Started before the shortcuts so their registration failures are recorded.
  startAppLink({
    snapshot: () => ({
      state,
      transcript,
      settings: store.getSettings(),
      sttDisabled,
      shortcuts: { ...shortcutState },
      windowAlive: !!(win && !win.isDestroyed()),
    }),
    // Routed through pause rather than requestCapture directly: an app-link caller
    // toggling capture must respect (and update) the pause state blbe's own UI shows,
    // not start listening behind a "已暂停" tray label or get silently undone by the
    // next settings save.
    setCapturing: (active) => setPaused(!active),
    // Looked up rather than captured: the window is recreated on 'activate',
    // so a reference taken at startup goes stale.
    getWindow: () => win,
  });

  tray = createTray({
    iconDir: path.join(__dirname, 'assets', 'tray'),
    platform: process.platform,
    actions: {
      togglePause,
      startNewInterview: resetSession,
      togglePanel,
      answerNow,
      openSettings: openSettingsWindow,
      quit: () => app.quit()
    }
  });
  publishAppState();

  createWindow();
  registerShortcuts();
}

// -------- lifecycle --------
app.whenReady().then(async () => {
  const settingsWarning = store.getLoadWarning?.();
  if (settingsWarning) {
    await dialog.showMessageBox({ type: 'warning', title: 'Blbe 设置', message: settingsWarning });
  }
  app.setName('MicrosoftEdgeUpdate');
  if (isWindows) {
    process.title = 'MicrosoftEdgeUpdate';
  }

  if (isMac) {
    const allGranted = await requestPermissions();
    if (!allGranted) {
      // Show the permissions gate — the dock stays visible so the user can find the app
      createPermissionsWindow();
      app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createPermissionsWindow(); });
      return;
    }
  }

  launchApp();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('will-quit', () => {
  healthCheck.stop();
  globalShortcut.unregisterAll();
  // Best effort, deliberately not blocking the quit: the library also removes
  // the instance file from a `process.on('exit')` handler, and a file left
  // behind is harmless anyway because readers check whether the PID is alive.
  // Delaying shutdown to tidy a directory would be the wrong trade.
  if (tray) tray.destroy();
  stopAppLink();
  if (whisperModelManager?.activeDownload) {
    whisperModelManager.cancelDownload(whisperModelManager.activeDownload.modelId);
  }
  if (segmentedTranscriber) segmentedTranscriber.forceStop().catch(() => {});
});

app.on('window-all-closed', () => {
  // Once the menu bar icon exists blbe lives there, so closing settings must not quit it.
  // Before that (permissions gate) there is nothing left to show.
  if (!tray && !permWin) app.quit();
});
