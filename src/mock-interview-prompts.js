// Prompt and response helpers for the practice-interview flow.

function formatPairs(pairs) {
  if (!Array.isArray(pairs) || !pairs.length) return '(no previous questions)';
  return pairs.map((pair, index) =>
    `Question ${index + 1}: ${String(pair?.question || '').trim()}\nCandidate answer: ${String(pair?.answer || '').trim() || '(no answer recorded)'}`
  ).join('\n\n');
}

function buildQuestionRequest({ contextBlock = '', history = [], questionNumber = 1, totalQuestions = 5 } = {}) {
  const number = Math.max(1, Number(questionNumber) || 1);
  const total = Math.max(number, Number(totalQuestions) || 5);
  return {
    system: 'You are an experienced interviewer conducting a realistic practice interview. ' +
      'Ask one concise, natural interview question in Simplified Chinese. ' +
      'Base it on the candidate background and target role. Progress from background and motivation to concrete experience, judgment, and follow-up questions as appropriate. ' +
      'Use previous answers only to choose a useful follow-up; do not repeat a question. ' +
      'Do not give advice, explanations, greetings, numbering, labels, or multiple questions. ' +
      'Never assume facts absent from the candidate background.',
    user: `${contextBlock || '(candidate background is unavailable)'}\n\nPractice interview progress: question ${number} of ${total}.\n\nPrevious question and answer pairs:\n${formatPairs(history)}\n\nAsk the next question only.`
  };
}

function buildEvaluationRequest({ contextBlock = '', pairs = [] } = {}) {
  return {
    system: 'You are an experienced interviewer evaluating a completed practice interview. ' +
      'Evaluate only what the candidate actually said, using the candidate background and target role as context. ' +
      'Score relevance, specificity, structure, and evidence. Do not treat information missing from the background as fact and do not invent successes or failures. ' +
      'For every question, also write a strong example answer in natural Simplified Chinese, about 2-3 sentences (roughly 100-180 Chinese characters), that directly answers the question and shows what could be improved. ' +
      'Never invent the candidate’s experience, results, or metrics; when key evidence is missing, use a short bracketed placeholder such as [补充真实项目和数据]. ' +
      'Write every string value in Simplified Chinese. Use a consistent scale: 90-100 exceptional, 75-89 strong, 60-74 adequate, 40-59 weak, below 40 insufficient. ' +
      'Return JSON only, without Markdown or any surrounding text. The JSON must have exactly these fields: ' +
      '"overallScore" (integer 0 to 100), "dimensions" (array of objects with "name", "score" integer 0 to 100, and "feedback"), ' +
      '"strengths" (array of strings), "improvements" (array of strings), "summary" (string), and ' +
      '"idealAnswers" (array of strings, exactly one strong example answer for each question, in the same order as the completed interview).',
    user: `${contextBlock || '(candidate background is unavailable)'}\n\nCompleted practice interview:\n${formatPairs(pairs)}\n\nEvaluate this interview and provide one ideal answer for each question now.`
  };
}

function parseEvaluation(raw, expectedAnswerCount) {
  const text = String(raw || '').trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();
  let value;
  try { value = JSON.parse(text); }
  catch { throw new Error('评分结果格式无效，请重新评分。'); }
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    Object.keys(value).length !== 6 ||
    !['overallScore', 'dimensions', 'strengths', 'improvements', 'summary', 'idealAnswers'].every(key => Object.hasOwn(value, key))) {
    throw new Error('评分结果格式无效，请重新评分。');
  }
  if (!Number.isInteger(value.overallScore) || value.overallScore < 0 || value.overallScore > 100 ||
    !Array.isArray(value.dimensions) || !value.dimensions.length || !Array.isArray(value.strengths) ||
    !Array.isArray(value.improvements) || typeof value.summary !== 'string' || !value.summary.trim() ||
    !Array.isArray(value.idealAnswers) || value.idealAnswers.length !== expectedAnswerCount ||
    !value.idealAnswers.every(answer => typeof answer === 'string' && answer.trim())) {
    throw new Error('评分结果内容无效，请重新评分。');
  }
  for (const dimension of value.dimensions) {
    if (!dimension || typeof dimension !== 'object' || Array.isArray(dimension) ||
      Object.keys(dimension).length !== 3 || !['name', 'score', 'feedback'].every(key => Object.hasOwn(dimension, key)) ||
      typeof dimension.name !== 'string' || !dimension.name.trim() || !Number.isInteger(dimension.score) ||
      dimension.score < 0 || dimension.score > 100 || typeof dimension.feedback !== 'string' || !dimension.feedback.trim()) {
      throw new Error('评分结果内容无效，请重新评分。');
    }
  }
  if (![value.strengths, value.improvements].every(list => list.every(item => typeof item === 'string' && item.trim()))) {
    throw new Error('评分结果内容无效，请重新评分。');
  }
  return value;
}

module.exports = { buildQuestionRequest, buildEvaluationRequest, parseEvaluation };
