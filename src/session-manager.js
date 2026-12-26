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

function createSessionManager({ onLimit = () => {} } = {}) {
  let nextAnswerId = 1;
  const answerItems = [];
  const archiveTranscript = [];
  let archiveLimitReached = false;
  let archiveTranscriptChars = 0;
  const MAX_ARCHIVE_CHARS = 4 * 1024 * 1024;
  const transcript = [];
  const MAX_TRANSCRIPT_TURNS = 200;
  let id = 1;

  function pushTranscript(turn) {
    transcript.push(turn);
    if (transcript.length > MAX_TRANSCRIPT_TURNS) transcript.splice(0, transcript.length - MAX_TRANSCRIPT_TURNS);
  }

  function pushArchiveTranscript(turn) {
    if (archiveTranscriptChars + turn.text.length > MAX_ARCHIVE_CHARS) {
      if (!archiveLimitReached) {
        archiveLimitReached = true;
        onLimit();
      }
      return;
    }
    archiveTranscript.push({ ...turn });
    archiveTranscriptChars += turn.text.length;
  }

  function historySnapshot(title) {
    if (archiveLimitReached) throw new Error('本次面试历史超过 4 MiB 上限，请开始新面试后再保存。');
    return {
      title: typeof title === 'string' ? title : '',
      transcript: archiveTranscript.map(turn => ({ ...turn })),
      items: answerItems.map(snapshotItem)
    };
  }

  // Keep array identities stable for observers and isolate saved records from live edits.
  function replace(record) {
    const turns = record?.transcript || [];
    const chars = turns.reduce((total, turn) => total + turn.text.length, 0);
    if (chars > MAX_ARCHIVE_CHARS) throw new Error('历史记录超过当前会话可恢复的 4 MiB 上限。');
    const items = (record?.items || []).map(snapshotItem);
    id++;
    transcript.length = archiveTranscript.length = answerItems.length = 0;
    archiveTranscriptChars = chars;
    archiveLimitReached = false;
    for (const turn of turns) archiveTranscript.push({ ...turn });
    for (const turn of turns.slice(-MAX_TRANSCRIPT_TURNS)) transcript.push({ ...turn });
    for (const item of items) {
      answerItems.push(item);
      nextAnswerId = Math.max(nextAnswerId, item.id + 1);
    }
    return id;
  }

  return {
    get id() { return id; },
    transcript, archiveTranscript, answerItems,
    pushTranscript, pushArchiveTranscript, replace, snapshot: historySnapshot,
    allocateAnswerId: () => nextAnswerId++
  };
}

module.exports = { createSessionManager, historyMarkdown };
