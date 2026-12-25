// Geometry for the transparent BrowserWindow around the visible panel card.
// Electron window and screen coordinates use device-independent pixels, as do
// renderer CSS pixels, so these values can cross the IPC boundary directly.

const PANEL_INSETS = Object.freeze({ left: 24, top: 20, right: 24, bottom: 36 });
const MIN_CARD = Object.freeze({ width: 360, height: 200 });
const DIRECTIONS = new Set(['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw']);

const finite = (value) => Number.isFinite(value);
const clamp = (value, min, max) => Math.max(min, Math.min(value, max));

function minimumWindowSize(workArea) {
  const width = Math.max(1, Math.round(workArea.width));
  const height = Math.max(1, Math.round(workArea.height));
  return {
    minWidth: Math.min(MIN_CARD.width + PANEL_INSETS.left + PANEL_INSETS.right, width),
    minHeight: Math.min(MIN_CARD.height + PANEL_INSETS.top + PANEL_INSETS.bottom, height),
    maxWidth: width,
    maxHeight: height
  };
}

function clampBounds(bounds, workArea) {
  const { minWidth, minHeight, maxWidth, maxHeight } = minimumWindowSize(workArea);
  const width = Math.round(clamp(bounds.width, minWidth, maxWidth));
  const height = Math.round(clamp(bounds.height, minHeight, maxHeight));
  return {
    x: Math.round(clamp(bounds.x, workArea.x, workArea.x + workArea.width - width)),
    y: Math.round(clamp(bounds.y, workArea.y, workArea.y + workArea.height - height)),
    width,
    height
  };
}

function validBounds(bounds) {
  return bounds && ['x', 'y', 'width', 'height'].every((key) => finite(bounds[key])) && bounds.width > 0 && bounds.height > 0;
}

function validCard(card, outerBounds) {
  return card && outerBounds && ['left', 'top', 'width', 'height'].every((key) => finite(card[key])) &&
    card.left >= 0 && card.top >= 0 && card.width > 0 && card.height > 0 &&
    card.left + card.width <= outerBounds.width && card.top + card.height <= outerBounds.height;
}

function boundsFromCard(outerBounds, card) {
  if (!validBounds(outerBounds) || !validCard(card, outerBounds)) return null;
  return {
    x: Math.round(outerBounds.x + card.left - PANEL_INSETS.left),
    y: Math.round(outerBounds.y + card.top - PANEL_INSETS.top),
    width: Math.round(card.width + PANEL_INSETS.left + PANEL_INSETS.right),
    height: Math.round(card.height + PANEL_INSETS.top + PANEL_INSETS.bottom)
  };
}

function resizeBounds(startBounds, delta, direction, workArea) {
  if (!validBounds(startBounds) || !DIRECTIONS.has(direction)) return null;
  const start = clampBounds(startBounds, workArea);
  const dx = finite(delta && delta.x) ? delta.x : 0;
  const dy = finite(delta && delta.y) ? delta.y : 0;
  let { x, y, width, height } = start;
  const right = start.x + start.width;
  const bottom = start.y + start.height;
  const limits = minimumWindowSize(workArea);

  if (direction.includes('e')) {
    width = Math.round(clamp(start.width + dx, limits.minWidth, Math.min(limits.maxWidth, workArea.x + workArea.width - start.x)));
  }
  if (direction.includes('w')) {
    width = Math.round(clamp(start.width - dx, limits.minWidth, Math.min(limits.maxWidth, right - workArea.x)));
    x = right - width;
  }
  if (direction.includes('s')) {
    height = Math.round(clamp(start.height + dy, limits.minHeight, Math.min(limits.maxHeight, workArea.y + workArea.height - start.y)));
  }
  if (direction.includes('n')) {
    height = Math.round(clamp(start.height - dy, limits.minHeight, Math.min(limits.maxHeight, bottom - workArea.y)));
    y = bottom - height;
  }
  return { x, y, width, height };
}

function restoreBounds(saved, defaults, workArea) {
  const automatic = validBounds(defaults) ? defaults : null;
  if (!automatic) return null;
  const hasSavedSize = saved && (saved.windowWidth != null || saved.windowHeight != null);
  if (hasSavedSize && (!finite(saved.windowWidth) || !finite(saved.windowHeight) || saved.windowWidth <= 0 || saved.windowHeight <= 0)) {
    return clampBounds(automatic, workArea);
  }
  const candidate = {
    x: saved && finite(saved.windowX) ? saved.windowX : automatic.x,
    y: saved && finite(saved.windowY) ? saved.windowY : automatic.y,
    width: hasSavedSize ? saved.windowWidth : automatic.width,
    height: hasSavedSize ? saved.windowHeight : automatic.height
  };
  return clampBounds(candidate, workArea);
}

module.exports = {
  DIRECTIONS,
  MIN_CARD,
  PANEL_INSETS,
  boundsFromCard,
  clampBounds,
  minimumWindowSize,
  resizeBounds,
  restoreBounds,
  validCard
};
