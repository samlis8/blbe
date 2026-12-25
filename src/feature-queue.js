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
  return { mode: payload.mode, text: payload.text, source, ...(priority ? { priority } : {}) };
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

module.exports = { createFeatureQueue, normalizeAsk };
