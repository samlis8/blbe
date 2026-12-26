const test = require('node:test');
const assert = require('node:assert/strict');
const { taskSettings } = require('../src/task-models');
const { validateSettingsPatch } = require('../src/ipc-policy');

test('model overrides are per provider, validated and inherit defaults when blank', () => {
  const settings = { provider: 'ollama', models: { ollama: 'base' },
    mockModels: { ollama: ' judge ' }, englishModels: { ollama: ' ', openai: 'other' } };
  assert.equal(taskSettings(settings, 'mockInterview').models.ollama, 'judge');
  assert.equal(taskSettings(settings, 'englishAnswer'), settings);
  assert.equal(taskSettings(settings, 'translation'), settings);
  assert.equal(settings.models.ollama, 'base');
  validateSettingsPatch({ englishModels: settings.englishModels });
  assert.throws(() => validateSettingsPatch({ mockModels: { unknown: 'judge' } }));
});

test('latency samples use first token per output and clear on reset', async () => {
  const { createLiveMetrics } = await import('../renderer/panel/live-metrics.js');
  let clock = 0;
  const metrics = createLiveMetrics(() => clock);
  metrics.speechEnded();
  clock = 150;
  metrics.transcribed();
  metrics.start(1, { ...metrics.timing(), enqueuedAt: 300, startedAt: 320 });
  clock = 500;
  metrics.token(1, 'answer');
  clock = 520;
  metrics.token(1, 'answer');
  metrics.finish(1);
  metrics.rendered();
  const rows = metrics.summary();
  assert.equal(rows.find(r => r.stage === 'renderMs').p50, 20);
  assert.equal(rows.find(r => r.stage === 'totalMs').p95, 520);
  assert.ok(rows.every(r => r.count === 1));
  metrics.reset();
  assert.deepEqual(metrics.summary(), []);
});
