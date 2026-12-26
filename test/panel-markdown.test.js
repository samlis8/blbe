const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../renderer/panel/markdown.js');

test('renders key-point bullets with bold keywords, then the paragraph', async () => {
  const { renderMarkdown } = await load();
  const html = renderMarkdown('- 想做**更大规模**的系统\n- **方向调整**\n\n我在上一家公司做了三年支付。');
  assert.equal(html, '<ul><li><span>想做<strong>更大规模</strong>的系统</span></li><li><span><strong>方向调整</strong></span></li></ul><p>我在上一家公司做了三年支付。</p>');
});

test('accepts the bullet glyphs models tend to use', async () => {
  const { renderMarkdown } = await load();
  assert.equal(renderMarkdown('• 一\n* 二'), '<ul><li><span>一</span></li><li><span>二</span></li></ul>');
});

test('leaves an unfinished bold marker alone while streaming', async () => {
  const { renderMarkdown } = await load();
  assert.equal(renderMarkdown('- 想做**更大'), '<ul><li><span>想做**更大</span></li></ul>');
});

test('escapes HTML from the model', async () => {
  const { renderMarkdown } = await load();
  assert.equal(renderMarkdown('<img src=x onerror=alert(1)>'), '<p>&lt;img src=x onerror=alert(1)&gt;</p>');
});

test('keeps fenced code', async () => {
  const { renderMarkdown } = await load();
  assert.equal(renderMarkdown('```\na < b\n```'), '<pre><code>a &lt; b\n</code></pre>');
});

test('incremental Markdown matches full rendering across fences, lists and corrections', async () => {
  const { createMarkdownStream, renderMarkdown } = await load();
  const chunks = [];
  const stream = createMarkdownStream({
    get childElementCount() { return chunks.length; },
    get lastElementChild() { return { remove: () => chunks.pop() }; },
    insertAdjacentHTML(_, html) { if (html) chunks.push(html); }
  });
  const text = 'Intro\n\n- **one**\n- two\n\n```js\n<a>\n\n&\n```\n\nNext';
  for (let i = 0; i <= text.length; i++) {
    stream(text.slice(0, i));
    assert.equal(chunks.join(''), renderMarkdown(text.slice(0, i)));
  }
  stream('Changed');
  assert.equal(chunks.join(''), renderMarkdown('Changed'));
});
