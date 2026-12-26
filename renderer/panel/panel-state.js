// The panel's single source of display state: every change goes through reduce().

export const MAX_ITEMS = 20;
export const SILENT_AFTER_MS = 20000;
const OUTPUT_NAMES = new Set(['translation', 'answer', 'englishAnswer']);

export function initialState() {
  return {
    revision: 0,
    ready: false,
    setupMessage: '',
    capturing: false,
    paused: false,
    error: null,
    actionNotice: null,
    noticeExpiresAt: 0,
    protected: false,
    startedAt: null,
    pausedElapsedMs: null,
    now: 0,
    themSpeaking: false,
    heardThem: false,
    recentThemText: '',
    loadingLocal: false,
    items: [],          // { id, question, raw, outputs, status: 'streaming' | 'done' | 'error', error }
    consent: null,      // { id, message, detail, allowLabel }
    fontSize: 'medium',
    translationEnabled: true,
    answerEnabled: true,
    englishAnswerEnabled: false,
    outputsEnabled: true
  };
}

function updateStreamingItem(items, id, update) {
  const index = Number.isFinite(id)
    ? items.findIndex((item) => item.id === id && item.status === 'streaming')
    : items.findLastIndex((item) => item.status === 'streaming');
  if (index === -1) return null;
  const next = items.slice();
  next[index] = update(items[index]);
  return next;
}

function requestedOutputs(outputs) {
  const names = Array.isArray(outputs) ? outputs : ['answer'];
  return names.filter((name) => OUTPUT_NAMES.has(name));
}

function itemStatus(outputs) {
  const values = Object.values(outputs);
  if (values.some((output) => output.status === 'streaming' || output.status === 'waiting')) return 'streaming';
  if (values.some((output) => output.status === 'done')) return 'done';
  if (values.some((output) => output.status === 'stopped')) return 'stopped';
  return 'error';
}

function withOutputs(item, outputs) {
  const status = itemStatus(outputs);
  const answer = outputs.answer;
  const failure = Object.values(outputs).find((output) => output.status === 'error');
  return {
    ...item,
    outputs,
    // Keep the existing answer field for callers and tests that consume it directly.
    raw: answer?.raw || '',
    status,
    error: status === 'error' ? failure?.error || null : null
  };
}

function updateOutput(item, name, update, statuses = ['streaming']) {
  const output = item.outputs?.[name];
  if (!output || !statuses.includes(output.status)) return item;
  return withOutputs(item, { ...item.outputs, [name]: update(output) });
}

const REDUCERS = {
  notice: (state, { message, now }) => ({ ...state, actionNotice: message, noticeExpiresAt: now + 6000, now }),
  appState(state, { appState }) {
    // Main process messages can arrive out of order; an older revision is already outdated.
    if (appState.revision < state.revision) return state;
    const newSession = appState.startedAt !== state.startedAt;
    const pausedElapsedMs = appState.paused
      ? state.pausedElapsedMs ?? (state.startedAt === null ? 0 : Math.max(0, state.now - state.startedAt))
      : null;
    return {
      ...state,
      revision: appState.revision ?? state.revision,
      ready: appState.ready,
      setupMessage: appState.setupMessage,
      capturing: appState.capturing,
      paused: appState.paused,
      error: appState.error,
      protected: appState.protected,
      startedAt: appState.startedAt,
      pausedElapsedMs,
      heardThem: newSession ? false : state.heardThem,
      themSpeaking: appState.capturing ? state.themSpeaking : false
    };
  },
  settings: (state, { settings }) => {
    const translationEnabled = settings.translationEnabled !== false;
    const answerEnabled = settings.answerEnabled !== false;
    const englishAnswerEnabled = settings.englishAnswerEnabled === true;
    return {
      ...state,
      fontSize: settings.fontSize || 'medium',
      translationEnabled,
      answerEnabled,
      englishAnswerEnabled,
      outputsEnabled: translationEnabled || answerEnabled || englishAnswerEnabled
    };
  },
  tick: (state, { now }) => ({ ...state, now }),
  vad(state, { channel, speaking }) {
    if (channel !== 'them') return state;
    return { ...state, themSpeaking: speaking, heardThem: state.heardThem || speaking };
  },
  transcript: (state, { channel, text }) => (channel === 'them' ? { ...state, heardThem: true, recentThemText: text || state.recentThemText } : state),
  sttStatus: (state, { status }) => ({ ...state, loadingLocal: status === 'loading' }),
  llmStart(state, { id, question, source, outputs, waitingOutputs = [] }) {
    const requested = requestedOutputs(outputs);
    if (!requested.length) return state;
    const waiting = new Set(waitingOutputs);
    const outputState = Object.fromEntries(requested.map((name) => [name, { raw: '', status: waiting.has(name) ? 'waiting' : 'streaming', error: null }]));
    const item = withOutputs({ id, question: question || null }, outputState);
    if (source === 'typed') item.source = 'typed';
    const items = [...state.items, item];
    if (items.length > MAX_ITEMS) {
      // A long answer may outlive many short translations.
      const oldestFinished = items.findIndex(entry => entry.status !== 'streaming');
      items.splice(Math.max(0, oldestFinished), 1);
    }
    return { ...state, items };
  },
  llmToken(state, { id, text, output = 'answer' }) {
    const items = updateStreamingItem(state.items, id, (item) => updateOutput(item, output, (current) => ({ ...current, raw: current.raw + text })));
    return items ? { ...state, items } : state;
  },
  llmOutputStart(state, { id, output = 'answer' }) {
    const items = updateStreamingItem(state.items, id, (item) => {
      const current = item.outputs?.[output];
      return current?.status === 'waiting'
        ? withOutputs(item, { ...item.outputs, [output]: { ...current, status: 'streaming' } })
        : item;
    });
    return items ? { ...state, items } : state;
  },
  llmOutputDone(state, { id, output = 'answer' }) {
    const items = updateStreamingItem(state.items, id, (item) => updateOutput(item, output, (current) => ({ ...current, status: 'done' })));
    return items ? { ...state, items } : state;
  },
  llmOutputError(state, { id, output = 'answer', message }) {
    const items = updateStreamingItem(state.items, id, (item) => updateOutput(item, output, (current) => ({ ...current, status: 'error', error: message }), ['streaming', 'waiting']));
    return items ? { ...state, items } : state;
  },
  llmDone(state, { id } = {}) {
    const items = updateStreamingItem(state.items, id, (item) => {
      const outputs = Object.fromEntries(Object.entries(item.outputs).map(([name, output]) => [name, output.status === 'streaming' || output.status === 'waiting' ? { ...output, status: 'done' } : output]));
      return withOutputs(item, outputs);
    });
    return items ? { ...state, items } : state;
  },
  llmStopped(state, { id } = {}) {
    const items = updateStreamingItem(state.items, id, (item) => {
      const outputs = Object.fromEntries(Object.entries(item.outputs).map(([name, output]) => [name,
        output.status === 'streaming' || output.status === 'waiting' ? { ...output, status: 'stopped' } : output]));
      return withOutputs(item, outputs);
    });
    return items ? { ...state, items } : state;
  },
  llmError(state, { message, id }) {
    const items = updateStreamingItem(state.items, id, (item) => {
      const outputs = Object.fromEntries(Object.entries(item.outputs).map(([name, output]) => [name,
        output.status === 'streaming' || output.status === 'waiting' ? { ...output, status: 'error', error: message } : output]));
      return withOutputs(item, outputs);
    });
    if (items) return { ...state, items };
    if (Number.isFinite(id)) return state;
    const orphan = withOutputs({ id: id ?? `error-${state.items.length}`, question: null }, { answer: { raw: '', status: 'error', error: message } });
    return { ...state, items: [...state.items, orphan].slice(-MAX_ITEMS) };
  },
  consent: (state, { request }) => ({ ...state, consent: request }),
  consentDone: (state) => ({ ...state, consent: null }),
  sessionReset: (state) => ({ ...state, actionNotice: null, noticeExpiresAt: 0, items: [], heardThem: false, recentThemText: '', themSpeaking: false, loadingLocal: false, error: null, pausedElapsedMs: null }),
  sessionRestored: (state, { items, transcript }) => ({
    ...state,
    items: Array.isArray(items) ? items.slice(-MAX_ITEMS) : [],
    recentThemText: Array.isArray(transcript) ? transcript.findLast((turn) => turn?.channel === 'them')?.text || '' : '',
    heardThem: Array.isArray(transcript) && transcript.some((turn) => turn?.channel === 'them'),
    themSpeaking: false,
    actionNotice: null,
    noticeExpiresAt: 0,
    error: null
  })
};

export function reduce(state, event) {
  const reducer = REDUCERS[event.type];
  return reducer ? reducer(state, event) : state;
}

export function formatElapsed(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = String(Math.floor((total % 3600) / 60)).padStart(2, '0');
  const seconds = String(total % 60).padStart(2, '0');
  return hours ? `${hours}:${minutes}:${seconds}` : `${minutes}:${seconds}`;
}

function isSilent(state) {
  return state.capturing && !state.heardThem && state.startedAt !== null && state.now - state.startedAt >= SILENT_AFTER_MS;
}

function panelMode(state) {
  if (!state.ready) return 'setup';
  if (state.paused) return 'paused';
  if (state.error) return 'error';
  if (state.items.some((item) => item.status === 'streaming')) return 'answering';
  if (state.themSpeaking) return 'speaking';
  if (isSilent(state)) return 'silent';
  return 'idle';
}

function statusLine(state, mode) {
  if (mode === 'setup') return { statusLabel: '未开始', tone: 'idle' };
  if (mode === 'paused') return { statusLabel: '已暂停', tone: 'paused' };
  if (mode === 'error') return { statusLabel: '转写中断', tone: 'error' };
  if (state.loadingLocal) return { statusLabel: '正在加载本地模型', tone: 'idle' };
  if (!state.capturing) return { statusLabel: '未开始', tone: 'idle' };
  if (state.themSpeaking) return { statusLabel: '对方正在说话', tone: 'live' };
  return { statusLabel: '收听中', tone: 'live' };
}

export function selectView(state) {
  const mode = panelMode(state);
  const { statusLabel, tone } = statusLine(state, mode);
  return {
    mode,
    statusLabel,
    tone,
    showWave: state.capturing && state.themSpeaking && mode !== 'paused',
    elapsed: state.paused && state.pausedElapsedMs !== null
      ? formatElapsed(state.pausedElapsedMs)
      : state.capturing && state.startedAt !== null ? formatElapsed(state.now - state.startedAt) : null,
    showStealth: state.protected,
    // Same rule as the menu bar: pausing needs a connected AI.
    canPause: state.ready,
    paused: state.paused,
    outputsEnabled: state.outputsEnabled,
    translationEnabled: state.translationEnabled,
    answerEnabled: state.answerEnabled,
    englishAnswerEnabled: state.englishAnswerEnabled,
    recentThemText: state.recentThemText,
    actionNotice: state.noticeExpiresAt > state.now ? state.actionNotice : null,
    errorMessage: state.error,
    setupMessage: state.setupMessage
  };
}
