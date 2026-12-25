const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

function fixture(t, saved, overrides = {}, safeStorage = require('./fake-safe-storage.cjs'), platform = process.platform) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blbe-store-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'blbe-data.json');
  if (saved !== undefined) fs.writeFileSync(file, saved);
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(require.resolve('../src/store'), 'utf8'), {
    module, process: { platform }, Buffer,
    require: id => id === 'electron' ? { safeStorage, app: { getPath: () => dir } }
      : id === 'fs' ? { ...fs, ...overrides }
      : id.startsWith('./') ? require('../src/' + id.slice(2)) : require(id)
  });
  return { store: module.exports, file, dir };
}

for (const operation of ['writeFileSync', 'renameSync']) {
  test(`${operation} failure preserves saved and in-memory settings`, t => {
    const saved = '{"provider":"openrouter","apiKeys":{"openrouter":"test-key"}}';
    const { store, file, dir } = fixture(t, saved, {
      [operation]: () => { throw Object.assign(new Error('disk unavailable'), { code: 'ENOSPC' }); }
    });
    assert.equal(store.getSettings().provider, 'openrouter');
    assert.throws(() => store.setSettings({ provider: 'replicate' }), /保存|ENOSPC/);
    assert.equal(store.getSettings().provider, 'openrouter');
    assert.equal(fs.readFileSync(file, 'utf8'), saved);
    assert.deepEqual(fs.readdirSync(dir), ['blbe-data.json']);
  });
}

test('corrupt settings are preserved before defaults can be saved', t => {
  const corrupt = '{"apiKeys":{"openrouter":"unfinished';
  const { store, file, dir } = fixture(t, corrupt);
  assert.equal(store.getSettings().provider, 'openrouter');
  assert.match(store.getLoadWarning(), /损坏/);
  const backup = fs.readdirSync(dir).find(name => name.includes('.corrupt-'));
  assert.ok(backup);
  assert.equal(fs.readFileSync(path.join(dir, backup), 'utf8'), corrupt);
  store.setSettings({ provider: 'replicate' });
  assert.equal(JSON.parse(fs.readFileSync(file)).provider, 'replicate');
});

test('read permission failures cannot silently overwrite the original settings', t => {
  const saved = '{"provider":"replicate"}';
  const { store, file } = fixture(t, saved, {
    readFileSync: () => { throw Object.assign(new Error('permission denied'), { code: 'EACCES' }); }
  });
  store.getSettings();
  assert.match(store.getLoadWarning(), /读取/);
  assert.throws(() => store.setSettings({ provider: 'openai' }), /读取/);
  assert.equal(fs.readFileSync(file, 'utf8'), saved);
});

test('new settings persist atomically with owner-only permissions', t => {
  const { store, file, dir } = fixture(t);
  assert.equal(store.getLoadWarning(), null);
  store.setSettings({ provider: 'replicate' });
  assert.equal(JSON.parse(fs.readFileSync(file)).provider, 'replicate');
  assert.deepEqual(fs.readdirSync(dir), ['blbe-data.json']);
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test('plaintext keys migrate on load, survive reload and can be removed', t => {
  const { store, file } = fixture(t, JSON.stringify({
    apiKeys: { custom: 'fixture-value', ollama: 'http://localhost:11434' }, resumeText: 'profile'
  }));
  assert.equal(store.getLoadWarning(), null);
  const saved = fs.readFileSync(file, 'utf8');
  assert.ok(JSON.parse(saved).encryptedApiKeys);
  assert.ok(!saved.includes('fixture-value'));
  const again = fixture(t, saved);
  const settings = again.store.getSettings();
  assert.equal(settings.apiKeys.custom, 'fixture-value');
  assert.equal(settings.apiKeys.ollama, 'http://localhost:11434');
  assert.equal(settings.resumeText, 'profile');
  assert.ok(!Object.hasOwn(settings, 'encryptedApiKeys'));
  again.store.setSettings({ apiKeys: { custom: '' } });
  assert.ok(!JSON.parse(fs.readFileSync(again.file)).encryptedApiKeys);
});

test('unavailable keychain never writes plaintext or destroys existing keys', t => {
  const unavailable = { isEncryptionAvailable: () => false };
  const fresh = fixture(t, undefined, {}, unavailable);
  fresh.store.setSettings({ apiKeys: { ollama: 'http://localhost:11434' } });
  assert.throws(() => fresh.store.setSettings({ apiKeys: { custom: 'fixture-value' } }), /加密/);
  assert.equal(fresh.store.getSettings().apiKeys.custom, '');
  assert.ok(!fs.readFileSync(fresh.file, 'utf8').includes('fixture-value'));
  const old = '{"apiKeys":{"custom":"fixture-value"}}';
  const failed = fixture(t, old, {}, unavailable);
  assert.match(failed.store.getLoadWarning(), /迁移失败/);
  assert.equal(fs.readFileSync(failed.file, 'utf8'), old);
  const locked = '{"encryptedApiKeys":"unreadable"}';
  const encrypted = fixture(t, locked, {}, unavailable);
  assert.match(encrypted.store.getLoadWarning(), /解密/);
  assert.throws(() => encrypted.store.setSettings({ windowX: 10 }), /解密/);
  assert.equal(fs.readFileSync(encrypted.file, 'utf8'), locked);
});

test('first launch reads only the blbe settings file and uses defaults when absent', t => {
  const reads = [];
  const { store, file } = fixture(t, undefined, {
    readFileSync(filename, encoding) {
      reads.push(filename);
      return fs.readFileSync(filename, encoding);
    }
  });
  assert.equal(store.getSettings().apiKeys.custom, '');
  assert.equal(store.getLoadWarning(), null);
  assert.deepEqual(reads, [file]);
  assert.equal(fs.existsSync(file), false);
});

test('Linux basic_text cannot persist credentials even when encryption reports available', t => {
  const storage = { ...require('./fake-safe-storage.cjs'), getSelectedStorageBackend: () => 'basic_text' };
  const { store, file } = fixture(t, undefined, {}, storage, 'linux');
  assert.throws(() => store.setSettings({ apiKeys: { deepgram: 'fixture-value' } }), /加密/);
  assert.equal(fs.existsSync(file), false);
});

test('decryption error preserves ciphertext without exposing provider errors', t => {
  const storage = { ...require('./fake-safe-storage.cjs'), decryptString() { throw new Error('sensitive'); } };
  const original = '{"encryptedApiKeys":"dGVzdA=="}';
  const { store, file } = fixture(t, original, {}, storage);
  assert.match(store.getLoadWarning(), /解密/);
  assert.doesNotMatch(store.getLoadWarning(), /sensitive/);
  assert.throws(() => store.setSettings({ windowY: 12 }), /解密/);
  assert.equal(fs.readFileSync(file, 'utf8'), original);
});
