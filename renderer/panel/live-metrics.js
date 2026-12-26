// Local, bounded diagnostics. Only timestamps, output names and durations enter here.
export function createLiveMetrics(now = Date.now) {
  const active = new Map();
  const samples = new Map();
  const pending = [];
  let speechEnd, transcript;

  function reset() {
    active.clear();
    pending.length = 0;
    samples.clear();
    speechEnd = transcript = undefined;
  }

  function rendered() {
    const end = now();
    for (const { output, start, token } of pending) {
      const row = { queueMs: start.startedAt - start.enqueuedAt,
        firstTokenMs: token - start.startedAt, renderMs: end - token };
      if (start.transcriptAt <= start.enqueuedAt) {
        row.dispatchMs = start.enqueuedAt - start.transcriptAt;
        if (start.speechEndAt <= start.transcriptAt) {
          row.transcriptionMs = start.transcriptAt - start.speechEndAt;
          row.totalMs = end - start.speechEndAt;
        }
      }
      if (!samples.has(output)) samples.set(output, []);
      const rows = samples.get(output);
      rows.push(row);
      if (rows.length > 100) rows.shift();
    }
    pending.length = 0;
  }

  function summary() {
    const result = [];
    for (const [output, rows] of samples) {
      for (const stage of new Set(rows.flatMap(Object.keys))) {
        const values = rows.map(row => row[stage]).filter(Number.isFinite).sort((a, b) => a - b);
        if (values.length) result.push({ output, stage, count: values.length,
          p50: values[Math.ceil(values.length * .5) - 1], p95: values[Math.ceil(values.length * .95) - 1] });
      }
    }
    return result;
  }

  return {
    reset, rendered, summary,
    speechEnded() { speechEnd = now(); },
    transcribed() { transcript = now(); },
    timing: () => ({ speechEndAt: speechEnd, transcriptAt: transcript }),
    start(id, timing) { active.set(id, { ...timing, seen: new Set() }); },
    token(id, output) {
      const start = active.get(id);
      if (!start || start.seen.has(output)) return;
      start.seen.add(output);
      pending.push({ output, start, token: now() });
    },
    finish(id) { active.delete(id); }
  };
}
