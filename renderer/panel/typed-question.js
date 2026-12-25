// Local interaction state for the small manual-question input at the bottom of the panel.

export function createTypedQuestion({ ask, isReady }) {
  let draft = '';
  let focused = false;
  let pointerOn = false;
  let dismissed = false;
  let composing = false;

  function state() {
    return {
      draft,
      focused,
      visible: (pointerOn && !dismissed) || focused || Boolean(draft)
    };
  }

  function submit() {
    if (composing || !isReady()) return 'ignore';
    const text = draft.trim();
    if (!text) return 'ignore';
    ask({ mode: 'answerThis', text, source: 'typed' });
    draft = '';
    return 'send';
  }

  return {
    state,
    onPointerChange(value) {
      // A fresh entry ends Esc dismissal, even when Esc was pressed outside the card.
      if (value && !pointerOn) dismissed = false;
      pointerOn = value;
    },
    onFocus() {
      focused = true;
      dismissed = false;
    },
    onBlur() {
      focused = false;
    },
    onInput(value) {
      draft = typeof value === 'string' ? value : '';
      if (draft) dismissed = false;
    },
    onCompositionStart() {
      composing = true;
    },
    onCompositionEnd() {
      composing = false;
    },
    reset() {
      draft = '';
      focused = false;
      dismissed = false;
      composing = false;
    },
    submit,
    onKeydown(event) {
      if (composing || event.isComposing || event.keyCode === 229) return 'ignore';
      if (event.key === 'Escape') {
        draft = '';
        focused = false;
        dismissed = true;
        return 'escape';
      }
      if (event.key !== 'Enter') return 'ignore';
      return submit();
    }
  };
}
