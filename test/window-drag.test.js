const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../renderer/panel/window-drag.js');

function fakeCard() {
  const frames = new Map();
  let frameId = 0;
  const listeners = {};
  const classes = new Set();
  return {
    listeners,
    ownerDocument: { defaultView: {
      requestAnimationFrame(callback) { frames.set(++frameId, callback); return frameId; },
      cancelAnimationFrame(id) { frames.delete(id); }
    } },
    flushFrame() { const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach((fn) => fn()); },
    classes,
    captured: null,
    style: {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 300, height: 160 }),
    classList: { add: (name) => classes.add(name), remove: (name) => classes.delete(name) },
    setPointerCapture(id) { this.captured = id; },
    addEventListener(type, listener) { listeners[type] = listener; },
    fire(type, event = {}) { listeners[type]({ type, button: 0, pointerId: 1, offsetX: 10, target: plain, ...event }); }
  };
}
const plain = { clientWidth: 300, closest: () => null };

test('pressing anywhere on the card drags the window until release', async () => {
  const { createWindowDrag } = await load();
  const card = fakeCard();
  const phases = [];
  const drag = createWindowDrag({ element: card, drag: (phase) => phases.push(phase) });
  card.fire('pointerdown');
  assert.equal(drag.isDragging(), true);
  assert.equal(card.captured, 1, 'keeps the pointer when it outruns the window');
  assert.ok(card.classes.has('dragging'));
  card.fire('pointermove');
  card.fire('pointermove');
  card.flushFrame();
  card.fire('pointerup');
  assert.deepEqual(phases, ['start', 'move', 'end']);
  assert.equal(drag.isDragging(), false);
  assert.ok(!card.classes.has('dragging'));
});

test('buttons, other mouse buttons and the scrollbar do not drag', async () => {
  const { createWindowDrag } = await load();
  const card = fakeCard();
  const phases = [];
  createWindowDrag({ element: card, drag: (phase) => phases.push(phase) });
  card.fire('pointerdown', { target: { clientWidth: 80, closest: (selector) => (selector.includes('button') ? {} : null) } });
  card.fire('pointerdown', { button: 2 });
  card.fire('pointerdown', { target: { clientWidth: 300, clientHeight: 100, scrollHeight: 500, closest: () => null }, offsetX: 304 });
  card.fire('pointermove');
  assert.deepEqual(phases, []);
});

test('opening notice details does not start dragging the card', async () => {
  const { createWindowDrag } = await load();
  const card = fakeCard();
  const phases = [];
  createWindowDrag({ element: card, drag: (phase) => phases.push(phase) });
  card.fire('pointerdown', { target: { clientWidth: 80, closest: (selector) => (selector.includes('details') ? {} : null) } });
  card.fire('pointerdown', { target: { clientWidth: 80, closest: (selector) => (selector.includes('summary') ? {} : null) } });
  assert.deepEqual(phases, []);
});

test('the history drawer keeps text selection and scrolling out of window dragging', async () => {
  const { createWindowDrag } = await load();
  const card = fakeCard();
  const phases = [];
  createWindowDrag({ element: card, drag: (phase) => phases.push(phase) });
  card.fire('pointerdown', { target: { clientWidth: 80, closest: (selector) => (selector.includes('.panel-drawer') ? {} : null) } });
  assert.deepEqual(phases, []);
});

test('losing the pointer ends the drag once', async () => {
  const { createWindowDrag } = await load();
  const card = fakeCard();
  const phases = [];
  createWindowDrag({ element: card, drag: (phase) => phases.push(phase) });
  card.fire('pointerdown');
  card.fire('lostpointercapture');
  card.fire('pointerup');
  card.fire('pointermove');
  assert.deepEqual(phases, ['start', 'end']);
});

test('bold text and other inline words drag too', async () => {
  const { createWindowDrag } = await load();
  const card = fakeCard();
  const phases = [];
  createWindowDrag({ element: card, drag: (phase) => phases.push(phase) });
  card.fire('pointerdown', { target: { clientWidth: 0, clientHeight: 0, scrollHeight: 0, closest: () => null }, offsetX: 12 });
  assert.deepEqual(phases, ['start']);
});

test('the card edges resize in all eight directions and do not begin a window drag', async () => {
  const { createWindowDrag } = await load();
  const moves = [];
  const starts = [];
  const edges = [
    ['n', 150, 2, 'ns-resize'], ['ne', 299, 2, 'nesw-resize'],
    ['e', 299, 80, 'ew-resize'], ['se', 299, 159, 'nwse-resize'],
    ['s', 150, 159, 'ns-resize'], ['sw', 2, 159, 'nesw-resize'],
    ['w', 2, 80, 'ew-resize'], ['nw', 2, 2, 'nwse-resize']
  ];
  for (const [direction, clientX, clientY, cursor] of edges) {
    const card = fakeCard();
    const drag = createWindowDrag({
      element: card,
      drag: (phase) => moves.push(phase),
      resize: (phase, payload) => { if (phase === 'start') starts.push(payload.direction); }
    });
    card.fire('pointermove', { clientX, clientY });
    assert.equal(card.style.cursor, cursor);
    card.fire('pointerdown', { clientX, clientY });
    assert.equal(drag.isResizing(), true);
    card.fire('pointerup');
    assert.equal(direction, starts.at(-1));
  }
  assert.deepEqual(moves, []);
  assert.deepEqual(starts, edges.map(([direction]) => direction));
});

test('rounded corners expose diagonal resize points inside the visible card', async () => {
  const { createWindowDrag } = await load();
  const points = [
    ['ne', 297, 15], ['ne', 285, 3],
    ['se', 297, 145], ['se', 285, 157],
    ['sw', 3, 145], ['sw', 15, 157],
    ['nw', 3, 15], ['nw', 15, 3]
  ];
  for (const [direction, clientX, clientY] of points) {
    const card = fakeCard();
    const starts = [];
    createWindowDrag({ element: card, drag: () => {}, resize: (phase, payload) => {
      if (phase === 'start') starts.push(payload.direction);
    } });
    card.fire('pointermove', { clientX, clientY });
    card.fire('pointerdown', { clientX, clientY });
    assert.deepEqual(starts, [direction]);
  }
});

test('pointer coordinates outside the card never select a resize direction', async () => {
  const { createWindowDrag } = await load();
  const card = fakeCard();
  const resizes = [];
  createWindowDrag({ element: card, drag: () => {}, resize: (phase) => resizes.push(phase) });
  card.fire('pointermove', { clientX: -1, clientY: 80 });
  assert.equal(card.style.cursor, '');
  card.fire('pointerdown', { clientX: -1, clientY: 80 });
  card.fire('pointermove', { clientX: 301, clientY: 80 });
  assert.equal(card.style.cursor, '');
  assert.deepEqual(resizes, []);
});

test('ending a captured gesture reports the last pointer for click-through recovery', async () => {
  const { createWindowDrag } = await load();
  const card = fakeCard();
  let endedAt;
  createWindowDrag({ element: card, drag: () => {}, onEnd: (point) => { endedAt = point; } });
  card.fire('pointerdown', { clientX: 140, clientY: 80 });
  card.fire('pointermove', { clientX: 320, clientY: 80 });
  card.fire('lostpointercapture');
  assert.deepEqual(endedAt, { clientX: 320, clientY: 80 });
});

test('controls and scrollbars keep their normal interaction even at a resize edge', async () => {
  const { createWindowDrag } = await load();
  const card = fakeCard();
  const resizes = [];
  createWindowDrag({ element: card, drag: () => {}, resize: (phase) => resizes.push(phase) });
  card.fire('pointerdown', {
    clientX: 1,
    clientY: 4,
    target: { clientWidth: 20, closest: (selector) => (selector.includes('button') ? {} : null) }
  });
  card.fire('pointerdown', {
    clientX: 299,
    clientY: 80,
    target: { clientWidth: 300, clientHeight: 100, scrollHeight: 500, closest: () => null },
    offsetX: 304
  });
  assert.deepEqual(resizes, []);
});

for (const kind of ['drag', 'resize']) {
  test(`${kind} coalesces motion per frame and cancels queued motion on release`, async () => {
    const { createWindowDrag } = await load();
    const card = fakeCard();
    const phases = [];
    createWindowDrag({ element: card, drag: () => {}, [kind]: (phase) => phases.push(phase) });
    card.fire('pointerdown', { clientX: kind === 'resize' ? 299 : 150, clientY: 80 });
    for (let i = 0; i < 100; i++) card.fire('pointermove', { clientX: 200 + i, clientY: 90 });
    assert.deepEqual(phases, ['start'], 'burst does not queue 100 native window updates');
    card.flushFrame();
    assert.deepEqual(phases, ['start', 'move']);
    card.fire('pointermove', { clientX: 290, clientY: 100 });
    card.fire('pointerup');
    card.flushFrame();
    assert.deepEqual(phases, ['start', 'move', 'end'], 'release is immediate and no stale frame runs afterward');
  });
}

test('release coordinates restore click-through even without a final pointermove', async () => {
  const { createWindowDrag } = await load();
  const card = fakeCard();
  let endedAt;
  createWindowDrag({ element: card, drag: () => {}, onEnd: (point) => { endedAt = point; } });
  card.fire('pointerdown', { clientX: 150, clientY: 80 });
  card.fire('pointerup', { clientX: 350, clientY: 190 });
  assert.deepEqual(endedAt, { clientX: 350, clientY: 190 });
});

test('wider edge and corner targets resize while the interior still moves the card', async () => {
  const { createWindowDrag } = await load();
  const cases = [
    ['n', 150, 12], ['s', 150, 148], ['w', 12, 80], ['e', 288, 80],
    ['nw', 12, 30], ['nw', 30, 12], ['ne', 288, 30], ['ne', 270, 12],
    ['sw', 12, 130], ['sw', 30, 148], ['se', 288, 130], ['se', 270, 148],
    ['n', 33, 12], ['w', 12, 33], ['drag', 13, 80], ['drag', 150, 13],
    ['drag', 287, 80], ['drag', 150, 147], ['drag', 30, 30]
  ];
  for (const [expected, clientX, clientY] of cases) {
    const card = fakeCard();
    const gestures = [];
    createWindowDrag({ element: card,
      drag: (phase) => { if (phase === 'start') gestures.push('drag'); },
      resize: (phase, payload) => { if (phase === 'start') gestures.push(payload.direction); }
    });
    card.fire('pointerdown', { clientX, clientY });
    assert.deepEqual(gestures, [expected], `pointer at ${clientX},${clientY}`);
  }
});
