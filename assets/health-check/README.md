# Chinese diagnostic sample

`sample-zh.wav`: 16 kHz, mono, signed PCM16, 4.57 seconds.

Transcript: 你好，这是声音检测。现在开始模拟面试。

Locally synthesized with macOS Tingting and converted to PCM16 with FFmpeg; no user recording or personal information. The diagnostic checks at least two of “声音”, “检测”, and “面试”. This file is included by the existing `assets/**/*` packaging rule.

On macOS, the system-audio check plays this file through a separate `/usr/bin/afplay` process for at most 20 seconds, stopping after capture or cancellation. Other platforms open it in the user's external player. Actual loopback transcription must still verify that the backend captured the clip.
