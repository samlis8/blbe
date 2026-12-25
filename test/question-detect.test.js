const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../renderer/panel/question-detect.js');

test('recognises finished Mandarin interview questions, with or without a question mark', async () => {
  const { isLikelyCompleteQuestion } = await load();
  for (const text of ['你为什么离职？', '请介绍一下你自己。', '说说你最有挑战的项目', '你能接受出差吗', '遇到线上故障你怎么排查']) {
    assert.equal(isLikelyCompleteQuestion(text), true, text);
  }
});

test('does not treat Mandarin statements or fillers as questions', async () => {
  const { isLikelyCompleteQuestion } = await load();
  for (const text of ['好的。', '嗯，那我们开始吧。', '好，没什么问题了。', '我这边信号不太好']) {
    assert.equal(isLikelyCompleteQuestion(text), false, text);
  }
});

test('a transcript cut off mid-sentence is not a finished question', async () => {
  const { isLikelyCompleteQuestion } = await load();
  for (const text of ['那我们先聊聊你之前的工作，', '说说你的项目，', '你为什么离职、', '讲讲这个项目：', 'Tell me about a time you failed,', '怎么排查；']) {
    assert.equal(isLikelyCompleteQuestion(text), false, text);
  }
});

test('keeps the English behaviour', async () => {
  const { isLikelyCompleteQuestion } = await load();
  assert.equal(isLikelyCompleteQuestion('Tell me about a time you failed'), true);
  assert.equal(isLikelyCompleteQuestion('Okay, sounds good.'), false);
  assert.equal(isLikelyCompleteQuestion('Why?'), false);
});

test('recognises English self-introduction requests including imperfect spoken English', async () => {
  const { isLikelyCompleteQuestion } = await load();
  for (const text of [
    'hello mr.dj, please introduction youself',
    'Please introduce yourself.',
    'Introduce yourself.',
    'Could you briefly introduce yourself.',
    'Please give us a brief introduction about yourself.'
  ]) assert.equal(isLikelyCompleteQuestion(text), true, text);
  for (const text of [
    'I will introduce myself.',
    'Thank you for your introduction.',
    'Please introduce yourself,',
    'Our introduction session starts tomorrow.'
  ]) assert.equal(isLikelyCompleteQuestion(text), false, text);
});

test('meeting small talk is not a question to answer', async () => {
  const { isLikelyCompleteQuestion } = await load();
  for (const text of [
    '喂，你好，能听到吗？', '听得清楚吗？', '能看到我的屏幕吗？', '我的声音清楚吗？', '明白了吗？',
    '准备好了吗？', '这个我们后面再聊。', '所以你主要做后端，对吧？', '你用中文英文回答都可以。',
    '我先简单介绍一下我们公司。', '是吗？', 'Can you hear me?', 'So you led the migration, right?',
    '这是我个人的理解。', '我说说我的看法。', '他说下周再面。', '比如说', '所以你主要做后端对吧？',
    '我先说一下规则，你有什么问题可以随时问', '你想用什么语言都行'
  ]) {
    assert.equal(isLikelyCompleteQuestion(text), false, text);
  }
});

test('a real question still counts next to small talk or a look-alike', async () => {
  const { isLikelyCompleteQuestion } = await load();
  for (const text of [
    '能听到吗？好的，请先做个自我介绍。', '能听到吗，那你先介绍一下自己吧', '你能看到这个方案的问题吗？',
    '我先介绍一下我们公司，然后你再说说你自己。', '我们来聊聊你的项目。', '你做了几年后端', '你的优势是啥',
    '我说的这个场景下你会怎么处理？', '我讲的这个方案你觉得有什么问题？', '最后我们再聊聊你对这个岗位的理解',
    '最后再说说你的职业规划吧', '之后再讲讲你为什么离职', '简单做个自我介绍中文英文都可以',
    '我先介绍一下我们团队\n你为什么想加入我们', '说下你的项目', '请用一分钟介绍自己', '你来设计一个秒杀系统',
    '你对微服务的理解', '为什么？', '然后呢？', '具体呢？', '比如说？', '你怎么看？',
    '我讲一下这个方案你觉得有什么问题？', '我说下题目你怎么实现LRU缓存？', '介绍一下你自己中英文都可以',
    '自我介绍一下中英文都行', '你为什么离职对吧', '你有什么问题要问我们吗？'
  ]) {
    assert.equal(isLikelyCompleteQuestion(text), true, text);
  }
});

test('a question repeated with only filler words changed is the same question', async () => {
  const { isSameQuestion } = await load();
  assert.equal(isSameQuestion('你为什么离职？', '那为什么离职呢？'), true);
  assert.equal(isSameQuestion('Why did you leave?', 'why did you leave'), true);
  assert.equal(isSameQuestion('你为什么离职？', ''), false);
  for (const [a, b] of [
    ['你为什么离职？', '你期望的薪资是多少？'],
    ['你觉得你最大的优点是什么', '你觉得你最大的缺点是什么'],
    ['你的短期职业规划是什么', '你的长期职业规划是什么'],
    ['说一下MySQL的索引优化', '说一下MySQL的查询优化'],
    ['说说Redis的持久化', '那你再详细说说Redis的持久化']
  ]) {
    assert.equal(isSameQuestion(a, b), false, `${a} / ${b}`);
  }
});

test('the question sent for an answer leaves out greetings and meeting small talk', async () => {
  const { questionText } = await load();
  assert.equal(questionText('喂，你好，能听到我说话吗？\n你为什么从上一家公司离职？'), '你为什么从上一家公司离职？');
  assert.equal(questionText('所以你主要做后端，对吧？'), '所以你主要做后端，');
  assert.equal(questionText('说说你的项目。'), '说说你的项目。');
});
