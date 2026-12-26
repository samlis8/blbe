// Panel entry: wires IPC events into panel-state and keeps audio capture in step with main.

import { initialState, reduce } from './panel-state.js';
import { createAutoAnswer } from './auto-answer.js';
import { isLikelyCompleteQuestion, isSameQuestion, questionText } from './question-detect.js';
import { createWindowDrag } from './window-drag.js';
import { createAudioCapture } from './audio-capture.js';
import { createView } from './view.js';
import { createTypedQuestion } from './typed-question.js';
import { createHistoryDrawer } from './history-drawer.js';
import { createMockInterview } from './mock-interview.js';

import { createLiveMetrics } from './live-metrics.js';

import { bindLatencyPanel } from './latency-panel.js';

const metrics = createLiveMetrics(Date.now, () => refreshLatency());
const refreshLatency = bindLatencyPanel(document, metrics);
window.blbeLatency = metrics.summary;
const blbe = window.blbe;
const shortcutModifier = blbe.platform === 'darwin' ? '⌘' : 'Ctrl+';
const shortcutShift = blbe.platform === 'darwin' ? '⇧' : 'Shift+';
document.getElementById('control-history').title = `面试控制与历史（${shortcutModifier}${shortcutShift}H）`;
document.getElementById('control-mock-interview').title = `模拟真实面试（${shortcutModifier}${shortcutShift}M）`;
document.getElementById('control-settings').title = `设置（${shortcutModifier},）`;
let state = initialState();
let nextAnswerId = 1;
let currentSessionId = 0;
let activeAnswerId = null;
let historyDrawer;
let mockInterview = null;
let automaticEnabled = false;

function acceptSession(payload) {
  if (!Number.isFinite(payload?.sessionId)) return true;
  if (payload.sessionId < currentSessionId) return false;
  if (payload.sessionId > currentSessionId) {
    metrics.reset();
    currentSessionId = payload.sessionId;
    activeAnswerId = null;
    autoAnswer.resetSession();
    mockInterview?.reset();
    typedQuestionInput.blur();
    typedQuestion.reset();
    dispatch({ type: 'sessionReset' });
  }
  return true;
}

const render = createView(document, {
  onOpenSettings: () => blbe.openSettings(),
  onTogglePause: () => blbe.togglePause(),
  onHide: () => blbe.hidePanel(),
  onOpenHistory: () => historyDrawer?.open(),
  onStopAnswer: () => stopAnswer(),
  onAnswerLatest: (text = state.recentThemText, edited = false) => {
    if (!text.trim()) return;
    blbe.ask({ mode: 'answerThis', text, source: edited ? 'typed' : 'audio', priority: true }, currentSessionId);
  },
  onReviseAnswer: (request) => blbe.reviseAnswer(request, currentSessionId),
  onAsk: (payload) => blbe.ask(payload, currentSessionId),
  onConsent: (allowed) => {
    if (!state.consent) return;
    blbe.appLinkConsentRespond(state.consent.id, allowed);
    dispatch({ type: 'consentDone' });
  }
});

let tokenTimer;
function dispatch(event) {
  const token = event.type === 'llmToken';
  const firstText = token && event.text && !state.items.find(item => item.id === event.id)
    ?.outputs?.[event.output || 'answer']?.raw;
  state = reduce(state, event);
  // Give each language its own immediate first paint, then batch later chunks.
  if (token && !firstText) {
    tokenTimer ??= setTimeout(() => {
      tokenTimer = undefined;
      render(state);
      metrics.rendered();
    }, 33);
    return;
  }
  clearTimeout(tokenTimer);
  tokenTimer = undefined;
  render(state);
  metrics.rendered();
  historyDrawer?.renderRecentSpeech(state.recentThemText);
  renderTypedQuestion();
}

function isCurrentAppState(appState) {
  return !Number.isFinite(appState?.revision) || appState.revision >= state.revision;
}

const autoAnswer = createAutoAnswer({
  isQuestion: isLikelyCompleteQuestion,
  isSameQuestion,
  questionText,
  ask: (payload) => blbe.ask({ ...payload, ...(payload.mode === 'say' ? {} : metrics.timing()) }, currentSessionId)
});

mockInterview = createMockInterview(document, {
  blbe,
  getSessionId: () => currentSessionId,
  onActiveChange(active) {
    autoAnswer.setEnabled(automaticEnabled && !active);
    autoAnswer.reset();
    if (active) dispatch({ type: 'vad', channel: 'them', speaking: false });
  }
});

function stopAnswer() {
  autoAnswer.reset();
  blbe.stopAnswer(currentSessionId);
}

const card = document.getElementById('card');
const typedQuestionInput = document.getElementById('typed-question-input');
const typedQuestionForm = document.getElementById('typed-question-form');
const typedQuestionSubmit = document.getElementById('typed-question-submit');
const typedQuestion = createTypedQuestion({
  ask: (payload) => blbe.ask(payload, currentSessionId),
  isReady: () => state.ready && state.outputsEnabled
});

historyDrawer = createHistoryDrawer(document, {
  blbe,
  getSessionId: () => currentSessionId,
  onAnswerLatest: (text = state.recentThemText, edited = false) => {
    if (!text.trim()) return;
    blbe.ask({ mode: 'answerThis', text, source: edited ? 'typed' : 'audio', priority: true }, currentSessionId);
  },
  onReturnLatest: () => render.returnLatest(),
  onStopAnswer: () => stopAnswer()
});

function renderTypedQuestion() {
  const typed = typedQuestion.state();
  card.classList.toggle('typed-question-active', typed.visible);
  const canAsk = state.ready && state.outputsEnabled;
  typedQuestionInput.disabled = !canAsk;
  typedQuestionSubmit.disabled = !canAsk || !typed.draft.trim();
  typedQuestionInput.placeholder = !state.ready
    ? '请先在设置中连接 AI'
    : !state.outputsEnabled ? '请在设置中开启翻译或参考回答'
    : state.paused ? '已暂停收听，仍可输入问题'
      : '输入问题，按回车生成';
  if (typedQuestionInput.value !== typed.draft) typedQuestionInput.value = typed.draft;
}

const audio = createAudioCapture({
  platform: blbe.platform,
  onMicPcm: (pcm, sessionId) => blbe.micPcm(pcm, sessionId),
  onSystemPcm: (pcm, sessionId) => blbe.systemPcm(pcm, sessionId),
  onError: (message, sessionId) => blbe.reportCaptureError(message, sessionId),
  log: (message) => blbe.log(message)
});

function applySettings(settings) {
  const outputsEnabled = settings.translationEnabled !== false || settings.answerEnabled !== false || settings.englishAnswerEnabled === true;
  autoAnswer.setTranslationEnabled(settings.translationEnabled !== false);
  automaticEnabled = settings.autoAnswer !== false && outputsEnabled;
  autoAnswer.setEnabled(automaticEnabled && !mockInterview.isActive());
  card.classList.toggle('fixed-size', Number.isFinite(settings.windowWidth) && settings.windowWidth > 0 &&
    Number.isFinite(settings.windowHeight) && settings.windowHeight > 0);
  dispatch({ type: 'settings', settings });
}

// One decision for both: over the card, it takes the mouse and shows its controls;
// anywhere else the transparent window passes clicks through. (CSS :hover is not used:
// the mouse moves forwarded to a click-through window do not update it.)
let pointerOnCard = null;
let textInputFocused = false;
function updateWindowInteraction() {
  blbe.setWindowInteraction(pointerOnCard === true || textInputFocused);
}
function setPointerOnCard(value) {
  if (value === pointerOnCard) return;
  pointerOnCard = value;
  card.classList.toggle('pointer-on', value);
  typedQuestion.onPointerChange(value);
  renderTypedQuestion();
  blbe.setIgnoreMouse(!value);
  updateWindowInteraction();
}

document.addEventListener('focusin', (event) => {
  if (event.target.matches('input, textarea, [contenteditable="true"]')) {
    textInputFocused = true;
    updateWindowInteraction();
  }
});
document.addEventListener('focusout', () => {
  setTimeout(() => {
    textInputFocused = !!document.activeElement?.matches('input, textarea, [contenteditable="true"]');
    updateWindowInteraction();
  }, 0);
});

typedQuestionInput.addEventListener('focus', () => {
  typedQuestion.onFocus();
  renderTypedQuestion();
});
typedQuestionInput.addEventListener('blur', () => {
  typedQuestion.onBlur();
  renderTypedQuestion();
});
typedQuestionInput.addEventListener('input', () => {
  typedQuestion.onInput(typedQuestionInput.value);
  renderTypedQuestion();
});
typedQuestionInput.addEventListener('compositionstart', () => typedQuestion.onCompositionStart());
typedQuestionInput.addEventListener('compositionend', () => typedQuestion.onCompositionEnd());
typedQuestionInput.addEventListener('keydown', (event) => {
  const action = typedQuestion.onKeydown(event);
  if (action === 'ignore') return;
  event.preventDefault();
  if (action === 'escape') typedQuestionInput.blur();
  renderTypedQuestion();
});
typedQuestionForm.addEventListener('submit', (event) => {
  event.preventDefault();
  if (typedQuestion.submit() !== 'ignore') renderTypedQuestion();
});

blbe.on('panel:notice', (notice) => { if (acceptSession(notice)) dispatch({ type: 'notice', message: notice.message, now: Date.now() }); });
blbe.on('app:state', (appState) => {
  if (!acceptSession(appState) || !isCurrentAppState(appState)) return;
  dispatch({ type: 'appState', appState });
  mockInterview.onListeningChange(appState.capturing && !appState.paused);
});
blbe.on('settings:changed', applySettings);
blbe.on('panel:shortcut', ({ action }) => {
  if (action === 'history') historyDrawer?.open();
  if (action === 'mock-interview') mockInterview.open();
});
blbe.on('capture:state', ({ active, sessionId }) => {
  if (!acceptSession({ sessionId })) return;
  mockInterview.onListeningChange(active && !state.paused);
  if (active) {
    audio.start(sessionId);
  } else {
    audio.stop();
    metrics.speechStarted();
    autoAnswer.reset();
  }
});
blbe.on('vad:state', ({ channel, speaking, durationMs, silenceMs, sessionId }) => {
  if (!acceptSession({ sessionId })) return;
  if (!mockInterview.isActive() || channel !== 'them') dispatch({ type: 'vad', channel, speaking });
  if (!mockInterview.isActive() && channel === 'them') {
    if (speaking) metrics.speechStarted();
    else if (durationMs !== 0) metrics.speechEnded(silenceMs);
    autoAnswer.onThemSpeech(speaking, durationMs, silenceMs);
  }
  if (!mockInterview.isActive() && channel === 'you' && !speaking && typeof durationMs === 'number') autoAnswer.onYouSpeechEnd(durationMs);
});
blbe.on('transcript', ({ channel, text, sessionId }) => {
  if (!acceptSession({ sessionId })) return;
  const inMockInterview = mockInterview.isActive();
  if (!inMockInterview || channel !== 'them') dispatch({ type: 'transcript', channel, text });
  mockInterview.addTranscript({ channel, text });
  if (!inMockInterview && channel === 'them') {
    metrics.transcribed();
    autoAnswer.onThemTranscript(text);
  }
});
blbe.on('stt:status', ({ status, sessionId }) => { if (acceptSession({ sessionId })) dispatch({ type: 'sttStatus', status }); });
blbe.on('llm:start', ({ id, question, source, outputs, waitingOutputs, lane, enqueuedAt, startedAt, speechEndAt, silenceMs, transcriptAt, sessionId }) => {
  if (!acceptSession({ sessionId })) return;
  const answerId = Number.isFinite(id) ? id : nextAnswerId++;
  metrics.start(answerId, { enqueuedAt, startedAt, speechEndAt, silenceMs, transcriptAt });
  if (lane !== 'translation') {
    activeAnswerId = answerId;
    autoAnswer.onAnswerStart();
  }
  dispatch({ type: 'llmStart', id: answerId, question, source, outputs, waitingOutputs });
});
blbe.on('llm:token', ({ id, output, text, sessionId }) => {
  if (!acceptSession({ sessionId })) return;
  if (text) metrics.token(id, output);
  dispatch({ type: 'llmToken', id, output, text });
});
blbe.on('llm:output-start', ({ id, output, sessionId }) => { if (acceptSession({ sessionId })) dispatch({ type: 'llmOutputStart', id, output }); });
blbe.on('llm:output-done', ({ id, output, sessionId }) => { if (acceptSession({ sessionId })) dispatch({ type: 'llmOutputDone', id, output }); });
blbe.on('llm:output-error', ({ id, output, message, sessionId }) => { if (acceptSession({ sessionId })) dispatch({ type: 'llmOutputError', id, output, message }); });
blbe.on('llm:done', ({ id, ok, skipped, sessionId } = {}) => {
  if (!acceptSession({ sessionId })) return;
  metrics.finish(id);
  dispatch({ type: 'llmDone', id });
  if (!Number.isFinite(id) || id === activeAnswerId || (skipped === true && activeAnswerId === null)) {
    activeAnswerId = null;
    autoAnswer.onAnswerEnd(ok !== false && !skipped);
  }
});
blbe.on('llm:stopped', ({ id, sessionId } = {}) => {
  if (!acceptSession({ sessionId })) return;
  metrics.finish(id);
  dispatch({ type: 'llmStopped', id });
  if (!Number.isFinite(id) || id === activeAnswerId) {
    activeAnswerId = null;
    autoAnswer.reset();
  }
});
blbe.on('llm:error', ({ message, id, sessionId }) => {
  if (!acceptSession({ sessionId })) return;
  metrics.finish(id);
  dispatch({ type: 'llmError', message, id: Number.isFinite(id) ? id : nextAnswerId++ });
  if (!Number.isFinite(id) || id === activeAnswerId) {
    activeAnswerId = null;
    autoAnswer.onAnswerEnd(false);
  }
});
blbe.on('answer:now', () => {
  if (mockInterview.isActive()) return;
  if (!state.outputsEnabled) {
    dispatch({ type: 'notice', message: '请在设置中开启翻译或参考回答。', now: Date.now() });
    return;
  }
  autoAnswer.answerNow();
});
blbe.on('window:fixed-size', () => card.classList.add('fixed-size'));
blbe.on('session:reset', ({ sessionId } = {}) => {
  if (Number.isFinite(sessionId) && sessionId < currentSessionId) return;
  if (Number.isFinite(sessionId)) currentSessionId = sessionId;
  activeAnswerId = null;
  autoAnswer.resetSession();
  typedQuestionInput.blur();
  typedQuestion.reset();
  dispatch({ type: 'sessionReset' });
});
blbe.on('session:restored', ({ items, transcript, sessionId } = {}) => {
  if (!acceptSession({ sessionId })) return;
  activeAnswerId = null;
  autoAnswer.resetSession();
  typedQuestionInput.blur();
  typedQuestion.reset();
  dispatch({ type: 'sessionRestored', items, transcript });
  historyDrawer?.close();
});
blbe.on('applink:consent-request', (request) => {
  dispatch({ type: 'consent', request });
  // The pointer may already be resting over the card; take the mouse back now.
  setPointerOnCard(true);
});

const windowDrag = createWindowDrag({
  element: card,
  drag: (phase) => blbe.dragWindow(phase),
  resize: (phase, payload) => blbe.resizeWindow(phase, payload),
  onEnd: ({ clientX, clientY } = {}) => {
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return;
    const target = document.elementFromPoint(clientX, clientY);
    setPointerOnCard(Boolean(target && target.closest('#card')));
  }
});

document.addEventListener('mousemove', (event) => {
  // Mid-drag the pointer can briefly outrun the window; keep the mouse until release.
  if (windowDrag.isActive()) return;
  const target = document.elementFromPoint(event.clientX, event.clientY);
  setPointerOnCard(Boolean(target && target.closest('#card')));
});
setPointerOnCard(false);

setInterval(() => dispatch({ type: 'tick', now: Date.now() }), 1000);

(async function boot() {
  applySettings(await blbe.settingsGet());
  const appState = await blbe.appState();
  if (acceptSession(appState) && isCurrentAppState(appState)) {
    dispatch({ type: 'appState', appState });
    mockInterview.onListeningChange(appState.capturing && !appState.paused);
  }
  dispatch({ type: 'tick', now: Date.now() });
})();

// Keep diagnostic history stale when devices change while Settings is closed.
navigator.mediaDevices?.addEventListener('devicechange', () => blbe.healthDeviceChanged());
