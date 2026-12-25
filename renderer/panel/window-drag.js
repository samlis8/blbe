// Moves the frameless panel by hand. CSS drag regions (app-region: drag) swallow pointer
// events, which breaks the click-through that lets the transparent rest of the window
// pass clicks to the app underneath — so the card was never draggable.

const INTERACTIVE = 'button, a, input, textarea, select, details, summary, .panel-drawer';
const EDGE_PX = 12;
const CORNER_PX = 32;
const CURSORS = {
  n: 'ns-resize', ne: 'nesw-resize', e: 'ew-resize', se: 'nwse-resize',
  s: 'ns-resize', sw: 'nesw-resize', w: 'ew-resize', nw: 'nwse-resize'
};

export function createWindowDrag({ element, drag, resize = () => {}, onEnd = () => {} }) {
  let active = null;
  let lastPointer = null;
  let moveFrame = null;
  const frameWindow = element.ownerDocument.defaultView;

  function onScrollbar({ target, offsetX }) {
    return target.scrollHeight > target.clientHeight && offsetX >= target.clientWidth;
  }

  function resizeDirection(event) {
    if (!Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return null;
    const rect = element.getBoundingClientRect();
    const bottom = Number.isFinite(rect.bottom) ? rect.bottom : rect.top + rect.height;
    const right = Number.isFinite(rect.right) ? rect.right : rect.left + rect.width;
    if (event.clientX < rect.left || event.clientX > right || event.clientY < rect.top || event.clientY > bottom) return null;
    const north = event.clientY - rect.top <= EDGE_PX;
    const south = bottom - event.clientY <= EDGE_PX;
    const west = event.clientX - rect.left <= EDGE_PX;
    const east = right - event.clientX <= EDGE_PX;
    const topDistance = event.clientY - rect.top;
    const bottomDistance = bottom - event.clientY;
    const leftDistance = event.clientX - rect.left;
    const rightDistance = right - event.clientX;
    if ((north && rightDistance <= CORNER_PX) || (east && topDistance <= CORNER_PX)) return 'ne';
    if ((north && leftDistance <= CORNER_PX) || (west && topDistance <= CORNER_PX)) return 'nw';
    if ((south && rightDistance <= CORNER_PX) || (east && bottomDistance <= CORNER_PX)) return 'se';
    if ((south && leftDistance <= CORNER_PX) || (west && bottomDistance <= CORNER_PX)) return 'sw';
    return `${north ? 'n' : south ? 's' : ''}${west ? 'w' : east ? 'e' : ''}` || null;
  }

  function cardRect() {
    const rect = element.getBoundingClientRect();
    return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
  }

  function end(event) {
    if (!active) return;
    if (event.type === 'pointerup' && Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
      lastPointer = { clientX: event.clientX, clientY: event.clientY };
    }
    const current = active;
    if (moveFrame !== null) frameWindow.cancelAnimationFrame(moveFrame);
    moveFrame = null;
    active = null;
    element.classList.remove('dragging', 'resizing');
    element.style.cursor = '';
    if (current.kind === 'resize') resize('end');
    else drag('end');
    onEnd(lastPointer);
  }

  element.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || event.target.closest(INTERACTIVE) || onScrollbar(event)) return;
    const direction = resizeDirection(event);
    lastPointer = { clientX: event.clientX, clientY: event.clientY };
    active = { pointerId: event.pointerId, kind: direction ? 'resize' : 'drag', direction };
    element.setPointerCapture(active.pointerId);
    if (direction) {
      element.classList.add('resizing');
      element.style.cursor = CURSORS[direction];
      resize('start', { direction, card: cardRect() });
    } else {
      element.classList.add('dragging');
      drag('start');
    }
  });
  element.addEventListener('pointermove', (event) => {
    if (Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
      lastPointer = { clientX: event.clientX, clientY: event.clientY };
    }
    if (event.pointerId === active?.pointerId) {
      // Coalesce high-rate pointer events before crossing into the native window.
      // End is sent immediately; main samples the final screen cursor on release.
      if (moveFrame === null) {
        moveFrame = frameWindow.requestAnimationFrame(() => {
          moveFrame = null;
          if (active.kind === 'resize') resize('move');
          else drag('move');
        });
      }
      return;
    }
    if (!active && !event.target.closest(INTERACTIVE) && !onScrollbar(event)) {
      const direction = resizeDirection(event);
      element.style.cursor = direction ? CURSORS[direction] : '';
    }
  });
  element.addEventListener('pointerup', end);
  element.addEventListener('pointercancel', end);
  element.addEventListener('lostpointercapture', end);

  return {
    isDragging: () => active?.kind === 'drag',
    isResizing: () => active?.kind === 'resize',
    isActive: () => active !== null
  };
}
