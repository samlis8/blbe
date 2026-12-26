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

// For a short follow-up about a choice, prefer evidence of an actual decision
// over a mention of an alternative. Do not guess between equally plausible choices.
const CHOICE_FOLLOW_UP = /(?:这么|那样|这样|如此)(?:选|做|决定)|(?:选(?:择)?|采用|用)(?:了)?(?:它|这个|那个)(?:方案|技术)?[?？。!！\s]*$|\b(?:choose|pick|use|go with|decide on) (?:it|that|this|that approach|that option)[?.!\s]*$/i;
const NEGATED = /(?:没(?:有)?|未|不)(?:选择|选用|采用|使用|选)|\b(?:not|never|didn't|don't)\s+(?:choose|pick|adopt|use|go with)\b/i;
const DECISION = /(?:选择了|选用了?|采用了?|使用了?|决定用|最终用|选了)\s*[\p{L}\d]|\b(?:chose|picked|adopted|decided on|went with|used|use)\s+\w/iu;

function recallChoice(turns, recentCount, question) {
  const recent = turns.slice(-recentCount).filter(turn => turn.text.trim() !== question);
  const decision = turn => turn.channel === 'you' && !/[?？]\s*$/.test(turn.text) &&
    !NEGATED.test(turn.text) && DECISION.test(turn.text);
  if (recent.some(decision)) return [];
  const candidates = turns.slice(-200, -recentCount).filter(decision);
  if (!candidates.length) return [];
  const focus = new Set(recent.slice(-2).flatMap(turn => keywords(turn.text.slice(-320))));
  const matches = candidates.map(turn => {
    const text = turn.text.slice(0, 320);
    const score = keywords(text).filter(term => focus.has(term)).length;
    return { channel: turn.channel, text: text.length < turn.text.length ? text + '…' : text, score };
  }).filter(turn => DECISION.test(turn.text)).sort((a, b) => b.score - a.score);
  if (!matches.length || matches[0].score === matches[1]?.score) return [];
  return [matches[0]];
}

function recallTurns(turns, recentCount, question) {
  if (turns.length <= recentCount) return [];
  const prompt = (question || turns.at(-1)?.text || '').trim();
  if (prompt.length <= 100 && CHOICE_FOLLOW_UP.test(prompt)) return recallChoice(turns, recentCount, prompt);
  const query = new Set(keywords(prompt.slice(-512)));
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
