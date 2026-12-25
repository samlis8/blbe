import { icon } from '../icons.js';

export function createMockInterview(root, { blbe, getSessionId, onActiveChange }) {
  const card = root.querySelector('#card');
  const section = root.querySelector('#mock-interview');
  const intro = root.querySelector('#mock-intro');
  const progress = root.querySelector('#mock-progress');
  const history = root.querySelector('#mock-history');
  const current = root.querySelector('#mock-current');
  const question = root.querySelector('#mock-question');
  const answerField = root.querySelector('#mock-answer');
  const voiceInputButton = root.querySelector('#mock-voice-input');
  const error = root.querySelector('#mock-error');
  const result = root.querySelector('#mock-result');
  const startButton = root.querySelector('#mock-start');
  const nextButton = root.querySelector('#mock-next');
  const retryButton = root.querySelector('#mock-retry');
  const exitButton = root.querySelector('#mock-exit');
  let state = emptyState();
  let answer = '';
  let questionDraft = '';
  let requestPending = false;
  let scoringPending = false;
  let voiceInputEnabled = false;
  let composingAnswer = false;
  let listening = false;
  let voiceNotice = '';

  function setVoiceInputEnabled(enabled) {
    if (enabled && !listening) {
      voiceNotice = '请先恢复监听，才能使用语音输入；你也可以手动输入。';
      render();
      return;
    }
    voiceInputEnabled = !!enabled;
    voiceNotice = '';
    render();
  }

  function emptyState() {
    return { active: false, phase: 'idle', questionNumber: 0, totalQuestions: 5, question: '', pairs: [], evaluation: null, error: '', retryAction: '' };
  }

  root.querySelector('#control-mock-interview').innerHTML = icon('message-square-text', { size: 15, stroke: 1.6 });

  function renderHistory() {
    history.replaceChildren();
    for (const [index, pair] of (state.pairs || []).entries()) {
      const entry = document.createElement('article');
      entry.className = 'mock-pair';
      const q = document.createElement('p');
      q.className = 'mock-pair-question';
      q.textContent = `${index + 1}. ${pair.question}`;
      const answerBlock = document.createElement('div');
      answerBlock.className = 'mock-answer-block';
      const answerLabel = document.createElement('span');
      answerLabel.className = 'mock-answer-label';
      answerLabel.textContent = '用户回答';
      const a = document.createElement('p');
      a.className = 'mock-pair-answer';
      a.textContent = pair.answer;
      answerBlock.append(answerLabel, a);
      entry.append(q, answerBlock);
      const idealAnswer = state.phase === 'complete' ? state.evaluation?.idealAnswers?.[index] : '';
      if (idealAnswer) {
        const idealBlock = document.createElement('div');
        idealBlock.className = 'mock-answer-block mock-ideal-answer';
        const idealLabel = document.createElement('span');
        idealLabel.className = 'mock-answer-label';
        idealLabel.textContent = '最优建议';
        const idealText = document.createElement('p');
        idealText.textContent = idealAnswer;
        idealBlock.append(idealLabel, idealText);
        entry.append(idealBlock);
      }
      history.append(entry);
    }
  }

  function renderResult() {
    result.replaceChildren();
    if (!state.evaluation) return;
    const heading = document.createElement('h3');
    heading.className = 'mock-result-heading';
    const title = document.createElement('span');
    title.className = 'mock-result-title';
    title.textContent = '综合评分';
    const score = document.createElement('span');
    score.className = 'mock-result-score';
    score.textContent = String(state.evaluation.overallScore);
    const outOf = document.createElement('span');
    outOf.className = 'mock-result-out-of';
    outOf.textContent = '/ 100';
    heading.append(title, score, outOf);
    result.append(heading);
    const summary = document.createElement('p');
    summary.className = 'mock-result-summary';
    summary.textContent = state.evaluation.summary;
    result.append(summary);
    const dimensions = document.createElement('div');
    dimensions.className = 'mock-dimensions';
    for (const dimension of state.evaluation.dimensions) {
      const item = document.createElement('article');
      const title = document.createElement('strong');
      title.textContent = `${dimension.name}：${dimension.score}`;
      const feedback = document.createElement('p');
      feedback.textContent = dimension.feedback;
      item.append(title, feedback);
      dimensions.append(item);
    }
    result.append(dimensions);
    for (const [label, values] of [['做得好的地方', state.evaluation.strengths], ['改进建议', state.evaluation.improvements]]) {
      const group = document.createElement('div');
      group.className = 'mock-feedback';
      const title = document.createElement('strong');
      title.textContent = label;
      const list = document.createElement('ul');
      for (const value of values) {
        const li = document.createElement('li');
        li.textContent = value;
        list.append(li);
      }
      group.append(title, list);
      result.append(group);
    }
  }

  function render() {
    section.hidden = !state.active;
    card.classList.toggle('mock-interview-active', state.active);
    intro.hidden = state.phase === 'answering' || state.phase === 'complete';
    const isScoring = state.phase === 'scoring' ||
      (scoringPending && state.active && state.phase !== 'complete' && state.phase !== 'idle');
    progress.textContent = state.phase === 'idle' ? '' : state.phase === 'complete'
      ? '本轮模拟已完成'
      : isScoring ? '正在分析本轮回答并生成评分，请稍候…'
        : state.active ? `第 ${state.questionNumber || 1} / ${state.totalQuestions} 题` : '';
    progress.classList.toggle('is-scoring', isScoring);
    renderHistory();
    current.hidden = !state.active || state.phase === 'idle' || state.phase === 'complete';
    const displayedQuestion = questionDraft || state.question || (state.phase === 'questioning' ? '正在生成面试问题…' : '');
    question.textContent = displayedQuestion;
    if (answerField.value !== answer) answerField.value = answer;
    answerField.disabled = state.phase !== 'answering' || requestPending;
    voiceInputButton.hidden = state.phase !== 'answering';
    voiceInputButton.disabled = requestPending;
    voiceInputButton.setAttribute('aria-pressed', String(voiceInputEnabled));
    voiceInputButton.textContent = voiceInputEnabled ? '停止语音输入' : '开启语音输入';
    error.textContent = state.error || voiceNotice;
    error.hidden = !state.error && !voiceNotice;
    result.hidden = state.phase !== 'complete';
    if (state.phase === 'complete') renderResult();
    startButton.hidden = state.phase !== 'idle';
    startButton.disabled = requestPending;
    nextButton.hidden = state.phase !== 'answering';
    nextButton.disabled = requestPending || !answer.trim();
    nextButton.textContent = scoringPending ? '正在评分…'
      : state.pairs.length + 1 >= state.totalQuestions ? '完成并评分' : '下一题';
    nextButton.setAttribute('aria-busy', String(scoringPending));
    nextButton.classList.toggle('is-scoring', scoringPending);
    retryButton.hidden = state.phase !== 'error';
    retryButton.disabled = requestPending;
    retryButton.textContent = scoringPending && state.retryAction === 'score' ? '正在评分…'
      : state.retryAction === 'start' ? '重试开始' : '重试';
    retryButton.setAttribute('aria-busy', String(scoringPending && state.retryAction === 'score'));
    retryButton.classList.toggle('is-scoring', scoringPending && state.retryAction === 'score');
  }

  function update(next) {
    if (!next || !Array.isArray(next.pairs)) return;
    const wasActive = state.active;
    const completesRound = next.phase === 'complete' && state.phase !== 'complete';
    const pairCountChanged = next.pairs.length !== state.pairs.length;
    const startsQuestion = next.phase === 'questioning' &&
      (state.phase !== 'questioning' || next.questionNumber !== state.questionNumber);
    state = { ...next };
    if (startsQuestion) questionDraft = '';
    if (startsQuestion) voiceInputEnabled = false;
    if (pairCountChanged) {
      answer = '';
      questionDraft = '';
      voiceInputEnabled = false;
    }
    if (wasActive !== state.active) onActiveChange(state.active);
    render();
    if (completesRound) section.scrollTop = 0;
  }

  async function start() {
    if (requestPending) return;
    requestPending = true;
    state = { ...state, active: true, phase: 'questioning', questionNumber: 1, totalQuestions: 5,
      question: '', pairs: [], evaluation: null, error: '', retryAction: '' };
    answer = '';
    questionDraft = '';
    voiceInputEnabled = false;
    voiceNotice = '';
    onActiveChange(true);
    render();
    try { await blbe.mockInterviewStart(getSessionId()); }
    catch (cause) {
      state = { ...state, phase: 'error', error: cause.message || '无法开始模拟面试。', retryAction: 'start' };
    } finally { requestPending = false; render(); }
  }

  function open() {
    if (state.active) return;
    state = { ...emptyState(), active: true };
    voiceInputEnabled = false;
    voiceNotice = '';
    onActiveChange(true);
    render();
  }

  async function next() {
    if (requestPending || !answer.trim()) return;
    scoringPending = state.pairs.length + 1 >= state.totalQuestions;
    requestPending = true;
    voiceInputEnabled = false;
    voiceNotice = '';
    const submitted = answer.trim();
    render();
    try {
      await blbe.mockInterviewNext({ answer: submitted }, getSessionId());
    } catch (cause) {
      state = { ...state, error: cause.message || '提交回答失败。' };
      render();
    } finally { scoringPending = false; requestPending = false; render(); }
  }

  async function retry() {
    if (requestPending) return;
    scoringPending = state.retryAction === 'score';
    requestPending = true;
    render();
    if (state.retryAction === 'start') {
      try { await blbe.mockInterviewStart(getSessionId()); }
      catch (cause) { state = { ...state, error: cause.message || '无法开始模拟面试。' }; }
    } else {
      try { await blbe.mockInterviewRetry(getSessionId()); }
      catch (cause) { state = { ...state, error: cause.message || '重试失败。' }; }
    }
    scoringPending = false;
    requestPending = false;
    render();
  }

  async function exit() {
    requestPending = false;
    await blbe.mockInterviewCancel(getSessionId()).catch(() => {});
    state = emptyState();
    answer = '';
    questionDraft = '';
    voiceInputEnabled = false;
    voiceNotice = '';
    onActiveChange(false);
    render();
  }

  root.querySelector('#control-mock-interview').addEventListener('click', open);
  startButton.addEventListener('click', start);
  nextButton.addEventListener('click', next);
  retryButton.addEventListener('click', retry);
  exitButton.addEventListener('click', exit);
  voiceInputButton.addEventListener('click', () => setVoiceInputEnabled(!voiceInputEnabled));
  answerField.addEventListener('focus', () => setVoiceInputEnabled(false));
  answerField.addEventListener('compositionstart', () => { composingAnswer = true; });
  answerField.addEventListener('compositionend', () => { composingAnswer = false; });
  answerField.addEventListener('input', () => {
    answer = answerField.value;
    render();
  });

  blbe.on('mock-interview:state', payload => {
    if (Number.isFinite(payload?.sessionId) && payload.sessionId !== getSessionId()) return;
    update(payload);
  });
  blbe.on('mock-interview:token', payload => {
    if (!state.active || (Number.isFinite(payload?.sessionId) && payload.sessionId !== getSessionId())) return;
    if (payload.kind === 'question') {
      questionDraft += payload.text || '';
      question.textContent = questionDraft;
    }
  });
  blbe.on('session:reset', () => {
    state = emptyState();
    answer = '';
    questionDraft = '';
    voiceInputEnabled = false;
    voiceNotice = '';
    onActiveChange(false);
    render();
  });

  return {
    isActive: () => state.active,
    open,
    onListeningChange(active) {
      const wasListening = listening;
      listening = !!active;
      if (!listening && voiceInputEnabled) {
        voiceInputEnabled = false;
        voiceNotice = '监听已暂停，语音输入已关闭；你仍可手动输入。';
        render();
      } else if (listening && !wasListening && voiceNotice) {
        voiceNotice = '监听已恢复，可以重新开启语音输入。';
        render();
      }
    },
    addTranscript(turn) {
      if (!voiceInputEnabled || composingAnswer || answerField === root.activeElement || !state.active ||
        state.phase !== 'answering' || turn?.channel !== 'you' || !String(turn.text || '').trim()) return;
      answer = [answer.trim(), turn.text.trim()].filter(Boolean).join('\n');
      answerField.value = answer;
      nextButton.disabled = requestPending || !answer.trim();
    },
    reset() {
      state = emptyState();
      answer = '';
      questionDraft = '';
      voiceInputEnabled = false;
      voiceNotice = '';
      onActiveChange(false);
      render();
    }
  };
}
