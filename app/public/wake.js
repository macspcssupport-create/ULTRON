// Wake word: was something sir said addressed to Ultron, and what is the
// command? Shared by the Ultron window and its tests.
(function (root) {
  'use strict';
  // "Ultron" (with an optional "hey" or "ok" before it) and its usual mishearings.
  const WAKE = /\b(?:(?:hey|ok|okay)[\s,]+)?(?:ultron|ul[\s-]tron|altron)(?:['’]s)?\b[\s,.!?:;-]*/i;
  // A few natural lead-ins are fine; a wake word buried in another sentence is not an order.
  const LEAD = /^[\s,.;:!?-]*(?:(?:so|um+|uh+|er+|ah+|well|ok(?:ay)?|alright|hey|hi|hello|yo|there|please|just)[\s,.;:!?-]+){0,4}$/i;
  const HAS_WORDS = /[\p{L}\p{N}]/u;

  // armed: sir said just the wake word a moment ago, so this is the command.
  function parseWake(text, armed) {
    const said = String(text || '').trim();
    if (!said || !HAS_WORDS.test(said)) return { command: null, arm: false };
    const m = said.match(WAKE);
    if (m && LEAD.test(said.slice(0, m.index))) {
      const rest = said.slice(m.index + m[0].length).trim();
      if (!rest || !HAS_WORDS.test(rest)) return { command: null, arm: true };
      return { command: rest, arm: false };
    }
    return armed ? { command: said, arm: false } : { command: null, arm: false };
  }

  root.UltronWake = { parseWake };
})(typeof window !== 'undefined' ? window : globalThis);
