const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../renderer/panel/typed-question.js');

test('typed questions trim input, wait for composition to finish, and keep focus after sending', async () => {
  const { createTypedQuestion } = await load();
  const asks = [];
  const typed = createTypedQuestion({ ask: (payload) => asks.push(payload), isReady: () => true });

  typed.onPointerChange(true);
  typed.onFocus();
  typed.onInput('  你对 Web3 有什么看法？  ');
  assert.equal(typed.state().visible, true);

  assert.equal(typed.onKeydown({ key: 'Enter', isComposing: true }), 'ignore');
  assert.equal(typed.onKeydown({ key: 'Enter', keyCode: 229 }), 'ignore');
  assert.equal(typed.onKeydown({ key: 'Enter' }), 'send');
  assert.deepEqual(asks, [{ mode: 'answerThis', text: '你对 Web3 有什么看法？', source: 'typed' }]);
  assert.deepEqual(typed.state(), { draft: '', focused: true, visible: true });
});

test('the send button can reuse the same submit path as Enter', async () => {
  const { createTypedQuestion } = await load();
  const asks = [];
  const typed = createTypedQuestion({ ask: (payload) => asks.push(payload), isReady: () => true });
  typed.onInput('  Send this one  ');
  assert.equal(typed.submit(), 'send');
  assert.deepEqual(asks, [{ mode: 'answerThis', text: 'Send this one', source: 'typed' }]);
  assert.equal(typed.submit(), 'ignore');
});

test('the shared submit path respects active IME composition', async () => {
  const { createTypedQuestion } = await load();
  const asks = [];
  const typed = createTypedQuestion({ ask: (payload) => asks.push(payload), isReady: () => true });
  typed.onInput('中文问题');
  typed.onCompositionStart();
  assert.equal(typed.submit(), 'ignore');
  assert.deepEqual(asks, []);
  typed.onCompositionEnd();
  assert.equal(typed.submit(), 'send');
  assert.equal(asks.length, 1);
});

test('Esc clears and hides until the pointer starts a new hover cycle', async () => {
  const { createTypedQuestion } = await load();
  const typed = createTypedQuestion({ ask: () => {}, isReady: () => true });

  typed.onPointerChange(true);
  typed.onFocus();
  typed.onInput('问题');
  assert.equal(typed.onKeydown({ key: 'Escape' }), 'escape');
  assert.deepEqual(typed.state(), { draft: '', focused: false, visible: false });
  typed.onPointerChange(true);
  assert.equal(typed.state().visible, false, 'remaining over the card is not a new hover cycle');
  typed.onPointerChange(false);
  typed.onPointerChange(true);
  assert.equal(typed.state().visible, true);
});

test('Esc while the focused input is outside the pointer reopens on the first re-entry', async () => {
  const { createTypedQuestion } = await load();
  const typed = createTypedQuestion({ ask: () => {}, isReady: () => true });
  typed.onPointerChange(true);
  typed.onFocus();
  typed.onPointerChange(false);
  assert.equal(typed.state().visible, true, 'focus keeps the input open outside the card');
  typed.onKeydown({ key: 'Escape' });
  typed.onBlur();
  assert.equal(typed.state().visible, false);
  typed.onPointerChange(true);
  assert.equal(typed.state().visible, true, 'the first re-entry must end the Esc dismissal');
});

test('typed questions remain visible after mouse leave when focused or non-empty, but do not send before setup', async () => {
  const { createTypedQuestion } = await load();
  let ready = false;
  const asks = [];
  const typed = createTypedQuestion({ ask: (payload) => asks.push(payload), isReady: () => ready });

  typed.onPointerChange(true);
  typed.onFocus();
  typed.onInput('手动问题');
  typed.onPointerChange(false);
  assert.equal(typed.state().visible, true);
  assert.equal(typed.onKeydown({ key: 'Enter' }), 'ignore');
  assert.deepEqual(asks, []);
  ready = true;
  assert.equal(typed.onKeydown({ key: 'Enter' }), 'send');
});

test('empty drafts and active IME composition do not send', async () => {
  const { createTypedQuestion } = await load();
  const asks = [];
  const typed = createTypedQuestion({ ask: (payload) => asks.push(payload), isReady: () => true });
  typed.onFocus();
  typed.onInput('   ');
  assert.equal(typed.onKeydown({ key: 'Enter' }), 'ignore');
  typed.onInput('中文问题');
  typed.onCompositionStart();
  assert.equal(typed.onKeydown({ key: 'Enter' }), 'ignore');
  assert.equal(typed.onKeydown({ key: 'Escape' }), 'ignore', 'IME owns Escape while selecting candidates');
  assert.deepEqual(asks, []);
  assert.equal(typed.state().draft, '中文问题');
  typed.onCompositionEnd();
  assert.equal(typed.onKeydown({ key: 'Enter' }), 'send');
  assert.equal(asks.length, 1);
});

test('a draft survives blur and leaving the card', async () => {
  const { createTypedQuestion } = await load();
  const typed = createTypedQuestion({ ask: () => {}, isReady: () => true });
  typed.onFocus();
  typed.onInput('稍后发送');
  typed.onBlur();
  typed.onPointerChange(false);
  assert.deepEqual(typed.state(), { draft: '稍后发送', focused: false, visible: true });
});

test('reset clears an unsent draft for the next interview', async () => {
  const { createTypedQuestion } = await load();
  const typed = createTypedQuestion({ ask: () => {}, isReady: () => true });
  typed.onFocus();
  typed.onInput('上一场的问题');
  typed.reset();
  assert.deepEqual(typed.state(), { draft: '', focused: false, visible: false });
});
