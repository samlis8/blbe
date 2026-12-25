const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../renderer/panel/view.js');

test('fades only the edges that have more answers beyond them', async () => {
  const { scrollFades } = await load();
  assert.equal(scrollFades({ scrollTop: 0, scrollHeight: 300, clientHeight: 300 }), '');
  assert.equal(scrollFades({ scrollTop: 0, scrollHeight: 900, clientHeight: 300 }), 'bottom');
  assert.equal(scrollFades({ scrollTop: 250, scrollHeight: 900, clientHeight: 300 }), 'top bottom');
  assert.equal(scrollFades({ scrollTop: 600, scrollHeight: 900, clientHeight: 300 }), 'top');
});

test('transient notices preserve the original message while distinguishing queue and backoff states', async () => {
  const { describeActionNotice } = await load();
  const queue = describeActionNotice('待处理问题过多，本次问题未加入队列，请稍后重新提交。');
  assert.equal(queue.tone, 'warning');
  assert.equal(queue.title, '问题未加入队列');
  assert.equal(queue.description, '待处理问题过多，本次问题未加入队列，请稍后重新提交。');
  const backoff = describeActionNotice('转写暂时失败，已跳过未发送的音频片段，稍后会自动恢复。');
  assert.equal(backoff.tone, 'warning');
  assert.equal(backoff.title, '转写稍后恢复');
  const audioQueue = describeActionNotice('转写队列已满，已跳过新的音频片段。');
  assert.equal(audioQueue.title, '转写队列已满');
});

test('transient notices only classify the known health and translation notices', async () => {
  const { describeActionNotice } = await load();
  const health = describeActionNotice('正在检测，暂不能切换收听。请先在设置中停止检测，或等待检测完成。');
  assert.equal(health.title, '检测正在进行');
  const unrelated = describeActionNotice('麦克风检测完成。');
  assert.equal(unrelated.title, '提示');
  const translation = describeActionNotice('中文翻译已关闭，可在设置中开启。');
  assert.equal(translation.title, '中文翻译已关闭');
  assert.equal(translation.action.type, 'open-settings');
});
