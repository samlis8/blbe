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

test('saves only explicit non-empty snapshots and reads them across history instances', async t => {
  const { directory, history } = fixture(t);
  await assert.rejects(history.save({ transcript: [], items: [] }), /没有/);
  const saved = await history.save({ title: '第一轮', transcript: [{ channel: 'them', text: '问题', ts: 1 }], items: [] });
  const reloaded = createSessionHistory({ directory });
  assert.equal((await reloaded.get(saved.id)).transcript[0].text, '问题');
  assert.deepEqual(await history.list(), [{ id: saved.id, title: '第一轮', savedAt: 1, preview: '问题' }]);
});

test('listing an untouched history directory does not create it', async t => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'blbe-history-parent-'));
  const directory = path.join(parent, 'session-history');
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  assert.deepEqual(await createSessionHistory({ directory }).list(), []);
  assert.equal(fs.existsSync(directory), false);
});

test('rejects traversal IDs and leaves corrupt files untouched with a readable error', async t => {
  const { directory, history } = fixture(t);
  await assert.rejects(history.get('../blbe-data'), /ID/);
  fs.writeFileSync(path.join(directory, '123e4567-e89b-42d3-a456-426614174000.json'), '{bad');
  await assert.rejects(history.list(), /损坏/);
  assert.equal(fs.readFileSync(path.join(directory, '123e4567-e89b-42d3-a456-426614174000.json'), 'utf8'), '{bad');
});

test('rejects records with unknown fields instead of restoring an ambiguous format', async t => {
  const { directory, history } = fixture(t);
  const id = '123e4567-e89b-42d3-a456-426614174000';
  fs.writeFileSync(path.join(directory, `${id}.json`), JSON.stringify({
    version: 1, id, title: 'bad', savedAt: 1, transcript: [], items: [], unexpected: true
  }));
  await assert.rejects(history.get(id), /格式无效/);
});

test('rejects mismatched IDs, unsafe item states, and symbolic links', async t => {
  const { directory, history } = fixture(t);
  const id = '123e4567-e89b-42d3-a456-426614174000';
  const other = '123e4567-e89b-42d3-a456-426614174001';
  fs.writeFileSync(path.join(directory, `${id}.json`), JSON.stringify({ version: 1, id: other, title: 'wrong', savedAt: 1, transcript: [], items: [] }));
  await assert.rejects(history.get(id), /不匹配/);
  fs.writeFileSync(path.join(directory, `${id}.json`), JSON.stringify({ version: 1, id, title: 'bad state', savedAt: 1, transcript: [],
    items: [{ id: 1, question: 'q', source: 'typed', status: 'streaming', outputs: { answer: { raw: '', status: 'streaming' } } }] }));
  await assert.rejects(history.get(id), /历史回答/);
  fs.unlinkSync(path.join(directory, `${id}.json`));
  fs.symlinkSync(path.join(directory, 'outside.json'), path.join(directory, `${id}.json`));
  await assert.rejects(history.get(id), /文件无效/);
});

test('history search bounds parallel reads and returns newest matches after deletion', async t => {
  const { directory } = fixture(t);
  let active = 0, peak = 0, time = 0;
  const history = createSessionHistory({ directory, now: () => ++time, fsImpl: {
    ...fs.promises, async readFile(...args) {
      active++;
      peak = Math.max(peak, active);
      try { return await fs.promises.readFile(...args); }
      finally { active--; }
    }
  } });
  const records = [];
  for (let i = 0; i < 12; i++) {
    records.push(await history.save({ title: String(i), items: [],
      transcript: [{ channel: 'them', text: i % 2 ? 'Kafka' : 'queues', ts: i }] }));
  }
  await history.delete(records[11].id);
  const matches = await history.list('KAFKA');
  assert.deepEqual(matches.map(row => row.title), ['9', '7', '5', '3', '1']);
  assert.ok(peak > 0 && peak <= 4);
  assert.equal(active, 0);
});
