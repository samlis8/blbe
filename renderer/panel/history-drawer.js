// Panel-only local session history. Main validates and persists every record.

function textNode(tag, value, className = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.textContent = value || '';
  return node;
}

function formatDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? '' : date.toLocaleString();
}

export function createHistoryDrawer(root, { blbe, getSessionId, onAnswerLatest, onStopAnswer, onReturnLatest }) {
  const el = {
    drawer: root.querySelector('#panel-drawer'),
    speech: root.querySelector('#recent-speech'),
    speechForm: root.querySelector('#recent-speech-form'),
    speechInput: root.querySelector('#recent-speech-input'),
    saveForm: root.querySelector('#history-save-form'),
    title: root.querySelector('#history-title'),
    search: root.querySelector('#history-search'),
    message: root.querySelector('#history-message'),
    list: root.querySelector('#history-list'),
    record: root.querySelector('#history-record'),
    confirm: root.querySelector('#history-confirm')
  };
  let refreshId = 0;
  let recordRequest = 0;
  let searchTimer;
  let speechDraft = null;

  function setMessage(message = '') { el.message.textContent = message; }

  function renderList(records) {
    el.list.replaceChildren();
    for (const entry of records) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'history-entry';
      button.dataset.sessionId = entry.id;
      button.append(textNode('strong', entry.title || '未命名面试'), textNode('span', formatDate(entry.savedAt)), textNode('p', entry.preview || ''));
      el.list.append(button);
    }
    if (!records.length) el.list.append(textNode('p', '还没有已保存的面试记录。', 'drawer-hint'));
  }

  async function refresh() {
    clearTimeout(searchTimer);
    const requestId = ++refreshId;
    try {
      const records = await blbe.listSessions({ query: el.search.value.trim() });
      if (requestId !== refreshId) return;
      renderList(Array.isArray(records) ? records : []);
    } catch (error) {
      if (requestId === refreshId) setMessage(`读取历史失败：${error.message}`);
    }
  }

  function renderRecord(record) {
    el.record.replaceChildren();
    if (!record) { el.record.hidden = true; return; }
    el.record.hidden = false;
    el.record.append(textNode('h2', record.title || '未命名面试'), textNode('p', formatDate(record.savedAt), 'drawer-hint'));
    for (const item of record.items || []) {
      const entry = document.createElement('article');
      entry.className = 'history-item';
      entry.append(textNode('strong', item.question || '未命名问题'));
      for (const [name, output] of Object.entries(item.outputs || {})) {
        const label = name === 'translation' ? '中文译文' : name === 'englishAnswer' ? '英文参考回答' : '中文参考回答';
        entry.append(textNode('span', label, 'history-output-label'), textNode('p', output.raw || output.error || '无内容'));
      }
      el.record.append(entry);
    }
    const transcript = Array.isArray(record.transcript) ? record.transcript : [];
    if (transcript.length) {
      const details = document.createElement('details');
      details.className = 'history-transcript';
      details.append(textNode('summary', '转写记录'));
      const lines = document.createElement('div');
      for (const entry of transcript) {
        const channel = entry.channel === 'them' ? '对方' : entry.channel === 'you' ? '我' : '转写';
        const line = document.createElement('p');
        line.append(textNode('strong', `${channel}：`), textNode('span', entry.text || ''));
        lines.append(line);
      }
      details.append(lines);
      el.record.append(details);
    }
    const actions = document.createElement('div');
    actions.className = 'drawer-actions';
    for (const [action, label] of [['restore', '恢复此记录'], ['export', '导出'], ['delete', '删除']]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = action === 'delete' ? 'button danger' : 'button';
      button.dataset.historyAction = action;
      button.dataset.sessionId = record.id;
      button.textContent = label;
      actions.append(button);
    }
    el.record.append(actions);
  }

  function confirm(action, id) {
    el.confirm.hidden = false;
    el.confirm.replaceChildren(textNode('p', action === 'restore'
      ? '恢复会替换当前未保存的会话，并保持暂停。'
      : '删除后无法恢复这条本机记录。'));
    for (const [name, label] of [['cancel', '取消'], ['confirm', action === 'restore' ? '确认恢复' : '确认删除']]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = name === 'confirm' && action === 'delete' ? 'button danger' : 'button';
      button.dataset.confirmAction = name;
      button.dataset.historyAction = action;
      button.dataset.sessionId = id;
      button.textContent = label;
      el.confirm.append(button);
    }
  }

  async function showRecord(id) {
    const request = ++recordRequest;
    el.confirm.hidden = true;
    renderRecord(null);
    try {
      setMessage('');
      const record = await blbe.getSession(id);
      if (request === recordRequest) renderRecord(record);
    } catch (error) {
      if (request === recordRequest) setMessage(`读取记录失败：${error.message}`);
    }
  }

  el.drawer.addEventListener('click', async (event) => {
    const drawerAction = event.target.closest('[data-drawer-action]')?.dataset.drawerAction;
    if (drawerAction === 'close') { api.close(); return; }
    if (drawerAction === 'answer-latest') { onAnswerLatest(); return; }
    if (drawerAction === 'stop-answer') { onStopAnswer(); return; }
    if (drawerAction === 'return-latest') { onReturnLatest(); api.close(); return; }
    const entry = event.target.closest('[data-session-id]:not([data-history-action]):not([data-confirm-action])');
    if (entry) { showRecord(entry.dataset.sessionId); return; }
    const action = event.target.closest('[data-history-action]');
    if (action && !action.dataset.confirmAction) {
      if (action.dataset.historyAction === 'export') {
        try { await blbe.exportSession(action.dataset.sessionId); } catch (error) { setMessage(`导出失败：${error.message}`); }
      } else confirm(action.dataset.historyAction, action.dataset.sessionId);
      return;
    }
    const confirmAction = event.target.closest('[data-confirm-action]');
    if (!confirmAction) return;
    if (confirmAction.dataset.confirmAction === 'cancel') { el.confirm.hidden = true; return; }
    try {
      if (confirmAction.dataset.historyAction === 'restore') await blbe.restoreSession(confirmAction.dataset.sessionId, getSessionId());
      else { await blbe.deleteSession(confirmAction.dataset.sessionId); renderRecord(null); await refresh(); }
      el.confirm.hidden = true;
    } catch (error) {
      setMessage(`${confirmAction.dataset.historyAction === 'restore' ? '恢复' : '删除'}失败：${error.message}`);
    }
  });
  el.saveForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      const saved = await blbe.saveSession({ title: el.title.value.trim() }, getSessionId());
      el.title.value = '';
      setMessage(`已保存${saved?.title ? `：${saved.title}` : ''}`);
      await refresh();
    } catch (error) {
      setMessage(`保存失败：${error.message}`);
    }
  });
  el.search.addEventListener('input', () => {
    refreshId++;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(refresh, 180);
  });
  el.speechInput.addEventListener('input', () => { speechDraft = el.speechInput.value; });
  el.speechForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const text = el.speechInput.value.trim();
    if (!text) return;
    onAnswerLatest(text, true);
    speechDraft = null;
  });
  el.drawer.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    api.close();
  });

  const api = {
    async open() { el.drawer.hidden = false; await refresh(); },
    close() {
      clearTimeout(searchTimer);
      refreshId++;
      recordRequest++;
      el.drawer.hidden = true;
      el.confirm.hidden = true;
    },
    renderRecentSpeech(text) {
      el.speech.textContent = text || '还没有内容';
      if (speechDraft === null) el.speechInput.value = text || '';
    }
  };
  return api;
}
