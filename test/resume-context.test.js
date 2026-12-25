const test = require('node:test');
const assert = require('node:assert/strict');
const { buildInterviewContext } = require('../src/interview-context');

test('buildInterviewContext injects resume, target role and notes for every question', () => {
  const block = buildInterviewContext({
    resumeText: 'Jane Doe\nBackend engineer at Acme',
    jobDescription: 'Senior payments engineer',
    profileNotes: '离职原因：想做更大规模的系统'
  });
  assert.match(block, /Your Background/);
  assert.match(block, /Jane Doe/);
  assert.match(block, /Target Role/);
  assert.match(block, /Senior payments engineer/);
  assert.match(block, /Candidate Notes/);
  assert.match(block, /想做更大规模的系统/);
  assert.match(block, /Tailor every answer/);
});

test('buildInterviewContext returns null with nothing filled in', () => {
  assert.equal(buildInterviewContext({}), null);
  assert.equal(buildInterviewContext({ resumeText: '  ', jobDescription: '', profileNotes: '' }), null);
});

test('buildInterviewContext only adds the tailor note when a target role is set', () => {
  const block = buildInterviewContext({ profileNotes: '期望薪资 40k' });
  assert.match(block, /期望薪资 40k/);
  assert.ok(!block.includes('Tailor every answer'));
});

test('buildInterviewContext keeps the whole of a Chinese résumé', () => {
  const resume = [
    '张三 · 后端工程师',
    'GitHub Profile: https://github.com/x',
    '',
    '项目经历',
    '支付网关重构：负责核心链路设计，峰值吞吐提升 3 倍。',
    '',
    '教育背景',
    '浙江大学 计算机科学 本科 2015-2019'
  ].join('\n');
  const block = buildInterviewContext({ resumeText: `\n  ${resume}  \n` });
  assert.equal(block, `=== Your Background ===\n${resume}`);
});

test('buildInterviewContext clips a very long résumé to 6000 characters', () => {
  const block = buildInterviewContext({ resumeText: '经'.repeat(7000) });
  assert.equal(block, `=== Your Background ===\n${'经'.repeat(6000)}…`);
});

test('buildInterviewContext clips the target role to 2000 characters', () => {
  const block = buildInterviewContext({ jobDescription: '岗'.repeat(2500) });
  assert.ok(block.startsWith(`Target Role / Job Description:\n${'岗'.repeat(2000)}…\n`));
});
