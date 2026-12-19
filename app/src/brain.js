// The Auto brain: pick the cheapest Claude model that can do the job well,
// from what sir asked. Rules only (no extra AI call), so it is instant and free.

export const TIERS = {
  quick: { model: 'claude-haiku-5-5', effort: 'low' },
  everyday: { model: 'claude-sonnet-5-5', effort: 'medium' },
  heavy: { model: 'claude-opus-5-5', effort: 'high' },
};
const ORDER = ['quick', 'everyday', 'heavy'];
const MODEL_TIER = {
  'claude-haiku-5-5': 'quick',
  'claude-sonnet-5-5': 'everyday',
  'claude-opus-5-5': 'heavy',
  'claude-fable-5-2': 'heavy',
};

// A message needs this many points for Opus. One strong signal is enough;
// smaller hints stack up (for example research + comparison + several steps).
const HEAVY_SCORE = 4;
const QUICK_MAX_CHARS = 160;

// Real jobs: building or fixing software, deep analysis, design,
// testing, or sir asking for more thought. One match is enough for Opus.
const STRONG_HEAVY = [
  /\bthink (?:really )?(?:hard|harder|carefully)\b/i,
  /\bdeep[- ]?dive\b/i,
  /\b(?:from scratch|root[- ]cause|production[- ]ready|end[- ]to[- ]end)\b/i,
  /\b(?:build|make|create|write|code|develop|program|implement|ship|launch)\b[\s\S]{0,50}\b(?:app|application|tool|script|website|site|web ?(?:page|app)|bot|game|program|extension|strategy|dashboard|api|component|feature|function|module|plugin|integration|automation|database|backend|frontend|service)\b/i,
  /\b(?:fix|debug|refactor|optimi[sz]e|repair|diagnose|troubleshoot|resolve)\b[\s\S]{0,50}\b(?:bug|error|code|script|app|program|crash|tests?|build|function|api|performance|issue|problem|exception|pipeline|backend|frontend|server|database|module|component)\b/i,
  /\b(?:debug|refactor|compile|stack ?trace|traceback|segfault|memory leak|regression)\b/i,
  /\b(?:write|add|create|update|fix|run|check|review|plan|design|implement|debug|refactor|optimi[sz]e|improve|audit)\b[\s\S]{0,40}\b(?:tests?|test suite|test coverage)\b/i,
  /\b(?:design|plan|architect|structure|outline|map out|review|document|draft|write|create)\b[\s\S]{0,50}\b(?:architecture|system design|database schema|api design|implementation plan|migration plan|project plan|roadmap|blueprint|technical plan)\b/i,
  /\b(?:design|plan|architect|structure|outline|map out)\b[\s\S]{0,45}\b(?:app|application|system|architecture|database|api|backend|frontend|website|tool|framework|strategy|migration|project|launch|refactor|bot|dashboard|feature|service|platform|workflow|integration)\b/i,
  /\b(?:deep|thorough|comprehensive|extensive|detailed|in-depth|academic)\s+(?:research|analysis|review|report)\b|\b(?:research|full|detailed|analysis)\s+report\b|\bresearch\b[\s\S]{0,60}\b(?:cite|sources?|citations?|in[- ]depth|thoroughly)\b/i,
];

const COMPARE = /\b(?:compar(?:e|ing|ison)|versus|vs\.?|evaluate|choose between|pros and cons|trade-?offs?)\b/i;
const COMPLEX_COMPARE = /\b(?:compar(?:e|ing|ison)|versus|vs\.?|evaluate|choose between|pros and cons|trade-?offs?)\b[\s\S]{0,70}\b(?:frameworks?|librar(?:y|ies)|databases?|architecture|algorithms?|approaches?|implementations?|strateg(?:y|ies)|apis?|stacks?|systems?|models?|code|tools?|languages?|servers?|hosting|apps?|websites?|backend|frontend)\b/i;
const ANALYZE_OBJECT = /\b(?:analy[sz]e|analysis|review|audit|assess|evaluate|breakdown|diagnose|forecast|projection)\b[\s\S]{0,60}\b(?:strateg(?:y|ies)|performance|code|contract|data|mistakes?|app|script|website|api|business|plan|report)\b/i;
const ANALYSIS = /\b(?:analy[sz]e|analysis|review|audit|assess|evaluate|breakdown|diagnose|forecast|projection|optimi[sz]e|improve|compare|comparison|plan|study)\b/i;
const CODE = /\b(?:code|coding|program(?:ming)?|script|app|application|website|web ?(?:app|site)|api|backend|frontend|function|class|module|component|database|server|repo|repository|git|npm|python|javascript|typescript|node(?:\.js)?|react|html|css|powershell|bash|sql|json|bug|debug|compile|exception|algorithm|endpoint|framework|library|software)\b/i;
const CODE_TEST = /\b(?:analy[sz]e|analysis|review|audit|assess|optimi[sz]e|improve|plan|design|test|testing|benchmark)\b/i;
const BUG_SYMPTOM = /\b(?:crash(?:es|ed|ing)?|fails?|failing|failed|broken|not working|doesn't work|does not work|won't start|wont start|freez(?:e|es|ing)|error|bug|exception|slow|stuck)\b/i;
const BUG_REPORT = /\b(?:my|the|this|our)\s+(?:app|application|script|program|code|website|web ?app|site|server|api|tool|build|function|project|tests?|pipeline)\b[\s\S]{0,35}\b(?:crash(?:es|ed|ing)?|fails?|failing|failed|broken|not working|doesn't work|does not work|won't start|wont start|freez(?:e|es|ing)|error|bug|exception|slow|stuck)\b/i;
const QUESTION_WHY = /\b(?:why|how come|what(?:'s| is) wrong|how do i|how can i|help)\b/i;
const RESEARCH = /\b(?:research|investigate|look into|find out about)\b/i;
const MULTI_STEP = /\b(?:step[- ]by[- ]step|multi[- ]step|end[- ]to[- ]end|one step at a time|first\b[\s\S]{0,80}\bthen\b|after that|and then|finally)\b/i;
const SHORT_CREATIVE = /^\s*(?:write|draft|compose|make(?:\s+me)?|create)\b[\s\S]{0,70}\b(?:email|e-mail|message|letter|poem|story|essay|card|post|caption|tweet|resume|cover letter)\b/i;
const CODE_PROJECT = /\b(?:script|code|program|bot|automation|function|api|website|web ?app)\b/i;

// Errands: short, mechanical things on the PC.
const QUICK = /\b(?:move|rename|copy|delete|zip|unzip|extract|open|close|launch|start|play|pause|resume|skip|volume|mute|unmute|remind|reminder|time|date|convert|calculate|how many|empty the recycle)\b/i;
const REMINDER = /\b(?:remind me|set (?:a )?reminder|reminder)\b/i;

export function classify(text, attachments = []) {
  const raw = String(text || '').trim();
  if (!raw) return 'everyday';
  const hasImage = (attachments || []).some((a) => /^image\//.test(a?.type || '') || /\.(png|jpe?g|gif|webp|bmp)$/i.test(a?.name || ''));
  if (raw.length > 1500) return 'heavy';

  const quick = !hasImage && raw.length < QUICK_MAX_CHARS && QUICK.test(raw);
  if (quick && REMINDER.test(raw)) return 'quick'; // a reminder is only a reminder, whatever it says

  // Asking for a note, email or card is everyday writing, even when an app or error is mentioned.
  if (SHORT_CREATIVE.test(raw) && !CODE_PROJECT.test(raw)) return 'everyday';

  let score = STRONG_HEAVY.some((re) => re.test(raw)) ? HEAVY_SCORE : 0;
  if (COMPLEX_COMPARE.test(raw)) score += HEAVY_SCORE;
  else if (COMPARE.test(raw)) score += 1;
  if (ANALYZE_OBJECT.test(raw)) score += HEAVY_SCORE;
  const code = CODE.test(raw);
  if (code && CODE_TEST.test(raw)) score += HEAVY_SCORE;
  if (code && BUG_SYMPTOM.test(raw)) score += 3 + (QUESTION_WHY.test(raw) ? 1 : 0);
  if (BUG_REPORT.test(raw)) score += HEAVY_SCORE;
  if (RESEARCH.test(raw)) score += 1;
  if (MULTI_STEP.test(raw)) score += 2;
  if (raw.length > 900 && score > 0) score += 2;

  if (score >= HEAVY_SCORE) return 'heavy';
  if (quick) return 'quick';
  return 'everyday';
}

export function nextTier(tier) {
  const i = ORDER.indexOf(tier);
  return i >= 0 && i < ORDER.length - 1 ? ORDER[i + 1] : null;
}

export function tierOf(model) {
  return MODEL_TIER[model] || null;
}

// What runs this reply: the local brain, a pinned model, or Auto, with the saver on top.
export function chooseBrain({ settings, text, attachments = [], spentTodayUsd = 0, force = null }) {
  if (settings.brain === 'local') return { kind: 'local', model: settings.localModel, effort: null, tier: null, auto: false, saver: false };
  const auto = settings.brain !== 'pinned';
  const pick = (tier, saver = false) => ({ kind: 'claude', ...TIERS[tier], tier, auto, saver });
  if (force && TIERS[force]) return pick(force); // Think harder: sir's explicit ask beats the saver
  if (settings.saverAfterUsd > 0 && spentTodayUsd >= settings.saverAfterUsd) return pick('quick', true);
  if (!auto) return { kind: 'claude', model: settings.model, effort: settings.effort, tier: tierOf(settings.model), auto: false, saver: false };
  return pick(classify(text, attachments));
}
