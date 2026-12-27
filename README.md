<div align="center">

# blbe

**An open-source desktop copilot for Mandarin interview practice and bilingual conversations.**

**English** · [简体中文](README.zh-CN.md)

[Get started](#get-started) · [Mock interviews](#mock-interviews) · [Live conversations](#live-conversations) · [Privacy](#privacy-and-storage)

</div>

Prepare for a specific role with a five-question mock interview based on your résumé. During a practice call, blbe keeps the other speaker’s words, a Chinese translation, and suggested responses together in a floating panel. You can compare Chinese and English phrasing without switching windows.

Choose speech recognition and text generation independently. Pair local Whisper with Ollama to process both on your computer, or connect cloud services using your own credentials. Cloud providers may charge for usage.

> [!IMPORTANT]
> The desktop interface and mock interview feedback are in Simplified Chinese. The language links above switch the documentation. Live reference answers can be in Chinese, English, or both.
>
> Obtain consent before capturing conversations and follow the rules of your meeting or interview. Screen sharing and recording tools may still show the panel, even with window protection enabled.

## Mock interviews

Add your résumé under **Settings → My profile** (设置 → 我的资料). Include the job description to give the interviewer a clearer sense of the role. Connect an answer model, then open **模拟面试** from the panel or press **⌘ ⇧ M** on macOS or **Ctrl + Shift + M** on Windows and Linux.

1. **Answer one question at a time.** The interviewer asks five questions in Simplified Chinese. It uses your earlier responses to choose follow-ups, moving from motivation and background to specific decisions and trade-offs.
2. **Review what you said.** Type or dictate your response, correct any transcription errors, then choose **下一题**. After the fifth answer, choose **完成并评分**.
3. **Compare your answers with examples.** The report includes an overall score out of 100, feedback on relevance, specificity, structure and evidence, and a sample answer for each question. Use the examples to identify missing details and verify every claim against your own experience.

If scoring fails, retry it from the panel. Scores are practice feedback and can vary between runs.

## Live conversations

blbe transcribes your microphone and system audio separately. When the other speaker pauses, the panel can translate the utterance into Simplified Chinese. With automatic generation enabled, detected questions also trigger suggested answers based on your profile and the conversation.

| What you want to do | How it works |
| --- | --- |
| Follow an English conversation | Choose **English** or **自动识别** for transcription. Chinese translation covers statements and greetings as well as questions. |
| Rehearse an answer in both languages | Enable both answer languages. The Chinese answer appears first. The model then adapts it into English, preserving the examples and structure. The panel shows both versions side by side when space allows. |
| Practice in English only | Enable English before disabling Chinese. The model answers directly in English. Choose **简单清楚** for short, simple sentences or **自然表达** for conversational phrasing. |
| Correct a misunderstood question | Edit the recent transcript and prioritize the corrected question. You can also type a question directly to skip the translation step. |
| Refine a response | Shorten it, request another example, or ask for a term to be explained. Each revision keeps the original available. |
| Stop a response | Stop generation to keep partial text and clear queued questions. Pause listening separately to stop audio capture. |

Under **Settings → Connection → 分任务设置模型**, you can enter separate model IDs for live translation, English answers and mock interviews. Each provider keeps its own overrides. Blank fields inherit the answer model. Mock questions and scoring share one model.

The answer model is prompted to lead with a conclusion and short points. The panel highlights an opening bullet list as an outline while the spoken answer streams below it. Both come from one request. Plain text still displays if the model skips the list.

Open **面试控制与历史 → 本次会话性能诊断** in the panel to inspect latency by output. The table shows the latest value, median and 95th percentile in milliseconds. Measurements stay in memory for this session. Speech timing is estimated from detected silence and may overlap with streaming transcription.

**Context mode** defaults to 质量优先 (original limits). 智能均衡 keeps skills and notes for recognized knowledge questions. For a single named project it keeps the résumé introduction, matching section, job description and notes. Use standalone headings such as `Project: Checkout`. 速度优先 trims skills or job details further. Ambiguous questions retain the original context. Automatic length is optional and independent. See the [benchmark](docs/answer-benchmark.md) for latency and quality caveats.

**Earlier conversation context** is off by default. Enable **关联较早的对话** in **翻译与回答** to match keywords locally across the latest 200 turns of the active session. For short follow-ups such as “Why did you choose it?”, the app looks for an earlier decision by the candidate. It skips tied matches. Up to three earlier excerpts of 320 characters each accompany the recent conversation sent to the answer model. This may increase input costs. No additional model request is made.

While an answer streams, new speech can be translated separately. Follow-up questions are combined for the next answer. Stopping generation cancels both active streams and clears pending work.

Chinese translation is optional. At least one answer language must remain enabled. With both answers enabled, a failed Chinese answer prevents the English version from running. A successful translation remains visible. Each enabled output can incur a separate model request.

### Session history

Save a session manually to keep its transcript and responses, including partial answers. Search saved sessions, restore one for follow-up questions, export Markdown, or delete a record. Restoring replaces the active conversation and pauses listening while keeping your current provider and profile. Deleting a record leaves exported files intact.

## Get started

Install Git and Node.js 22.12 or later. Check [Releases](https://github.com/samlis8/blbe/releases) for packaged builds or run the source directly.

```bash
git clone https://github.com/samlis8/blbe.git
cd blbe
npm ci
npm start
```

### First launch

Open **设置** (Settings) from the menu bar or system tray.

1. **连接 · Connection** — Select an answer model and a transcription service. For a single-provider setup, choose OpenRouter for both and supply a key with access to the selected models.
2. **我的资料 · My profile** — Paste a résumé or import a PDF or Word document. Add a target role, job description, and notes. A résumé is required for mock interviews and optional for live assistance.
3. **翻译与回答 · Translation and answers** — Automatic generation, Chinese translation, and Chinese answers are on by default. English answers are off. Adjust answer length, font size, and writing instructions here.
4. **连接 → 开始检测 · Run diagnostics** — Pause listening first. Speak into your microphone, play the test clip, and confirm that you can hear it. The check uses sample material and may incur provider charges. Resume listening when ready.

### Providers

| Task | Options |
| --- | --- |
| Answers, translation, interview questions and scoring | OpenRouter, Replicate, OpenAI, Anthropic, Gemini, Groq, MiniMax, Azure AI, Ollama, or an OpenAI-compatible endpoint |
| Transcription | Automatic selection, OpenRouter, OpenAI, Deepgram, Groq, Gemini, or local Whisper |

For **Azure AI**, enter the endpoint and use the deployment name in the model field. For **自定义** (Custom), enter the base URL and model ID for an OpenAI-compatible Chat Completions endpoint. Leave the key blank only if the server accepts unauthenticated requests. **Ollama** typically listens at `http://127.0.0.1:11434`.

### Local transcription

When running from source, run `npm run prepare:whisper` in the project directory to prepare the whisper.cpp runtime. macOS requires CMake and Xcode Command Line Tools. Windows x64 and Linux x64/arm64 use checksum-verified binaries.

Choose **本地 Whisper** under **连接** and download or import a model. The default `base.en` recognizes English only. Choose a multilingual model for Mandarin or mixed-language conversations.

One local Whisper server handles both audio channels. It queues speech segments for transcription and keeps audio on the device. If you pair it with a cloud answer model, the text needed for generation still goes to that provider.

## Keyboard shortcuts

| Action | macOS | Windows / Linux |
| --- | --- | --- |
| Answer now | ⌘ ⇧ Enter | Ctrl + Shift + Enter |
| Pause or resume listening | ⌘ ⌥ P | Ctrl + Alt + P |
| Show or hide the panel | ⌘ ⇧ / | Ctrl + Shift + / |
| Session history | ⌘ ⇧ H | Ctrl + Shift + H |
| Mock interview | ⌘ ⇧ M | Ctrl + Shift + M |
| Settings | ⌘ , | Ctrl + , |

If another application reserves a shortcut, use the corresponding panel or tray control.

## Platform notes and troubleshooting

- **macOS** — Allow Microphone and Screen Recording access. System audio capture requires macOS 14.4 or later. Relaunch when prompted. Rebuilding the app can reset permissions.
- **Windows** — Enable microphone access for desktop apps. If you hear only your own side in the transcript, check the meeting app’s output device and system volume.
- **Linux** — AppImage build scripts target x64 and arm64. Audio capture, global shortcuts, and window protection depend on the desktop environment. Run diagnostics before a call.

If typed questions work but speech recognition fails, check transcription permissions, the selected language, and audio model access. A key that works for text generation may lack access to speech models.

## Privacy and storage

| Data | Where it goes |
| --- | --- |
| API keys | blbe encrypts keys with [Electron safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage) before writing them to `blbe-data.json` in the application’s user data directory. |
| Audio | Local Whisper processes audio on your device. Cloud transcription sends speech to the configured service. Saved sessions exclude recordings. |
| Profile and requests | Résumé, role, notes, and service URLs are stored locally in plain text. Model requests may include profile details and conversation text. Verify custom endpoints before sending data. |
| Session history | Only explicitly saved sessions are written to local history. Session JSON and Markdown exports contain unencrypted text. |

**Key storage and upgrades.** Encryption depends on your OS account and credential store. blbe rejects Linux’s `basic_text` backend and refuses to save credentials when encryption is unavailable. If decryption fails, it blocks writes to preserve your settings. Unlock the original account’s credential store and restart blbe.

blbe reads settings only from `blbe-data.json`. If it finds plaintext API keys there, it attempts to encrypt them and replace the file atomically. If that fails, the original file may still contain plaintext keys. Keep credentials out of URLs, notes, prompts, logs, and screenshots.

## Development

| Command | Purpose |
| --- | --- |
| `npm test` | Run automated tests |
| `npm run test:panel-ui` | Exercise the Electron panel on a graphical desktop |
| `npm run pack` | Create an unpacked application in `dist/` |
| `npm run dist:mac` | Build a macOS ZIP |
| `npm run dist:win` | Build a Windows installer |
| `npm run dist:linux` | Build a Linux x64 AppImage |
| `npm run dist:linux:arm64` | Build a Linux arm64 AppImage |

The Electron main process starts in [main.js](main.js). The [renderer](renderer/) contains the panel and settings UI. The [source modules](src/) handle providers, audio, and storage. Please remove sensitive data before [reporting an issue](https://github.com/samlis8/blbe/issues).

## Credits and license

blbe is a fork of [cue](https://github.com/Blueturboguy07/cue) by Blueturboguy07, adapted for Mandarin interviews and bilingual practice. The original project drew inspiration from Cluely, Interview Coder, `pickle-com/glass`, and `sohzm/cheating-daddy`.

Local transcription uses [whisper.cpp](https://github.com/ggml-org/whisper.cpp) under the MIT License. Packaged runtimes include its license notice.

blbe is licensed under [GPL-3.0-or-later](LICENSE).
