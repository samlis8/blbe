// Decides whether transcribed interviewer speech reads like a finished question.

const CHINESE = /[一-鿿]/;
// Speech-to-text cut the sentence off here; the rest of the question is still coming.
const UNFINISHED_ENDING = /[，,、：:；]$/;

// Complete even without a question mark.
const ENGLISH_PATTERNS = [
  /tell me about a time/i,
  /give me an example/i,
  /describe a (situation|time|project|challenge)/i,
  /walk me through/i,
  /can you (tell|describe|explain|share)/i,
  /what (was|were|is|are) your/i,
  /how (did|do|would) you/i,
  /why (did|do|are|should)/i,
  /what (did|do|would) you/i,
  /tell me about yourself/i,
  // Spoken self-introduction requests may use "introduction" and ASR may omit the r.
  /\bintroduce\s+(yourself|youself)\b/i,
  /\bplease\s+(?:give\s+(?:me|us)\s+)?(?:a\s+)?(?:brief\s+)?introduction\s+(?:about\s+)?(yourself|youself)\b/i,
  /tell me about your/i,
  /what.{1,30}(biggest|greatest|most|hardest|proudest)/i,
  /have you ever/i
];
const ENGLISH_STARTERS = /^(what|how|why|when|where|who|which|tell|describe|explain|can|could|would|should|have|did|do|is|are|was|were)/i;
const ENGLISH_ENDINGS = /(about that|for us|to us|with you|for you|about it|to share|you handle|you approach|your experience|your background)\s*$/i;

// ASR often ends a spoken Mandarin prompt ("请介绍一下你自己") with 。 instead of ？.
const CHINESE_PATTERNS = /(自我介绍|介绍一下|介绍(下|自己)|(?<![他她我])[说讲聊谈]下(?![周次午面个])|设计一个|你.{0,15}的(理解|看法)|讲一下|讲讲|说一下|说说|谈一下|谈谈|聊一下|聊聊|分享一下|描述一下|解释一下|举个例子|[说讲谈聊]一[说讲谈聊]|为什么|怎么|如何|哪些|哪个|哪里|多少|多久|几[年个次种位家天月]|是否|有没有|能不能|可不可以|会不会|是不是|(?<!没)什么|啥|咋)|[吗呢][。！]?$/;

// Clauses said to run the meeting rather than to hear the candidate answer. Each is tested
// against one whole clause, so "你能看到这个方案的问题吗" is still a question.
const SMALL_TALK = [
  /^(喂|你好|您好|哈喽|嗨|嗯+|好|好的|行|ok|okay|hello|hi|hey)$/i,
  /^(喂)?(你)?(那边)?(现在)?(能|可以)?[听看]得?(到|见|清楚|清)(我的|我)?(声音|说话|屏幕|画面|共享|PPT)?了?(吗|嘛|么|没有?)$/,
  /^(你那边|我这边|我)?的?(声音|网络|信号|画面|屏幕)(还|都)?(清楚|清晰|正常|可以|好|卡|稳定)?(吗|嘛|么|不卡)$/,
  /^(你)?[听看]?(明白|清楚|懂)了?(吗|嘛|么|没有?)$/,
  /^(你)?(准备好了|现在方便|方便|可以开始了|我们可以开始了)(吗|嘛|么)?$/,
  /(后面|稍后|待会儿?|一会儿?|之后)(我们)?再(聊|说|讲|问|讨论)(吧|哈)?$/,
  /^(是吗|对吗|真的吗|是这样吗|对不对|是不是)$/,
  /(什么|哪|怎么|随便).{0,10}(都可以|都行|都没问题)$/,
  /(问题|疑问).{0,8}(随时|直接)(问|提|打断)/,
  /^(hi|hello|hey)?\s*(can|could) you (hear|see) (me|us|my screen|it)\b/i,
  /^(is|am) (my|the) (audio|screen|voice|sound) (ok|okay|clear|working)\b/i,
  /^are you ready\b/i,
  /^(right|correct|ok|okay|yeah|really)$/i,
  /come back to (this|that|it) later/i
];
// Tags that only soften a clause ("…对吧", "…中英文都可以"): the clause is judged without
// them, and without the question mark that belonged to the tag.
const TRAILING_TAG = /(对吧|是吧|没错吧|都可以|都行|都没问题|随意|随便)$/;
// "我先介绍一下…" is the interviewer talking, unless they go on to ask the candidate something.
const INTERVIEWER_INTRO = /^(那|好|好的|嗯)?我(先|来|就|再|简单|这边|给你|跟你)*(介绍|讲|说|聊|分享)(一下|下|讲|说|聊)(?<rest>.*)$/;
// Transcripts are joined with newlines, so each one is also a clause boundary.
const CLAUSE = /[^，,。！？!?；;\n]+[，,。！？!?；;\n]*/g;
// Short follow-ups that are complete on their own.
const CHINESE_FOLLOW_UP = /^(为什么|为啥|然后呢|具体呢|具体说说|比如说?|比如呢|怎么说|还有呢|结果呢|原因呢|你怎么看)[？?]$/;

function judgedPart(clause) {
  const core = clause.replace(/[，,。！？!?；;\n]+$/, '').trim();
  if (SMALL_TALK.some((pattern) => pattern.test(core))) return '';
  if (TRAILING_TAG.test(core)) return core.replace(TRAILING_TAG, '');
  const intro = INTERVIEWER_INTRO.exec(core);
  if (intro && !intro.groups.rest.includes('你') && !/[？?]\s*$/.test(clause)) return '';
  return clause;
}

// The part of what they said that the answer should address.
export function questionText(text) {
  return (text.match(CLAUSE) || []).map(judgedPart).join('').trim();
}

export function isLikelyCompleteQuestion(text) {
  const trimmed = (text || '').trim();
  if (UNFINISHED_ENDING.test(trimmed)) return false;
  const content = questionText(trimmed);
  if (CHINESE_FOLLOW_UP.test(content)) return true;
  const chinese = CHINESE.test(content);
  if (content.length < (chinese ? 5 : 12)) return false;
  if (/[?？]$/.test(content)) return true;
  if (chinese) return CHINESE_PATTERNS.test(content);
  if (ENGLISH_PATTERNS.some((pattern) => pattern.test(content))) return true;
  if (ENGLISH_STARTERS.test(content) && content.length > 25) return true;
  return ENGLISH_ENDINGS.test(content);
}

const FILLER_WORDS = /那么|那|嗯|呃|啊|呢|吧|呀|哈|哦|了|请|你/g;

function questionKey(text) {
  return (text || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '').replace(FILLER_WORDS, '');
}

// An interviewer repeating a question: the answer on screen already covers it. Only filler
// words may differ — "优点" vs "缺点" or "再详细说说" is a new question.
export function isSameQuestion(a, b) {
  const key = questionKey(a);
  return key !== '' && key === questionKey(b);
}
