const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { buildTrayMenuTemplate, trayIconName, statusLabel, canTogglePause, canAnswerNow } = require('../src/tray');

const ACTIONS = { togglePause() {}, startNewInterview() {}, togglePanel() {}, answerNow() {}, openSettings() {}, quit() {} };
const LISTENING = { ready: true, capturing: true, paused: false, error: null, panelVisible: true };
const ICONS = '/icons';

const labels = (template) => template.filter((item) => item.type !== 'separator').map((item) => item.label);

test('menu while listening', () => {
  const template = buildTrayMenuTemplate(LISTENING, ACTIONS, ICONS);
  assert.deepEqual(labels(template), ['收听中', '暂停收听', '开始新面试', '隐藏面板', '立即回答', '设置…', '退出 blbe']);
  assert.equal(template[0].enabled, false);
  assert.equal(template[0].icon, path.join(ICONS, 'dot-green.png'));
  const byLabel = Object.fromEntries(template.filter((i) => i.label).map((i) => [i.label, i]));
  assert.equal(byLabel['暂停收听'].accelerator, 'CommandOrControl+Alt+P');
  assert.equal(byLabel['隐藏面板'].accelerator, 'CommandOrControl+Shift+/');
  assert.equal(byLabel['立即回答'].accelerator, 'CommandOrControl+Shift+Return');
  assert.equal(byLabel['设置…'].accelerator, 'CommandOrControl+,');
  assert.equal(byLabel['退出 blbe'].accelerator, 'CommandOrControl+Q');
  assert.equal(byLabel['设置…'].click, ACTIONS.openSettings);
  assert.equal(byLabel['退出 blbe'].click, ACTIONS.quit);
});

test('menu adapts to pause, hidden panel and missing setup', () => {
  const paused = labels(buildTrayMenuTemplate({ ...LISTENING, capturing: false, paused: true, panelVisible: false }, ACTIONS, ICONS));
  assert.deepEqual(paused.slice(0, 4), ['已暂停', '继续收听', '开始新面试', '显示面板']);
  const setup = buildTrayMenuTemplate({ ...LISTENING, ready: false, capturing: false }, ACTIONS, ICONS);
  assert.equal(setup[0].label, '还没连接 AI');
  assert.equal(setup.find((i) => i.label === '暂停收听').enabled, false);
  assert.equal(setup.find((i) => i.label === '立即回答').enabled, false);
});

test('new interview sits directly below pause and is always available', () => {
  const menu = buildTrayMenuTemplate(LISTENING, { togglePause() {}, startNewInterview() {}, togglePanel() {}, answerNow() {}, openSettings() {}, quit() {} }, '/icons');
  const pause = menu.findIndex((item) => item.label === '暂停收听');
  assert.equal(menu[pause + 1].label, '开始新面试');
  assert.notEqual(menu[pause + 1].enabled, false);
});

test('status label and icon follow the most important state', () => {
  assert.equal(statusLabel(LISTENING), '收听中');
  assert.equal(statusLabel({ ...LISTENING, error: 'x' }), '出错了');
  assert.equal(statusLabel({ ...LISTENING, capturing: false }), '未开始');
  assert.equal(trayIconName(LISTENING), 'listening');
  assert.equal(trayIconName({ ...LISTENING, error: 'x' }), 'error');
  assert.equal(trayIconName({ ...LISTENING, capturing: false, paused: true }), 'paused');
  assert.equal(trayIconName({ ...LISTENING, capturing: false }), 'idle');
  assert.equal(trayIconName({ ...LISTENING, ready: false, capturing: false }), 'idle');
});

test('pause needs a connected AI and answer now needs a live capture', () => {
  assert.equal(canTogglePause(LISTENING), true);
  assert.equal(canTogglePause({ ...LISTENING, capturing: false, paused: true }), true);
  assert.equal(canTogglePause({ ...LISTENING, ready: false }), false);
  assert.equal(canAnswerNow(LISTENING), true);
  assert.equal(canAnswerNow({ ...LISTENING, capturing: false, paused: true }), false);
});

test('a paused session shows as paused even while an error is still set', () => {
  const view = { ...LISTENING, capturing: false, paused: true, error: '转写出错' };
  assert.equal(statusLabel(view), '已暂停');
  assert.equal(trayIconName(view), 'paused');
});
