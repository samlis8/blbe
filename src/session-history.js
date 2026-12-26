const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const VERSION = 1;
const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_RECORD_BYTES = 5 * 1024 * 1024;
const MAX_TITLE_CHARS = 200;
const MAX_TRANSCRIPT_TURNS = 5000;
const MAX_ITEMS = 1000;
const MAX_TEXT_CHARS = 100000;
const OUTPUT_NAMES = ['translation', 'answer', 'englishAnswer'];
const OUTPUT_STATUSES = ['done', 'error', 'stopped'];
const ITEM_STATUSES = ['done', 'error', 'stopped'];

function onlyKeys(value, keys) {
  return Object.keys(value).every(key => keys.includes(key));
}

function validateId(id) {
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) throw new Error('历史记录 ID 无效。');
  return id;
}

function validateRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.version !== VERSION ||
    !onlyKeys(value, ['version', 'id', 'title', 'savedAt', 'transcript', 'items'])) throw new Error('历史记录格式无效。');
  validateId(value.id);
  if (typeof value.title !== 'string' || !value.title.trim() || value.title.length > MAX_TITLE_CHARS ||
    !Number.isSafeInteger(value.savedAt) || value.savedAt < 0 || !Array.isArray(value.transcript) || !Array.isArray(value.items) ||
    value.transcript.length > MAX_TRANSCRIPT_TURNS || value.items.length > MAX_ITEMS) {
    throw new Error('历史记录内容无效。');
  }
  for (const turn of value.transcript) {
    if (!turn || typeof turn !== 'object' || !onlyKeys(turn, ['channel', 'text', 'ts']) ||
      !['you', 'them'].includes(turn.channel) || typeof turn.text !== 'string' || turn.text.length > MAX_TEXT_CHARS ||
      !Number.isSafeInteger(turn.ts) || turn.ts < 0) {
      throw new Error('历史转写内容无效。');
    }
  }
  const ids = new Set();
  for (const item of value.items) {
    if (!item || typeof item !== 'object' || !onlyKeys(item, ['id', 'question', 'source', 'outputs', 'status']) ||
      !Number.isSafeInteger(item.id) || item.id < 1 || ids.has(item.id) || typeof item.question !== 'string' || item.question.length > MAX_TEXT_CHARS ||
      !['audio', 'typed'].includes(item.source) || !ITEM_STATUSES.includes(item.status) || !item.outputs || typeof item.outputs !== 'object' ||
      Array.isArray(item.outputs) || !Object.keys(item.outputs).length || !onlyKeys(item.outputs, OUTPUT_NAMES)) {
      throw new Error('历史回答内容无效。');
    }
    ids.add(item.id);
    for (const [name, output] of Object.entries(item.outputs)) {
      if (!output || typeof output !== 'object' || !onlyKeys(output, ['raw', 'status', 'error']) ||
        !OUTPUT_NAMES.includes(name) || typeof output.raw !== 'string' || output.raw.length > MAX_TEXT_CHARS || !OUTPUT_STATUSES.includes(output.status) ||
        (output.error !== undefined && (typeof output.error !== 'string' || output.error.length > MAX_TEXT_CHARS))) throw new Error('历史回答输出无效。');
    }
  }
  return value;
}

function preview(record) {
  const first = record.items.find(item => typeof item.question === 'string')?.question || record.transcript[0]?.text || '';
  return String(first).slice(0, 160);
}

function createSessionHistory({ directory, fsImpl = fs, uuid = randomUUID, now = () => Date.now() }) {
  if (!path.isAbsolute(directory)) throw new Error('历史记录目录必须是绝对路径。');
  const fileFor = id => path.join(directory, `${validateId(id)}.json`);
  async function ensureDirectory() {
    await fsImpl.mkdir(directory, { recursive: true, mode: 0o700 });
    await fsImpl.chmod?.(directory, 0o700);
  }
  async function read(id, skipMissing = false) {
    const validId = validateId(id);
    const target = fileFor(validId);
    let raw;
    try {
      const stat = await fsImpl.lstat(target);
      if (stat.isSymbolicLink()) throw new Error('HISTORY_SYMLINK');
      if (stat.size > MAX_RECORD_BYTES) throw new Error('HISTORY_TOO_LARGE');
      raw = await fsImpl.readFile(target, 'utf8');
    }
    catch (error) {
      if (skipMissing && error.code === 'ENOENT') return null;
      if (error.message === 'HISTORY_TOO_LARGE') throw new Error('历史记录超过 5 MiB 上限，无法读取。');
      if (error.message === 'HISTORY_SYMLINK') throw new Error('历史记录文件无效。');
      throw new Error(error.code === 'ENOENT' ? '未找到该历史记录。' : `无法读取历史记录（${error.code || 'IO_ERROR'}）。`);
    }
    try {
      const record = validateRecord(JSON.parse(raw));
      if (record.id !== validId) throw new Error('历史记录 ID 不匹配。');
      return record;
    }
    catch (error) { throw new Error(`历史记录已损坏或格式无效：${error.message}`); }
  }
  async function save({ title = '', transcript, items }) {
    if (!Array.isArray(transcript) || !Array.isArray(items) || (!transcript.length && !items.length)) throw new Error('没有可保存的面试内容。');
    if (typeof title !== 'string' || title.trim().length > MAX_TITLE_CHARS) throw new Error('历史记录标题无效。');
    const record = { version: VERSION, id: validateId(uuid()), title: title.trim() || '未命名面试', savedAt: now(), transcript, items };
    validateRecord(record);
    const raw = JSON.stringify(record, null, 2);
    if (Buffer.byteLength(raw) > MAX_RECORD_BYTES) throw new Error('历史记录超过 5 MiB 上限，未保存。');
    await ensureDirectory();
    const target = fileFor(record.id);
    const temporary = `${target}.${uuid()}.tmp`;
    try {
      await fsImpl.writeFile(temporary, raw, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      await fsImpl.rename(temporary, target);
    } catch (error) {
      throw new Error(`历史记录保存失败（${error.code || 'IO_ERROR'}）。`);
    } finally {
      try { await fsImpl.unlink(temporary); } catch (_) { }
    }
    return record;
  }
  async function list(query = '') {
    let entries;
    try { entries = await fsImpl.readdir(directory, { withFileTypes: true }); }
    catch (error) {
      if (error.code === 'ENOENT') return [];
      throw new Error(`无法读取历史目录（${error.code || 'IO_ERROR'}）。`);
    }
    const needle = String(query || '').trim().toLowerCase();
    const records = [];
    const files = entries.filter(entry => entry.isFile() && entry.name.endsWith('.json'));
    // Limit outstanding I/O and discard full transcripts after each batch.
    for (let i = 0; i < files.length; i += 4) {
      const batch = await Promise.all(files.slice(i, i + 4).map(entry => read(entry.name.slice(0, -5), true)));
      for (const record of batch) {
        if (!record) continue; // Deleted while this search was running.
        if (needle && !JSON.stringify(record).toLowerCase().includes(needle)) continue;
        records.push({ id: record.id, title: record.title, savedAt: record.savedAt, preview: preview(record) });
      }
    }
    return records.sort((a, b) => b.savedAt - a.savedAt);
  }
  async function remove(id) {
    try { await fsImpl.unlink(fileFor(id)); }
    catch (error) { throw new Error(error.code === 'ENOENT' ? '未找到该历史记录。' : `无法删除历史记录（${error.code || 'IO_ERROR'}）。`); }
  }
  return { save, list, get: read, delete: remove, validateId };
}

module.exports = { VERSION, ID_PATTERN, createSessionHistory, validateId, validateRecord };
