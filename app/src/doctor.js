// Systems check: asks every part of Ultron on this PC whether it works, in
// parallel, so one part that hangs or breaks can't hold up the rest.

export const CHECKS = [
  { id: 'core', label: 'Ultron core' },
  { id: 'engine', label: 'Engine' },
  { id: 'signin', label: 'Sign-in' },
  { id: 'internet', label: 'Internet' },
  { id: 'browser', label: "Ultron's browser" },
  { id: 'cursor', label: 'Cursor (mouse and keyboard)' },
  { id: 'sandbox', label: 'Sandbox' },
  { id: 'notifications', label: 'Notifications' },
  { id: 'autostart', label: 'Start with Windows' },
  { id: 'disk', label: 'Disk space' },
  { id: 'folders', label: 'Folders' },
  { id: 'scheduler', label: 'Scheduled tasks' },
  { id: 'local', label: 'Local brain' },
];

// How long a check may take: the quick check at start-up runs in the
// background; the full check launches a browser and the cursor helper.
export const TIMEOUTS = { quick: 15000, full: 30000 };

function withTimeout(promise, ms) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error(`No answer within ${Math.round(ms / 100) / 10} s`), { timedOut: true })), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

const STATUS = new Set(['ok', 'warn', 'fail', 'info']);
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

// probes: { [id]: ({ full }) => Promise<{ status, detail, fix?, action? }> }
export async function runChecks(probes, { full = false, timeoutMs = full ? TIMEOUTS.full : TIMEOUTS.quick } = {}) {
  const ranAt = Date.now();
  const source = probes && typeof probes === 'object' ? probes : {};
  const listed = CHECKS.filter((c) => typeof source[c.id] === 'function');
  const checks = await Promise.all(listed.map(async ({ id, label }) => {
    try {
      const r = await withTimeout(Promise.resolve().then(() => source[id]({ full })), timeoutMs);
      if (!r || typeof r !== 'object') throw new Error('The check sent no result');
      const detail = oneLine(r.detail);
      if (!STATUS.has(r.status)) {
        return {
          id, label, status: 'fail',
          detail: `Unexpected check result${detail ? `: ${detail}` : ''}`,
          fix: 'Run the check again; if it stays red, Copy report and send it to Claude',
        };
      }
      return {
        id, label, status: r.status, detail,
        ...(r.fix ? { fix: oneLine(r.fix) } : {}),
        ...(r.action ? { action: r.action } : {}),
      };
    } catch (e) {
      // Slow is amber (it may just be a cold start); broken is red. Both say what to do next.
      if (e?.timedOut) return { id, label, status: 'warn', detail: e.message, fix: 'Run the check again; if it keeps timing out, restart Ultron' };
      return { id, label, status: 'fail', detail: oneLine(e?.message || String(e)) || 'The check failed', fix: 'Run the check again; if it stays red, Copy report and send it to Claude' };
    }
  }));
  return { ranAt, checks };
}

const MARK = { ok: '[OK]', fail: '[!!]', warn: '[ ?]', info: '[--]' };

// Plain ASCII, so it pastes cleanly anywhere. One check stays on one line even
// when a tool error carried a newline; a missing timestamp never crashes the report.
export function formatReport({ ranAt, checks } = {}, { version } = {}) {
  const ascii = (s) => String(s ?? '')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/×/g, 'x')
    .replace(/[^\x00-\x7f]/g, '?');
  const d = new Date(Number(ranAt));
  const when = Number.isFinite(Number(ranAt)) && !Number.isNaN(d.getTime()) ? d.toISOString() : 'unknown time';
  const lines = [`ULTRON ${version || '?'} systems check, ${when}`];
  for (const c of Array.isArray(checks) ? checks : []) {
    if (!c || typeof c !== 'object') continue;
    const label = oneLine(c.label || c.id || 'Check');
    const detail = oneLine(c.detail);
    const fix = oneLine(c.fix);
    lines.push(ascii(`${MARK[c.status] || '[ ?]'} ${label}: ${detail}${fix ? ` Fix: ${fix}` : ''}`));
  }
  return lines.join('\n');
}
