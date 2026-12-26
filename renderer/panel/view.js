// Renders PanelState into the card. Only view-local concerns (DOM reuse, scroll following) live here.

import { selectView } from './panel-state.js';
import { renderMarkdown, createMarkdownStream } from './markdown.js';
import { icon } from '../icons.js';

const FOLLOW_THRESHOLD_PX = 48;
const FADE_EDGE_PX = 2;

const notice = (kind, tone, iconName, title, description, { action, details } = {}) =>
  ({ kind, tone, iconName, title, description, action, details });

const NOTICES = {
  setup: (view) => notice('setup', 'info', 'plug', '连接 AI 后开始', view.setupMessage || '填写服务商密钥，即可收听与生成回答。', { action: { type: 'open-settings', label: '去设置', iconName: 'arrow-right' } }),
  error: (view, hasItems) => notice('error', 'error', 'triangle-alert', '转写暂时中断',
    hasItems ? '已保留现有回答，请检查连接。' : '请检查连接后继续收听。',
    { action: { type: 'open-settings', label: '检查连接', iconName: 'arrow-right' }, details: view.errorMessage }),
  silent: () => notice('silent', 'warning', 'volume-2', '还没听到对方', '请确认会议中的声音能从电脑播放出来。', { action: { type: 'open-settings', label: '检查设置', iconName: 'arrow-right' } }),
  paused: () => notice('paused', 'neutral', 'play', '收听已暂停', '不会收听；仍可手动输入问题。', { action: { type: 'toggle-pause', label: '继续收听', iconName: 'play' } }),
  outputsDisabled: () => notice('outputs-disabled', 'info', 'settings', '翻译和参考回答已关闭', '请到设置中至少开启一项，才能自动生成或手动提问。', { action: { type: 'open-settings', label: '去设置', iconName: 'arrow-right' } }),
  empty: (view) => notice('empty', 'info', 'audio-lines', '等待对方提问',
    view.translationEnabled ? '对方说话停顿后会显示中文翻译。' : view.answerEnabled ? '对方说完问题后，这里会出现中文参考回答。' : '对方说完问题后，这里会出现英文参考回答。')
};

// Which edges of the answer list have more content beyond them (they fade out).
export function scrollFades({ scrollTop, scrollHeight, clientHeight }) {
  const edges = [];
  if (scrollTop > FADE_EDGE_PX) edges.push('top');
  if (scrollHeight - scrollTop - clientHeight > FADE_EDGE_PX) edges.push('bottom');
  return edges.join(' ');
}

export function describeActionNotice(message) {
  const description = String(message || '');
  if (/退避|稍后(?:会)?自动恢复|backoff/i.test(description)) return notice('action-backoff', 'warning', 'clock-3', '转写稍后恢复', description);
  if (/转写队列已满/.test(description)) return notice('action-stt-queue', 'warning', 'triangle-alert', '转写队列已满', description);
  if (/待处理问题过多/.test(description)) return notice('action-queue', 'warning', 'triangle-alert', '问题未加入队列', description);
  if (/^正在检测，暂不能切换收听/.test(description)) return notice('action-health', 'info', 'audio-lines', '检测正在进行', description);
  if (/^中文翻译已关闭/.test(description)) return notice('action-translation', 'info', 'settings', '中文翻译已关闭', description, { action: { type: 'open-settings', label: '去设置', iconName: 'arrow-right' } });
  return notice('action', 'neutral', 'audio-lines', '提示', description);
}

function pickNotice(view, hasItems) {
  if (view.actionNotice) return describeActionNotice(view.actionNotice);
  if (view.mode === 'setup') return NOTICES.setup(view);
  if (!view.outputsEnabled) return NOTICES.outputsDisabled(view);
  if (view.mode === 'error') return NOTICES.error(view, hasItems);
  if (view.mode === 'silent') return NOTICES.silent(view);
  if (view.mode === 'paused') return NOTICES.paused(view);
  if (!hasItems) return NOTICES.empty(view);
  return null;
}

const PAUSE_CONTROL = {
  pause: { icon: 'pause', title: '暂停收听 ⌥⌘P' },
  resume: { icon: 'play', title: '继续收听 ⌥⌘P' }
};

export function createView(root, { onOpenSettings, onTogglePause, onHide, onOpenHistory, onStopAnswer, onAnswerLatest, onReviseAnswer, onAsk, onConsent }) {
  const el = {
    card: root.querySelector('#card'),
    label: root.querySelector('#status-label'),
    wave: root.querySelector('#status-wave'),
    time: root.querySelector('#status-time'),
    stealth: root.querySelector('#stealth'),
    controls: root.querySelector('.controls'),
    pause: root.querySelector('#control-pause'),
    stop: root.querySelector('#control-stop'),
    notice: root.querySelector('#notice'),
    answers: root.querySelector('#answers'),
    consent: root.querySelector('#consent'),
    consentTitle: root.querySelector('#consent-title'),
    consentBody: root.querySelector('#consent-body'),
    consentAllow: root.querySelector('#consent-allow'),
    consentDeny: root.querySelector('#consent-deny')
  };
  el.stealth.innerHTML = `${icon('eye-off', { size: 12 })}<span>内容保护已启用</span>`;
  root.querySelector('#control-settings').innerHTML = icon('settings', { size: 15 });
  root.querySelector('#control-hide').innerHTML = icon('x', { size: 15 });
  root.querySelector('#control-history').innerHTML = icon('history', { size: 15, stroke: 1.6 });
  el.stop.innerHTML = icon('square', { size: 15, stroke: 1.6 });
  root.querySelector('#typed-question-icon').innerHTML = icon('corner-down-right', { stroke: 1.6 });
  root.querySelector('#typed-question-submit').innerHTML = icon('arrow-up', { stroke: 1.6 });
  let pauseControl = null;

  const rendered = new Map();
  let followLatest = true;
  let lastNoticeHtml = null;
  let lastConsentId = null;
  let latestId = null;

  function updateFades() {
    el.answers.dataset.fade = scrollFades(el.answers);
  }

  el.answers.addEventListener('scroll', () => {
    const { scrollHeight, scrollTop, clientHeight } = el.answers;
    followLatest = scrollHeight - scrollTop - clientHeight < FOLLOW_THRESHOLD_PX;
    updateFades();
  });
  const ACTIONS = {
    'open-settings': onOpenSettings,
    settings: onOpenSettings,
    'toggle-pause': onTogglePause,
    'open-history': onOpenHistory,
    'stop-answer': onStopAnswer,
    'answer-latest': onAnswerLatest,
    hide: onHide
  };
  function runAction(event) {
    const button = event.target.closest('[data-action]');
    if (button) ACTIONS[button.dataset.action]?.();
  }
  el.notice.addEventListener('click', runAction);
  el.controls.addEventListener('click', runAction);
  function entryFor(node) {
    return [...rendered.values()].find((entry) => entry.node === node);
  }
  el.answers.addEventListener('click', (event) => {
    const action = event.target.closest('[data-answer-action]');
    if (!action) return;
    const entry = entryFor(action.closest('.item'));
    if (!entry) return;
    if (action.dataset.answerAction === 'edit-question') {
      entry.editing = true;
      const question = entry.node.querySelector('.question');
      question.querySelector('.question-text').hidden = true;
      const editor = question.querySelector('.question-editor');
      editor.hidden = false;
      editor.elements[0].value = question.querySelector('.question-text').textContent;
      editor.elements[0].focus();
      return;
    }
    if (action.dataset.answerAction === 'cancel-edit') {
      entry.editing = false;
      const question = entry.node.querySelector('.question');
      question.querySelector('.question-text').hidden = false;
      question.querySelector('.question-editor').hidden = true;
      return;
    }
    if (action.dataset.answerAction === 'explain') {
      const form = action.closest('.output').querySelector('.explain-editor');
      form.hidden = false;
      form.elements[0].focus();
      return;
    }
    onReviseAnswer?.({ id: Number(action.dataset.answerId), kind: action.dataset.answerAction });
  });
  el.answers.addEventListener('submit', (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    event.preventDefault();
    if (form.classList.contains('question-editor')) {
      const entry = entryFor(form.closest('.item'));
      const text = form.elements[0].value.trim();
      if (!entry || !text) return;
      onAsk?.({ mode: 'answerThis', text, source: 'typed', priority: true });
      entry.editing = false;
      const question = entry.node.querySelector('.question');
      question.querySelector('.question-text').hidden = false;
      form.hidden = true;
      return;
    }
    if (form.classList.contains('explain-editor')) {
      const term = form.elements[0].value.trim();
      if (!term) return;
      onReviseAnswer?.({ id: Number(form.dataset.answerId), kind: 'explain', term });
      form.hidden = true;
      form.reset();
    }
  });
  el.consentAllow.addEventListener('click', () => onConsent(true));
  el.consentDeny.addEventListener('click', () => onConsent(false));

  function renderNotice(next) {
    const previousDetails = el.notice.querySelector('.notice-details');
    const keepDetailsOpen = previousDetails?.open
      && previousDetails.querySelector('p')?.textContent === next?.details;
    el.notice.replaceChildren();
    if (!next) return;
    const iconTile = document.createElement('span');
    iconTile.className = 'notice-icon';
    iconTile.innerHTML = icon(next.iconName, { size: 16, stroke: 1.6 });
    const text = document.createElement('div');
    text.className = 'notice-text';
    const title = document.createElement('p');
    title.className = 'notice-title';
    title.textContent = next.title;
    const hint = document.createElement('p');
    hint.className = 'notice-hint';
    hint.textContent = next.description;
    text.append(title, hint);
    el.notice.append(iconTile, text);
    if (next.action) {
      const action = document.createElement('button');
      action.type = 'button';
      action.className = 'notice-action';
      action.dataset.action = next.action.type;
      action.append(next.action.label);
      const actionIcon = document.createElement('span');
      actionIcon.innerHTML = icon(next.action.iconName, { size: 13, stroke: 1.6 });
      action.append(actionIcon);
      el.notice.append(action);
    }
    if (next.details) {
      const details = document.createElement('details');
      details.className = 'notice-details';
      const summary = document.createElement('summary');
      summary.textContent = '查看详情';
      const detail = document.createElement('p');
      detail.textContent = next.details;
      details.append(summary, detail);
      details.open = Boolean(keepDetailsOpen);
      el.notice.append(details);
    }
  }

  function renderItem(item) {
    let entry = rendered.get(item.id);
    if (!entry) {
      const node = document.createElement('article');
      node.className = 'item';
      node.innerHTML = `<section class="question"><div class="question-eyebrow"><span class="question-icon"></span><span>对方的问题</span><button type="button" class="item-action question-edit" data-answer-action="edit-question">修改重答</button></div><p class="question-text"></p><form class="question-editor" hidden><input type="text" aria-label="修改问题"><button type="submit" class="item-action">重答</button><button type="button" class="item-action" data-answer-action="cancel-edit">取消</button></form></section><div class="outputs"></div>`;
      entry = { node, item: null, editing: false, sections: new Map() };
      rendered.set(item.id, entry);
    }
    // The reducer preserves object identity for unchanged cards and outputs.
    if (entry.item !== item) {
      const [question, outputs] = entry.node.children;
      const allOutputs = item.outputs || {
        answer: { raw: item.raw || '', status: item.status, error: item.error }
      };
      const translation = allOutputs.translation;
      const [, questionText, questionEditor] = question.children;
      if (!entry.item || entry.item.source !== item.source) question.firstElementChild.firstElementChild.innerHTML = icon(item.source === 'typed' ? 'keyboard' : 'audio-lines', { size: 14 });
      if (!entry.editing && (!entry.item || entry.item.question !== item.question)) {
        questionText.textContent = item.question || '';
        questionText.hidden = !item.question;
        questionEditor.hidden = true;
      }
      if (translation) {
        let translationSection = question.querySelector('[data-output="translation"]');
        if (!translationSection) {
          translationSection = document.createElement('section');
          translationSection.className = 'question-translation';
          translationSection.dataset.output = 'translation';
          translationSection.innerHTML = '<div class="body"></div><div class="item-error"></div>';
          question.appendChild(translationSection);
        }
        translationSection.dataset.status = translation.status;
        if (entry.item?.outputs?.translation?.raw !== translation.raw) {
          translationSection.querySelector('.body').innerHTML = renderMarkdown(translation.raw);
        }
        const translationError = translationSection.querySelector('.item-error');
        translationError.textContent = translation.error || '';
        translationError.hidden = !translation.error;
      } else {
        question.querySelector('[data-output="translation"]')?.remove();
      }
      question.hidden = !item.question && !translation;
      const values = Object.entries(allOutputs).filter(([name]) => name !== 'translation');
      outputs.dataset.count = String(values.length);
      values.forEach(([name, output], index) => {
        const cached = entry.sections.get(name);
        if (cached?.output === output && entry.item?.status === item.status) return;
        if (cached?.stream && output.status === 'streaming') {
          cached.stream(output.raw);
          cached.output = output;
          return;
        }
        const section = document.createElement('section');
        section.className = 'output';
        section.dataset.output = name;
        section.dataset.status = output.status;
        const label = document.createElement('div');
        label.className = 'output-label';
        label.innerHTML = name === 'englishAnswer'
          ? '<span class="lang-tag">EN</span>英文参考回答'
          : '<span class="lang-tag">中</span>中文参考回答';
        const body = document.createElement('div');
        body.className = 'body';
        const stream = output.status === 'streaming' ? createMarkdownStream(body) : null;
        if (stream) stream(output.raw);
        else body.innerHTML = renderMarkdown(output.raw);
        const error = document.createElement('div');
        error.className = 'item-error';
        error.textContent = output.error || '';
        error.hidden = !output.error;
        if (output.status === 'waiting') {
          const waiting = document.createElement('p');
          waiting.className = 'output-waiting';
          waiting.textContent = '等待中文完成';
          body.append(waiting);
        }
        if (output.status === 'stopped') {
          const stopped = document.createElement('p');
          stopped.className = 'output-stopped';
          stopped.textContent = '已停止，保留已生成内容。';
          body.append(stopped);
        }
        section.append(label, body, error);
        if (name !== 'translation' && item.status !== 'streaming' && output.raw && output.status !== 'streaming' && output.status !== 'waiting') {
          const actions = document.createElement('div');
          actions.className = 'output-actions';
          for (const [kind, labelText] of [['shorter', '更短'], ['example', '举例'], ['explain', '解释词句']]) {
            const action = document.createElement('button');
            action.type = 'button';
            action.className = 'item-action';
            action.dataset.answerAction = kind;
            action.dataset.answerId = item.id;
            action.textContent = labelText;
            actions.append(action);
          }
          const explain = document.createElement('form');
          explain.className = 'explain-editor';
          explain.hidden = true;
          explain.dataset.answerId = item.id;
          const term = document.createElement('input');
          term.type = 'text';
          term.placeholder = '输入要解释的词句';
          term.setAttribute('aria-label', '要解释的词句');
          const submit = document.createElement('button');
          submit.type = 'submit';
          submit.className = 'item-action';
          submit.textContent = '解释';
          explain.append(term, submit);
          section.append(actions, explain);
        }
        entry.sections.set(name, { output, stream });
        const previous = outputs.children[index];
        if (previous) previous.replaceWith(section);
        else outputs.append(section);
      });
      entry.node.dataset.status = item.status;
      entry.item = item;
    }
    return entry.node;
  }

  function renderAnswers(items) {
    const ids = new Set(items.map((item) => item.id));
    for (const [id, entry] of rendered) {
      if (!ids.has(id)) { entry.node.remove(); rendered.delete(id); }
    }
    items.forEach((item, index) => {
      const node = renderItem(item);
      if (el.answers.children[index] !== node) el.answers.insertBefore(node, el.answers.children[index] || null);
    });
    const newest = items.length ? items[items.length - 1].id : null;
    if (newest !== latestId) { latestId = newest; followLatest = true; }
    if (followLatest) el.answers.scrollTop = el.answers.scrollHeight;
    updateFades();
  }

  function render(state) {
    const view = selectView(state);
    document.documentElement.dataset.fontSize = state.fontSize;
    el.card.dataset.mode = view.mode;
    el.card.dataset.tone = view.tone;
    el.label.textContent = view.statusLabel;
    el.wave.hidden = !view.showWave;
    el.time.textContent = view.elapsed || '';
    el.stealth.hidden = !view.showStealth;
    el.pause.hidden = !view.canPause;
    el.stop.hidden = !state.items.some((item) => item.status === 'streaming');
    const nextPauseControl = view.paused ? 'resume' : 'pause';
    if (nextPauseControl !== pauseControl) {
      pauseControl = nextPauseControl;
      el.pause.innerHTML = icon(PAUSE_CONTROL[pauseControl].icon, { size: 15 });
      el.pause.title = PAUSE_CONTROL[pauseControl].title;
    }

    const notice = pickNotice(view, state.items.length > 0);
    const noticeKey = notice ? JSON.stringify(notice) : '';
    if (noticeKey !== lastNoticeHtml) {
      lastNoticeHtml = noticeKey;
      el.notice.hidden = !notice;
      el.notice.dataset.kind = notice ? notice.kind : '';
      el.notice.dataset.tone = notice ? notice.tone : '';
      renderNotice(notice);
    }

    renderAnswers(view.mode === 'setup' ? [] : state.items);

    const consentId = state.consent ? state.consent.id : null;
    if (consentId !== lastConsentId) {
      lastConsentId = consentId;
      el.consent.hidden = !state.consent;
      if (state.consent) {
        el.consentTitle.textContent = state.consent.message;
        el.consentBody.textContent = state.consent.detail;
        el.consentAllow.textContent = state.consent.allowLabel;
        el.consentDeny.focus();
      }
    }
  }
  render.returnLatest = () => {
    followLatest = true;
    el.answers.scrollTop = el.answers.scrollHeight;
    updateFades();
  };
  return render;
}
