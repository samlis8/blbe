// Decides when to answer: after the interviewer pauses on a finished question.

// Silence after their speech ends (on top of the ~0.6 s the speech detector already waits).
// Transcription takes about a second, so a transcript usually lands after the pause has
// already passed and is answered at once.
export const QUESTION_PAUSE_MS = 300;
export const USER_ANSWERING_MS = 2000;

export function createAutoAnswer({ isQuestion, isSameQuestion, questionText, ask, setTimer = setTimeout, clearTimer = clearTimeout, now = Date.now }) {
  let heard = '';
  let translated = false;
  let queued = '';
  let lastAnswered = '';
  let timer = null;
  let busy = false;
  let enabled = true;
  let translationEnabled = false;
  let themSpeaking = false;
  let silentSince = null;
  let confirmedSilence = 0;
  let silentBeforeSound = null;

  function cancelTimer() {
    clearTimer(timer);
    timer = null;
  }

  function armTimer() {
    cancelTimer();
    const silentFor = silentSince === null ? 0 : now() - silentSince;
    const text = waiting().trim();
    const pause = /[?？]$/.test(text) && isQuestion(text) ? QUESTION_PAUSE_MS
      : /[.!。！]$/.test(text) ? 450 : /[,，、:：…]$/.test(text) ? 900 : 600;
    // VAD has already waited for quiet. Only credit it for punctuated, complete speech.
    const credit = pause <= 450 ? confirmedSilence : 0;
    timer = setTimer(onPause, Math.max(0, pause - silentFor - credit));
  }

  // One transcript per line: each is its own clause for question detection.
  function waiting() {
    return [queued, heard].filter(Boolean).join('\n');
  }

  function clear() {
    heard = '';
    queued = '';
    translated = false;
    cancelTimer();
  }

  function answer(text, mode = 'answerThis') {
    const skipTranslation = translated && !heard;
    clear();
    if (mode !== 'translate') {
      busy = true;
      lastAnswered = text;
    }
    ask({ mode, text, ...(skipTranslation ? { translated: true } : {}) });
  }

  // Greetings and small talk around the question are left out of the request.
  function cleaned(text) {
    return questionText(text) || text;
  }

  // The answer on screen already covers a repeated question.
  function answerUnlessRepeated(heardText) {
    // A queued question remains a question when a later clarification ends in a period.
    const containsQuestion = Boolean(queued) || isQuestion(heardText);
    if (!translationEnabled && !containsQuestion) { clear(); return; }
    // Translation must include statements and greetings, not just the question.
    const text = translationEnabled ? heardText.trim() : cleaned(heardText);
    const mode = translationEnabled && !containsQuestion ? 'translate' : 'answerThis';
    if (isSameQuestion(text, lastAnswered)) clear();
    else answer(text, mode);
  }

  function onPause() {
    timer = null;
    if (!enabled) return;
    if (!waiting().trim()) return;
    if (!translationEnabled && !queued && !isQuestion(heard)) return;
    if (translationEnabled && (busy || translated)) {
      // Translate only fresh speech. Keep one combined follow-up for the answer lane.
      if (heard.trim()) {
        const fresh = heard;
        heard = '';
        const duplicate = isQuestion(fresh) && (isSameQuestion(fresh, lastAnswered) ||
          queued.split('\n').some(line => line && isSameQuestion(fresh, line)));
        if (!duplicate) {
          ask({ mode: 'translate', text: fresh });
          if (queued || isQuestion(fresh)) {
            queued = [queued, fresh].filter(Boolean).join('\n');
            translated = true;
          }
        }
      }
      if (!busy && queued) answerUnlessRepeated(queued);
    } else if (busy) {
      queued = waiting();
      heard = '';
    } else {
      answerUnlessRepeated(waiting());
    }
  }

  return {
    // The pause only counts once the interviewer has stopped talking: a transcript can
    // land mid-sentence, and answering then would talk over the rest of the question.
    // durationMs 0 marks a sound too short to be speech (a click): the silence before it still counts.
    onThemSpeech(speaking, durationMs, silenceMs = 0) {
      themSpeaking = speaking;
      if (speaking) {
        silentBeforeSound = silentSince;
        silentSince = null;
        cancelTimer();
        return;
      }
      if (durationMs !== 0) confirmedSilence = Math.max(0, silenceMs);
      silentSince = durationMs === 0 && silentBeforeSound !== null ? silentBeforeSound : now();
      if (waiting()) armTimer();
    },
    onThemTranscript(text) {
      if (isQuestion(text) && heard && isSameQuestion(text, heard.split('\n').at(-1))) return;
      heard = heard ? heard + '\n' + text : text;
      if (!themSpeaking) armTimer();
    },
    // A long stretch of my own speech means I am already answering what they just said.
    // A question already waiting for the current answer stays: people fill while they wait.
    // If they were talking during that stretch, it is their voice from the speakers.
    onYouSpeechEnd(durationMs) {
      if (translationEnabled) return;
      if (durationMs < USER_ANSWERING_MS) return;
      if (themSpeaking || (silentSince !== null && now() - silentSince < durationMs)) return;
      heard = '';
      if (!queued) cancelTimer();
    },
    onAnswerStart() {
      busy = true;
    },
    onAnswerEnd(ok = true) {
      busy = false;
      if (!ok) lastAnswered = '';
      if (!queued) return;
      if (!enabled) clear();
      // If they are still talking, leave it for onThemSpeech(false) -> the pause timer -> onPause.
      else if (!themSpeaking && !(translated && heard)) answerUnlessRepeated(waiting());
    },
    answerNow() {
      if (busy) return;
      const text = waiting();
      if (text.trim()) {
        answer(cleaned(text));
      } else {
        busy = true;
        lastAnswered = '';
        ask({ mode: 'say', text: '' });
      }
    },
    setEnabled(value) {
      enabled = value;
    },
    setTranslationEnabled(value) {
      translationEnabled = value;
    },
    reset() {
      clear();
      lastAnswered = '';
      busy = false;
      themSpeaking = false;
      silentSince = null;
      silentBeforeSound = null;
      confirmedSilence = 0;
    },
    resetSession() {
      clear();
      lastAnswered = '';
      busy = false;
      themSpeaking = false;
      silentSince = null;
      silentBeforeSound = null;
      confirmedSilence = 0;
    }
  };
}
