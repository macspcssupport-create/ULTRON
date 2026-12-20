// Adaptive screen watching: the top strip only looks at the screen for a request that
// asks about what is visible or asks ULTRON to do something on this PC. Plain questions,
// writing and chat-only requests are answered without a screenshot or OCR pass.

// A clear mention of the screen or the desktop itself always needs a fresh look.
const SCREEN_WORD = '(?:screen|monitor|display|desktop|taskbar|window|tab|page|browser)';
const SCREEN_MOD = '(?:my|the|this|that|current|whole|entire|front|active|foreground|open|other|second|third|left|right|main|primary|secondary|external|built-in|laptop|portrait|landscape)';
const SCREEN_REF = [
  new RegExp(`\\b(?:${SCREEN_MOD}\\s+){1,2}${SCREEN_WORD}\\b`, 'i'),
  /\b(?:on|at|from|across)\s+(?:my\s+|the\s+)?(?:screen|monitor|display|desktop)\b/i,
  /\b(?:screen|monitor|display|desktop)\s*(?:shot|grab|capture|look|check|read|see|show|right now)\b/i,
  /\b(?:screenshot|screen shot|screen capture|print screen|snip(?:ping)?)\b/i,
  /\bwhat(?:'s| is| are| am i)?\s+(?:on\s+)?(?:my\s+|the\s+)?(?:screen|monitor|display|desktop|page|tab|window)\b/i,
  /\bwhat am i (?:looking at|seeing|watching|viewing)\b/i,
  /\bwhat\s+(?:do|can)\s+you\s+(?:see|notice|observe|view)\b/i,
  /\b(?:front|active|current|foreground|open)\s+(?:window|app|application|tab|page|program)\b/i,
];

// Words that point at something visible (or at this PC) without naming the screen.
const POINTING = [
  /\bwhat(?:'s| is)\s+(?:this|that)\b/i,
  /\bwhat (?:does|do) (?:this|that|it) (?:say|mean|show|do)\b/i,
  /\b(?:look at|read|check|fix|inspect|describe|explain|translate|summari[sz]e|solve|review|help me with)\s+(?:this|that)\b/i,
  /\b(?:why|how)\s+(?:is|does|did)\s+(?:this|that|it)\b/i,
  /\b(?:click|press|select|tap|open|close|switch to|fill|complete|submit)\s+(?:this|that|it)\b/i,
  /\b(?:open|close|minimize|maximize|focus|switch to|show|hide|read|fix|check)\s+(?:the\s+|this\s+|that\s+|my\s+)?(?:window|app|application|program|tab|browser|page|dialog|popup|menu|button|icon|bar|panel|form|field|error|message|file|folder)\b/i,
  /\b(?:where(?:'s| is)|find)\s+(?:the\s+)?(?:[\w-]+\s+){0,3}(?:button|icon|menu|window|bar|cursor|mouse|popup|dialog|field|tab)\b/i,
  /\b(?:fill|complete|submit)\s+(?:in\s+|out\s+)?(?:the\s+|this\s+|that\s+)?(?:form|field|box|checkout|login|dialog|prompt)\b/i,
];

// Actions that use the real mouse or keyboard, or hand the PC over to ULTRON.
const HANDS_ON = [
  /\b(?:click|double[- ]click|right[- ]click|middle[- ]click|triple[- ]click)\b/i,
  /\b(?:drag|scroll|hover|swipe|tap)\b/i,
  /\b(?:move|point)\s+(?:the\s+)?(?:mouse|cursor|pointer)\b/i,
  /\b(?:use|control|operate|drive|take over)\s+(?:the\s+|my\s+)?(?:mouse|keyboard|cursor|pc|computer|laptop|desktop|screen)\b/i,
  /\b(?:take over|control|operate|drive)\s+(?:my|the|this)\s+(?:pc|computer|laptop|desktop)\b/i,
  /\b(?:type|enter|write)\s+.+?\s+into\b/i,
  /\btype\s+(?:this|that|it|the\s+\w+)\b/i,
  /\bpress\s+(?:the\s+|on\s+)?(?:button|key|enter|return|tab|space|esc|escape|ctrl|alt|shift|win|arrow|shortcut|hotkey|f\d+)\b/i,
  /\b(?:keyboard|hotkey|shortcut)\b/i,
  /\b(?:volume|brightness)\s+(?:up|down|higher|lower|mute|unmute)\b/i,
  /\b(?:turn|put|set|crank|lower|raise|increase|decrease|bump)\b[^.!?]*\b(?:volume|brightness)\b/i,
  /\b(?:mute|unmute)\b/i,
  /\b(?:pause|resume|play|skip)\s+(?:(?:the|some|any|a|my)\s+)?(?:music|song|songs|track|video|movie|playback|playlist|album|radio)\b/i,
  /\b(?:next|previous)\s+(?:song|track|video)\b/i,
  /\b(?:lock|shut down|restart|reboot|sleep)\s+(?:the\s+|my\s+)?(?:pc|computer|laptop|screen|windows|system)\b/i,
];

// "Summarize this chat" is about the conversation, not what is on the screen.
// Opening an app or a web address is a plain launch or navigation and needs no screen look;
// requests that then act on what is visible match POINTING or HANDS_ON above.
const TEXT_OBJECT = /\b(?:this|that|our|the above)\s+(?:chat|conversation|thread|message|answer|reply|response|email|letter|poem|story|essay|paragraph|sentence|list|plan|recipe|summary|code|script|function|program)\b/i;

export function shouldWatchScreen(text) {
  const t = String(text ?? '').replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, ' ').trim();
  if (!t) return false;
  const screenRef = SCREEN_REF.some((re) => re.test(t));
  if (screenRef) return true;
  if (TEXT_OBJECT.test(t)) return false;
  if (HANDS_ON.some((re) => re.test(t))) return true;
  if (POINTING.some((re) => re.test(t))) return true;
  return false;
}
