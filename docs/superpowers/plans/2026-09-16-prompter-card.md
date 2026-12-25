# cue 提词卡改版 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 cue 的悬浮面板改成「打开即收听、零交互」的提词卡，控制移到菜单栏，设置改为独立的三页窗口，并删掉用不到的功能。

**Architecture:** main 进程负责收听、回答、菜单栏、快捷键和两个窗口，通过 `preload.js` 暴露的 `window.cue` 和渲染进程通信。面板渲染进程改为 ES Module：`panel-state.js`（纯函数状态机）是面板显示状态的唯一来源，`view.js` 只负责渲染；`auto-answer.js` 负责「何时自动回答」。设置窗口是独立的 ES Module 页面，改动即时保存。

**Tech Stack:** Electron 33（`Tray`、`Menu`、`globalShortcut`、`BrowserWindow`）、原生 JS（ES Module，无打包工具）、`node --test`、lucide 图标路径（沿用 `renderer/icons.js` 的内联方式）、`sharp` CLI（仅用于一次性生成菜单栏 PNG）。

**Spec:** `docs/superpowers/specs/2026-09-16-prompter-card-design.md`（原型：https://claude.ai/artifact/VciDF1bMZk3PsvCJTxeG8b，画板源在 `docs/design/prompter-card/`）

## Global Constraints

- 仓库：`/Users/baichaowei/work/solo-dev/cue`，分支 `zh-cn`。**不要 commit、不要 push**（用户未要求），每个任务结束时 `npm test` 必须全绿。
- Node ≥ 22.12；Electron 33.2.1；不新增 npm 依赖。
- 用户可见文案一律简体中文；代码标识符、注释用英文，注释密度与周边代码一致，不留 TODO/FIXME、不留死代码。
- 界面禁止 emoji 图标，图标用 lucide 路径（线性，`stroke="currentColor"`）。
- 界面布局不写死宽高、不用绝对定位（原型里的卡片宽 560px 是面板最大宽度，用 `max-width`）。
- 渲染进程不往 `window` 上挂自定义对象（`window.cue` 是 preload 契约，除外）。
- 颜色 token 沿用现有：强调色 `#3C83F5`、收听绿 `#22C55E`、出错琥珀 `oklch(0.8 0.14 72)`、玻璃背景 `rgba(20,22,28,0.72)` + `backdrop-filter: blur(40px) saturate(180%)`、描边 `rgba(255,255,255,0.12)`、正文 `rgba(255,255,255,0.92)`、次要文字 `rgba(255,255,255,0.5)`；字体 `-apple-system, 'PingFang SC', 'SF Pro Text', system-ui, sans-serif`。
- 已验证的事实（无需再验证）：Electron 33 下 `<script type="module">` 可从 `file://` 加载（CSP `script-src 'self'`）；注册了 `setDisplayMediaRequestHandler` 后，`getDisplayMedia` 不需要用户点击即可拿到系统声音轨道。
- 删除清单（spec §3.3/§3.4）：`smart`、`onboarded`、`starStories`、`whyCompany`、`whyLeaving`、`workStyle`、`salaryTarget`、`questionsToAsk` 字段；`assist`/`leetcode`/`followup`/`recap`/`ask` 模式；`src/screen.js`；全局快捷键 `⌘↵`、`⌘H`、`⌘⇧X`；旧面板的输入框、按钮行、转写侧栏、引导页、设置浮层。

## 依赖与并行

- Task 1 与 Task 2 互不依赖，可并行。
- Task 3 依赖 Task 1（`MODES` 与 `buildSystem` 新签名）。
- Task 4、Task 5 依赖 Task 2、Task 3（按下文 IPC 契约编写），二者之间互不依赖，可并行。
- Task 6 依赖全部。

## IPC 契约（Task 3 实现，Task 4/5 使用）

`preload.js` 暴露的 `window.cue`：

```js
{
  platform,                                   // process.platform
  settingsGet(),                              // Promise<Settings>
  settingsSet(patch),                         // Promise<Settings>；Base URL 非法时 reject(Error)
  openSettings(),                             // 打开或聚焦设置窗口
  appState(),                                 // Promise<AppState>
  ask({ mode, text }),                        // mode: 'answerThis' | 'say'
  micPcm(arrayBuffer), systemPcm(arrayBuffer),
  reportCaptureError(message),                // 面板采集失败时告诉 main
  setIgnoreMouse(boolean),
  pickProfileDocument(),                      // Promise<{ canceled, fileName?, text?, error? }>
  whisperModels(), whisperModelDownload(id), whisperModelCancel(id), whisperModelDelete(id), whisperModelImport(id),
  appLinkState(), appLinkRevoke(callerId), appLinkConsentRespond(id, allowed),
  permissionsCheck(), permissionsRequest(), permissionsContinue(), quit(),
  openPane(url),
  log(message),
  on(channel, callback)
}
```

`on` 允许的通道与负载：

| 通道 | 负载 |
|---|---|
| `app:state` | `AppState` |
| `capture:state` | `{ active: boolean, mode: string }` |
| `llm:start` | `{ question: string \| null }` |
| `llm:token` | `{ text: string }` |
| `llm:done` | `{}` |
| `llm:error` | `{ message: string }` |
| `transcript` | `{ channel: 'you' \| 'them', text: string, ts: number }` |
| `vad:state` | `{ channel: 'you' \| 'them', speaking: boolean, durationMs?: number }` |
| `stt:status` | `{ provider?: string, status: string }` |
| `answer:now` | `{}` |
| `settings:changed` | `Settings` |
| `applink:consent-request` | `{ id, message, detail, allowLabel }` |
| `whisper:download-progress` | `{ modelId, receivedBytes, totalBytes, percent }` |
| `whisper:models-changed` | `{ modelId }` |

```ts
type AppState = {
  ready: boolean;          // createLLM(settings).ready
  setupMessage: string;    // createLLM(settings).configurationError
  capturing: boolean;
  paused: boolean;
  error: string | null;    // 当前的转写/采集错误，恢复后为 null
  protected: boolean;      // 面板窗口是否开启了防录屏
  startedAt: number | null // 本次收听开始的时间戳
};
```

`Settings` 的字段见 Task 1 的 `DEFAULTS`。

---

### Task 1: 设置模型与回答内容

**Files:**
- Modify: `src/store.js`（`DEFAULTS`）
- Modify: `src/llm.js`（`createLLM` 的模型解析、`maxTokens`、自定义服务商文案）
- Rewrite: `src/prompts.js`
- Modify: `src/interview-context.js`（删除题型识别，`buildInterviewContext(settings)`）
- Modify: `src/applink-state.js`（`smart`、`models` 字段）
- Modify: `main.js`（仅 `runFeature` 与 import，保证能运行；Task 3 会继续改 main.js）
- Delete: `src/screen.js`、`src/context.js`、`test/context.test.js`
- Rewrite: `test/prompts.test.js`
- Modify: `test/llm.test.js`、`test/resume-context.test.js`、`test/applink.test.js`、`test/gemini-model-config.test.js`
- 用户数据：`~/Library/Application Support/cue/cue-data.json`

**Interfaces:**
- Produces: `MODES.answerThis` / `MODES.say`，各有 `buildSystem(contextBlock, { aiRules, answerLength })` 与 `build({ transcript, userText })`；`ANSWER_LENGTHS`；`buildInterviewContext(settings) -> string | null`；`createLLM(settings)` 读取 `settings.models[provider]`（字符串）。

- [ ] **Step 1: 改写 `test/prompts.test.js`（先写失败测试）**

用下面内容整体替换文件：

```js
const test = require('node:test');
const assert = require('node:assert/strict');
const { MODES, ANSWER_LENGTHS } = require('../src/prompts');

const RULES = '- Never use em-dashes.\n- Keep it casual.';

test('only the two interview modes remain', () => {
  assert.deepEqual(Object.keys(MODES).sort(), ['answerThis', 'say']);
});

test('every mode replies in Simplified Chinese by default', () => {
  for (const [name, mode] of Object.entries(MODES)) {
    assert.match(mode.buildSystem(null, {}), /Simplified Chinese/, `${name} should default to Simplified Chinese`);
  }
});

test('every mode asks for key points first, then a speakable paragraph', () => {
  for (const [name, mode] of Object.entries(MODES)) {
    const system = mode.buildSystem(null, {});
    assert.match(system, /starting with "- "/, `${name} should ask for bullet key points`);
    assert.match(system, /\*\*double asterisks\*\*/, `${name} should ask for bold keywords`);
    assert.match(system, /say out loud/, `${name} should ask for a speakable paragraph`);
  }
});

test('answer length follows the setting and falls back to standard', () => {
  assert.match(MODES.say.buildSystem(null, { answerLength: 'short' }), new RegExp(ANSWER_LENGTHS.short));
  assert.match(MODES.say.buildSystem(null, { answerLength: 'detailed' }), new RegExp(ANSWER_LENGTHS.detailed));
  assert.match(MODES.say.buildSystem(null, { answerLength: 'bogus' }), new RegExp(ANSWER_LENGTHS.standard));
  assert.match(ANSWER_LENGTHS.short, /80/);
  assert.match(ANSWER_LENGTHS.standard, /180/);
  assert.match(ANSWER_LENGTHS.detailed, /300/);
});

test('user rules are appended only when present', () => {
  for (const mode of Object.values(MODES)) {
    assert.ok(mode.buildSystem(null, { aiRules: RULES }).includes('USER RULES'));
    assert.ok(!mode.buildSystem(null, { aiRules: '' }).includes('USER RULES'));
    assert.ok(!mode.buildSystem(null, {}).includes('USER RULES'));
  }
});

test('the candidate context block comes first', () => {
  const system = MODES.answerThis.buildSystem('ZZ_CONTEXT_ZZ', {});
  assert.ok(system.startsWith('ZZ_CONTEXT_ZZ'));
});

test('answerThis carries a little recent conversation so a two-part question still makes sense', () => {
  const transcript = [
    { channel: 'them', text: '你之前做过哪些项目？' },
    { channel: 'you', text: '做过支付和风控。' }
  ];
  const text = MODES.answerThis.build({ transcript, userText: '挑一个讲讲。' });
  assert.match(text, /你之前做过哪些项目/);
  assert.match(text, /"挑一个讲讲。"/);
  assert.ok(!MODES.answerThis.build({ transcript: [], userText: 'Why?' }).includes('Recent conversation'));
});

test('say works from the conversation so far', () => {
  const text = MODES.say.build({ transcript: [{ channel: 'them', text: '聊聊你的离职原因' }], userText: '' });
  assert.match(text, /Them: 聊聊你的离职原因/);
  assert.match(MODES.say.build({ transcript: [], userText: '' }), /listening has not picked up anything yet/);
});
```

- [ ] **Step 2: 运行确认失败**

Run: `node --test test/prompts.test.js`
Expected: FAIL（`ANSWER_LENGTHS` 未导出、模式数量不对等）

- [ ] **Step 3: 重写 `src/prompts.js`**

```js
// prompts.js — the two answer modes cue uses during an interview.
// ctx = { transcript, userText }; options = { aiRules, answerLength }.
// main.js prepends the candidate context block (resume, JD, notes).

const { appendAiRules } = require('./profile-context');

const ANSWER_LENGTHS = {
  short: 'about 80 Chinese characters, roughly 20 seconds when spoken',
  standard: 'about 180 Chinese characters, roughly 45 seconds when spoken',
  detailed: 'about 300 Chinese characters, roughly 75 seconds when spoken'
};

const LANGUAGE_RULE =
  'Write in Simplified Chinese (简体中文); keep code, identifiers and technical terms in their original form. ' +
  'Exception: words the candidate will say out loud use the language the conversation is held in — if the other side speaks English, draft those lines in English. ';

const QUESTION_GUIDE =
  'Match the question type: behavioral → a real story (situation, task, action, result, with numbers when available); ' +
  'motivation → specific reasons tied to this company and role; experience → the concrete role or project from the background; ' +
  'technical → a clear explanation with one concrete example; compensation → state the target range confidently; ' +
  '"do you have any questions for us" → two thoughtful questions for the interviewer. ' +
  'Never invent facts that contradict the candidate background. ';

const ANSWER_FORMAT =
  'Reply in exactly this shape, with no heading, preamble or quotes:\n' +
  '1) 2 to 3 key points, one per line, each line starting with "- ", with the key words wrapped in **double asterisks**;\n' +
  '2) one blank line;\n' +
  '3) the full answer the candidate can say out loud, as one first-person paragraph. ';

function formatTranscript(turns, limit) {
  const recent = limit ? turns.slice(-limit) : turns;
  return recent.map((t) => (t.channel === 'them' ? 'Them: ' : 'You: ') + t.text).join('\n');
}

function lengthRule(answerLength) {
  return 'Keep the spoken paragraph to ' + (ANSWER_LENGTHS[answerLength] || ANSWER_LENGTHS.standard) + '.';
}

function buildSystemPrompt(role, contextBlock, { aiRules = '', answerLength = 'standard' } = {}) {
  const base = role + LANGUAGE_RULE + QUESTION_GUIDE + ANSWER_FORMAT + lengthRule(answerLength);
  return appendAiRules(contextBlock ? contextBlock + '\n\n' + base : base, aiRules);
}

const MODES = {
  // Auto answer: the question the interviewer just finished asking.
  answerThis: {
    buildSystem(contextBlock, options) {
      return buildSystemPrompt(
        'You are cue, quietly helping a candidate answer ONE interview question they were just asked. ' +
        'Answer only that question; use the recent conversation just to resolve what it refers to ' +
        '(e.g. "that project", or a question asked in two parts). ',
        contextBlock, options);
    },
    build(ctx) {
      // A few recent turns so a follow-up fragment ("pick one and walk me through it") still makes sense.
      const t = formatTranscript(ctx.transcript, 6);
      return (t ? 'Recent conversation:\n' + t + '\n\n' : '') +
        'Answer this specific interview question:\n\n"' + (ctx.userText || '(no question provided)') + '"';
    }
  },

  // "Answer now" with no pending question: what the candidate should say next.
  say: {
    buildSystem(contextBlock, options) {
      return buildSystemPrompt(
        'You are cue, quietly helping a candidate during a live interview. ' +
        '"Them" is the interviewer; "You" is the candidate. Draft what the candidate should say next. ',
        contextBlock, options);
    },
    build(ctx) {
      const t = formatTranscript(ctx.transcript, 16);
      return 'Interview conversation so far:\n' + (t || '(listening has not picked up anything yet)') +
        '\n\nWhat should I say next?';
    }
  }
};

module.exports = { MODES, ANSWER_LENGTHS, formatTranscript };
```

- [ ] **Step 4: 运行确认 prompts 测试通过**

Run: `node --test test/prompts.test.js`
Expected: PASS（8 个）

- [ ] **Step 5: 改 `test/resume-context.test.js`**

1. 第 4 行改为：`const { buildInterviewContext } = require('../src/interview-context');`
2. 删除从 `// ── detectCategory` 那一行（第 37 行）到文件末尾的全部内容，替换为：

```js
// ── buildInterviewContext ─────────────────────────────────────────────────────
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
```

- [ ] **Step 6: 改 `src/interview-context.js`**

1. 删除文件开头的 `CATEGORY_PATTERNS` 常量与 `detectCategory` 函数（从 `// ── Question category detection` 到 `detectCategory` 函数结束的 `}`）。文件头注释改为：
```js
// interview-context.js
// Builds the candidate context block (resume, target role, notes) that is
// prepended to every answer prompt.
```
2. 把 `buildInterviewContext` 整个函数（含上方 JSDoc）替换为：
```js
/**
 * buildInterviewContext(settings)
 * Returns the candidate context block for the system prompt, or null when the
 * user has not filled in anything.
 */
function buildInterviewContext(settings) {
  const jd = (settings.jobDescription || '').trim();
  const notes = (settings.profileNotes || '').trim();
  const blocks = [];

  const resumeBlock = buildResumeBlock(settings.resumeText || '', 2400);
  if (resumeBlock) blocks.push('=== Your Background ===\n' + resumeBlock);
  if (jd) blocks.push(buildJDBlock(jd, 600));
  if (notes) {
    blocks.push('=== Candidate Notes (reasons for leaving, why this company, salary expectations, stories, questions to ask) ===\n' + clip(notes, 2000));
  }

  if (!blocks.length) return null;
  return blocks.join('\n\n') + (jd ? '\nTailor every answer to highlight fit with the target role above.' : '');
}
```
3. 把 `// ── Context builders by category` 注释改为 `// ── Context builders`。
4. `module.exports` 改为：`module.exports = { buildInterviewContext, buildResumeContext, parseResume };`

Run: `node --test test/resume-context.test.js`
Expected: PASS

- [ ] **Step 7: 改 `src/store.js` 的 `DEFAULTS`**

把 `const DEFAULTS = { ... };` 整个替换为：

```js
const DEFAULTS = {
  provider: 'openrouter',
  sttProvider: 'auto',
  sttLanguage: DEFAULT_STT_LANGUAGE,
  localWhisper: {
    modelId: 'base.en',
    threads: 0
  },
  // Answer the interviewer's finished question without a keypress.
  autoAnswer: true,
  answerLength: 'standard',   // 'short' | 'standard' | 'detailed' — see ANSWER_LENGTHS in prompts.js
  fontSize: 'medium',         // 'small' | 'medium' | 'large' — panel answer text
  baseUrl: '',
  minimaxRegion: 'global_en',
  apiKeys: { openai: '', anthropic: '', gemini: '', deepgram: '', custom: '', ollama: '', groq: '', minimax: '', azure: '', openrouter: '' },
  azureEndpoint: '',
  // Candidate profile, injected into every answer by interview-context.js.
  resumeText: '',
  jobDescription: '',
  profileNotes: '',
  // How the user wants answers written ("口语一点", "少用术语"). Applied to every answer.
  aiRules: '',
  // Panel position, remembered after the user drags it.
  windowX: null,
  windowY: null,
  // One answer model per provider.
  models: {
    openai: 'gpt-4o-mini',
    anthropic: 'claude-3-5-haiku-latest',
    // Kept in sync with CURRENT_GEMINI_DEFAULT in src/llm.js — gemini-2.0-flash
    // (the previous default here) was retired by Google on 2026-03-03 and 404s
    // on every request. gemini-2.5-flash is current and free-tier available.
    gemini: 'gemini-2.5-flash',
    custom: '',
    ollama: 'llama3.2',
    groq: 'llama-3.1-8b-instant',
    minimax: 'MiniMax-M2.7',
    azure: 'gpt-4o-mini',
    // Verified on OpenRouter 2026-09-16: fast, image-capable, no region block from China.
    openrouter: 'qwen/qwen3.8-flash'
  }
};
```

同时把文件第 10–12 行关于 `MAX_AI_RULES_CHARS` 的注释保留不动。

- [ ] **Step 8: 改 `test/gemini-model-config.test.js` 的最后一个测试**

```js
test('store.js default Gemini model matches the shared current default', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src/store.js'), 'utf8');
  const match = /gemini:\s*'([^']+)'/.exec(source);
  assert.ok(match, 'could not find the gemini default model in store.js');
  assert.equal(match[1], CURRENT_GEMINI_DEFAULT);
});
```

- [ ] **Step 9: 改 `src/llm.js` 的 `createLLM`**

把：
```js
  const tier = settings.smart ? 'smart' : 'fast';
  const models = settings.models || {};
  let model = (models[provider] || {})[tier];
  if (provider === 'gemini' && DEAD_GEMINI_MODEL_RE.test(model || '')) {
    model = CURRENT_GEMINI_DEFAULT;
  }
  if (!model) model = DEFAULT_MODELS[provider] || '';
```
替换为：
```js
  const configuredModel = (settings.models || {})[provider];
  let model = typeof configuredModel === 'string' ? configuredModel.trim() : '';
  if (provider === 'gemini' && DEAD_GEMINI_MODEL_RE.test(model)) {
    model = CURRENT_GEMINI_DEFAULT;
  }
  if (!model) model = DEFAULT_MODELS[provider] || '';
```
把 `configurationError = '请为自定义服务商设置快速模型或深度模型。';` 改为 `configurationError = '请为自定义服务商填写回答模型。';`
把 `const maxTokens = settings.smart ? 1400 : 700;` 改为：
```js
  // Enough for the key points plus a "detailed" (~300 字) spoken paragraph.
  const maxTokens = 900;
```

- [ ] **Step 10: 改 `test/llm.test.js`**

逐处替换（行号以当前文件为准）：
- 第 38、83、259 行的 `smart: false,` 删除；第 287 行的 `smart: true` 删除（连同前一行末尾多余的逗号）。
- 第 41 行 → `models: { custom: 'openclaw/default' },`
- 第 86 行 → `models: { openai: 'gpt-4o-mini' }`
- 第 104 行 → `models: { custom: '' }`
- 第 108 行断言 → `assert.match(llm.configurationError, /填写回答模型/);`
- 第 112 行 → `const llm = createLLM({ provider: 'openrouter', apiKeys: { openrouter: 'or-key' }, models: {} });`
- `minimaxSettings` 改为：
```js
function minimaxSettings(overrides) {
  return Object.assign({
    provider: 'minimax',
    apiKeys: { minimax: 'test-key' },
    models: { minimax: 'MiniMax-M3' }
  }, overrides || {});
}

test('uses the configured MiniMax model and reports readiness', () => {
  const llm = createLLM(minimaxSettings());
  assert.equal(llm.provider, 'minimax');
  assert.equal(llm.model, 'MiniMax-M3');
  assert.equal(llm.ready, true);
  assert.equal(createLLM(minimaxSettings({ models: {} })).model, 'MiniMax-M2.7');
});
```
（替换原来的 `selects the MiniMax model for the active tier and reports readiness` 测试）
- 第 272、279、286、294 行的 `models: { gemini: { fast: 'X', smart: 'Y' } }` 分别改为 `models: { gemini: 'X' }`（X 取原 `fast` 的值）。

Run: `node --test test/llm.test.js`
Expected: PASS

- [ ] **Step 11: 改 `src/applink-state.js` 与 `test/applink.test.js`**

`src/applink-state.js`：删除 `smart: !!settings.smart,` 这一行；`models: ...` 那一行改为：
```js
    model: (settings.models && settings.models[settings.provider]) || null,
```
`test/applink.test.js`：
- `SETTINGS` 里删除 `smart: true,`；`models` 改为 `models: { openai: 'gpt-4o-mini' },`
- `shortcuts` 两处（snapshot 默认值和断言）改为 `{ pause: true, panel: true, answer: false }`
- `assert.deepEqual(state.models, ...)` 改为 `assert.equal(state.model, 'gpt-4o-mini');`

Run: `node --test test/applink.test.js`
Expected: PASS

- [ ] **Step 12: 删除截屏与未接入的 context 模块**

```bash
git rm -q src/screen.js src/context.js test/context.test.js
```

- [ ] **Step 13: 让 `main.js` 适配（最小改动，Task 3 会继续改）**

1. 删除第 5 行 `const { captureScreenshot } = require('./src/screen');`
2. 第 13 行改为 `const { buildInterviewContext } = require('./src/interview-context');`
3. `runFeature` 整个函数替换为：
```js
async function runFeature(mode, userText) {
  if (state.busy) return;
  const def = MODES[mode];
  if (!def) return;
  state.busy = true;
  let streamSettled = false; // drop stray tokens from a stream we've already abandoned
  try {
    const settings = store.getSettings();
    const llm = createLLM(settings);
    send('llm:start', { question: mode === 'answerThis' ? (userText || '') : null });

    if (!llm.ready) {
      send('llm:error', { message: llm.configurationError || '请先在设置里连接 AI。' });
      return;
    }

    const system = def.buildSystem(buildInterviewContext(settings), {
      aiRules: settings.aiRules || '',
      answerLength: settings.answerLength
    });
    const built = def.build({ transcript, userText: userText || '' });

    // Watchdog: a provider that stalls mid-stream would otherwise hang the await forever,
    // leaving state.busy = true and wedging every later question until an app restart.
    let watchdog = null;
    let rearm = () => {};
    const stalled = new Promise((_res, reject) => {
      rearm = () => {
        clearTimeout(watchdog);
        watchdog = setTimeout(() => reject(new Error('模型没有响应（已超时），请重试。')), STREAM_INACTIVITY_MS);
      };
      rearm();
    });
    try {
      await Promise.race([
        llm.stream({
          system,
          turns: [{ role: 'user', text: built }],
          onToken: (t) => { if (streamSettled) return; rearm(); send('llm:token', { text: t }); }
        }),
        stalled
      ]);
    } finally {
      streamSettled = true;
      clearTimeout(watchdog);
    }
    send('llm:done', {});
  } catch (e) {
    recordEvent({ level: 'error', event: 'llm_failed', msg: e && e.message ? e.message : String(e), frame: 'runFeature', context: { mode, provider: store.getSettings().provider } });
    send('llm:error', { message: e && e.message ? e.message : String(e) });
  } finally {
    streamSettled = true;
    state.busy = false;
  }
}
```
4. `registerShortcuts` 暂时改为只注册现有的两个仍有效的动作（Task 3 会重写）：
```js
function registerShortcuts() {
  shortcutState.say = globalShortcut.register('CommandOrControl+Shift+Return', () => runFeature('say', ''));
  shortcutState.hide = globalShortcut.register('CommandOrControl+Shift+/', () => send('hide:toggle', {}));
  for (const [name, wasRegistered] of Object.entries(shortcutState)) {
    if (!wasRegistered) {
      recordEvent({ level: 'warn', event: 'shortcut_unavailable', msg: 'another application holds the ' + name + ' shortcut', frame: 'registerShortcuts', context: { shortcut: name } });
    }
  }
}
```
并把第 37 行改为 `const shortcutState = { say: false, hide: false };`

Run: `node --check main.js`
Expected: 无输出

- [ ] **Step 14: 一次性修正用户数据文件（先确保 cue 已退出）**

```bash
pkill -f "/Applications/cue.app/Contents/MacOS/cue"; sleep 1
node -e '
const fs = require("fs");
const f = process.env.HOME + "/Library/Application Support/cue/cue-data.json";
const d = JSON.parse(fs.readFileSync(f, "utf8"));
for (const [k, v] of Object.entries(d.models || {})) if (v && typeof v === "object") d.models[k] = v.fast || "";
for (const k of ["smart", "onboarded", "starStories", "whyCompany", "whyLeaving", "workStyle", "salaryTarget", "questionsToAsk"]) delete d[k];
if (d.localWhisper) delete d.localWhisper.language;
d.profileNotes = d.profileNotes || "";
fs.writeFileSync(f, JSON.stringify(d, null, 2));
console.log("models", JSON.stringify(d.models));'
```
Expected: 打印出的 `models` 每个值都是字符串，`openrouter` 为 `qwen/qwen3.8-flash`。

- [ ] **Step 15: 全量测试**

Run: `npm test`
Expected: 全部 PASS，0 fail

---

### Task 2: 面板纯逻辑模块（ES Module）

**Files:**
- Create: `renderer/package.json`
- Create: `renderer/panel/markdown.js`、`renderer/panel/panel-state.js`、`renderer/panel/auto-answer.js`
- Move: `renderer/question-detect.js` → `renderer/panel/question-detect.js`（改为 ES Module）
- Create: `test/panel-markdown.test.js`、`test/panel-state.test.js`、`test/auto-answer.test.js`
- Modify: `test/question-detect.test.js`

**Interfaces:**
- Produces:
  - `renderMarkdown(text: string): string`（安全 HTML）
  - `isLikelyCompleteQuestion(text): boolean`
  - `initialState(): PanelState`、`reduce(state, event): PanelState`、`selectView(state): PanelView`、`formatElapsed(ms): string`、`MAX_ITEMS = 20`、`SILENT_AFTER_MS = 20000`
  - `createAutoAnswer({ isQuestion, ask, setTimer?, clearTimer? })` → `{ onThemTranscript(text), onYouSpeechEnd(durationMs), onAnswerStart(), onAnswerEnd(), answerNow(), setEnabled(boolean), reset() }`、`QUESTION_PAUSE_MS = 1500`、`USER_ANSWERING_MS = 2000`

- [ ] **Step 1: 让 `renderer/` 下的 `.js` 在 Node 测试里按 ES Module 解析**

Create `renderer/package.json`：
```json
{
  "type": "module"
}
```

- [ ] **Step 2: 写失败测试 `test/panel-markdown.test.js`**

```js
const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../renderer/panel/markdown.js');

test('renders key-point bullets with bold keywords, then the paragraph', async () => {
  const { renderMarkdown } = await load();
  const html = renderMarkdown('- 想做**更大规模**的系统\n- **方向调整**\n\n我在上一家公司做了三年支付。');
  assert.equal(html, '<ul><li>想做<strong>更大规模</strong>的系统</li><li><strong>方向调整</strong></li></ul><p>我在上一家公司做了三年支付。</p>');
});

test('accepts the bullet glyphs models tend to use', async () => {
  const { renderMarkdown } = await load();
  assert.equal(renderMarkdown('• 一\n* 二'), '<ul><li>一</li><li>二</li></ul>');
});

test('leaves an unfinished bold marker alone while streaming', async () => {
  const { renderMarkdown } = await load();
  assert.equal(renderMarkdown('- 想做**更大'), '<ul><li>想做**更大</li></ul>');
});

test('escapes HTML from the model', async () => {
  const { renderMarkdown } = await load();
  assert.equal(renderMarkdown('<img src=x onerror=alert(1)>'), '<p>&lt;img src=x onerror=alert(1)&gt;</p>');
});

test('keeps fenced code', async () => {
  const { renderMarkdown } = await load();
  assert.equal(renderMarkdown('```\na < b\n```'), '<pre><code>a &lt; b\n</code></pre>');
});
```

- [ ] **Step 3: 运行确认失败**

Run: `node --test test/panel-markdown.test.js`
Expected: FAIL（找不到模块）

- [ ] **Step 4: 实现 `renderer/panel/markdown.js`**

```js
// Minimal, safe Markdown for answers: fenced code, bullets, inline code, bold, paragraphs.

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const BULLET = /^\s*[-*•]\s+/;

function escapeHtml(s) {
  return s.replace(/[&<>"]/g, (c) => ESCAPES[c]);
}

function inline(s) {
  return escapeHtml(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
}

export function renderMarkdown(text) {
  let html = '';
  let inCode = false;
  let inList = false;
  let paragraph = [];
  const flushParagraph = () => {
    if (paragraph.length) { html += '<p>' + inline(paragraph.join(' ')) + '</p>'; paragraph = []; }
  };
  const closeList = () => {
    if (inList) { html += '</ul>'; inList = false; }
  };

  for (const line of text.split('\n')) {
    if (/^```/.test(line.trim())) {
      if (inCode) { html += '</code></pre>'; inCode = false; }
      else { flushParagraph(); closeList(); html += '<pre><code>'; inCode = true; }
      continue;
    }
    if (inCode) { html += escapeHtml(line) + '\n'; continue; }
    if (BULLET.test(line)) {
      flushParagraph();
      if (!inList) { html += '<ul>'; inList = true; }
      html += '<li>' + inline(line.replace(BULLET, '')) + '</li>';
      continue;
    }
    if (!line.trim()) { flushParagraph(); closeList(); continue; }
    closeList();
    paragraph.push(line.trim());
  }
  flushParagraph();
  closeList();
  if (inCode) html += '</code></pre>';
  return html;
}
```

Run: `node --test test/panel-markdown.test.js`
Expected: PASS

- [ ] **Step 5: 把 `question-detect.js` 改为 ES Module 并移入 `renderer/panel/`**

```bash
git mv renderer/question-detect.js renderer/panel/question-detect.js
```
把文件第 1–3 行改为：
```js
// Decides whether transcribed interviewer speech reads like a finished question.
```
删除包裹用的 `(function () {` 与结尾的 `})();`，删除 `window.CUE_QUESTION = { isLikelyCompleteQuestion, questionConfidence };`，并删除 `questionConfidence` 函数（新面板不再有输入框高亮），把 `function isLikelyCompleteQuestion` 改为 `export function isLikelyCompleteQuestion`。去掉缩进后，文件内容应为：
```js
// Decides whether transcribed interviewer speech reads like a finished question.

const CHINESE = /[一-鿿]/;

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
  /tell me about your/i,
  /what.{1,30}(biggest|greatest|most|hardest|proudest)/i,
  /have you ever/i
];
const ENGLISH_STARTERS = /^(what|how|why|when|where|who|which|tell|describe|explain|can|could|would|should|have|did|do|is|are|was|were)/i;
const ENGLISH_ENDINGS = /(about that|for us|to us|with you|for you|about it|to share|you handle|you approach|your experience|your background)\s*$/i;

// ASR often ends a spoken Mandarin prompt ("请介绍一下你自己") with 。 instead of ？.
const CHINESE_PATTERNS = /(介绍一下|讲一下|讲讲|说一下|说说|谈一下|谈谈|聊一下|聊聊|分享一下|描述一下|解释一下|举个例子|为什么|怎么|如何|哪些|哪个|哪里|多少|多久|是否|有没有|能不能|可不可以|会不会|是不是|(?<!没)什么)|[吗呢][。！]?$/;

export function isLikelyCompleteQuestion(text) {
  const trimmed = (text || '').trim();
  const chinese = CHINESE.test(trimmed);
  if (trimmed.length < (chinese ? 5 : 12)) return false;
  if (/[?？]$/.test(trimmed)) return true;
  if (chinese) return CHINESE_PATTERNS.test(trimmed);
  if (ENGLISH_PATTERNS.some((pattern) => pattern.test(trimmed))) return true;
  if (ENGLISH_STARTERS.test(trimmed) && trimmed.length > 25) return true;
  return ENGLISH_ENDINGS.test(trimmed);
}
```

用下面内容整体替换 `test/question-detect.test.js`：
```js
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

test('keeps the English behaviour', async () => {
  const { isLikelyCompleteQuestion } = await load();
  assert.equal(isLikelyCompleteQuestion('Tell me about a time you failed'), true);
  assert.equal(isLikelyCompleteQuestion('Okay, sounds good.'), false);
  assert.equal(isLikelyCompleteQuestion('Why?'), false);
});
```

Run: `node --test test/question-detect.test.js`
Expected: PASS

- [ ] **Step 6: 写失败测试 `test/panel-state.test.js`**

```js
const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../renderer/panel/panel-state.js');

const LISTENING = { ready: true, setupMessage: '', capturing: true, paused: false, error: null, protected: true, startedAt: 1000 };

async function listening() {
  const m = await load();
  return { m, state: m.reduce(m.initialState(), { type: 'appState', appState: LISTENING }) };
}

test('an unconfigured app shows the setup card', async () => {
  const m = await load();
  const state = m.reduce(m.initialState(), { type: 'appState', appState: { ...LISTENING, ready: false, capturing: false, setupMessage: '还没填写 OpenRouter 的 API 密钥。' } });
  const view = m.selectView(state);
  assert.equal(view.mode, 'setup');
  assert.equal(view.statusLabel, '未开始');
  assert.equal(view.tone, 'idle');
});

test('listening with nothing heard yet is idle, then silent after 20 seconds', async () => {
  const { m, state } = await listening();
  assert.equal(m.selectView(m.reduce(state, { type: 'tick', now: 1000 + 19999 })).mode, 'idle');
  const silent = m.reduce(state, { type: 'tick', now: 1000 + m.SILENT_AFTER_MS });
  assert.equal(m.selectView(silent).mode, 'silent');
  const heard = m.reduce(silent, { type: 'vad', channel: 'them', speaking: true });
  assert.equal(m.selectView(heard).mode, 'speaking');
  assert.equal(m.selectView(m.reduce(heard, { type: 'vad', channel: 'them', speaking: false })).mode, 'idle');
});

test('my own voice does not count as hearing the other side', async () => {
  const { m, state } = await listening();
  const next = m.reduce(m.reduce(state, { type: 'vad', channel: 'you', speaking: true }), { type: 'tick', now: 1000 + m.SILENT_AFTER_MS });
  assert.equal(m.selectView(next).mode, 'silent');
});

test('a new listening session resets what was heard', async () => {
  const { m, state } = await listening();
  const heard = m.reduce(state, { type: 'transcript', channel: 'them' });
  const restarted = m.reduce(heard, { type: 'appState', appState: { ...LISTENING, startedAt: 50000 } });
  assert.equal(m.selectView(m.reduce(restarted, { type: 'tick', now: 50000 + m.SILENT_AFTER_MS })).mode, 'silent');
});

test('answers stream into the newest item and history is capped', async () => {
  const { m, state } = await listening();
  let s = state;
  for (let i = 0; i < m.MAX_ITEMS + 2; i++) {
    s = m.reduce(s, { type: 'llmStart', id: i, question: `问题 ${i}` });
    s = m.reduce(s, { type: 'llmToken', text: '- 要点' });
    s = m.reduce(s, { type: 'llmToken', text: '\n\n回答' });
    s = m.reduce(s, { type: 'llmDone' });
  }
  assert.equal(s.items.length, m.MAX_ITEMS);
  assert.equal(s.items[0].question, '问题 2');
  assert.deepEqual(s.items.at(-1), { id: m.MAX_ITEMS + 1, question: `问题 ${m.MAX_ITEMS + 1}`, raw: '- 要点\n\n回答', status: 'done', error: null });
});

test('streaming shows the answering state with the live tone', async () => {
  const { m, state } = await listening();
  const view = m.selectView(m.reduce(state, { type: 'llmStart', id: 1, question: null }));
  assert.equal(view.mode, 'answering');
  assert.equal(view.tone, 'live');
});

test('an answer error lands on the streaming item, or a new one when none is streaming', async () => {
  const { m, state } = await listening();
  const failed = m.reduce(m.reduce(state, { type: 'llmStart', id: 1, question: 'q' }), { type: 'llmError', message: '模型没有响应' });
  assert.equal(failed.items[0].status, 'error');
  assert.equal(failed.items[0].error, '模型没有响应');
  const orphan = m.reduce(state, { type: 'llmError', message: '还没连接 AI' });
  assert.equal(orphan.items.length, 1);
  assert.equal(orphan.items[0].error, '还没连接 AI');
});

test('pause and transcription errors change the status line', async () => {
  const { m, state } = await listening();
  const paused = m.selectView(m.reduce(state, { type: 'appState', appState: { ...LISTENING, capturing: false, paused: true } }));
  assert.equal(paused.mode, 'paused');
  assert.equal(paused.statusLabel, '已暂停');
  assert.equal(paused.tone, 'paused');
  const broken = m.selectView(m.reduce(state, { type: 'appState', appState: { ...LISTENING, error: 'OpenRouter 转写出错' } }));
  assert.equal(broken.mode, 'error');
  assert.equal(broken.statusLabel, '转写中断');
  assert.equal(broken.tone, 'error');
  assert.equal(broken.errorMessage, 'OpenRouter 转写出错');
});

test('status label, elapsed time and stealth badge while listening', async () => {
  const { m, state } = await listening();
  const view = m.selectView(m.reduce(state, { type: 'tick', now: 1000 + 754000 }));
  assert.equal(view.statusLabel, '收听中');
  assert.equal(view.elapsed, '12:34');
  assert.equal(view.showStealth, true);
  const speaking = m.selectView(m.reduce(state, { type: 'vad', channel: 'them', speaking: true }));
  assert.equal(speaking.statusLabel, '对方正在说话');
  assert.equal(speaking.showWave, true);
  const loading = m.selectView(m.reduce(state, { type: 'sttStatus', status: 'loading' }));
  assert.equal(loading.statusLabel, '正在加载本地模型');
});

test('formatElapsed pads minutes and adds hours past one hour', async () => {
  const { formatElapsed } = await load();
  assert.equal(formatElapsed(0), '00:00');
  assert.equal(formatElapsed(65000), '01:05');
  assert.equal(formatElapsed(3723000), '1:02:03');
});

test('consent requests are shown until answered and font size follows settings', async () => {
  const { m, state } = await listening();
  const asked = m.reduce(state, { type: 'consent', request: { id: 'c1', message: 'm', detail: 'd', allowLabel: '允许' } });
  assert.equal(asked.consent.id, 'c1');
  assert.equal(m.reduce(asked, { type: 'consentDone' }).consent, null);
  assert.equal(m.reduce(state, { type: 'settings', settings: { fontSize: 'large' } }).fontSize, 'large');
});
```

- [ ] **Step 7: 运行确认失败**

Run: `node --test test/panel-state.test.js`
Expected: FAIL（找不到模块）

- [ ] **Step 8: 实现 `renderer/panel/panel-state.js`**

```js
// The panel's single source of display state: every change goes through reduce().

export const MAX_ITEMS = 20;
export const SILENT_AFTER_MS = 20000;

export function initialState() {
  return {
    ready: true,
    setupMessage: '',
    capturing: false,
    paused: false,
    error: null,
    protected: false,
    startedAt: null,
    now: 0,
    themSpeaking: false,
    heardThem: false,
    loadingLocal: false,
    items: [],          // { id, question, raw, status: 'streaming' | 'done' | 'error', error }
    consent: null,      // { id, message, detail, allowLabel }
    fontSize: 'medium'
  };
}

function updateLastStreaming(items, update) {
  const index = items.findLastIndex((item) => item.status === 'streaming');
  if (index === -1) return null;
  const next = items.slice();
  next[index] = update(items[index]);
  return next;
}

const REDUCERS = {
  appState(state, { appState }) {
    const newSession = appState.startedAt !== state.startedAt;
    return {
      ...state,
      ready: appState.ready,
      setupMessage: appState.setupMessage,
      capturing: appState.capturing,
      paused: appState.paused,
      error: appState.error,
      protected: appState.protected,
      startedAt: appState.startedAt,
      heardThem: newSession ? false : state.heardThem,
      themSpeaking: appState.capturing ? state.themSpeaking : false
    };
  },
  settings: (state, { settings }) => ({ ...state, fontSize: settings.fontSize || 'medium' }),
  tick: (state, { now }) => ({ ...state, now }),
  vad(state, { channel, speaking }) {
    if (channel !== 'them') return state;
    return { ...state, themSpeaking: speaking, heardThem: state.heardThem || speaking };
  },
  transcript: (state, { channel }) => (channel === 'them' ? { ...state, heardThem: true } : state),
  sttStatus: (state, { status }) => ({ ...state, loadingLocal: status === 'loading' }),
  llmStart(state, { id, question }) {
    const items = [...state.items, { id, question: question || null, raw: '', status: 'streaming', error: null }];
    return { ...state, items: items.slice(-MAX_ITEMS) };
  },
  llmToken(state, { text }) {
    const items = updateLastStreaming(state.items, (item) => ({ ...item, raw: item.raw + text }));
    return items ? { ...state, items } : state;
  },
  llmDone(state) {
    const items = updateLastStreaming(state.items, (item) => ({ ...item, status: 'done' }));
    return items ? { ...state, items } : state;
  },
  llmError(state, { message, id }) {
    const items = updateLastStreaming(state.items, (item) => ({ ...item, status: 'error', error: message }));
    if (items) return { ...state, items };
    const orphan = { id: id ?? `error-${state.items.length}`, question: null, raw: '', status: 'error', error: message };
    return { ...state, items: [...state.items, orphan].slice(-MAX_ITEMS) };
  },
  consent: (state, { request }) => ({ ...state, consent: request }),
  consentDone: (state) => ({ ...state, consent: null })
};

export function reduce(state, event) {
  const reducer = REDUCERS[event.type];
  return reducer ? reducer(state, event) : state;
}

export function formatElapsed(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = String(Math.floor((total % 3600) / 60)).padStart(2, '0');
  const seconds = String(total % 60).padStart(2, '0');
  return hours ? `${hours}:${minutes}:${seconds}` : `${minutes}:${seconds}`;
}

function isSilent(state) {
  return state.capturing && !state.heardThem && state.startedAt !== null && state.now - state.startedAt >= SILENT_AFTER_MS;
}

function panelMode(state) {
  if (!state.ready) return 'setup';
  if (state.paused) return 'paused';
  if (state.error) return 'error';
  if (state.items.some((item) => item.status === 'streaming')) return 'answering';
  if (state.themSpeaking) return 'speaking';
  if (isSilent(state)) return 'silent';
  return 'idle';
}

function statusLine(state, mode) {
  if (mode === 'setup') return { statusLabel: '未开始', tone: 'idle' };
  if (mode === 'paused') return { statusLabel: '已暂停', tone: 'paused' };
  if (mode === 'error') return { statusLabel: '转写中断', tone: 'error' };
  if (state.loadingLocal) return { statusLabel: '正在加载本地模型', tone: 'idle' };
  if (!state.capturing) return { statusLabel: '未开始', tone: 'idle' };
  if (state.themSpeaking) return { statusLabel: '对方正在说话', tone: 'live' };
  return { statusLabel: '收听中', tone: 'live' };
}

export function selectView(state) {
  const mode = panelMode(state);
  const { statusLabel, tone } = statusLine(state, mode);
  return {
    mode,
    statusLabel,
    tone,
    showWave: state.capturing && state.themSpeaking && mode !== 'paused',
    elapsed: state.capturing && state.startedAt !== null ? formatElapsed(state.now - state.startedAt) : null,
    showStealth: state.protected,
    errorMessage: state.error,
    setupMessage: state.setupMessage
  };
}
```

Run: `node --test test/panel-state.test.js`
Expected: PASS

- [ ] **Step 9: 写失败测试 `test/auto-answer.test.js`**

```js
const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../renderer/panel/auto-answer.js');

function harness(m, isQuestion = (text) => /[?？]$/.test(text)) {
  const asks = [];
  const timers = [];
  const auto = m.createAutoAnswer({
    isQuestion,
    ask: (payload) => asks.push(payload),
    setTimer: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t; },
    clearTimer: (t) => { if (t) t.cleared = true; }
  });
  const fire = () => { const live = timers.filter((t) => !t.cleared && !t.fired); live.forEach((t) => { t.fired = true; t.fn(); }); };
  return { auto, asks, timers, fire };
}

test('answers a finished question after the pause', async () => {
  const m = await load();
  const { auto, asks, timers, fire } = harness(m);
  auto.onThemTranscript('你为什么');
  auto.onThemTranscript('离职？');
  assert.equal(timers.at(-1).ms, m.QUESTION_PAUSE_MS);
  assert.equal(timers.filter((t) => !t.cleared).length, 1, 'each new fragment restarts the pause');
  fire();
  assert.deepEqual(asks, [{ mode: 'answerThis', text: '你为什么 离职？' }]);
});

test('does nothing for a statement or when disabled', async () => {
  const m = await load();
  const { auto, asks, fire } = harness(m);
  auto.onThemTranscript('好的，我们继续。');
  fire();
  auto.setEnabled(false);
  auto.onThemTranscript('那你为什么离职？');
  fire();
  assert.deepEqual(asks, []);
});

test('a question that arrives mid-answer is answered right after', async () => {
  const m = await load();
  const { auto, asks, fire } = harness(m);
  auto.onAnswerStart();
  auto.onThemTranscript('说说你的项目？');
  fire();
  assert.deepEqual(asks, []);
  auto.onAnswerEnd();
  assert.deepEqual(asks, [{ mode: 'answerThis', text: '说说你的项目？' }]);
});

test('my own long reply clears the pending question', async () => {
  const m = await load();
  const { auto, asks, fire } = harness(m);
  auto.setEnabled(false);
  auto.onThemTranscript('你为什么离职？');
  fire();
  auto.onYouSpeechEnd(m.USER_ANSWERING_MS - 1);
  auto.answerNow();
  assert.deepEqual(asks.at(-1), { mode: 'answerThis', text: '你为什么离职？' });
  auto.onThemTranscript('还有别的原因吗？');
  auto.onYouSpeechEnd(m.USER_ANSWERING_MS);
  auto.answerNow();
  assert.deepEqual(asks.at(-1), { mode: 'say', text: '' });
});

test('answer now uses the pending question, or asks what to say next', async () => {
  const m = await load();
  const { auto, asks, timers } = harness(m, () => false);
  auto.answerNow();
  auto.onThemTranscript('嗯，接下来');
  auto.answerNow();
  assert.deepEqual(asks, [{ mode: 'say', text: '' }, { mode: 'answerThis', text: '嗯，接下来' }]);
  assert.ok(timers.every((t) => t.cleared), 'answer now cancels the pause timer');
  auto.onAnswerStart();
  auto.answerNow();
  assert.equal(asks.length, 2, 'ignored while an answer is streaming');
});

test('reset drops everything pending', async () => {
  const m = await load();
  const { auto, asks, fire } = harness(m);
  auto.onThemTranscript('你为什么离职？');
  auto.reset();
  fire();
  auto.answerNow();
  assert.deepEqual(asks, [{ mode: 'say', text: '' }]);
});
```

- [ ] **Step 10: 运行确认失败**

Run: `node --test test/auto-answer.test.js`
Expected: FAIL（找不到模块）

- [ ] **Step 11: 实现 `renderer/panel/auto-answer.js`**

```js
// Decides when to answer: after the interviewer pauses on a finished question.

export const QUESTION_PAUSE_MS = 1500;
export const USER_ANSWERING_MS = 2000;

export function createAutoAnswer({ isQuestion, ask, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let question = '';
  let timer = null;
  let busy = false;
  let pending = false;
  let enabled = true;

  function cancelTimer() {
    clearTimer(timer);
    timer = null;
  }

  function answerQuestion() {
    const text = question;
    question = '';
    pending = false;
    cancelTimer();
    ask({ mode: 'answerThis', text });
  }

  function onPause() {
    timer = null;
    if (!enabled || !isQuestion(question)) return;
    if (busy) pending = true;
    else answerQuestion();
  }

  return {
    onThemTranscript(text) {
      question = question ? question + ' ' + text : text;
      cancelTimer();
      timer = setTimer(onPause, QUESTION_PAUSE_MS);
    },
    // A long stretch of my own speech means I am already answering.
    onYouSpeechEnd(durationMs) {
      if (durationMs < USER_ANSWERING_MS) return;
      question = '';
      pending = false;
      cancelTimer();
    },
    onAnswerStart() {
      busy = true;
    },
    onAnswerEnd() {
      busy = false;
      if (pending && enabled && isQuestion(question)) answerQuestion();
      pending = false;
    },
    answerNow() {
      if (busy) return;
      if (question.trim()) answerQuestion();
      else ask({ mode: 'say', text: '' });
    },
    setEnabled(value) {
      enabled = value;
    },
    reset() {
      question = '';
      pending = false;
      cancelTimer();
    }
  };
}
```

Run: `node --test test/auto-answer.test.js`
Expected: PASS

- [ ] **Step 12: 全量测试**

Run: `npm test`
Expected: 全部 PASS（`renderer/renderer.js` 此时仍引用 `question-detect.js` 的旧位置，但它会在 Task 4 被删除，本任务不需要改它）

---

### Task 3: main 进程——菜单栏、快捷键、自动收听、设置窗口、IPC

**Files:**
- Create: `src/tray.js`、`test/tray.test.js`
- Create: `assets/tray/*.png`（及 `assets/tray/src/*.svg`）
- Modify: `main.js`、`preload.js`、`electron-builder.cjs`、`test/windows-support.test.js`

**Interfaces:**
- Consumes: Task 1 的 `runFeature(mode, text)`（`mode` 为 `answerThis`/`say`）。
- Produces: 上文「IPC 契约」；`buildTrayMenuTemplate(view, actions)`、`trayIconName(view)`、`statusLabel(view)`、`createTray({ iconDir, platform, actions })`（返回 `{ update(view), destroy() }`），其中 `view = { ready, capturing, paused, error, panelVisible }`；面板页面路径 `renderer/panel/index.html`；设置页面路径 `renderer/settings/index.html`。

- [ ] **Step 1: 生成菜单栏图标**

```bash
mkdir -p assets/tray/src
cd assets/tray/src
RING='<circle cx="12" cy="12" r="9.2" stroke="#000" stroke-width="1.8" fill="none"/>'
PIN='<path d="M12 12 6.5 8.2a6.6 6.6 0 0 1 5.5-2.9V12z" fill="#000"/><path d="M12 12 15.8 6.5a6.6 6.6 0 0 1 2.9 5.5H12z" fill="#000" fill-opacity="0.72"/><path d="M12 12 17.5 15.8a6.6 6.6 0 0 1-5.5 2.9V12z" fill="#000" fill-opacity="0.5"/><path d="M12 12 8.2 17.5a6.6 6.6 0 0 1-2.9-5.5H12z" fill="#000" fill-opacity="0.85"/>'
wrap() { printf '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">%s</svg>' "$1"; }
wrap "$RING$PIN" > listeningTemplate.svg
wrap "$RING<g opacity=\"0.4\">$PIN</g>" > idleTemplate.svg
wrap "$RING<rect x=\"8.6\" y=\"7.5\" width=\"2.4\" height=\"9\" rx=\"0.8\" fill=\"#000\"/><rect x=\"13\" y=\"7.5\" width=\"2.4\" height=\"9\" rx=\"0.8\" fill=\"#000\"/>" > pausedTemplate.svg
wrap "$RING<rect x=\"10.9\" y=\"6.5\" width=\"2.2\" height=\"7.5\" rx=\"1.1\" fill=\"#000\"/><circle cx=\"12\" cy=\"16.9\" r=\"1.4\" fill=\"#000\"/>" > errorTemplate.svg
sed 's/#000/#fff/g' listeningTemplate.svg > listening-win.svg
for c in green:22C55E gray:8A8F98 amber:E9A23B; do n=${c%%:*}; h=${c##*:}; wrap "<circle cx=\"12\" cy=\"12\" r=\"7\" fill=\"#$h\"/>" > dot-$n.svg; done
for f in listeningTemplate idleTemplate pausedTemplate errorTemplate listening-win; do
  sharp --density 432 -i $f.svg -o ../$f.png resize 18 18
  sharp --density 864 -i $f.svg -o ../$f@2x.png resize 36 36
done
for n in green gray amber; do
  sharp --density 432 -i dot-$n.svg -o ../dot-$n.png resize 12 12
  sharp --density 864 -i dot-$n.svg -o ../dot-$n@2x.png resize 24 24
done
cd ../../.. && ls assets/tray
```
Expected: `assets/tray/` 下有 `listeningTemplate.png`、`listeningTemplate@2x.png`、`idleTemplate*.png`、`pausedTemplate*.png`、`errorTemplate*.png`、`listening-win*.png`、`dot-{green,gray,amber}*.png`，以及 `src/` 下的 SVG。

- [ ] **Step 2: 写失败测试 `test/tray.test.js`**

```js
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { buildTrayMenuTemplate, trayIconName, statusLabel } = require('../src/tray');

const ACTIONS = { togglePause() {}, togglePanel() {}, answerNow() {}, openSettings() {}, quit() {} };
const LISTENING = { ready: true, capturing: true, paused: false, error: null, panelVisible: true };
const ICONS = '/icons';

const labels = (template) => template.filter((item) => item.type !== 'separator').map((item) => item.label);

test('menu while listening', () => {
  const template = buildTrayMenuTemplate(LISTENING, ACTIONS, ICONS);
  assert.deepEqual(labels(template), ['收听中', '暂停收听', '隐藏面板', '立即回答', '设置…', '退出 cue']);
  assert.equal(template[0].enabled, false);
  assert.equal(template[0].icon, path.join(ICONS, 'dot-green.png'));
  const byLabel = Object.fromEntries(template.filter((i) => i.label).map((i) => [i.label, i]));
  assert.equal(byLabel['暂停收听'].accelerator, 'CommandOrControl+Shift+P');
  assert.equal(byLabel['隐藏面板'].accelerator, 'CommandOrControl+Shift+/');
  assert.equal(byLabel['立即回答'].accelerator, 'CommandOrControl+Shift+Return');
  assert.equal(byLabel['设置…'].accelerator, 'CommandOrControl+,');
  assert.equal(byLabel['退出 cue'].accelerator, 'CommandOrControl+Q');
  assert.equal(byLabel['设置…'].click, ACTIONS.openSettings);
  assert.equal(byLabel['退出 cue'].click, ACTIONS.quit);
});

test('menu adapts to pause, hidden panel and missing setup', () => {
  const paused = labels(buildTrayMenuTemplate({ ...LISTENING, capturing: false, paused: true, panelVisible: false }, ACTIONS, ICONS));
  assert.deepEqual(paused.slice(0, 3), ['已暂停', '继续收听', '显示面板']);
  const setup = buildTrayMenuTemplate({ ...LISTENING, ready: false, capturing: false }, ACTIONS, ICONS);
  assert.equal(setup[0].label, '还没连接 AI');
  assert.equal(setup.find((i) => i.label === '暂停收听').enabled, false);
  assert.equal(setup.find((i) => i.label === '立即回答').enabled, false);
});

test('status label and icon follow the most important state', () => {
  assert.equal(statusLabel(LISTENING), '收听中');
  assert.equal(statusLabel({ ...LISTENING, error: 'x' }), '出错了');
  assert.equal(statusLabel({ ...LISTENING, capturing: false }), '未开始');
  assert.equal(trayIconName(LISTENING), 'listening');
  assert.equal(trayIconName({ ...LISTENING, error: 'x' }), 'error');
  assert.equal(trayIconName({ ...LISTENING, capturing: false, paused: true }), 'paused');
  assert.equal(trayIconName({ ...LISTENING, capturing: false }), 'idle');
  assert.equal(trayIconName({ ...LISTENING, ready: false, capturing: false }), 'idle');
});
```

- [ ] **Step 3: 运行确认失败**

Run: `node --test test/tray.test.js`
Expected: FAIL（找不到 `../src/tray`）

- [ ] **Step 4: 实现 `src/tray.js`**

```js
// Menu bar (Tray) for cue: every control that used to live on the panel.
// buildTrayMenuTemplate / trayIconName / statusLabel are pure so they can be tested
// without Electron; createTray is the thin Electron adapter.

const path = require('path');

const SHORTCUTS = {
  pause: 'CommandOrControl+Shift+P',
  panel: 'CommandOrControl+Shift+/',
  answer: 'CommandOrControl+Shift+Return'
};

const STATUS = [
  { when: (v) => !v.ready, label: '还没连接 AI', icon: 'idle', dot: 'gray' },
  { when: (v) => !!v.error, label: '出错了', icon: 'error', dot: 'amber' },
  { when: (v) => v.paused, label: '已暂停', icon: 'paused', dot: 'gray' },
  { when: (v) => v.capturing, label: '收听中', icon: 'listening', dot: 'green' },
  { when: () => true, label: '未开始', icon: 'idle', dot: 'gray' }
];

function status(view) {
  return STATUS.find((entry) => entry.when(view));
}

function statusLabel(view) {
  return status(view).label;
}

function trayIconName(view) {
  return status(view).icon;
}

function buildTrayMenuTemplate(view, actions, iconDir) {
  const current = status(view);
  return [
    { label: current.label, enabled: false, icon: path.join(iconDir, `dot-${current.dot}.png`) },
    { type: 'separator' },
    { label: view.paused ? '继续收听' : '暂停收听', accelerator: SHORTCUTS.pause, enabled: view.ready, click: actions.togglePause },
    { label: view.panelVisible ? '隐藏面板' : '显示面板', accelerator: SHORTCUTS.panel, click: actions.togglePanel },
    { label: '立即回答', accelerator: SHORTCUTS.answer, enabled: view.capturing, click: actions.answerNow },
    { type: 'separator' },
    { label: '设置…', accelerator: 'CommandOrControl+,', click: actions.openSettings },
    { label: '退出 cue', accelerator: 'CommandOrControl+Q', click: actions.quit }
  ];
}

function createTray({ iconDir, platform, actions }) {
  const { Tray, Menu, nativeImage } = require('electron');
  const imageFor = (name) => {
    // Template images recolor with the macOS menu bar; Windows gets a light glyph.
    const file = platform === 'darwin' ? `${name}Template.png` : 'listening-win.png';
    const image = nativeImage.createFromPath(path.join(iconDir, file));
    if (platform === 'darwin') image.setTemplateImage(true);
    return image;
  };
  const tray = new Tray(imageFor('idle'));
  tray.setToolTip('cue');
  return {
    update(view) {
      tray.setImage(imageFor(trayIconName(view)));
      tray.setContextMenu(Menu.buildFromTemplate(buildTrayMenuTemplate(view, actions, iconDir)));
    },
    destroy() {
      tray.destroy();
    }
  };
}

module.exports = { SHORTCUTS, buildTrayMenuTemplate, trayIconName, statusLabel, createTray };
```

Run: `node --test test/tray.test.js`
Expected: PASS

- [ ] **Step 5: 打包清单加入 `assets/`**

`electron-builder.cjs` 的 `files` 改为：
```js
  files: ["main.js", "preload.js", "src/**/*", "renderer/**/*", "assets/**/*", "vendor/**/*"],
```
`test/windows-support.test.js` 的 `ships every runtime directory in packaged builds` 测试里加一行：
```js
  assert.ok(builder.files.includes('assets/**/*'));
```

- [ ] **Step 6: 重写 `preload.js`**

```js
const { contextBridge, ipcRenderer } = require('electron');

const EVENTS = [
  'app:state', 'capture:state', 'llm:start', 'llm:token', 'llm:done', 'llm:error',
  'transcript', 'vad:state', 'stt:status', 'answer:now', 'settings:changed',
  'applink:consent-request', 'whisper:download-progress', 'whisper:models-changed'
];

contextBridge.exposeInMainWorld('cue', {
  platform: process.platform,
  settingsGet: () => ipcRenderer.invoke('settings:get'),
  settingsSet: (patch) => ipcRenderer.invoke('settings:set', patch),
  openSettings: () => ipcRenderer.send('settings:open'),
  appState: () => ipcRenderer.invoke('app:state'),
  ask: (payload) => ipcRenderer.send('ask', payload),
  micPcm: (arrayBuffer) => ipcRenderer.send('mic:pcm', arrayBuffer),
  systemPcm: (arrayBuffer) => ipcRenderer.send('system:pcm', arrayBuffer),
  reportCaptureError: (message) => ipcRenderer.send('capture:error', message),
  setIgnoreMouse: (value) => ipcRenderer.send('mouse:ignore', value),
  pickProfileDocument: () => ipcRenderer.invoke('profile:pickDocument'),
  whisperModels: () => ipcRenderer.invoke('whisper:models'),
  whisperModelDownload: (modelId) => ipcRenderer.invoke('whisper:model-download', modelId),
  whisperModelCancel: (modelId) => ipcRenderer.invoke('whisper:model-cancel', modelId),
  whisperModelDelete: (modelId) => ipcRenderer.invoke('whisper:model-delete', modelId),
  whisperModelImport: (modelId) => ipcRenderer.invoke('whisper:model-import', modelId),
  appLinkState: () => ipcRenderer.invoke('applink:state'),
  appLinkRevoke: (callerId) => ipcRenderer.invoke('applink:revoke', callerId),
  appLinkConsentRespond: (id, allowed) => ipcRenderer.send('applink:consent-response', { id, allowed }),
  permissionsCheck: () => ipcRenderer.invoke('permissions:check'),
  permissionsRequest: () => ipcRenderer.invoke('permissions:request'),
  permissionsContinue: () => ipcRenderer.send('permissions:continue'),
  quit: () => ipcRenderer.send('app:quit'),
  openPane: (url) => ipcRenderer.send('open-pane', url),
  log: (message) => ipcRenderer.send('log', message),
  on: (channel, callback) => {
    if (!EVENTS.includes(channel)) return;
    ipcRenderer.on(channel, (_event, data) => callback(data));
  }
});
```

- [ ] **Step 7: 改 `main.js`——状态、广播、错误上报**

1. 第 1 行的 electron import 保持不变（`Tray` 由 `src/tray.js` 引入）；在 import 区末尾加：
```js
const { SHORTCUTS, createTray } = require('./src/tray');
```
2. `let win = null;` 下面加：
```js
let settingsWin = null;
let tray = null;
```
3. `shortcutState` 改为 `const shortcutState = { pause: false, panel: false, answer: false };`
4. `const state = { ... }` 改为：
```js
const state = { capturing: false, busy: false, paused: false, error: null, startedAt: null, transcribing: { you: false, them: false } };
```
5. `function send(...)` 下面加：
```js
function broadcast(channel, data) {
  for (const target of [win, settingsWin]) {
    if (target && !target.isDestroyed()) target.webContents.send(channel, data);
  }
}

const shouldProtect = !process.env.CUE_NO_PROTECT;

function currentAppState() {
  const llm = createLLM(store.getSettings());
  return {
    ready: llm.ready,
    setupMessage: llm.configurationError || '',
    capturing: state.capturing,
    paused: state.paused,
    error: state.error,
    protected: shouldProtect && WIN_SUPPORTS_CONTENT_PROTECTION,
    startedAt: state.startedAt
  };
}

function publishAppState() {
  const appState = currentAppState();
  send('app:state', appState);
  if (tray) tray.update({ ...appState, panelVisible: !!(win && !win.isDestroyed() && win.isVisible()) });
}

// The one place transcription/capture failures are surfaced (panel + menu bar).
function reportTranscriptionError(message) {
  state.error = message;
  publishAppState();
}

function clearTranscriptionError() {
  if (!state.error) return;
  state.error = null;
  publishAppState();
}
```
并删除 `createWindow` 里的 `const shouldProtect = !process.env.CUE_NO_PROTECT;` 这一行（已提到上面）。
6. `publishTranscript` 改为：
```js
function publishTranscript(channel, text) {
  if (!text || !text.trim()) return;
  const turn = { channel, text: text.trim(), ts: Date.now() };
  pushTranscript(turn);
  send('transcript', turn);
  clearTranscriptionError();
}
```
7. `startSegmentedTranscription` 里 `onError` 改为：
```js
      onError: (error) => {
        sttDisabled = true;
        console.log(`[${provider}-stt] error`, error && error.message);
        send('stt:status', { provider, status: 'error' });
        reportTranscriptionError(`${name}出错：${error.message}。${note}`);
      }
```
8. `flushChannel`：
   - `send('status', { message: '还没有设置转写密钥。…' })` 改为 `reportTranscriptionError('还没有可用的听写服务。请在设置的「连接」页选择听写方式并填写密钥。');`
   - 成功分支里的三行（`const turn…`、`pushTranscript(turn);`、`send('transcript', turn);`）替换为 `publishTranscript(channel, res.text);`
9. `handleSttError` 里两处 `send('status', { message: X })` 改为 `reportTranscriptionError(X)`。
10. `initStreamingSTT`：
   - `onTranscript` 改为 `onTranscript: (ch, text) => publishTranscript(ch, text),`
   - 删除 `onInterim` 回调里的 `send('stt:interim', …)`，改为 `onInterim: () => {},`
   - `onError` 里两处 `send('status', { message: X })` 改为 `reportTranscriptionError(X)`。
11. 删除 `createWindow` 的 `did-finish-load` 里发送 Windows 旧版本提示的 `send('status', …)` 块，改为 `console.log`：
```js
    if (isWindows && shouldProtect && !WIN_SUPPORTS_CONTENT_PROTECTION) {
      console.log(`[cue] Windows build ${WIN_BUILD} cannot hide the panel from screen shares.`);
    }
```

- [ ] **Step 8: 改 `main.js`——收听控制与暂停**

1. `setCapturing` 里：开始成功的两个分支（分段转写与流式/批量）在 `state.capturing = true;` 之后各加一行 `state.startedAt = Date.now();`；停止分支的 `state.capturing = false;` 之后加 `state.startedAt = null;`。函数里所有的 `send('capture:state', { … })` 只保留 `active`、`mode` 两个字段（删除 `streaming`）。分段转写启动失败分支里的 `send('status', …)` 改为 `reportTranscriptionError(\`${name}无法启动：${error.message} ${note}\`.trim());`。
2. 删除 `ipcMain.handle('capture:toggle', …)` 与 `ipcMain.handle('capture:state', …)`，在 `setCapturing` 之后加：
```js
function requestCapture(active) {
  desiredCaptureState = active;
  if (!active && !state.capturing && segmentedTranscriber) {
    segmentedTranscriber.forceStop().catch(() => {});
  }
  captureTransition = captureTransition
    .catch(() => state.capturing)
    .then(() => setCapturing(active))
    .finally(publishAppState);
  return captureTransition;
}

// Listening starts on its own whenever cue is usable and not paused.
function startListeningIfReady() {
  if (state.paused || desiredCaptureState) return;
  if (!createLLM(store.getSettings()).ready) return;
  requestCapture(true);
}

function setPaused(paused) {
  state.paused = paused;
  if (paused) requestCapture(false);
  else startListeningIfReady();
  publishAppState();
}

function togglePanel() {
  if (!win || win.isDestroyed()) return;
  if (win.isVisible()) win.hide();
  else win.showInactive();
  publishAppState();
}

function answerNow() {
  send('answer:now', {});
}

// Settings that change which speech-to-text path is used need a fresh capture session.
const CAPTURE_SETTINGS = ['provider', 'apiKeys', 'sttProvider', 'sttLanguage', 'localWhisper'];

async function restartCaptureIfNeeded(patch) {
  if (!state.capturing || !CAPTURE_SETTINGS.some((key) => key in patch)) return;
  await requestCapture(false);
  startListeningIfReady();
}
```
3. `ipcMain.handle('settings:set', …)` 改为：
```js
ipcMain.handle('settings:set', async (_e, patch) => {
  sttDisabled = false;
  const settings = store.setSettings(patch);
  broadcast('settings:changed', settings);
  await restartCaptureIfNeeded(patch || {});
  publishAppState();
  startListeningIfReady();
  return settings;
});
ipcMain.handle('app:state', () => currentAppState());
ipcMain.on('settings:open', () => openSettingsWindow());
ipcMain.on('capture:error', (_e, message) => reportTranscriptionError(String(message || '')));
```
4. 删除 `ipcMain.handle('platform:info', …)` 与 `ipcMain.handle('transcript:clear', …)`。
5. `ipcMain.on('ask', …)` 改为：
```js
ipcMain.on('ask', (_e, payload) => {
  if (payload && (payload.mode === 'answerThis' || payload.mode === 'say')) runFeature(payload.mode, payload.text);
});
```
6. 删除文件里重复的第二个 `ipcMain.on('app:quit', () => app.quit());`（保留一个）。
7. `pickAndParseDocument` 里 `dialog.showOpenDialog(win, …)` 改为 `dialog.showOpenDialog(settingsWin || win, …)`；`whisper:model-import` 里同样改为 `settingsWin || win`。
8. `whisper:model-download` 与 `whisper:model-delete`、`whisper:model-import` 里的 `send('whisper:…', …)` 全部改为 `broadcast('whisper:…', …)`（设置窗口需要收到）。

- [ ] **Step 9: 改 `main.js`——窗口、快捷键、菜单栏、启动**

1. `createWindow` 中：`const W = 700, H = 600;` 改为：
```js
  // Card max width 560 + room for its shadow; the transparent rest is click-through.
  const W = 600;
  const H = Math.round(Math.min(720, workArea.height * 0.7));
```
`win.loadFile(path.join(__dirname, 'renderer', 'index.html'));` 改为 `win.loadFile(path.join(__dirname, 'renderer', 'panel', 'index.html'));`
`did-finish-load` 回调里 `win.showInactive();` 之后加：
```js
    publishAppState();
    if (currentAppState().ready) startListeningIfReady();
    else openSettingsWindow();
```
2. 在 `createWindow` 之后加：
```js
function openSettingsWindow() {
  if (settingsWin && !settingsWin.isDestroyed()) {
    settingsWin.show();
    settingsWin.focus();
    app.focus({ steal: true });
    return;
  }
  settingsWin = new BrowserWindow({
    width: 780,
    height: 600,
    minWidth: 640,
    minHeight: 480,
    title: 'cue 设置',
    backgroundColor: '#1c1d22',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  settingsWin.loadFile(path.join(__dirname, 'renderer', 'settings', 'index.html'));
  settingsWin.once('ready-to-show', () => {
    settingsWin.show();
    app.focus({ steal: true });
  });
  settingsWin.on('closed', () => { settingsWin = null; });
}
```
3. `registerShortcuts` 改为：
```js
function registerShortcuts() {
  shortcutState.pause = globalShortcut.register(SHORTCUTS.pause, () => setPaused(!state.paused));
  shortcutState.panel = globalShortcut.register(SHORTCUTS.panel, togglePanel);
  shortcutState.answer = globalShortcut.register(SHORTCUTS.answer, answerNow);
  for (const [name, wasRegistered] of Object.entries(shortcutState)) {
    if (!wasRegistered) {
      recordEvent({ level: 'warn', event: 'shortcut_unavailable', msg: 'another application holds the ' + name + ' shortcut', frame: 'registerShortcuts', context: { shortcut: name } });
    }
  }
}
```
4. `launchApp` 里：`startAppLink({ … setCapturing, … })` 改为 `setCapturing: requestCapture,`；在 `createWindow();` 之前加：
```js
  tray = createTray({
    iconDir: path.join(__dirname, 'assets', 'tray'),
    platform: process.platform,
    actions: {
      togglePause: () => setPaused(!state.paused),
      togglePanel,
      answerNow,
      openSettings: openSettingsWindow,
      quit: () => app.quit()
    }
  });
```
5. 生命周期末尾：删除重复的 `app.on('will-quit', () => { globalShortcut.unregisterAll(); });` 与第一个 `app.on('window-all-closed', () => app.quit());`；保留带 `permWin` 判断的那个 `window-all-closed`，改为：
```js
app.on('window-all-closed', () => {
  // Once the menu bar icon exists cue lives there, so closing settings must not quit it.
  // Before that (permissions gate) there is nothing left to show.
  if (!tray && !permWin) app.quit();
});
```
第一个 `will-quit` 回调里 `stopAppLink();` 之前加 `if (tray) tray.destroy();`。

Run: `node --check main.js && node --check preload.js && npm test`
Expected: `node --check` 无输出；测试全部 PASS。

- [ ] **Step 10: 确认没有残留的旧通道**

Run: `grep -n "send('status'\|stt:interim\|stt:final\|capture:toggle\|transcript:clear\|platform:info\|hide:toggle" main.js preload.js`
Expected: 无输出

---

### Task 4: 提词卡面板（渲染进程）

**Files:**
- Create: `renderer/panel/index.html`、`renderer/panel/panel.css`、`renderer/panel/panel.js`、`renderer/panel/view.js`、`renderer/panel/audio-capture.js`
- Modify: `renderer/icons.js`（改为 ES Module）
- Delete: `renderer/index.html`、`renderer/renderer.js`、`renderer/styles.css`、`renderer/pcm-processor.js`（先 `grep -rn "pcm-processor" --exclude-dir=node_modules .` 确认无引用再删）

**Interfaces:**
- Consumes: Task 2 的 `reduce`/`selectView`/`initialState`、`createAutoAnswer`、`isLikelyCompleteQuestion`、`renderMarkdown`；上文 IPC 契约。
- Produces: `icon(name, { size, stroke })`（ES Module 导出）供 Task 5 使用；图标名至少包含 `eye-off`、`triangle-alert`、`volume-2`、`link`、`circle-user-round`、`message-square-text`、`upload`、`chevron-down`。

- [ ] **Step 1: `renderer/icons.js` 改为 ES Module**

用下面内容整体替换：

```js
// Inlined Lucide icon paths (ISC, lucide.dev). icon(name, { size, stroke }) -> SVG markup.

const PATHS = {
  'eye-off': '<path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49"/><path d="M14.084 14.158a3 3 0 0 1-4.242-4.242"/><path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143"/><path d="m2 2 20 20"/>',
  'triangle-alert': '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  'volume-2': '<path d="M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z"/><path d="M16 9a5 5 0 0 1 0 6"/><path d="M19.364 18.364a9 9 0 0 0 0-12.728"/>',
  link: '<path d="M9 17H7A5 5 0 0 1 7 7h2"/><path d="M15 7h2a5 5 0 1 1 0 10h-2"/><line x1="8" x2="16" y1="12" y2="12"/>',
  'circle-user-round': '<path d="M18 20a6 6 0 0 0-12 0"/><circle cx="12" cy="10" r="4"/><circle cx="12" cy="12" r="10"/>',
  'message-square-text': '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M13 8H7"/><path d="M17 12H7"/>',
  upload: '<path d="M12 3v12"/><path d="m17 8-5-5-5 5"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>',
  'chevron-down': '<path d="m6 9 6 6 6-6"/>'
};

export function icon(name, { size = 16, stroke = 2 } = {}) {
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PATHS[name] || ''}</svg>`;
}
```

- [ ] **Step 2: `renderer/panel/audio-capture.js`（从旧 `renderer.js` 迁出）**

```js
// Microphone ("you") and meeting audio ("them") capture, both as 16 kHz Int16 PCM.

const WORKLET_URL = '../audio-worklet-processor.js';

async function openPcmPipeline(stream, onPcm, log) {
  const context = new AudioContext({ sampleRate: 16000 });
  const source = context.createMediaStreamSource(stream);
  try {
    await context.audioWorklet.addModule(WORKLET_URL);
    const node = new AudioWorkletNode(context, 'cue-audio-processor');
    node.port.onmessage = (event) => onPcm(event.data);
    source.connect(node);
    return { close: () => { node.disconnect(); context.close(); } };
  } catch (error) {
    log('AudioWorklet failed, falling back to ScriptProcessor: ' + error.message);
    const processor = context.createScriptProcessor(4096, 1, 1);
    const sink = context.createGain();
    sink.gain.value = 0;
    source.connect(processor);
    processor.connect(sink);
    sink.connect(context.destination);
    processor.onaudioprocess = (event) => {
      const input = event.inputBuffer.getChannelData(0);
      const output = new Int16Array(input.length);
      for (let i = 0; i < input.length; i++) {
        const s = Math.max(-1, Math.min(1, input[i]));
        output[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
      }
      onPcm(output.buffer);
    };
    return {
      close: () => {
        processor.onaudioprocess = null;
        processor.disconnect();
        source.disconnect();
        sink.disconnect();
        context.close();
      }
    };
  }
}

function micErrorMessage(error, platform) {
  const name = error && error.name;
  // DOMException.name is the reliable signal; the message text varies by Chromium version.
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return '没有找到麦克风。请接入麦克风，或在系统声音设置中选择默认输入设备。';
  }
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return platform === 'win32'
      ? '麦克风权限被拒绝。请前往「设置 → 隐私和安全性 → 麦克风」允许 cue 使用。'
      : '麦克风权限被拒绝。请前往「系统设置 → 隐私与安全性 → 麦克风」允许 cue 使用。';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return '麦克风无法启动，可能正被其他应用独占。';
  }
  return '无法开始采集麦克风声音，请检查麦克风权限。';
}

export function createAudioCapture({ platform, onMicPcm, onSystemPcm, onError, log }) {
  const streams = { mic: null, system: null };
  const pipelines = { mic: null, system: null };
  let starting = null;

  async function startMic() {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1, sampleRate: 16000 }
    });
    if (!stream.getAudioTracks().length) {
      stream.getTracks().forEach((track) => track.stop());
      throw Object.assign(new Error('no microphone track'), { name: 'NotFoundError' });
    }
    streams.mic = stream;
    pipelines.mic = await openPcmPipeline(stream, onMicPcm, log);
  }

  async function startSystem() {
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getDisplayMedia !== 'function') {
      onError('当前设备不支持采集会议声音。');
      return;
    }
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
    stream.getVideoTracks().forEach((track) => track.stop());
    const tracks = stream.getAudioTracks();
    if (!tracks.length) {
      stream.getTracks().forEach((track) => track.stop());
      onError(platform === 'win32'
        ? '没有拿到会议声音。请确认音频设备没有处于独占模式。'
        : '没有拿到会议声音。采集会议声音需要 macOS 14.4 或更高版本。');
      return;
    }
    streams.system = stream;
    pipelines.system = await openPcmPipeline(new MediaStream(tracks), onSystemPcm, log);
  }

  function stopOne(key) {
    if (pipelines[key]) { pipelines[key].close(); pipelines[key] = null; }
    if (streams[key]) { streams[key].getTracks().forEach((track) => track.stop()); streams[key] = null; }
  }

  return {
    start() {
      if (starting || streams.mic || streams.system) return starting;
      starting = Promise.all([
        startMic().catch((error) => { log('mic error: ' + (error && error.name)); onError(micErrorMessage(error, platform)); }),
        startSystem().catch((error) => { log('system audio error: ' + (error && error.message)); onError('无法采集会议声音。请在系统设置里给 cue 打开「录屏与系统录音」权限。'); })
      ]).finally(() => { starting = null; });
      return starting;
    },
    stop() {
      stopOne('mic');
      stopOne('system');
    }
  };
}
```

- [ ] **Step 3: `renderer/panel/index.html`**

```html
<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data:;">
  <title>cue</title>
  <link rel="stylesheet" href="panel.css">
  <script type="module" src="panel.js"></script>
</head>
<body>
  <main id="card" class="card">
    <header class="status" id="status">
      <div class="status-main">
        <span class="dot" id="status-dot"></span>
        <span class="status-label" id="status-label"></span>
        <span class="wave" id="status-wave" hidden><i></i><i></i><i></i><i></i><i></i></span>
        <span class="status-time" id="status-time"></span>
      </div>
      <span class="stealth" id="stealth" hidden></span>
    </header>
    <section class="notice" id="notice" hidden></section>
    <section class="answers" id="answers"></section>
    <section class="consent" id="consent" hidden>
      <p class="consent-title" id="consent-title"></p>
      <p class="consent-body" id="consent-body"></p>
      <div class="consent-actions">
        <button type="button" class="button" id="consent-deny">不允许</button>
        <button type="button" class="button button-primary" id="consent-allow"></button>
      </div>
    </section>
  </main>
</body>
</html>
```

- [ ] **Step 4: `renderer/panel/panel.css`**

```css
:root {
  --accent: #3C83F5;
  --live: #22C55E;
  --amber: oklch(0.8 0.14 72);
  --glass: rgba(20, 22, 28, 0.72);
  --hair: rgba(255, 255, 255, 0.12);
  --divider: rgba(255, 255, 255, 0.08);
  --tx-1: rgba(255, 255, 255, 0.92);
  --tx-2: rgba(255, 255, 255, 0.8);
  --tx-3: rgba(255, 255, 255, 0.58);
  --tx-mut: rgba(255, 255, 255, 0.45);
  --answer-size: 17px;
  --font: -apple-system, 'PingFang SC', 'SF Pro Text', system-ui, sans-serif;
}
:root[data-font-size="small"] { --answer-size: 15px; }
:root[data-font-size="large"] { --answer-size: 20px; }

* { box-sizing: border-box; }
html, body {
  margin: 0;
  background: transparent;
  font-family: var(--font);
  -webkit-font-smoothing: antialiased;
  overflow: hidden;
  cursor: default;
  user-select: none;
}
body { display: flex; justify-content: center; padding: 8px 20px 24px; }

.card {
  width: 100%;
  max-width: 560px;
  max-height: calc(100vh - 32px);
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 22px 18px;
  border-radius: 22px;
  background: var(--glass);
  -webkit-backdrop-filter: blur(40px) saturate(180%);
  backdrop-filter: blur(40px) saturate(180%);
  border: 1px solid var(--hair);
  box-shadow: 0 16px 48px rgba(0, 0, 0, 0.45), 0 2px 8px rgba(0, 0, 0, 0.3), inset 0 1px 0 rgba(255, 255, 255, 0.1);
  -webkit-app-region: drag;
  transition: border-color 200ms ease;
}
.card[data-mode="answering"] { animation: glow 2.4s ease-in-out infinite; }
.card[data-mode="error"] {
  border-color: oklch(0.8 0.14 72 / 0.7);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.1), 0 16px 48px rgba(0, 0, 0, 0.45), 0 0 0 1px oklch(0.8 0.14 72 / 0.35), 0 0 22px oklch(0.8 0.14 72 / 0.18);
}
@keyframes glow {
  0%, 100% { box-shadow: 0 16px 48px rgba(0,0,0,0.45), inset 0 1px 0 rgba(255,255,255,0.1), 0 0 0 1px rgba(60,131,245,0.22), 0 0 16px rgba(60,131,245,0.14); }
  50% { box-shadow: 0 16px 48px rgba(0,0,0,0.45), inset 0 1px 0 rgba(255,255,255,0.1), 0 0 0 1px rgba(60,131,245,0.5), 0 0 30px rgba(60,131,245,0.3); }
}

.status { display: flex; align-items: center; justify-content: space-between; gap: 12px; font-size: 12px; color: var(--tx-mut); }
.status-main { display: flex; align-items: center; gap: 8px; min-width: 0; }
.status-label { color: var(--tx-2); font-weight: 500; white-space: nowrap; }
.status-time { font-variant-numeric: tabular-nums; }
.status-time:not(:empty)::before { content: '·'; margin-right: 8px; }
.stealth { display: flex; align-items: center; gap: 6px; white-space: nowrap; }
.stealth svg { flex-shrink: 0; }
.dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; background: rgba(255, 255, 255, 0.3); }
.card[data-tone="live"] .dot { background: var(--live); animation: live 2s ease-in-out infinite; }
.card[data-tone="paused"] .dot { background: #8A8F98; }
.card[data-tone="error"] .dot { background: var(--amber); }
.card[data-tone="error"] .status-label { color: var(--amber); }
@keyframes live {
  0%, 100% { box-shadow: 0 0 0 3px rgba(34, 197, 94, 0.24); }
  50% { box-shadow: 0 0 0 6px rgba(34, 197, 94, 0.06); }
}
.wave { display: flex; align-items: center; gap: 3px; height: 14px; }
.wave i { width: 3px; height: 14px; border-radius: 2px; background: var(--live); transform-origin: center; animation: bar 0.9s ease-in-out infinite; }
.wave i:nth-child(2) { animation-delay: 0.15s; }
.wave i:nth-child(3) { animation-delay: 0.3s; }
.wave i:nth-child(4) { animation-delay: 0.45s; }
.wave i:nth-child(5) { animation-delay: 0.2s; }
@keyframes bar { 0%, 100% { transform: scaleY(0.35); } 50% { transform: scaleY(1); } }

.notice { display: flex; align-items: flex-start; gap: 10px; font-size: 14px; line-height: 1.6; color: var(--tx-2); }
.notice svg { flex-shrink: 0; margin-top: 3px; color: var(--tx-mut); }
.notice-text { display: flex; flex-direction: column; gap: 2px; flex: 1; min-width: 0; }
.notice-hint { font-size: 13px; color: var(--tx-mut); }
.notice[data-kind="error"] { padding: 8px 12px; border-radius: 10px; background: oklch(0.8 0.14 72 / 0.12); color: var(--amber); font-size: 13px; }
.notice[data-kind="error"] svg { color: var(--amber); margin-top: 2px; }
.notice[data-kind="setup"] { align-items: center; justify-content: space-between; }
.notice-title { font-size: 17px; font-weight: 600; color: rgba(255, 255, 255, 0.95); }

.answers {
  display: flex;
  flex-direction: column;
  gap: 16px;
  overflow-y: auto;
  min-height: 0;
  -webkit-app-region: no-drag;
  user-select: text;
  cursor: auto;
}
.answers:empty { display: none; }
.item { display: flex; flex-direction: column; gap: 10px; }
.item + .item { padding-top: 16px; border-top: 1px solid var(--divider); }
.item:not(:last-child) { opacity: 0.45; }
.question { font-size: 15px; line-height: 1.5; color: var(--tx-3); }
.body { font-size: var(--answer-size); line-height: 1.7; color: var(--tx-1); text-wrap: pretty; }
.body p { margin: 0; }
.body ul { margin: 0 0 12px; padding: 0 0 12px; list-style: none; display: flex; flex-direction: column; gap: 4px; border-bottom: 1px solid var(--divider); color: var(--tx-2); }
.body li { display: flex; gap: 10px; line-height: 1.6; }
.body li::before { content: ''; width: 5px; height: 5px; margin-top: 0.7em; border-radius: 50%; background: var(--accent); flex-shrink: 0; }
.body strong { color: #fff; font-weight: 600; }
.body code { font-family: 'SF Mono', ui-monospace, Menlo, monospace; font-size: 0.9em; }
.body pre { margin: 0 0 12px; padding: 10px 12px; border-radius: 10px; background: rgba(0, 0, 0, 0.35); overflow-x: auto; }
.item[data-status="streaming"] .body::after {
  content: '';
  display: inline-block;
  width: 2px;
  height: 1.05em;
  margin-left: 3px;
  vertical-align: -0.16em;
  background: var(--accent);
  animation: blink 1s steps(1) infinite;
}
@keyframes blink { 50% { opacity: 0; } }
.item-error { font-size: 13px; color: var(--amber); }

.button {
  -webkit-app-region: no-drag;
  display: inline-flex;
  align-items: center;
  height: 32px;
  padding: 0 14px;
  border-radius: 999px;
  border: 1px solid var(--hair);
  background: rgba(255, 255, 255, 0.08);
  color: var(--tx-2);
  font: 600 13px var(--font);
  white-space: nowrap;
  cursor: pointer;
}
.button-primary { border-color: transparent; background: var(--accent); color: #fff; box-shadow: 0 2px 10px rgba(60, 131, 245, 0.45); }
.consent { display: flex; flex-direction: column; gap: 8px; padding-top: 12px; border-top: 1px solid var(--divider); -webkit-app-region: no-drag; }
.consent-title { margin: 0; font-size: 14px; font-weight: 600; color: var(--tx-1); }
.consent-body { margin: 0; font-size: 13px; line-height: 1.6; color: var(--tx-mut); white-space: pre-line; }
.consent-actions { display: flex; justify-content: flex-end; gap: 8px; }
```

- [ ] **Step 5: `renderer/panel/view.js`**

```js
// Renders PanelState into the card. Only view-local concerns (DOM reuse, scroll following) live here.

import { selectView } from './panel-state.js';
import { renderMarkdown } from './markdown.js';
import { icon } from '../icons.js';

const FOLLOW_THRESHOLD_PX = 48;

const NOTICES = {
  setup: (view) => ({
    kind: 'setup',
    html: `<div class="notice-text"><span class="notice-title">还没连接 AI</span><span class="notice-hint">${escapeText(view.setupMessage || '填一个 OpenRouter 密钥，就能开始听和回答')}</span></div><button type="button" class="button button-primary" data-action="open-settings">去设置</button>`
  }),
  error: (view) => ({
    kind: 'error',
    html: `${icon('triangle-alert', { size: 15 })}<div class="notice-text"><span>${escapeText(view.errorMessage)}</span></div>`
  }),
  silent: () => ({
    kind: 'hint',
    html: `${icon('volume-2', { size: 16 })}<div class="notice-text"><span>还没听到对方的声音</span><span class="notice-hint">确认腾讯会议里对方的声音能从电脑播放出来；戴耳机也可以。</span></div>`
  }),
  empty: () => ({
    kind: 'hint',
    html: '<div class="notice-text"><span class="notice-hint">对方说完问题后，这里会自动出现回答</span></div>'
  })
};

function escapeText(text) {
  const span = document.createElement('span');
  span.textContent = text || '';
  return span.innerHTML;
}

function pickNotice(view, hasItems) {
  if (view.mode === 'setup') return NOTICES.setup(view);
  if (view.mode === 'error') return NOTICES.error(view);
  if (view.mode === 'silent') return NOTICES.silent(view);
  if (!hasItems && view.mode !== 'paused') return NOTICES.empty(view);
  return null;
}

export function createView(root, { onOpenSettings, onConsent }) {
  const el = {
    card: root.querySelector('#card'),
    label: root.querySelector('#status-label'),
    wave: root.querySelector('#status-wave'),
    time: root.querySelector('#status-time'),
    stealth: root.querySelector('#stealth'),
    notice: root.querySelector('#notice'),
    answers: root.querySelector('#answers'),
    consent: root.querySelector('#consent'),
    consentTitle: root.querySelector('#consent-title'),
    consentBody: root.querySelector('#consent-body'),
    consentAllow: root.querySelector('#consent-allow'),
    consentDeny: root.querySelector('#consent-deny')
  };
  el.stealth.innerHTML = `${icon('eye-off', { size: 13 })}<span>已隐身</span>`;

  const rendered = new Map(); // item id -> { node, raw, status }
  let followLatest = true;
  let lastNoticeHtml = null;
  let lastConsentId = null;
  let latestId = null;

  el.answers.addEventListener('scroll', () => {
    const { scrollHeight, scrollTop, clientHeight } = el.answers;
    followLatest = scrollHeight - scrollTop - clientHeight < FOLLOW_THRESHOLD_PX;
  });
  el.notice.addEventListener('click', (event) => {
    if (event.target.closest('[data-action="open-settings"]')) onOpenSettings();
  });
  el.consentAllow.addEventListener('click', () => onConsent(true));
  el.consentDeny.addEventListener('click', () => onConsent(false));

  function renderItem(item) {
    let entry = rendered.get(item.id);
    if (!entry) {
      const node = document.createElement('article');
      node.className = 'item';
      node.innerHTML = '<div class="question"></div><div class="body"></div><div class="item-error"></div>';
      entry = { node, raw: null, status: null };
      rendered.set(item.id, entry);
    }
    if (entry.raw !== item.raw || entry.status !== item.status) {
      const [question, body, error] = entry.node.children;
      question.textContent = item.question || '';
      question.hidden = !item.question;
      body.innerHTML = renderMarkdown(item.raw);
      error.textContent = item.error || '';
      error.hidden = !item.error;
      entry.node.dataset.status = item.status;
      entry.raw = item.raw;
      entry.status = item.status;
    }
    return entry.node;
  }

  function renderAnswers(items) {
    const ids = new Set(items.map((item) => item.id));
    for (const [id, entry] of rendered) {
      if (!ids.has(id)) { entry.node.remove(); rendered.delete(id); }
    }
    items.forEach((item, index) => {
      const node = renderItem(item);
      if (el.answers.children[index] !== node) el.answers.insertBefore(node, el.answers.children[index] || null);
    });
    const newest = items.length ? items[items.length - 1].id : null;
    if (newest !== latestId) { latestId = newest; followLatest = true; }
    if (followLatest) el.answers.scrollTop = el.answers.scrollHeight;
  }

  return function render(state) {
    const view = selectView(state);
    document.documentElement.dataset.fontSize = state.fontSize;
    el.card.dataset.mode = view.mode;
    el.card.dataset.tone = view.tone;
    el.label.textContent = view.statusLabel;
    el.wave.hidden = !view.showWave;
    el.time.textContent = view.elapsed || '';
    el.stealth.hidden = !view.showStealth;

    const notice = pickNotice(view, state.items.length > 0);
    const noticeKey = notice ? notice.kind + notice.html : '';
    if (noticeKey !== lastNoticeHtml) {
      lastNoticeHtml = noticeKey;
      el.notice.hidden = !notice;
      el.notice.dataset.kind = notice ? notice.kind : '';
      el.notice.innerHTML = notice ? notice.html : '';
    }

    renderAnswers(view.mode === 'setup' ? [] : state.items);

    const consentId = state.consent ? state.consent.id : null;
    if (consentId !== lastConsentId) {
      lastConsentId = consentId;
      el.consent.hidden = !state.consent;
      if (state.consent) {
        el.consentTitle.textContent = state.consent.message;
        el.consentBody.textContent = state.consent.detail;
        el.consentAllow.textContent = state.consent.allowLabel;
        el.consentDeny.focus();
      }
    }
  };
}
```

- [ ] **Step 6: `renderer/panel/panel.js`**

```js
// Panel entry: wires IPC events into panel-state and keeps audio capture in step with main.

import { initialState, reduce } from './panel-state.js';
import { createAutoAnswer } from './auto-answer.js';
import { isLikelyCompleteQuestion } from './question-detect.js';
import { createAudioCapture } from './audio-capture.js';
import { createView } from './view.js';

const cue = window.cue;
let state = initialState();
let nextAnswerId = 1;

const render = createView(document, {
  onOpenSettings: () => cue.openSettings(),
  onConsent: (allowed) => {
    if (!state.consent) return;
    cue.appLinkConsentRespond(state.consent.id, allowed);
    dispatch({ type: 'consentDone' });
  }
});

function dispatch(event) {
  state = reduce(state, event);
  render(state);
}

const autoAnswer = createAutoAnswer({ isQuestion: isLikelyCompleteQuestion, ask: (payload) => cue.ask(payload) });

const audio = createAudioCapture({
  platform: cue.platform,
  onMicPcm: (pcm) => cue.micPcm(pcm),
  onSystemPcm: (pcm) => cue.systemPcm(pcm),
  onError: (message) => cue.reportCaptureError(message),
  log: (message) => cue.log(message)
});

function applySettings(settings) {
  autoAnswer.setEnabled(settings.autoAnswer !== false);
  dispatch({ type: 'settings', settings });
}

cue.on('app:state', (appState) => dispatch({ type: 'appState', appState }));
cue.on('settings:changed', applySettings);
cue.on('capture:state', ({ active }) => {
  if (active) {
    audio.start();
  } else {
    audio.stop();
    autoAnswer.reset();
  }
});
cue.on('vad:state', ({ channel, speaking, durationMs }) => {
  dispatch({ type: 'vad', channel, speaking });
  if (channel === 'you' && !speaking && typeof durationMs === 'number') autoAnswer.onYouSpeechEnd(durationMs);
});
cue.on('transcript', ({ channel, text }) => {
  dispatch({ type: 'transcript', channel });
  if (channel === 'them') autoAnswer.onThemTranscript(text);
});
cue.on('stt:status', ({ status }) => dispatch({ type: 'sttStatus', status }));
cue.on('llm:start', ({ question }) => {
  autoAnswer.onAnswerStart();
  dispatch({ type: 'llmStart', id: nextAnswerId++, question });
});
cue.on('llm:token', ({ text }) => dispatch({ type: 'llmToken', text }));
cue.on('llm:done', () => {
  dispatch({ type: 'llmDone' });
  autoAnswer.onAnswerEnd();
});
cue.on('llm:error', ({ message }) => {
  dispatch({ type: 'llmError', message, id: nextAnswerId++ });
  autoAnswer.onAnswerEnd();
});
cue.on('answer:now', () => autoAnswer.answerNow());
cue.on('applink:consent-request', (request) => {
  dispatch({ type: 'consent', request });
  // The pointer may already be resting over the card; take the mouse back now.
  cue.setIgnoreMouse(false);
});

// Only the card blocks the mouse; the transparent rest of the window passes clicks through.
let ignoring = null;
function setIgnore(value) {
  if (value === ignoring) return;
  ignoring = value;
  cue.setIgnoreMouse(value);
}
document.addEventListener('mousemove', (event) => {
  const target = document.elementFromPoint(event.clientX, event.clientY);
  setIgnore(!(target && target.closest('#card')));
});
setIgnore(true);

setInterval(() => dispatch({ type: 'tick', now: Date.now() }), 1000);

(async function boot() {
  applySettings(await cue.settingsGet());
  dispatch({ type: 'appState', appState: await cue.appState() });
  dispatch({ type: 'tick', now: Date.now() });
})();
```

- [ ] **Step 7: 删除旧面板文件**

```bash
grep -rn "pcm-processor" --exclude-dir=node_modules --exclude-dir=dist --exclude-dir=.git . || true
git rm -q renderer/index.html renderer/renderer.js renderer/styles.css
git rm -q renderer/pcm-processor.js   # 仅当上一条 grep 除该文件本身外没有结果
```

- [ ] **Step 8: 语法检查与全量测试**

Run: `for f in renderer/panel/*.js renderer/icons.js; do node --check "$f" || echo "FAIL $f"; done; npm test`
Expected: 无 `FAIL`；测试全部 PASS

- [ ] **Step 9: 在浏览器里用模拟的 `window.cue` 验证面板**

在 scratchpad 目录建 `panel-harness/`：复制 `renderer/` 整个目录进去，在 `panel-harness/renderer/panel/index.html` 里去掉 CSP meta，并在 `<script type="module" src="panel.js">` 之前插入 `<script src="stub.js"></script>`；`stub.js` 内容：
```js
window.__events = {};
window.__asks = [];
const noop = () => {};
window.cue = new Proxy({
  platform: 'darwin',
  on: (ch, fn) => { (window.__events[ch] = window.__events[ch] || []).push(fn); },
  settingsGet: async () => ({ autoAnswer: true, fontSize: 'medium' }),
  appState: async () => ({ ready: true, setupMessage: '', capturing: true, paused: false, error: null, protected: true, startedAt: Date.now() - 754000 }),
  ask: (payload) => window.__asks.push(payload)
}, { get: (target, key) => (key in target ? target[key] : noop) });
window.__emit = (ch, data) => (window.__events[ch] || []).forEach((fn) => fn(data));
```
用 `python3 -m http.server <空闲端口> --bind 127.0.0.1 --directory <scratchpad>/panel-harness/renderer` 起服务，用 Playwright 打开 `http://127.0.0.1:<端口>/panel/index.html`（视口 600×720），依次验证并截图：
1. 初始：状态行「收听中 · 12:34」、右侧「已隐身」、提示「对方说完问题后，这里会自动出现回答」。
2. `__emit('transcript', {channel:'them', text:'你为什么离开上一家公司？'})`，等 1.8 秒：`__asks` 为 `[{mode:'answerThis', text:'你为什么离开上一家公司？'}]`。
3. `__emit('llm:start', {question:'你为什么离开上一家公司？'})`，逐个 `__emit('llm:token', …)` 发送 `- 想挑战**更大规模**的系统\n- **方向调整**后成长变慢\n\n我在上一家公司做了三年支付系统……`（重复 30 次正文），再 `__emit('llm:done', {})`：要点为带蓝点的列表且关键词加粗、正文在分隔线下方、`#answers` 滚到底部（`scrollHeight - scrollTop - clientHeight < 48`）。
4. `__emit('app:state', {...同上, error: 'OpenRouter 转写出错，正在重试'})`：卡片橙色描边、状态「转写中断」、橙色错误条。
5. `__emit('app:state', {...同上, ready: false, capturing: false, setupMessage: '还没填写 OpenRouter 的 API 密钥。'})`：只显示「还没连接 AI」和「去设置」按钮，点击后 `cue.openSettings` 被调用（在 stub 里把 `openSettings` 改为记录调用即可验证）。
结束后停止服务、删除仓库里生成的 `.playwright-mcp/`。

---

### Task 5: 设置窗口（渲染进程）

**Files:**
- Create: `renderer/settings/index.html`、`renderer/settings/settings.css`、`renderer/settings/settings.js`、`renderer/settings/settings-fields.js`、`renderer/settings/whisper-section.js`
- Create: `test/settings-fields.test.js`

**Interfaces:**
- Consumes: Task 4 的 `icon()`（`../icons.js`）；IPC 契约中的 `settingsGet/settingsSet/pickProfileDocument/whisper*/appLink*`。
- Produces: `buildPatch(path, value)`、`readPath(settings, path)`、`providerFields(provider)`、`sttKeyProvider(settings)`、`SUGGESTED_MODELS`、`PROVIDERS`、`STT_PROVIDERS`（`settings-fields.js`，纯函数，可单测）。

- [ ] **Step 1: 写失败测试 `test/settings-fields.test.js`**

```js
const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../renderer/settings/settings-fields.js');

test('buildPatch nests dotted paths', async () => {
  const { buildPatch } = await load();
  assert.deepEqual(buildPatch('resumeText', 'x'), { resumeText: 'x' });
  assert.deepEqual(buildPatch('apiKeys.openrouter', 'k'), { apiKeys: { openrouter: 'k' } });
  assert.deepEqual(buildPatch('localWhisper.modelId', 'small'), { localWhisper: { modelId: 'small' } });
});

test('readPath reads nested values with a fallback', async () => {
  const { readPath } = await load();
  const settings = { apiKeys: { openrouter: 'k' }, models: { openrouter: 'qwen/qwen3.8-flash' } };
  assert.equal(readPath(settings, 'apiKeys.openrouter'), 'k');
  assert.equal(readPath(settings, 'models.openrouter'), 'qwen/qwen3.8-flash');
  assert.equal(readPath(settings, 'apiKeys.openai'), '');
  assert.equal(readPath(settings, 'missing.path'), '');
});

test('each provider shows only the fields it needs', async () => {
  const { providerFields, PROVIDERS } = await load();
  assert.deepEqual(providerFields('openrouter'), ['key']);
  assert.deepEqual(providerFields('custom'), ['baseUrl', 'key']);
  assert.deepEqual(providerFields('azure'), ['key', 'azureEndpoint']);
  assert.deepEqual(providerFields('minimax'), ['key', 'minimaxRegion']);
  assert.deepEqual(providerFields('ollama'), ['ollamaUrl']);
  assert.equal(PROVIDERS[0].id, 'openrouter');
});

test('an extra speech key is asked for only when listening uses a different account', async () => {
  const { sttKeyProvider } = await load();
  assert.equal(sttKeyProvider({ provider: 'openrouter', sttProvider: 'openrouter' }), null);
  assert.equal(sttKeyProvider({ provider: 'anthropic', sttProvider: 'openai' }), 'openai');
  assert.equal(sttKeyProvider({ provider: 'openrouter', sttProvider: 'deepgram' }), 'deepgram');
  assert.equal(sttKeyProvider({ provider: 'openrouter', sttProvider: 'local' }), null);
  assert.equal(sttKeyProvider({ provider: 'openrouter', sttProvider: 'auto' }), null);
});

test('model suggestions exist for OpenRouter', async () => {
  const { SUGGESTED_MODELS } = await load();
  assert.ok(SUGGESTED_MODELS.openrouter.includes('qwen/qwen3.8-flash'));
});
```

- [ ] **Step 2: 运行确认失败**

Run: `node --test test/settings-fields.test.js`
Expected: FAIL（找不到模块）

- [ ] **Step 3: 实现 `renderer/settings/settings-fields.js`**

```js
// Pure helpers describing the settings form: which fields each choice needs and how edits become patches.

export const PROVIDERS = [
  { id: 'openrouter', label: 'OpenRouter', keyPlaceholder: 'sk-or-...' },
  { id: 'openai', label: 'OpenAI', keyPlaceholder: 'sk-...' },
  { id: 'anthropic', label: 'Anthropic', keyPlaceholder: 'sk-ant-...' },
  { id: 'gemini', label: 'Gemini', keyPlaceholder: 'AIza...' },
  { id: 'groq', label: 'Groq', keyPlaceholder: 'gsk_...' },
  { id: 'minimax', label: 'MiniMax', keyPlaceholder: 'MiniMax API 密钥' },
  { id: 'azure', label: 'Azure AI', keyPlaceholder: 'Azure 密钥或 Entra 令牌' },
  { id: 'ollama', label: 'Ollama（本机）', keyPlaceholder: '' },
  { id: 'custom', label: '自定义（兼容 OpenAI）', keyPlaceholder: '选填' }
];

export const STT_PROVIDERS = [
  { id: 'auto', label: '自动（按已填的密钥）' },
  { id: 'openrouter', label: 'OpenRouter' },
  { id: 'openai', label: 'OpenAI' },
  { id: 'deepgram', label: 'Deepgram' },
  { id: 'gemini', label: 'Gemini' },
  { id: 'local', label: '本地 Whisper（不联网）' }
];

export const SUGGESTED_MODELS = {
  openrouter: ['qwen/qwen3.8-flash', 'qwen/qwen3.8-max-0902', 'deepseek/deepseek-v4.1-flash', 'google/gemini-3.8-flash', 'anthropic/claude-opus-5'],
  openai: ['gpt-4o-mini', 'gpt-4o'],
  anthropic: ['claude-3-5-haiku-latest', 'claude-3-5-sonnet-latest'],
  gemini: ['gemini-2.5-flash'],
  groq: ['llama-3.1-8b-instant', 'llama-3.3-70b-versatile'],
  minimax: ['MiniMax-M2.7', 'MiniMax-M3'],
  azure: ['gpt-4o-mini', 'gpt-4o'],
  ollama: ['llama3.2', 'llama3.3'],
  custom: []
};

const PROVIDER_FIELDS = {
  custom: ['baseUrl', 'key'],
  azure: ['key', 'azureEndpoint'],
  minimax: ['key', 'minimaxRegion'],
  ollama: ['ollamaUrl']
};

const KEYED_STT = new Set(['openrouter', 'openai', 'deepgram', 'gemini']);

export function providerFields(provider) {
  return PROVIDER_FIELDS[provider] || ['key'];
}

export function sttKeyProvider({ provider, sttProvider }) {
  return KEYED_STT.has(sttProvider) && sttProvider !== provider ? sttProvider : null;
}

export function buildPatch(path, value) {
  return path.split('.').reduceRight((inner, key) => ({ [key]: inner }), value);
}

export function readPath(settings, path) {
  const value = path.split('.').reduce((node, key) => (node && typeof node === 'object' ? node[key] : undefined), settings);
  return value ?? '';
}
```

Run: `node --test test/settings-fields.test.js`
Expected: PASS

- [ ] **Step 4: `renderer/settings/index.html`**

```html
<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data:;">
  <title>cue 设置</title>
  <link rel="stylesheet" href="settings.css">
  <script type="module" src="settings.js"></script>
</head>
<body>
  <nav class="nav" aria-label="设置">
    <button type="button" class="nav-item" data-page="connect" data-icon="link">连接</button>
    <button type="button" class="nav-item" data-page="profile" data-icon="circle-user-round">我的资料</button>
    <button type="button" class="nav-item" data-page="answer" data-icon="message-square-text">回答</button>
  </nav>

  <main class="pages">
    <section class="page" data-page="connect">
      <h1>连接</h1>
      <label class="row">
        <span class="row-label">服务商</span>
        <span class="row-control">
          <select id="provider" data-setting="provider"></select>
          <span class="hint" id="provider-hint"></span>
        </span>
      </label>
      <label class="row" data-field="baseUrl">
        <span class="row-label">Base URL</span>
        <span class="row-control">
          <input type="url" data-setting="baseUrl" placeholder="https://openrouter.ai/api/v1" spellcheck="false" autocomplete="off">
          <span class="hint error" id="baseUrl-error"></span>
        </span>
      </label>
      <label class="row" data-field="key">
        <span class="row-label">API 密钥</span>
        <span class="row-control">
          <input type="password" id="provider-key" spellcheck="false" autocomplete="off">
          <span class="hint">只保存在这台电脑上。</span>
        </span>
      </label>
      <label class="row" data-field="azureEndpoint">
        <span class="row-label">Azure 端点</span>
        <span class="row-control"><input type="text" data-setting="azureEndpoint" placeholder="https://host.cognitiveservices.azure.com" spellcheck="false" autocomplete="off"></span>
      </label>
      <label class="row" data-field="minimaxRegion">
        <span class="row-label">MiniMax 区域</span>
        <span class="row-control">
          <select data-setting="minimaxRegion">
            <option value="global_en">国际</option>
            <option value="cn_zh">中国</option>
          </select>
        </span>
      </label>
      <label class="row" data-field="ollamaUrl">
        <span class="row-label">Ollama 地址</span>
        <span class="row-control"><input type="text" data-setting="apiKeys.ollama" placeholder="http://localhost:11434" spellcheck="false" autocomplete="off"></span>
      </label>
      <label class="row">
        <span class="row-label">回答模型</span>
        <span class="row-control"><input type="text" id="model" list="model-suggestions" spellcheck="false" autocomplete="off"><datalist id="model-suggestions"></datalist></span>
      </label>
      <label class="row">
        <span class="row-label">听写</span>
        <span class="row-control"><select id="stt-provider" data-setting="sttProvider"></select></span>
      </label>
      <label class="row" id="stt-key-row" hidden>
        <span class="row-label" id="stt-key-label"></span>
        <span class="row-control"><input type="password" id="stt-key" spellcheck="false" autocomplete="off"></span>
      </label>
      <div class="row">
        <span class="row-label">听写语言</span>
        <span class="row-control">
          <span class="segmented" data-setting="sttLanguage">
            <label><input type="radio" name="sttLanguage" value="zh"><span>中文</span></label>
            <label><input type="radio" name="sttLanguage" value="en"><span>English</span></label>
            <label><input type="radio" name="sttLanguage" value="auto"><span>自动识别</span></label>
          </span>
        </span>
      </div>
      <div class="row" id="whisper-row" hidden>
        <span class="row-label">本地模型</span>
        <span class="row-control" id="whisper-section"></span>
      </div>
      <div class="row" id="callers-row" hidden>
        <span class="row-label">助手访问</span>
        <span class="row-control" id="callers"></span>
      </div>
    </section>

    <section class="page" data-page="profile" hidden>
      <h1>我的资料</h1>
      <div class="row">
        <span class="row-label row-label-stack">
          <span>简历</span>
          <button type="button" class="button" id="import-resume" data-icon="upload">导入</button>
        </span>
        <span class="row-control">
          <textarea data-setting="resumeText" rows="6" placeholder="粘贴简历全文，或点左侧「导入」选择 PDF / Word"></textarea>
          <span class="hint" id="import-status"></span>
        </span>
      </div>
      <label class="row">
        <span class="row-label">目标岗位</span>
        <span class="row-control"><textarea data-setting="jobDescription" rows="4" placeholder="粘贴职位描述（JD），回答会往这个岗位上靠"></textarea></span>
      </label>
      <label class="row">
        <span class="row-label">补充说明</span>
        <span class="row-control">
          <textarea data-setting="profileNotes" rows="6" placeholder="想让 AI 知道的都写这里：离职原因、为什么选这家、期望薪资、想重点讲的经历、准备反问的问题……"></textarea>
          <span class="hint">都是选填，填得越多回答越像你。</span>
        </span>
      </label>
    </section>

    <section class="page" data-page="answer" hidden>
      <h1>回答</h1>
      <div class="row">
        <span class="row-label">自动回答</span>
        <span class="row-control">
          <label class="switch"><input type="checkbox" data-setting="autoAnswer"><span></span></label>
          <span class="hint">对方问完、停顿一下，就自动出回答。关掉后按 ⇧⌘↵ 才回答。</span>
        </span>
      </div>
      <div class="row">
        <span class="row-label">回答长度</span>
        <span class="row-control">
          <span class="segmented" data-setting="answerLength">
            <label><input type="radio" name="answerLength" value="short"><span>简短</span></label>
            <label><input type="radio" name="answerLength" value="standard"><span>标准</span></label>
            <label><input type="radio" name="answerLength" value="detailed"><span>详细</span></label>
          </span>
          <span class="hint">简短约 20 秒能说完，详细约 1 分钟。</span>
        </span>
      </div>
      <div class="row">
        <span class="row-label">字号</span>
        <span class="row-control">
          <span class="segmented" data-setting="fontSize">
            <label><input type="radio" name="fontSize" value="small"><span>小</span></label>
            <label><input type="radio" name="fontSize" value="medium"><span>中</span></label>
            <label><input type="radio" name="fontSize" value="large"><span>大</span></label>
          </span>
        </span>
      </div>
      <label class="row">
        <span class="row-label">说话风格</span>
        <span class="row-control"><textarea data-setting="aiRules" rows="4" maxlength="2000" placeholder="选填，比如：口语一点、少用术语、多举数字"></textarea></span>
      </label>
    </section>
  </main>
</body>
</html>
```

- [ ] **Step 5: `renderer/settings/settings.css`**

```css
:root {
  --accent: #3C83F5;
  --bg: #1c1d22;
  --sidebar: rgba(255, 255, 255, 0.025);
  --hair: rgba(255, 255, 255, 0.12);
  --field: rgba(0, 0, 0, 0.28);
  --tx-1: rgba(255, 255, 255, 0.95);
  --tx-2: rgba(255, 255, 255, 0.85);
  --tx-3: rgba(255, 255, 255, 0.6);
  --tx-mut: rgba(255, 255, 255, 0.4);
  --amber: oklch(0.8 0.14 72);
  --font: -apple-system, 'PingFang SC', 'SF Pro Text', system-ui, sans-serif;
  color-scheme: dark;
}
* { box-sizing: border-box; }
html, body { margin: 0; height: 100%; background: var(--bg); color: var(--tx-2); font: 13px/1.5 var(--font); -webkit-font-smoothing: antialiased; }
body { display: flex; }

.nav { display: flex; flex-direction: column; gap: 2px; padding: 14px 10px; background: var(--sidebar); border-right: 1px solid rgba(255, 255, 255, 0.06); flex-shrink: 0; }
.nav-item { display: flex; align-items: center; gap: 9px; padding: 7px 12px 7px 10px; border: 0; border-radius: 7px; background: none; color: rgba(255, 255, 255, 0.72); font: 14px var(--font); text-align: left; cursor: pointer; white-space: nowrap; }
.nav-item:hover { background: rgba(255, 255, 255, 0.05); }
.nav-item[aria-current="page"] { background: rgba(60, 131, 245, 0.24); color: #fff; }

.pages { flex: 1; min-width: 0; overflow-y: auto; }
.page { display: flex; flex-direction: column; gap: 18px; padding: 26px 32px 40px; }
h1 { margin: 0 0 4px; font-size: 20px; font-weight: 600; color: var(--tx-1); }

.row { display: flex; align-items: flex-start; gap: 16px; }
.row[hidden] { display: none; }
.row-label { flex: 0 0 84px; padding-top: 7px; color: var(--tx-3); }
.row-label-stack { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; }
.row-control { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 6px; }
.hint { font-size: 12px; color: var(--tx-mut); }
.hint:empty { display: none; }
.hint.error { color: var(--amber); }

input[type="text"], input[type="url"], input[type="password"], select, textarea {
  width: 100%;
  padding: 7px 10px;
  border-radius: 7px;
  border: 1px solid var(--hair);
  background: var(--field);
  color: var(--tx-2);
  font: 13px var(--font);
  outline: none;
}
input[type="password"], input[type="url"], #model { font-family: 'SF Mono', ui-monospace, Menlo, monospace; }
select { background: rgba(255, 255, 255, 0.07); }
textarea { resize: vertical; line-height: 1.6; }
input:focus, select:focus, textarea:focus { border-color: var(--accent); }

.segmented { display: inline-flex; align-self: flex-start; gap: 2px; padding: 2px; border-radius: 8px; background: rgba(255, 255, 255, 0.06); }
.segmented input { position: absolute; opacity: 0; pointer-events: none; }
.segmented span { display: inline-flex; align-items: center; padding: 4px 14px; border-radius: 6px; color: rgba(255, 255, 255, 0.68); cursor: pointer; white-space: nowrap; }
.segmented input:checked + span { background: rgba(255, 255, 255, 0.16); color: #fff; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.3); }
.segmented input:focus-visible + span { outline: 2px solid var(--accent); }

.switch { position: relative; display: inline-flex; align-self: flex-start; }
.switch input { position: absolute; opacity: 0; }
.switch span { display: inline-flex; align-items: center; width: 38px; padding: 2px; border-radius: 999px; background: rgba(255, 255, 255, 0.18); cursor: pointer; transition: background 160ms ease; }
.switch span::after { content: ''; width: 18px; height: 18px; border-radius: 50%; background: #fff; box-shadow: 0 1px 3px rgba(0, 0, 0, 0.4); transition: transform 160ms ease; }
.switch input:checked + span { background: var(--accent); }
.switch input:checked + span::after { transform: translateX(16px); }
.switch input:focus-visible + span { outline: 2px solid var(--accent); }

.button { display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border-radius: 6px; border: 1px solid var(--hair); background: rgba(255, 255, 255, 0.08); color: var(--tx-2); font: 12px var(--font); cursor: pointer; white-space: nowrap; }
.button:disabled { opacity: 0.45; cursor: default; }
.button.danger { color: var(--amber); }
.button-row { display: flex; flex-wrap: wrap; gap: 8px; }
.caller { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
progress { width: 100%; accent-color: var(--accent); }
```

- [ ] **Step 6: `renderer/settings/whisper-section.js`（从旧 `renderer.js` 的本地模型区迁出）**

```js
// Local whisper.cpp model management, shown only when listening uses the local model.

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  const units = ['B', 'KB', 'MB', 'GB'];
  const unit = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / (1024 ** unit);
  return `${value >= 10 || unit < 2 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`;
}

export function createWhisperSection(host, { cue, getModelId, saveModelId }) {
  host.innerHTML = `
    <select id="whisper-model"></select>
    <span class="hint" id="whisper-detail"></span>
    <progress id="whisper-progress" max="100" value="0" hidden></progress>
    <span class="button-row">
      <button type="button" class="button" id="whisper-download">下载</button>
      <button type="button" class="button" id="whisper-cancel" hidden>取消</button>
      <button type="button" class="button" id="whisper-import">导入…</button>
      <button type="button" class="button danger" id="whisper-delete">删除</button>
    </span>
    <span class="hint" id="whisper-status"></span>`;
  const $ = (id) => host.querySelector('#' + id);
  let overview = null;

  const selected = () => (overview ? overview.models.find((model) => model.id === $('whisper-model').value) : null);

  function renderState() {
    const model = selected();
    if (!model) return;
    const language = model.englishOnly ? '仅英语' : '多语言，可识别中文';
    $('whisper-detail').textContent = `${formatBytes(model.bytes)} · ${language}${model.recommended ? ' · 推荐' : ''}`;
    $('whisper-progress').hidden = !model.downloading;
    $('whisper-progress').value = model.bytes > 0 ? Math.floor((model.partialBytes / model.bytes) * 100) : 0;
    $('whisper-download').disabled = model.installed || model.downloading;
    $('whisper-download').textContent = model.installed ? '已安装' : (model.partialBytes ? '继续下载' : '下载');
    $('whisper-cancel').hidden = !model.downloading;
    $('whisper-import').disabled = model.downloading;
    $('whisper-delete').disabled = (model.installedBytes === 0 && model.partialBytes === 0) || model.downloading;
  }

  async function refresh() {
    try {
      overview = await cue.whisperModels();
      const select = $('whisper-model');
      select.innerHTML = '';
      for (const model of overview.models) {
        const option = document.createElement('option');
        option.value = model.id;
        option.textContent = `${model.label} — ${formatBytes(model.bytes)}${model.installed ? ' ✓' : ''}`;
        select.appendChild(option);
      }
      const current = getModelId();
      select.value = overview.models.some((model) => model.id === current) ? current : 'base.en';
      $('whisper-status').textContent = overview.runtime.available ? '' : overview.runtime.message;
      renderState();
    } catch (error) {
      $('whisper-status').textContent = `读取本地模型失败：${error.message}`;
    }
  }

  async function run(action, working, done) {
    const model = selected();
    if (!model) return;
    $('whisper-status').textContent = working(model);
    try {
      const result = await action(model);
      $('whisper-status').textContent = done(model, result);
    } catch (error) {
      $('whisper-status').textContent = error.message.includes('已取消') ? `${model.id} 已暂停下载，进度会保留。` : error.message;
    } finally {
      await refresh();
    }
  }

  $('whisper-model').addEventListener('change', () => { saveModelId($('whisper-model').value); renderState(); });
  $('whisper-download').addEventListener('click', () => {
    const model = selected();
    if (model) { model.downloading = true; renderState(); }
    run((m) => cue.whisperModelDownload(m.id), (m) => `正在下载 ${m.id}，可以随时取消。`, (m) => `${m.id} 已下载并通过校验。`);
  });
  $('whisper-cancel').addEventListener('click', () => { const model = selected(); if (model) cue.whisperModelCancel(model.id); });
  $('whisper-import').addEventListener('click', () => run(
    (m) => cue.whisperModelImport(m.id),
    (m) => `正在校验导入的 ${m.id}…`,
    (m, result) => (result.cancelled ? '已取消导入。' : `${m.id} 已导入并通过校验。`)
  ));
  $('whisper-delete').addEventListener('click', () => run((m) => cue.whisperModelDelete(m.id), (m) => `正在删除 ${m.id}…`, (m) => `${m.id} 已删除。`));

  cue.on('whisper:download-progress', (progress) => {
    const model = overview && overview.models.find((m) => m.id === progress.modelId);
    if (!model) return;
    model.partialBytes = progress.receivedBytes;
    model.downloading = true;
    if ($('whisper-model').value === progress.modelId) renderState();
  });
  cue.on('whisper:models-changed', refresh);

  return { refresh };
}
```

- [ ] **Step 7: `renderer/settings/settings.js`**

```js
// Settings window: every edit is saved immediately through window.cue.settingsSet.

import { icon } from '../icons.js';
import { PROVIDERS, STT_PROVIDERS, SUGGESTED_MODELS, buildPatch, readPath, providerFields, sttKeyProvider } from './settings-fields.js';
import { createWhisperSection } from './whisper-section.js';

const cue = window.cue;
const TEXT_SAVE_DELAY_MS = 400;
const $ = (selector) => document.querySelector(selector);
let settings = await cue.settingsGet();

const PROVIDER_HINTS = {
  openrouter: '一个 OpenRouter 密钥就能同时搞定回答和听写。',
  anthropic: 'Anthropic 没有听写，请在下面的「听写」里另选一个。',
  ollama: 'Ollama 在本机运行，不需要密钥；听写需要另选。',
  custom: '兼容 OpenAI 接口的服务；听写需要另选。'
};

async function save(path, value) {
  try {
    settings = await cue.settingsSet(buildPatch(path, value));
    if (path === 'baseUrl') $('#baseUrl-error').textContent = '';
    return true;
  } catch (error) {
    if (path === 'baseUrl') $('#baseUrl-error').textContent = error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    return false;
  }
}

function debounced(fn) {
  const timers = new Map();
  return (key, ...args) => {
    clearTimeout(timers.get(key));
    timers.set(key, setTimeout(() => fn(key, ...args), TEXT_SAVE_DELAY_MS));
  };
}
const saveLater = debounced(save);

// Icons on nav items and buttons.
for (const node of document.querySelectorAll('[data-icon]')) {
  node.insertAdjacentHTML('afterbegin', icon(node.dataset.icon, { size: node.classList.contains('nav-item') ? 16 : 13, stroke: 1.8 }));
}

// Navigation.
function showPage(page) {
  for (const item of document.querySelectorAll('.nav-item')) {
    if (item.dataset.page === page) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  }
  for (const section of document.querySelectorAll('.page')) section.hidden = section.dataset.page !== page;
}
for (const item of document.querySelectorAll('.nav-item')) item.addEventListener('click', () => showPage(item.dataset.page));
showPage('connect');

// Options for the two provider selects.
$('#provider').innerHTML = PROVIDERS.map((p) => `<option value="${p.id}">${p.label}</option>`).join('');
$('#stt-provider').innerHTML = STT_PROVIDERS.map((p) => `<option value="${p.id}">${p.label}</option>`).join('');

// Generic bindings for fields whose settings path is fixed.
for (const field of document.querySelectorAll('input[data-setting], textarea[data-setting], select[data-setting]')) {
  const path = field.dataset.setting;
  if (field.type === 'checkbox') {
    field.checked = readPath(settings, path) !== false;
    field.addEventListener('change', () => save(path, field.checked));
  } else if (field.tagName === 'SELECT') {
    field.value = readPath(settings, path);
    field.addEventListener('change', async () => { await save(path, field.value); refreshConnect(); });
  } else {
    field.value = readPath(settings, path);
    field.addEventListener('input', () => saveLater(path, field.value.trim()));
  }
}
for (const group of document.querySelectorAll('.segmented[data-setting]')) {
  const path = group.dataset.setting;
  for (const radio of group.querySelectorAll('input[type="radio"]')) {
    radio.checked = radio.value === readPath(settings, path);
    radio.addEventListener('change', () => { if (radio.checked) save(path, radio.value); });
  }
}

// Fields whose settings path depends on the chosen provider.
function bindDynamic(input, pathOf) {
  input.addEventListener('input', () => saveLater(pathOf(), input.value.trim()));
}
bindDynamic($('#provider-key'), () => `apiKeys.${settings.provider}`);
bindDynamic($('#model'), () => `models.${settings.provider}`);
bindDynamic($('#stt-key'), () => `apiKeys.${sttKeyProvider(settings)}`);

const whisper = createWhisperSection($('#whisper-section'), {
  cue,
  getModelId: () => readPath(settings, 'localWhisper.modelId') || 'base.en',
  saveModelId: (modelId) => save('localWhisper.modelId', modelId)
});

function refreshConnect() {
  const provider = PROVIDERS.find((p) => p.id === settings.provider) || PROVIDERS[0];
  const fields = providerFields(provider.id);
  for (const row of document.querySelectorAll('[data-field]')) row.hidden = !fields.includes(row.dataset.field);
  $('#provider-hint').textContent = PROVIDER_HINTS[provider.id] || '';
  $('#provider-key').placeholder = provider.keyPlaceholder;
  $('#provider-key').value = readPath(settings, `apiKeys.${provider.id}`);
  $('#model').value = readPath(settings, `models.${provider.id}`);
  $('#model-suggestions').innerHTML = (SUGGESTED_MODELS[provider.id] || []).map((id) => `<option value="${id}"></option>`).join('');

  const sttKey = sttKeyProvider(settings);
  $('#stt-key-row').hidden = !sttKey;
  if (sttKey) {
    $('#stt-key-label').textContent = `${STT_PROVIDERS.find((p) => p.id === sttKey).label} 密钥`;
    $('#stt-key').value = readPath(settings, `apiKeys.${sttKey}`);
  }
  const local = settings.sttProvider === 'local';
  $('#whisper-row').hidden = !local;
  if (local) whisper.refresh();
}
refreshConnect();

// Callers that asked to talk to cue (hidden until something has asked).
async function refreshCallers() {
  const state = await cue.appLinkState().catch(() => null);
  const callers = Object.entries((state && state.callers) || {});
  $('#callers-row').hidden = !callers.length;
  const host = $('#callers');
  host.innerHTML = '';
  for (const [id, scopes] of callers) {
    const allowed = Object.entries(scopes).filter(([, record]) => record && record.decision === 'granted').map(([scope]) => (scope === 'action' ? '控制' : '读取'));
    const name = (scopes.read && scopes.read.callerName) || (scopes.action && scopes.action.callerName) || id;
    const row = document.createElement('span');
    row.className = 'caller';
    row.innerHTML = '<span></span><button type="button" class="button">移除</button>';
    row.firstChild.textContent = `${name} — ${allowed.length ? allowed.join(' + ') : '已拒绝'}`;
    row.lastChild.addEventListener('click', async () => { await cue.appLinkRevoke(id); refreshCallers(); });
    host.appendChild(row);
  }
}
refreshCallers();

// Résumé import.
$('#import-resume').addEventListener('click', async () => {
  const result = await cue.pickProfileDocument();
  if (!result || result.canceled) return;
  if (result.error) { $('#import-status').textContent = `导入失败：${result.error}`; return; }
  const textarea = document.querySelector('[data-setting="resumeText"]');
  textarea.value = result.text || '';
  await save('resumeText', textarea.value.trim());
  $('#import-status').textContent = `已导入 ${result.fileName}`;
});
```

- [ ] **Step 8: 语法检查与全量测试**

Run: `for f in renderer/settings/*.js; do node --check "$f" || echo "FAIL $f"; done; npm test`
Expected: 无 `FAIL`；测试全部 PASS

- [ ] **Step 9: 在浏览器里用模拟的 `window.cue` 验证设置页**

按 Task 4 Step 9 的方式建 harness（打开 `settings/index.html`，视口 780×600），stub 中 `settingsGet` 返回 `{ provider:'openrouter', sttProvider:'openrouter', sttLanguage:'zh', apiKeys:{ openrouter:'sk-or-test' }, models:{ openrouter:'qwen/qwen3.8-flash' }, localWhisper:{ modelId:'base.en' }, autoAnswer:true, answerLength:'standard', fontSize:'medium', resumeText:'', jobDescription:'', profileNotes:'', aiRules:'' }`，`settingsSet` 把 patch 深合并进这份对象并记录到 `window.__patches` 后返回它，`appLinkState` 返回 `{ callers: {} }`，`whisperModels` 返回 `{ runtime:{ available:true }, models:[{ id:'base.en', label:'base.en', bytes:147951465, englishOnly:true, installed:false, installedBytes:0, partialBytes:0 }] }`。验证并截图：
1. 「连接」页：服务商为 OpenRouter，提示「一个 OpenRouter 密钥就能同时搞定回答和听写。」，只显示 API 密钥一个服务商字段，模型为 `qwen/qwen3.8-flash`，听写为 OpenRouter，没有额外的听写密钥框，语言选中「中文」。
2. 服务商切到「自定义」：出现 Base URL，`__patches` 最后一项为 `{ provider: 'custom' }`；再切回 OpenRouter。
3. 听写切到 Deepgram：出现「Deepgram 密钥」框；切到「本地 Whisper」：出现本地模型区。
4. 「回答」页：切换「详细」后 `__patches` 最后一项为 `{ answerLength: 'detailed' }`；关掉「自动回答」后为 `{ autoAnswer: false }`。
5. 「我的资料」页：在「补充说明」输入文字，0.5 秒后 `__patches` 最后一项为 `{ profileNotes: '…' }`。
结束后停止服务、删除仓库里生成的 `.playwright-mcp/`。

---

### Task 6: 打包、真机验证、收尾

**Files:**
- Modify: `README.md`（功能表与快捷键）
- Modify: `docs/design/prompter-card/`（菜单栏画板的图标说明改为单色图形角标）并更新原型
- Modify: `/Users/baichaowei/.claude/projects/-Users-baichaowei-work-solo-dev-cue/memory/cue-local-mac-packaging.md`（如有新发现）

- [ ] **Step 1: 全量测试与残留检查**

Run: `npm test && grep -rn "renderer.js\|styles.css\|captureScreenshot\|detectCategory\|starStories\|whyCompany\|onboarded\|\.smart\b" --include=*.js --include=*.html --include=*.cjs main.js preload.js src renderer electron-builder.cjs`
Expected: 测试全部 PASS；grep 无输出

- [ ] **Step 2: 更新 README**

把 README 里「What it does」的功能表替换为：

```markdown
| Feature | How it works |
|---|---|
| **Auto answer** | cue starts listening when it opens. When the other side finishes a question and pauses, the answer appears on its own: key points first, then a paragraph you can say out loud. |
| **Answer now** | `⇧⌘↵` (macOS) / `Ctrl+Shift+Enter` (Windows) answers the pending question, or suggests what to say next. |
| **Pause / resume** | `⇧⌘P` / `Ctrl+Shift+P`, or the menu bar icon. |
| **Hide / show the panel** | `⇧⌘/` / `Ctrl+Shift+/`, or the menu bar icon. Drag the card anywhere; cue remembers where. |
| **Settings** | Menu bar icon → Settings… (Connect · My profile · Answers). Changes apply immediately. |
```
并删除 README 中描述 `⌘↵` Assist、`⌘H` 解题、按钮行、输入框、引导页的段落（搜索 `Assist`、`⌘` `H`、`Smart`、`tutorial` 定位）。

- [ ] **Step 3: 打包、签名、安装（沿用已验证流程）**

```bash
pkill -f "/Applications/cue.app/Contents/MacOS/cue"; sleep 2
rm -rf dist/mac-arm64
CUE_BUNDLE_WHISPER=1 npx electron-builder --mac dir --arm64 2>&1 | grep -iE "error|packaging"
test -f dist/mac-arm64/cue.app/Contents/Resources/app/assets/tray/listeningTemplate.png
codesign --force --deep --sign - --identifier com.cue.overlay dist/mac-arm64/cue.app
codesign --verify --deep --strict dist/mac-arm64/cue.app
rm -rf /Applications/cue.app && ditto dist/mac-arm64/cue.app /Applications/cue.app
tccutil reset ScreenCapture com.cue.overlay; tccutil reset Microphone com.cue.overlay
open /Applications/cue.app
```
Expected: 签名校验无输出；cue 启动后菜单栏出现图标；系统弹出麦克风授权。

- [ ] **Step 4: 真机验证（授权完成后）**

请用户授权（麦克风 + 录屏与系统录音 → 退出并重新打开）。之后用 `open --env CUE_NO_PROTECT=1 /Applications/cue.app` 重开一次以便截图，并验证：
1. 面板在屏幕顶部居中，状态「收听中」计时在走，无任何按钮与输入框。
2. 用 `say -v Tingting "请你介绍一下你在上一家公司负责的最有挑战的项目"` 从扬声器播放：约 3 秒内出现问题与回答，要点在上、正文在下，回答流式时自动跟随底部。
3. 菜单栏菜单：暂停（状态变「已暂停」、图标变暂停角标）→ 继续；隐藏面板 → 显示面板；立即回答；设置… 打开设置窗口并可即时修改字号，面板字号随之变化。
4. `⇧⌘P`、`⇧⌘/`、`⇧⌘↵` 三个快捷键生效；`⌘H` 不再被 cue 占用。
验证完成后退出，并用 `open /Applications/cue.app` 正常重开（恢复防录屏）。

- [ ] **Step 5: 同步原型**

把 `docs/design/prompter-card/MenuBar.dc.html` 里的三行图例改为单色图形角标（实心标 = 收听中、暂停角标 = 已暂停、感叹号角标 = 出错了），头部状态行文案改为「收听中」（去掉计时），重新组装并更新原型链接（同一 URL）。
