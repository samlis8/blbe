const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSessionHistory } = require('../src/session-history');

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'blbe-history-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  let tick = 1;
  const ids = ['123e4567-e89b-42d3-a456-426614174000', '123e4567-e89b-42d3-a456-426614174001', '123e4567-e89b-42d3-a456-426614174002'];
  return { directory, history: createSessionHistory({ directory, uuid: () => ids.shift(), now: () => tick++ }) };
}

test('saves only explicit non-empty snapshots and reads them across history instances', t => {
  const { directory, history } = fixture(t);
  assert.throws(() => history.save({ transcript: [], items: [] }), /没有/);
  const saved = history.save({ title: '第一轮', transcript: [{ channel: 'them', text: '问题', ts: 1 }], items: [] });
  const reloaded = createSessionHistory({ directory });
  assert.equal(reloaded.get(saved.id).transcript[0].text, '问题');
  assert.deepEqual(history.list(), [{ id: saved.id, title: '第一轮', savedAt: 1, preview: '问题' }]);
});

test('listing an untouched history directory does not create it', t => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'blbe-history-parent-'));
  const directory = path.join(parent, 'session-history');
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  assert.deepEqual(createSessionHistory({ directory }).list(), []);
  assert.equal(fs.existsSync(directory), false);
});

test('rejects traversal IDs and leaves corrupt files untouched with a readable error', t => {
  const { directory, history } = fixture(t);
  assert.throws(() => history.get('../blbe-data'), /ID/);
  fs.writeFileSync(path.join(directory, '123e4567-e89b-42d3-a456-426614174000.json'), '{bad');
  assert.throws(() => history.list(), /损坏/);
  assert.equal(fs.readFileSync(path.join(directory, '123e4567-e89b-42d3-a456-426614174000.json'), 'utf8'), '{bad');
});

test('rejects records with unknown fields instead of restoring an ambiguous format', t => {
  const { directory, history } = fixture(t);
  const id = '123e4567-e89b-42d3-a456-426614174000';
  fs.writeFileSync(path.join(directory, `${id}.json`), JSON.stringify({
    version: 1, id, title: 'bad', savedAt: 1, transcript: [], items: [], unexpected: true
  }));
  assert.throws(() => history.get(id), /格式无效/);
});

test('rejects mismatched IDs, unsafe item states, and symbolic links', t => {
  const { directory, history } = fixture(t);
  const id = '123e4567-e89b-42d3-a456-426614174000';
  const other = '123e4567-e89b-42d3-a456-426614174001';
  fs.writeFileSync(path.join(directory, `${id}.json`), JSON.stringify({ version: 1, id: other, title: 'wrong', savedAt: 1, transcript: [], items: [] }));
  assert.throws(() => history.get(id), /不匹配/);
  fs.writeFileSync(path.join(directory, `${id}.json`), JSON.stringify({ version: 1, id, title: 'bad state', savedAt: 1, transcript: [],
    items: [{ id: 1, question: 'q', source: 'typed', status: 'streaming', outputs: { answer: { raw: '', status: 'streaming' } } }] }));
  assert.throws(() => history.get(id), /历史回答/);
  fs.unlinkSync(path.join(directory, `${id}.json`));
  fs.symlinkSync(path.join(directory, 'outside.json'), path.join(directory, `${id}.json`));
  assert.throws(() => history.get(id), /文件无效/);
});
