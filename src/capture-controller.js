// Serializes listening transitions; provider startup/shutdown is supplied by main.
function createCaptureController({ state, getSession, isHealthRunning, isReady, apply,
  cancelStartup, beforeStart, clearError, publish, notify }) {
  let desired = false;
  let transition = Promise.resolve(false);

  function request(active, options = {}) {
    if (active && isHealthRunning()) return Promise.resolve(false);
    if (active) beforeStart();
    desired = active;
    const captureOptions = { ...options, expectedSession: options.expectedSession ?? getSession() };
    if (!active && !state.capturing) cancelStartup();
    transition = transition.catch(() => state.capturing)
      .then(() => apply(active, captureOptions)).finally(publish);
    return transition;
  }

  function ensureListening() {
    if (isHealthRunning() || state.paused || desired || !isReady()) return;
    return request(true);
  }

  function setPaused(paused) {
    if (isHealthRunning()) {
      notify('正在检测，暂不能切换收听。请先在设置中停止检测，或等待检测完成。');
      return;
    }
    state.paused = paused;
    if (paused) { clearError(); request(false); }
    else ensureListening();
    publish();
  }

  return {
    request, ensureListening, setPaused,
    get desired() { return desired; },
    startFailed() { desired = false; }
  };
}

module.exports = { createCaptureController };
