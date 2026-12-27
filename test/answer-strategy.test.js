const test = require('node:test');
const assert = require('node:assert/strict');
const { answerStrategy } = require('../src/answer-strategy');
const { buildInterviewContext } = require('../src/interview-context');
const { buildOutputRequests } = require('../src/interview-outputs');
const { validateSettingsPatch } = require('../src/ipc-policy');
const { profile, cases } = require('../scripts/answer-cases.cjs');
const { request } = require('../scripts/answer-benchmark.cjs');

const plan = (text, overrides = {}) => answerStrategy({ ...profile, contextMode: 'balanced', ...overrides }, 'answerThis', text);

test('same baseline by default and unchanged prompts for ambiguous and sensitive questions', () => {
  const full = buildInterviewContext(profile);
  for (const example of cases) {
    assert.equal(plan(example.text, { contextMode: 'quality' }).contextBlock, full);
    assert.equal(plan(example.text, { contextMode: undefined }).contextBlock, full);
    const a = request(example, 'quality');
    const b = request(example, 'balanced');
    assert.deepEqual(a.turns, b.turns);
    assert.ok(b.system.includes(profile.aiRules));
    assert.equal(b.system.includes("explicitly hypothetical"), example.group === "technical");
    assert.ok(b.system.includes(profile.profileNotes));
    assert.match(b.system, /never make up employers/);
    if (['technical', 'project'].includes(example.group)) assert.ok(a.system.length > b.system.length);
    else assert.deepEqual(b, a);
  }
  for (const text of ['你在项目中为什么用 Redis？', 'Redis 的原理是什么？\n再介绍一下你的项目。', 'How did your team use Redis?',
    '订单中心和库存服务有什么联系？', '比较订单中心和库存服务。', '那你刚才为什么不用 Kafka？', '你对这个岗位的理解？']) {
    for (const contextMode of ['balanced', 'fast']) assert.equal(plan(text, { contextMode }).contextBlock, full);
  }
});

test('project selection can find a complete block past the historical cap, even with internal blank lines', () => {
  const resumeText = '工程师\n项目：订单中心\n' + '背景'.repeat(3500) +
    '\n项目：支付中心\n责任范围\n\n对账与退款\n项目：报表平台\n导出';
  const choice = plan('支付中心中你的职责？', { resumeText });
  assert.match(choice.contextBlock, /责任范围\n\n对账与退款/);
  assert.doesNotMatch(choice.contextBlock, /订单中心|报表平台/);
  assert.ok(choice.contextBlock.includes(profile.jobDescription));
  assert.doesNotMatch(plan('支付中心中你的职责？', { resumeText, contextMode: 'fast' }).contextBlock, /Target Role/);
  assert.equal(plan('支付中心中你的职责？', { resumeText: '未标注的支付中心' }).contextBlock,
    buildInterviewContext({ ...profile, resumeText: '未标注的支付中心' }));
});

test('technical context, rewrites and user-facing lengths stay independent', () => {
  assert.match(plan('What is Redis?').contextBlock, /技术栈/);
  assert.doesNotMatch(plan('What is Redis?', { contextMode: 'fast' }).contextBlock, /技术栈/);
  const settings = { ...profile, contextMode: 'fast', answerLength: 'auto' };
  assert.equal(answerStrategy(settings, 'say').contextBlock, buildInterviewContext(settings));
  for (const [text, size] of [['什么是 Kafka？', 80], ['请详细解释 Redis 缓存击穿。', 300], ['你为什么换工作？', 180]]) {
    const outputs = buildOutputRequests({ mode: 'answerThis', text, settings });
    assert.match(outputs[1].system, new RegExp('about ' + size + ' Chinese'));
    assert.doesNotMatch(outputs[0].system, /零售公司/);
  }
  const [revision] = buildOutputRequests({ mode: 'answerThis', text: '什么是 Kafka？', source: 'typed',
    settings, rewrite: { kind: 'shorter', original: 'A' } });
  assert.ok(revision.system.includes(buildInterviewContext(settings)));
  assert.match(revision.system, /about 80 Chinese/);
  validateSettingsPatch({ contextMode: 'balanced', answerLength: 'auto' });
  assert.throws(() => validateSettingsPatch({ contextMode: 'invalid' }));
});

test('named projects take precedence over technology keywords', () => {
  assert.match(plan('订单中心的 Kafka 如何实现幂等？').contextBlock, /业务流水唯一键/);
  assert.equal(plan('订单中心和库存服务的幂等原理是什么？').contextBlock, buildInterviewContext(profile));
  assert.equal(plan('什么是 Redis？请详细说明。', { answerLength: 'auto' }).answerLength, 'detailed');
});
