const test = require('node:test');
const assert = require('node:assert/strict');

const {
  PANEL_INSETS,
  boundsFromCard,
  clampBounds,
  resizeBounds,
  restoreBounds
} = require('../src/window-bounds');

const DISPLAY = { x: -1440, y: 0, width: 1440, height: 900 };

test('a first resize starts from the visible card instead of unused transparent window space', () => {
  const initialWindow = { x: 100, y: 20, width: 600, height: 720 };
  const visibleCard = { left: 24, top: 20, width: 552, height: 184 };
  assert.deepEqual(boundsFromCard(initialWindow, visibleCard), {
    x: 100,
    y: 20,
    width: visibleCard.width + PANEL_INSETS.left + PANEL_INSETS.right,
    height: visibleCard.height + PANEL_INSETS.top + PANEL_INSETS.bottom
  });
});

test('resize keeps the opposite edge fixed and supports negative-coordinate displays', () => {
  const start = { x: -1000, y: 100, width: 600, height: 300 };
  assert.deepEqual(resizeBounds(start, { x: -150, y: -80 }, 'nw', DISPLAY), {
    x: -1150, y: 20, width: 750, height: 380
  });
  assert.deepEqual(resizeBounds(start, { x: 2000, y: 0 }, 'w', DISPLAY), {
    x: -808, y: 100, width: 408, height: 300
  });
});

test('resize uses the card minimum unless the display is smaller', () => {
  const start = { x: 0, y: 0, width: 600, height: 400 };
  assert.deepEqual(resizeBounds(start, { x: -1000, y: -1000 }, 'se', { x: 0, y: 0, width: 1200, height: 800 }), {
    x: 0, y: 0, width: 408, height: 256
  });
  assert.deepEqual(resizeBounds(start, { x: 0, y: 0 }, 'se', { x: 0, y: 0, width: 300, height: 200 }), {
    x: 0, y: 0, width: 300, height: 200
  });
});

test('resizing at a work-area boundary never moves the opposite edge', () => {
  const area = { x: 0, y: 0, width: 1200, height: 800 };
  const start = { x: 100, y: 50, width: 600, height: 300 };
  assert.deepEqual(resizeBounds(start, { x: 1000, y: 1000 }, 'se', area), {
    x: 100, y: 50, width: 1100, height: 750
  });
  assert.deepEqual(resizeBounds(start, { x: -1000, y: -1000 }, 'nw', area), {
    x: 0, y: 0, width: 700, height: 350
  });
});

test('saved size is opt-in: null keeps automatic dimensions and invalid saved values are clamped', () => {
  const defaults = { x: 420, y: 6, width: 600, height: 600 };
  const area = { x: 0, y: 0, width: 1024, height: 768 };
  assert.deepEqual(restoreBounds({ windowX: 8, windowY: 9, windowWidth: null, windowHeight: null }, defaults, area), {
    x: 8, y: 9, width: 600, height: 600
  });
  assert.deepEqual(restoreBounds({ windowX: -100, windowY: 9999, windowWidth: 'wide', windowHeight: Infinity }, defaults, area), defaults);
  assert.deepEqual(restoreBounds({ windowX: 8, windowY: 9, windowWidth: -1, windowHeight: 400 }, defaults, area), defaults);
  assert.deepEqual(restoreBounds({ windowX: 8, windowY: 9, windowWidth: 400, windowHeight: 0 }, defaults, area), defaults);
  assert.deepEqual(clampBounds({ x: -100, y: 900, width: 9000, height: 9000 }, area), {
    x: 0, y: 0, width: 1024, height: 768
  });
});
