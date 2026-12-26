// Extractive recall only. Never promote transcript fragments into system instructions.
const COMMON = new Set(('this that with from about what when where which your they were have does how why did you the and for are was can could would tell more ' +
  '为什么 什么 怎么 如何 你们 我们 这个 那个 介绍 一下 当时 可以 一个 之前 刚才').split(' '));

function keywords(text) {
  const terms = new Set();
  for (const token of text.toLowerCase().match(/[a-z][a-z0-9+#.-]{2,}|[\p{Script=Han}]+/gu) || []) {
    if (/^[a-z]/.test(token)) terms.add(token.replace(/[.-]+$/, ''));
    else for (let i = 1; i < token.length; i++) terms.add(token.slice(i - 1, i + 1));
  }
  return [...terms].filter(term => term.length > 1 && !COMMON.has(term));
}

function recallTurns(turns, recentCount, question) {
  if (turns.length <= recentCount) return [];
  const query = new Set(keywords((question || turns.at(-1)?.text || '').slice(-512)));
  if (!query.size) return [];
  const candidates = [];
  for (let i = Math.max(0, turns.length - 200); i < turns.length - recentCount; i++) {
    const turn = turns[i];
    const text = turn.text.slice(0, 320);
    const score = keywords(text).filter(term => query.has(term)).length;
    if (score && text !== question) candidates.push({ i, score, channel: turn.channel,
      text: text.length < turn.text.length ? text + '…' : text });
  }
  return candidates.sort((a, b) => b.score - a.score || b.i - a.i)
    .slice(0, 3).sort((a, b) => a.i - b.i);
}

module.exports = { recallTurns };
