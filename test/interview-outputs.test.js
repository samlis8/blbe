const test = require('node:test');
const assert = require('node:assert/strict');
const { buildOutputRequests, streamInterviewOutputs } = require('../src/interview-outputs');

const question = { mode: 'answerThis', text: 'Tell me about your last project.', transcript: [] };

test('ordinary speech requests only translation, and respects the translation switch', () => {
  const speech = { mode: 'translate', text: 'Our team works remotely.', settings: {} };
  const requests = buildOutputRequests(speech);
  assert.deepEqual(requests.map(r => r.output), ['translation']);
  assert.equal(requests[0].turns[0].text, speech.text);
  assert.deepEqual(buildOutputRequests({ ...speech, settings: { translationEnabled: false } }), []);
});

test('defaults generate both outputs; each switch independently removes a provider request', () => {
  for (const [settings, expected] of [
    [{}, ['translation', 'answer']],
    [{ translationEnabled: false }, ['answer']],
    [{ answerEnabled: false }, ['translation']],
    [{ translationEnabled: false, answerEnabled: false }, []]
  ]) {
    assert.deepEqual(buildOutputRequests({ ...question, settings }).map(r => r.output), expected);
  }
});

test('three output switches route all combinations, including English-only answers', () => {
  for (const translationEnabled of [false, true]) {
    for (const answerEnabled of [false, true]) {
      for (const englishAnswerEnabled of [false, true]) {
        const settings = { translationEnabled, answerEnabled, englishAnswerEnabled };
        const requests = buildOutputRequests({ ...question, settings, contextBlock: 'PRIVATE_RESUME' });
        assert.deepEqual(requests.map(r => r.output), [translationEnabled && 'translation', answerEnabled && 'answer',
          englishAnswerEnabled && 'englishAnswer'].filter(Boolean));
        const english = requests.find(r => r.output === 'englishAnswer');
        if (english) {
          if (answerEnabled) {
            assert.equal(english.dependsOn, 'answer');
            assert.match(english.system, /Preserve/);
          } else {
            assert.match(english.system, /PRIVATE_RESUME/);
            assert.match(english.system, /full spoken answer in English/);
            assert.doesNotMatch(english.system, /Simplified Chinese|Chinese characters/);
            assert.match(english.turns[0].text, /Tell me about your last project/);
          }
        }
      }
    }
  }
  assert.deepEqual(buildOutputRequests({ mode: 'translate', text: 'Hello.', settings: { englishAnswerEnabled: true } })
    .map(r => r.output), ['translation']);
  const [english] = buildOutputRequests({ mode: 'say', transcript: [{ channel: 'them', text: 'Why this role?' }],
    settings: { translationEnabled: false, answerEnabled: false, englishAnswerEnabled: true } });
  assert.equal(english.output, 'englishAnswer');
  assert.match(english.turns[0].text, /Why this role/);
});

test('bilingual English waits for the completed Chinese answer and uses its exact content', async () => {
  const requests = buildOutputRequests({ ...question, settings: { englishAnswerEnabled: true } });
  const calls = [], events = [];
  const llm = { stream: args => new Promise(resolve => { calls.push({ ...args, resolve }); }) };
  const running = streamInterviewOutputs({ llm, requests, signal: new AbortController().signal,
    emit: (event, data) => events.push([event, data]) });
  assert.equal(calls.length, 2, 'only question translation and Chinese start immediately');
  calls[0].onToken('问题译文'); calls[0].resolve();
  const canonical = '- **支付项目**：我负责订单服务。\n\n我优化了订单服务，将延迟降低了 20%。';
  calls[1].onToken(canonical);
  assert.equal(calls.length, 2, 'partial Chinese is not enough to start a different English answer');
  calls[1].resolve();
  await new Promise(setImmediate);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].turns[0].text, canonical);
  assert.equal(calls[2].dependsOn, undefined, 'dependency metadata stays outside the provider request');
  calls[2].onToken('I reduced latency by 20%.'); calls[2].resolve();
  assert.equal(await running, true);
  assert.ok(events.some(([event, data]) => event === 'llm:output-start' && data.output === 'englishAnswer'));
});

test('failed or empty Chinese blocks dependent English while preserving question translation', async () => {
  for (const fail of [true, false]) {
    const calls = [], events = [];
    const requests = buildOutputRequests({ ...question, settings: { englishAnswerEnabled: true } });
    const ok = await streamInterviewOutputs({ requests, signal: new AbortController().signal,
      llm: { async stream(args) { calls.push(args); if (calls.length === 1) args.onToken('译文'); else if (fail) throw new Error('failed'); } },
      emit: (event, data) => events.push([event, data]) });
    assert.equal(calls.length, 2);
    assert.equal(ok, false);
    assert.ok(events.some(([event, data]) => event === 'llm:output-error' && data.output === 'englishAnswer'));
    assert.ok(events.some(([event, data]) => event === 'llm:output-done' && data.output === 'translation'));
  }
});

test('stopping during Chinese generation never starts dependent English or emits late output', async () => {
  const abort = new AbortController(), calls = [], events = [];
  const requests = buildOutputRequests({ ...question, source: 'typed', settings: { englishAnswerEnabled: true } });
  const running = streamInterviewOutputs({ requests, signal: abort.signal,
    llm: { stream(args) { calls.push(args); return new Promise(() => {}); } },
    emit: (event, data) => events.push([event, data]) });
  assert.equal(calls.length, 1);
  abort.abort();
  assert.equal(await running, false);
  calls[0].onToken('late');
  assert.deepEqual(events, []);
});

test('answer revisions retain question and prior answer while excluding question translation', () => {
  for (const kind of ['shorter', 'example', 'explain']) {
    const requests = buildOutputRequests({ ...question, source: 'typed', contextBlock: 'REAL_PROJECTS',
      rewrite: { kind, original: 'ORIGINAL_ANSWER', term: 'idempotency' }, settings: { englishAnswerEnabled: true } });
    assert.deepEqual(requests.map(r => r.output), ['answer', 'englishAnswer']);
    assert.match(requests[0].turns[0].text, /ORIGINAL_ANSWER/);
    if (kind === 'shorter') assert.match(requests[0].system, /80 Chinese characters/);
    if (kind === 'example') assert.match(requests[0].system, /different.*example/i);
    if (kind === 'explain') assert.match(requests[0].turns[0].text, /idempotency/);
    assert.equal(requests[1].dependsOn, 'answer');
  }
});

test('typed manual questions skip translation while retaining each enabled answer language', () => {
  for (const [answerEnabled, englishAnswerEnabled] of [[true, false], [false, true], [true, true]]) {
    const requests = buildOutputRequests({ ...question, source: 'typed', settings: {
      translationEnabled: true, answerEnabled, englishAnswerEnabled
    } });
    assert.deepEqual(requests.map(request => request.output), [
      answerEnabled && 'answer', englishAnswerEnabled && 'englishAnswer'
    ].filter(Boolean));
  }
});

test('either answer language can succeed independently; translation alone cannot mark failed answers successful', async () => {
  for (const successful of [[], ['translation'], ['answer'], ['englishAnswer'], ['translation', 'englishAnswer']]) {
    const events = [];
    const ok = await streamInterviewOutputs({
      llm: { async stream({ system, onToken }) { if (!successful.includes(system)) throw new Error('failed'); onToken(system); } },
      requests: ['translation', 'answer', 'englishAnswer'].map(output => ({ output, system: output, turns: [] })),
      signal: new AbortController().signal, emit: (event, data) => events.push([event, data])
    });
    assert.equal(ok, successful.includes('answer') || successful.includes('englishAnswer'));
    assert.deepEqual(events.filter(([event]) => event === 'llm:output-done').map(([, data]) => data.output).sort(), successful.slice().sort());
  }
});

test('translation receives only source speech, without candidate background or answer instructions', () => {
  const requests = buildOutputRequests({ ...question, settings: { aiRules: 'Use a friendly tone.' }, contextBlock: 'PRIVATE_RESUME' });
  assert.match(requests[0].system, /Simplified Chinese/);
  assert.match(requests[0].system, /Do not answer/);
  assert.doesNotMatch(requests[0].system, /PRIVATE_RESUME|USER RULES/);
  assert.equal(requests[0].turns[0].text, question.text);
  assert.match(requests[1].system, /PRIVATE_RESUME/);
  assert.match(requests[1].system, /Simplified Chinese/);
  assert.doesNotMatch(requests[1].system, /use the language the conversation is held in/);
});

test('answer now translates the latest interviewer turn, never the candidate speech', () => {
  const requests = buildOutputRequests({ mode: 'say', settings: {}, transcript: [
    { channel: 'them', text: 'Why this role?' }, { channel: 'you', text: 'Because…' }
  ] });
  assert.equal(requests[0].turns[0].text, 'Why this role?');
  assert.deepEqual(buildOutputRequests({ mode: 'say', settings: { answerEnabled: false }, transcript: [] }), []);
});

test('all three streams start concurrently and route interleaved tokens to their own output', async () => {
  const active = {};
  const events = [];
  const llm = { stream: (args) => new Promise(resolve => { active[args.system] = { ...args, resolve }; }) };
  const running = streamInterviewOutputs({ llm, requests: ['translation', 'answer', 'englishAnswer'].map(output => ({ output, system: output, turns: [] })),
    signal: new AbortController().signal, emit: (event, data) => events.push([event, data]) });
  assert.deepEqual(Object.keys(active), ['translation', 'answer', 'englishAnswer']);
  active.answer.onToken('回答');
  active.englishAnswer.onToken('Answer');
  active.translation.onToken('译文');
  active.translation.resolve();
  active.answer.resolve();
  active.englishAnswer.resolve();
  assert.equal(await running, true);
  assert.deepEqual(events.filter(([event]) => event === 'llm:token').map(([, data]) => data), [
    { output: 'answer', text: '回答' }, { output: 'englishAnswer', text: 'Answer' }, { output: 'translation', text: '译文' }
  ]);
  assert.equal(events.filter(([event]) => event === 'llm:output-done').length, 3);
});

test('a translation failure preserves the successful answer and its duplicate-question protection', async () => {
  const events = [];
  const llm = { async stream({ system, onToken }) {
    if (system === 'translation') throw new Error('translation failed');
    onToken('still answers');
  } };
  const ok = await streamInterviewOutputs({ llm, requests: ['translation', 'answer'].map(output => ({ output, system: output, turns: [] })),
    signal: new AbortController().signal, emit: (event, data) => events.push([event, data]) });
  assert.equal(ok, true);
  assert.ok(events.some(([event, data]) => event === 'llm:output-error' && data.output === 'translation'));
  assert.ok(events.some(([event, data]) => event === 'llm:output-done' && data.output === 'answer'));
});

test('an answer failure remains retryable even when translation succeeds', async () => {
  const ok = await streamInterviewOutputs({ llm: { async stream({ system }) { if (system === 'answer') throw new Error('answer failed'); } },
    requests: ['translation', 'answer'].map(output => ({ output, system: output, turns: [] })),
    signal: new AbortController().signal, emit() {} });
  assert.equal(ok, false);
});

test('timeout aborts the stalled stream and ignores its late tokens', async () => {
  const events = [];
  let stream;
  const ok = await streamInterviewOutputs({ llm: { stream(args) { stream = args; return new Promise(() => {}); } },
    requests: [{ output: 'translation', system: '', turns: [] }], signal: new AbortController().signal,
    timeoutMs: 10, emit: (event, data) => events.push([event, data]) });
  assert.equal(ok, false);
  assert.equal(stream.signal.aborted, true);
  const count = events.length;
  stream.onToken('late');
  assert.equal(events.length, count);
  assert.match(events[0][1].message, /超时/);
});

test('continuous tokens cannot extend the absolute output deadline', async () => {
  let stream, timer;
  const events = [];
  const controller = new AbortController();
  const safety = setTimeout(() => controller.abort(), 250);
  try {
    const ok = await streamInterviewOutputs({
      llm: { stream(args) { stream = args; timer = setInterval(() => args.onToken('x'), 2); return new Promise(() => {}); } },
      requests: [{ output: 'answer', turns: [] }], signal: controller.signal,
      timeoutMs: 100, deadlineMs: 20, emit: (event, data) => events.push([event, data])
    });
    assert.equal(ok, false);
    assert.equal(stream.signal.aborted, true);
    assert.ok(events.some(([event, data]) => event === 'llm:output-error' && /超时/.test(data.message)));
    const count = events.length; stream.onToken('late'); assert.equal(events.length, count);
  } finally { clearInterval(timer); clearTimeout(safety); }
});

test('session abort settles even an uncooperative provider and drops all late events', async () => {
  const abort = new AbortController();
  const active = [];
  const events = [];
  const running = streamInterviewOutputs({ llm: { stream(args) { active.push(args); return new Promise(() => {}); } },
    requests: ['translation', 'answer', 'englishAnswer'].map(output => ({ output, system: '', turns: [] })), signal: abort.signal,
    emit: (event, data) => events.push([event, data]) });
  abort.abort();
  await running;
  for (const stream of active) { assert.equal(stream.signal.aborted, true); stream.onToken('late'); }
  assert.deepEqual(events, []);
});
