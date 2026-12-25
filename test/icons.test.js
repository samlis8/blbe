const test = require('node:test');
const assert = require('node:assert/strict');

test('the play glyph is solid, outline icons stay outlined', async () => {
  const { icon } = await import('../renderer/icons.js');
  assert.match(icon('play'), /fill="currentColor"/);
  assert.match(icon('pause'), /fill="none"/);
});
