const { spawn: spawnProcess } = require('node:child_process');

// An independent process avoids default file associations (Music may import a WAV
// without playing it). Successful loopback transcription still verifies capture.
function createHealthSamplePlayer({ spawn = spawnProcess, setTimer = setTimeout, clearTimer = clearTimeout, onError = () => {} } = {}) {
  let generation = 0, child = null, timer = null, pendingReject = null;
  function stop() {
    generation++;
    clearTimer(timer); timer = null;
    const previous = child; child = null;
    previous?.kill?.();
    pendingReject?.(new Error('测试音源播放已停止。')); pendingReject = null;
  }
  return {
    stop,
    play(file) {
      stop();
      const mine = generation;
      return new Promise((resolve, reject) => {
        let started = false;
        pendingReject = reject;
        const fail = () => {
          if (mine !== generation) return;
          pendingReject = null;
          stop();
          const error = new Error('无法播放测试音源，请检查系统音频输出后重试。');
          if (started) onError(error); else reject(error);
        };
        const launch = () => {
          if (mine !== generation) return;
          let process;
          try { process = spawn('/usr/bin/afplay', [file], { stdio: 'ignore' }); }
          catch { fail(); return; }
          child = process;
          process.once('error', fail);
          process.once('spawn', () => {
            if (mine !== generation) return;
            if (!started) {
              started = true; pendingReject = null;
              timer = setTimer(stop, 20000);
              resolve();
            }
          });
          process.once('close', (code) => {
            if (mine !== generation) return;
            child = null;
            if (code !== 0 || !started) fail(); else launch();
          });
        };
        launch();
      });
    }
  };
}
module.exports = { createHealthSamplePlayer };
