// One diagnostic capture. No connection to the interview transcript or answer queue.
export function createHealthAudioCapture({ mediaDevices, AudioContext, MediaStream, setTimer = setTimeout, clearTimer = clearTimeout, now = Date.now }) {
  let cancel = null;
  return {
    stop() { cancel?.(); },
    capture(channel, durationMs = 6000, onStarted = () => {}) {
      cancel?.();
      return new Promise((resolve) => {
        let ended = false;
        let captureStartedAt = null;
        let stream, context, source, processor, sink, timer;
        const endedTracks = [];
        const trackEnded = () => finish({ arrayBuffer: new ArrayBuffer(0), activeFrames: 0, errorName: 'NotFoundError' });
        const pieces = [];
        let activeFrames = 0;
        let silentSamples = 0;
        let lastActivePiece = 0;
        const cleanup = () => {
          clearTimer(timer);
          for (const track of endedTracks) track.removeEventListener?.('ended', trackEnded);
          stream?.getTracks().forEach((track) => track.stop());
          if (processor) { processor.onaudioprocess = null; processor.disconnect(); }
          source?.disconnect();
          sink?.disconnect();
          if (context) Promise.resolve(context.close()).catch(() => {});
        };
        const finish = (result) => {
          if (ended) return;
          ended = true;
          cleanup();
          if (cancel === stop) cancel = null;
          resolve({ ...result, captureElapsedMs: captureStartedAt === null ? 0 : Math.max(0, now() - captureStartedAt) });
        };
        const finishAudio = () => {
          const audio = channel === 'you' ? pieces.slice(0, lastActivePiece) : pieces;
          const output = new Uint8Array(audio.reduce((size, part) => size + part.length, 0));
          let offset = 0;
          for (const part of audio) { output.set(part, offset); offset += part.length; }
          finish({ arrayBuffer: output.buffer, activeFrames });
        };
        const stop = () => finish({ cancelled: true });
        cancel = stop;
        (async () => {
          try {
            stream = channel === 'you'
              ? await mediaDevices.getUserMedia({ audio: { channelCount: 1, sampleRate: 16000 } })
              : await mediaDevices.getDisplayMedia({ video: true, audio: true });
            if (ended) { stream.getTracks().forEach((track) => track.stop()); return; }
            stream.getVideoTracks().forEach((track) => track.stop());
            const tracks = stream.getAudioTracks();
            for (const track of tracks) { track.addEventListener?.('ended', trackEnded, { once: true }); endedTracks.push(track); }
            if (!tracks.length) throw Object.assign(new Error('no audio track'), { name: 'NotFoundError' });
            captureStartedAt = now();
            context = new AudioContext({ sampleRate: 16000 });
            source = context.createMediaStreamSource(new MediaStream(tracks));
            processor = context.createScriptProcessor(2048, 1, 1);
            processor.onaudioprocess = (event) => {
              if (ended) return;
              const input = event.inputBuffer.getChannelData(0);
              let energy = 0;
              const pcm = new Int16Array(input.length);
              for (let i = 0; i < input.length; i++) {
                energy += input[i] * input[i];
                pcm[i] = Math.max(-1, Math.min(1, input[i])) * 32767;
              }
              const active = Math.sqrt(energy / input.length) > 0.006;
              if (active) activeFrames++;
              // Keep system audio intact; omit leading microphone silence from the volume check.
              if (channel !== 'you' || activeFrames > 0) pieces.push(new Uint8Array(pcm.buffer));
              if (active) { silentSamples = 0; lastActivePiece = pieces.length; }
              else silentSamples += input.length;
              if (channel === 'you' && activeFrames >= 3 && silentSamples >= (context.sampleRate || 16000) * 0.6) finishAudio();
            };
            sink = context.createGain();
            sink.gain.value = 0;
            source.connect(processor); processor.connect(sink); sink.connect(context.destination);
            timer = setTimer(finishAudio, durationMs);
            onStarted();
          } catch (error) {
            finish({ arrayBuffer: new ArrayBuffer(0), activeFrames: 0, errorName: error.name || 'UnknownError' });
          }
        })();
      });
    }
  };
}
