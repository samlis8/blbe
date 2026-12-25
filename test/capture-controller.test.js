const test = require('node:test');
const assert = require('node:assert/strict');
const { createCaptureController } = require('../src/capture-controller');

function fixture(overrides = {}) {
  const state = { capturing: false, paused: false };
  const calls = [];
  const controller = createCaptureController({
    state, getSession: () => 7, isHealthRunning: () => false, isReady: () => true,
    apply: async (active, options) => { calls.push({ active, ...options }); state.capturing = active; return active; },
    cancelStartup() {}, beforeStart() {}, clearError() {}, publish() {}, notify() {},
    ...overrides
  });
  return { state, calls, controller };
}

test('capture transitions remain serial while a stop drains', async () => {
  const calls = [];
  let finishStop;
  const { controller } = fixture({ apply: async active => {
    calls.push(active);
    if (!active) await new Promise(resolve => { finishStop = resolve; });
    return active;
  } });
  await controller.request(true);
  const stopping = controller.request(false);
  const starting = controller.request(true);
  await new Promise(setImmediate);
  assert.deepEqual(calls, [true, false]);
  finishStop();
  await Promise.all([stopping, starting]);
  assert.deepEqual(calls, [true, false, true]);
  assert.equal(controller.desired, true);
});

test('health diagnostics block automatic listening and pause toggles without changing user intent', async () => {
  const notices = [];
  const { controller, state, calls } = fixture({ isHealthRunning: () => true, notify: message => notices.push(message) });
  assert.equal(controller.ensureListening(), undefined);
  assert.equal(await controller.request(true), false);
  controller.setPaused(true);
  assert.equal(state.paused, false);
  assert.equal(controller.desired, false);
  assert.deepEqual(calls, []);
  assert.equal(notices.length, 1);
});

test('pause cancels pending startup and resume uses the current session once', async () => {
  let cancelled = 0;
  const { controller, state, calls } = fixture({ cancelStartup: () => cancelled++ });
  controller.setPaused(true);
  assert.equal(cancelled, 1);
  assert.equal(controller.ensureListening(), undefined);
  await new Promise(setImmediate);
  controller.setPaused(false);
  controller.ensureListening();
  await new Promise(setImmediate);
  assert.equal(state.capturing, true);
  assert.deepEqual(calls, [{ active: false, expectedSession: 7 }, { active: true, expectedSession: 7 }]);
});
