const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { cases, profile } = require('./answer-cases.cjs');
const { buildOutputRequests } = require('../src/interview-outputs');
const { validAnswerFormat } = require('../src/health-check');

function request(example, contextMode) {
  return buildOutputRequests({ ...example, mode: 'answerThis', source: 'typed', settings: { ...profile, contextMode } })[0];
}

// Explicit developer invocation only. Use synthetic inputs and one pinned model.
async function run(llm) {
  if (!llm.ready || llm.provider !== 'openrouter') throw new Error('OpenRouter unavailable');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blbe-ab-'));
  const out = path.join(dir, 'results.jsonl');
  console.log('Benchmark', llm.model, out);
  async function sample(index, mode) {
    const example = cases[index];
    const input = request(example, mode);
    const started = performance.now();
    let usage, first;
    const answer = await llm.stream({ ...input, disableFallback: true, signal: AbortSignal.timeout(30000),
      onToken: () => { first ??= Math.round(performance.now() - started); }, onUsage: value => { usage = value; } });
    const row = { index, mode, group: example.group, model: llm.model, first, elapsed: Math.round(performance.now() - started),
      prompt: usage?.prompt_tokens, completion: usage?.completion_tokens, cost: usage?.cost,
      chars: answer.length, format: validAnswerFormat(answer), answer };
    fs.appendFileSync(out, JSON.stringify(row) + '\n', { mode: 0o600 });
    console.log(index, mode, row.prompt, first, row.format);
  }
  if (process.argv.includes("--technical-only")) {
    for (const [i, example] of cases.entries()) if (example.group === "technical") await sample(i, "balanced");
    return;
  }
  let next = 0;
  async function worker() {
    while (next < cases.length) {
      const i = next++;
      const order = i % 2 ? ['balanced', 'quality'] : ['quality', 'balanced'];
      for (const mode of order) await sample(i, mode);
    }
  }
  await Promise.all([worker(), worker()]);
}
module.exports = { run, request };
