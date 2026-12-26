function normalizeAsk(payload) {
  if (!payload || !['answerThis', 'say', 'translate'].includes(payload.mode) || typeof payload.text !== 'string') return null;
  if (payload.mode === 'translate' && !payload.text.trim()) return null;
  if (payload.priority !== undefined && typeof payload.priority !== 'boolean') return null;
  const priority = payload.priority === true;
  const source = payload.source === 'typed' ? 'typed' : 'audio';
  if (source === 'typed') {
    const text = payload.text.trim();
    if (payload.mode !== 'answerThis' || !text) return null;
    return { mode: payload.mode, text, source, ...(priority ? { priority } : {}) };
  }
  return { mode: payload.mode, text: payload.text, source, ...(payload.translated === true && payload.mode === "answerThis" ? { translated: true } : {}), ...(priority ? { priority } : {}) };
}

function createFeatureQueue(run, { maxPending = 32, abortCurrent = () => {} } = {}) {
  const pending = [];
  let draining = false;
  let current = Promise.resolve();
  let generation = 0;

  async function drain(runGeneration) {
    while (runGeneration === generation && pending.length) {
      const item = pending.shift();
      try {
        await run(item, { generation: runGeneration, isCurrent: () => runGeneration === generation });
      } catch {
        // runFeature already reports its own errors. Keep later questions moving.
      }
    }
    if (runGeneration === generation) draining = false;
    else if (pending.length && !draining) {
      draining = true;
      current = drain(generation);
    }
  }

  return {
    enqueue(item) {
      if (item?.priority === true) {
        pending.length = 0;
        generation += 1;
        abortCurrent();
        draining = false;
      }
      if (pending.length >= maxPending) return -1;
      pending.push(item);
      if (!draining) {
        draining = true;
        current = drain(generation);
      }
      return pending.length;
    },
    idle() {
      return current;
    },
    reset() {
      pending.length = 0;
      generation += 1;
      abortCurrent();
      draining = false;
      current = Promise.resolve();
      return generation;
    },
    stop() {
      pending.length = 0;
      generation += 1;
      abortCurrent();
      draining = false;
      current = Promise.resolve();
      return generation;
    }
  };
}

// Each lane owns its cancellation and current item. Old completions cannot
// release a replacement task after stop, session changes or priority requests.
function createLiveQueue(run, onStop, onBusy) {
  const lanes = ['answer', 'translation'].map(name => {
    const lane = { name, item: null, abort: null };
    lane.queue = createFeatureQueue(async (ask, context) => {
      const abort = new AbortController();
      lane.abort = abort;
      onBusy(true);
      try {
        await run(ask, { ...context, lane, abort });
      } finally {
        if (lane.abort === abort) {
          lane.abort = lane.item = null;
          onBusy(lanes.some(other => other.abort));
        }
      }
    });
    return lane;
  });
  function stop(reason) {
    for (const lane of lanes) {
      lane.queue.stop();
      lane.abort?.abort();
      if (lane.item) onStop(lane.item, reason);
      lane.abort = lane.item = null;
    }
    onBusy(false);
  }
  return {
    enqueue(ask) {
      if (ask.priority) stop('superseded');
      const lane = lanes[ask.mode === 'translate' ? 1 : 0];
      return lane.queue.enqueue({ ...ask, enqueuedAt: Date.now() });
    },
    stop,
    reset: () => stop('session-reset')
  };
}

module.exports = { createFeatureQueue, createLiveQueue, normalizeAsk };
