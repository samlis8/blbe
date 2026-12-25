# cue 提词卡改版设计

- 日期：2026-09-16
- 分支：`zh-cn`
- 原型：https://claude.ai/artifact/VciDF1bMZk3PsvCJTxeG8b（v3「精简交互」），画板源文件在 `docs/design/prompter-card/`
- 场景：腾讯会议里的纯语音中文面试。打开 cue 就开始听，对方问完自动出回答，面板上没有需要操作的东西。

## 1. 目标与非目标

**目标**
1. 面板只有一张「提词卡」：状态行 → 当前问题 → 要点 → 完整说法；往上滑看上一题。
2. 打开即收听；对方停顿后自动回答；回答自动跟到底部。
3. 所有控制放到菜单栏（Tray）；全局快捷键只留 3 个。
4. 设置改为独立窗口，三页：连接 / 我的资料 / 回答；改动即时保存。
5. 删掉用不到的交互和代码，不留死代码。

**非目标**
- 不改转写、LLM 服务商的接入方式（上一轮已完成 OpenRouter、转写语言）。
- 不做 Windows 专属的新交互（Tray 和快捷键跨平台可用即可）。
- 不引入前端框架或组件库：项目是原生 JS，设置页只有十来个表单控件，用原生控件足够。

## 2. 交互规格

### 2.1 面板（提词卡）状态

| 状态 | 触发 | 显示 |
|---|---|---|
| 未连接 `setup` | 当前服务商不可用（`createLLM(settings).ready === false`） | 「还没连接 AI」+ 唯一按钮「去设置」 |
| 等待 `idle` | 收听中，还没有回答 | 状态行 + 「对方说完问题后，这里会自动出现回答」 |
| 对方在说 `speaking` | `vad:state` 里 `them` 正在说话 | 波形 + 「对方正在说话…」（有历史回答时显示在卡片顶部，不遮盖回答） |
| 没听到声音 `silent` | 开始收听 20 秒内没有任何 `them` 语音活动 | 「还没听到对方的声音」+ 检查提示；一有 `them` 活动就消失 |
| 回答中 `answering` | `llm:start` → `llm:done` | 问题、要点、完整说法流式出现，卡片边缘呼吸光 |
| 出错 `error` | 转写或采集出错（回答出错只显示在对应回答条目里，不影响卡片状态） | 橙色描边 + 一行错误，状态点变橙「转写中断」；转写错误在下一条转写成功后恢复，采集错误要等采集重新成功启动才恢复 |
| 暂停 `paused` | 菜单或 ⌥⌘P（Windows：Ctrl+Alt+P）暂停；原计划的 ⇧⌘P 与 VS Code 命令面板、macOS「页面设置」冲突，改用 Alt | 灰点「已暂停」，保留最后一题；暂停会清除当前的错误状态 |
| 授权请求 `consent` | 外部程序请求访问 cue（app-link，很少出现） | 保留现有的「允许 / 不允许」小卡片，处理完即消失 |

- 状态行：左侧状态点 + 文案 + 本次收听计时（mm:ss）；右侧「已隐身」仅在窗口开启防录屏时显示。
- 问答历史：最多保留 20 题，按时间从上到下，最新一题在底部；上一题整体变暗。
- 自动滚动：新回答开始时滚到底；流式输出时跟随底部；用户往上翻时暂停跟随，直到下一题开始。
- 拖动：卡片的空白区域（状态行、内边距）是拖动区域；回答文字区域可滚动、可选中，不参与拖动。位置沿用现有 `windowX/windowY` 记忆，首次在屏幕顶部居中。
- 鼠标穿透：沿用现有逻辑，卡片以外的透明区域不挡鼠标。
- 字号：`small | medium | large` 映射到 CSS 变量。

### 2.2 自动回答

- 「对方」转写到达时累积到当前问题缓冲；只有在 VAD 判定对方说话结束后才开始计时静默 1.5 秒（对方话说到一半不抢答），静默期满后若缓冲被判定为完整问题（`question-detect.js`；以逗号、顿号、冒号、分号结尾视为还没说完）且「自动回答」开启，发起 `answerThis`。
- 回答生成中又来新问题：排队，当前回答结束后立即回答新问题。
- 「我」持续说话超过 2 秒：视为在回答，清空问题缓冲。
- `⇧⌘↵ 立即回答`：缓冲里有内容就用 `answerThis` 回答它；缓冲为空则用 `say`，按最近对话生成下一句。

### 2.3 菜单栏（Tray）

```
● 收听中                  （不可点，彩色圆点）
────────────
暂停收听 / 继续收听      ⌥⌘P
隐藏面板 / 显示面板      ⇧⌘/
立即回答                 ⇧⌘↵
────────────
设置…                    ⌘,
退出 cue                 ⌘Q
```

- 菜单是静态的，首行状态文案不带计时（计时只在面板里显示）；状态按优先级取第一个命中的，顺序是：还没连接 AI → 已暂停 → 出错了 → 收听中 → 未开始。
- 暂停快捷键是 `⌥⌘P`（`CommandOrControl+Alt+P`，Windows 为 Ctrl+Alt+P）：原计划的 `⇧⌘P` 是 VS Code 的命令面板、也是 macOS 的「页面设置」，改用 Alt 避免冲突。
- 图标使用 macOS template 图片，能自动适配深浅色菜单栏；状态靠图形区分：收听中为实心标，暂停时带暂停角标，出错时带感叹号角标。菜单首行用彩色圆点标出状态。原型里的彩色角标改为这种实现，因为 template 图片不支持彩色。
- 使用 Electron 原生 `Tray` + `Menu`，不自绘菜单。

### 2.4 快捷键

只注册 `CommandOrControl+Alt+P`（暂停/继续，macOS 显示为 ⌥⌘P，Windows 为 Ctrl+Alt+P；`⇧⌘P` 与 VS Code 命令面板、macOS「页面设置」冲突，改用 Alt）、`CommandOrControl+Shift+/`（显示/隐藏面板）、`CommandOrControl+Shift+Return`（立即回答）。删除 `⌘↵`、`⌘H`、`⌘⇧X`。`⌘Q`、`⌘,` 只作为菜单的快捷键标注，不注册成全局快捷键。

### 2.5 设置窗口

独立的普通 `BrowserWindow`（有标题栏，不隐藏于录屏，不置顶），从菜单栏或「去设置」打开，已打开则聚焦。所有字段改动即时保存（文本框防抖 400ms），不需要「完成」按钮。

| 页 | 字段 |
|---|---|
| 连接 | 服务商（下拉：OpenRouter、OpenAI、Anthropic、Gemini、Groq、MiniMax、Azure AI、Ollama、自定义）；只显示所选服务商需要的字段（API 密钥 / Base URL / Azure 端点 / MiniMax 区域 / Ollama 地址）；回答模型（`<input list>` + 推荐列表）；听写（下拉：自动、OpenRouter、OpenAI、Deepgram、Gemini、本地）；所选听写服务商需要另一个密钥时才显示该密钥框；选「本地」时显示现有的 whisper 模型管理区；听写语言（中文 / English / 自动识别）；有外部程序接入时才显示「助手访问权限」列表 |
| 我的资料 | 简历（可导入 PDF/Word）、目标岗位（JD）、补充说明 |
| 回答 | 自动回答开关、回答长度（简短/标准/详细）、字号（小/中/大）、说话风格（原「AI 规则」） |

首次启动：当前服务商不可用时自动打开设置窗口（替代原 5 步引导页）。

## 3. 架构

### 3.1 分层

```
main.js（接入层：窗口、IPC、生命周期，编排下面的模块）
  ├─ src/tray.js            菜单栏：根据状态构建 Tray/Menu（新增）
  ├─ src/stt*.js / segmented-transcriber.js / openrouter.js   转写（已有）
  ├─ src/llm.js / prompts.js / interview-context.js           回答（已有，改）
  └─ src/store.js           设置持久化，唯一写入口（已有，改）
preload.js                  IPC 契约（改）
renderer/panel/             提词卡窗口（重写，ES Module）
  ├─ index.html / panel.css
  ├─ panel.js               入口：接 IPC，把事件交给 state，调用 view 渲染
  ├─ panel-state.js         纯函数状态机 reduce(state, event)（可单测）
  ├─ auto-answer.js         问题缓冲与自动回答调度（注入定时器，可单测）
  ├─ view.js                state → DOM
  ├─ markdown.js            从旧 renderer.js 迁出的安全 Markdown 渲染（可单测）
  ├─ audio-capture.js       麦克风 + 系统声音采集（从旧 renderer.js 迁出）
  └─ question-detect.js     问句判断（已有，改为 ES Module）
renderer/settings/          设置窗口（新增，ES Module）
  ├─ index.html / settings.css / settings.js
renderer/permissions.html   不变
renderer/icons.js           改为 ES Module 导出
assets/tray/                菜单栏图标 PNG（template，@1x/@2x）
```

- 状态归属：面板里的所有显示状态只由 `panel-state.js` 的 `reduce` 产生，`view.js` 只读。设置只经 `settings:set` 写入 `store.js`，写入后 main 向所有窗口广播 `settings:changed`。收听状态只由 main 的 `setCapturing` 写入。
- 渲染进程不再往 `window` 上挂自定义对象（`window.cue` 是 preload 暴露的契约，保留）。
- 已验证：Electron 33 在已注册 `setDisplayMediaRequestHandler` 时，不需要用户点击就能调用 `getDisplayMedia` 并拿到系统声音轨道，所以可以直接自动开始收听。
- 已验证：ES Module 可从 `file://` 加载。

### 3.2 IPC 契约变化

| 通道 | 方向 | 变化 |
|---|---|---|
| `settings:open` | 渲染 → main | 新增：打开或聚焦设置窗口 |
| `settings:changed` | main → 所有窗口 | 新增：设置写入后广播完整设置 |
| `app:state` | main → 面板 | 新增：`{ ready, capturing, paused, protected }` |
| `answer:now` | main → 面板 | 新增：快捷键或菜单触发「立即回答」 |
| `ask` | 面板 → main | 保留，`mode` 只允许 `answerThis`、`say` |
| `transcript:clear`、`hide:toggle` | — | 删除 `transcript:clear`；`hide:toggle` 改由 main 直接显示/隐藏窗口 |
| `capture:toggle` | — | 删除。收听只由 main 控制（启动、暂停、设置变化），面板通过已有的 `capture:state` 事件启动或停止音频采集 |

### 3.3 数据模型（store.js）

- 新增：`answerLength: 'standard'`、`fontSize: 'medium'`、`profileNotes: ''`。
- 删除：`smart`、`onboarded`、`starStories`、`whyCompany`、`whyLeaving`、`workStyle`、`salaryTarget`、`questionsToAsk`。
- 暂停状态不持久化，只存在 main 的内存里；重启 cue 就恢复收听。
- `models` 从 `{ provider: { fast, smart } }` 改为 `{ provider: 'model-id' }`。
- 不写迁移代码：这是个人分支，唯一的用户数据文件在实施时一次性改好（上述被删字段目前都为空）。

### 3.4 回答内容（prompts / interview-context）

- `MODES` 只保留 `answerThis`、`say`；删除 `assist`、`leetcode`、`followup`、`recap`、`ask`，以及只为它们服务的截屏代码 `src/screen.js`。
- 输出格式统一：先 2–3 行 `- ` 开头的要点（关键词用 `**` 加粗），空一行，再一段能直接说出口的完整回答。
- 回答长度：简短 ≈ 80 字、标准 ≈ 180 字、详细 ≈ 300 字，写进系统提示。
- `interview-context.js`：去掉只认英文标题的分段识别，简历原文整段注入（截断到 6000 字），目标岗位 JD 截断到 2000 字，统一注入「简历 + 目标岗位 + 补充说明」。
- `llm:start` 不再发送 `category`。

## 4. 错误处理

卡片级错误状态（`error` 模式、Tray 变出错图标）只由转写和采集错误触发；回答（LLM）出错不改变卡片状态，只显示在触发它的那一条回答里。

- 转写出错：`segmented-transcriber` 的 `onError`、`handleSttError`、流式 `onError` 统一走 `reportTranscriptionError(message)`，同时更新面板状态和 Tray 图标；下一条转写成功后恢复。
- 采集出错（麦克风或系统声音）：走 `reportCaptureError(message)`，面板显示一行原因（沿用现有的分类文案），Tray 图标变成出错状态；这类错误要等采集重新成功启动才清除，不会因为某条转写成功而提前消失。
- 回答出错：`llm:error` 只更新当前那条流式回答（没有流式条目时补一条新的），错误显示在该条底部；卡片不进入 `error` 态。
- 未连接：不发请求，直接显示「还没连接 AI」。
- 暂停会清除当前的转写/采集错误状态（不影响某条回答自身已经显示的出错）。

## 5. 测试

- 纯逻辑单测（`node --test`，通过 `import()` 加载 ES Module）：`panel-state`（各状态流转、历史上限、暂停、出错恢复）、`auto-answer`（静默触发、排队、我方插话清空、立即回答两种分支）、`markdown`（要点与加粗、流式中途的不完整标记、转义）、`question-detect`（已有）。
- main 侧：`tray.js` 的菜单模板生成（纯函数，按状态输出菜单项）；`prompts` 的输出格式与长度；`interview-context` 的新注入；`store` 新默认值；`llm` 的 `models` 新结构。
- 删除被删功能对应的测试，其余测试保持全绿。
- 手动验证：打包安装后，在腾讯会议或本地播放一段面试音频，完整走一遍：自动收听 → 自动回答 → 滚动 → 暂停 → 隐藏 → 立即回答 → 设置即时生效。

## 6. 风险

- 删除功能较多，外部接入（app-link）只用到 `set_capturing`，不受影响。
- 每次重新打包都要重新授权（临时签名导致）。改版完成后再询问是否配置固定的本地签名证书。
