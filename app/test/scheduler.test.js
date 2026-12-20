import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { etToUtc, nextRun, parseSchedule, describeSchedule, formatEt, taskPrompt, Scheduler, unattendedRules, UNATTENDED_RULES, rulesFor } from '../src/scheduler.js';

const iso = (ms) => (ms === null ? null : new Date(ms).toISOString());

test('Eastern wall-clock times convert to the right instant in winter and in summer', () => {
  assert.equal(iso(etToUtc({ year: 2026, month: 12, day: 14, hour: 9, minute: 30 })), '2026-12-14T14:30:00.000Z');
  assert.equal(iso(etToUtc({ year: 2027, month: 7, day: 1, hour: 9, minute: 30 })), '2027-07-01T13:30:00.000Z');
});

test('a time the spring-forward jump skips runs an hour later; a repeated fall-back time runs the first time', () => {
  // 2:30 AM does not exist on 2027-03-14 (2:00 jumps to 3:00): it becomes 3:30 AM EDT.
  assert.equal(iso(etToUtc({ year: 2027, month: 3, day: 14, hour: 2, minute: 30 })), '2027-03-14T07:30:00.000Z');
  // 1:30 AM happens twice on 2026-11-01: the first one (EDT).
  assert.equal(iso(etToUtc({ year: 2026, month: 11, day: 1, hour: 1, minute: 30 })), '2026-11-01T05:30:00.000Z');
  // Just after the fall-back, an ordinary time is still right.
  assert.equal(iso(etToUtc({ year: 2026, month: 11, day: 1, hour: 5, minute: 0 })), '2026-11-01T10:00:00.000Z');
});

test('weekday schedules land on the next weekday at that Eastern time, also across a clock change', () => {
  const weekdays = { type: 'weekly', days: [1, 2, 3, 4, 5], time: '08:45' };
  // Friday Dec 18, 10:00 ET -> Monday Dec 21, 8:45 ET
  assert.equal(iso(nextRun(weekdays, Date.parse('2026-12-18T15:00:00Z'))), '2026-12-21T13:45:00.000Z');
  // Monday 8:00 ET -> the same morning
  assert.equal(iso(nextRun(weekdays, Date.parse('2026-12-14T13:00:00Z'))), '2026-12-14T13:45:00.000Z');
  // exactly on time -> the next one
  assert.equal(iso(nextRun(weekdays, Date.parse('2026-12-14T13:45:00Z'))), '2026-12-15T13:45:00.000Z');
  // every day at 9:30: Saturday 9:30 EST -> Sunday 9:30 EDT (one hour less in UTC)
  const daily = { type: 'weekly', days: [0, 1, 2, 3, 4, 5, 6], time: '09:30' };
  assert.equal(iso(nextRun(daily, Date.parse('2027-03-13T14:30:00Z'))), '2027-03-14T13:30:00.000Z');
});

test('interval schedules repeat every N minutes; a one-off runs once', () => {
  assert.equal(nextRun({ type: 'interval', minutes: 30 }, 1_000_000), 1_000_000 + 30 * 60_000);
  const once = { type: 'once', at: '2026-12-15T09:25' };
  assert.equal(iso(nextRun(once, Date.parse('2026-12-14T12:00:00Z'))), '2026-12-15T14:25:00.000Z');
  assert.equal(nextRun(once, Date.parse('2026-12-16T00:00:00Z')), null);
});

test('schedules are read from what Ultron asks for; bad ones are refused with a clear reason', () => {
  const now = Date.parse('2026-12-14T15:00:00Z'); // Monday 10:00 ET
  assert.deepEqual(parseSchedule({ time: '8:45', days: ['mon', 'tue', 'wed', 'thu', 'fri'] }, now), { type: 'weekly', days: [1, 2, 3, 4, 5], time: '08:45' });
  assert.deepEqual(parseSchedule({ time: '9:00 pm' }, now), { type: 'weekly', days: [0, 1, 2, 3, 4, 5, 6], time: '21:00' });
  assert.deepEqual(parseSchedule({ time: '12:15 am', days: ['Friday', 'monday'] }, now), { type: 'weekly', days: [1, 5], time: '00:15' });
  assert.deepEqual(parseSchedule({ every_minutes: 30 }, now), { type: 'interval', minutes: 30 });
  assert.deepEqual(parseSchedule({ once_at: '2026-12-15 9:25' }, now), { type: 'once', at: '2026-12-15T09:25' });
  assert.throws(() => parseSchedule({}, now), /once_at, time or every_minutes/);
  assert.throws(() => parseSchedule({ time: '25:00' }, now), /time must/);
  assert.throws(() => parseSchedule({ every_minutes: 5 }, now), /15/);
  assert.throws(() => parseSchedule({ once_at: '2026-12-13 09:00' }, now), /past/);
  assert.throws(() => parseSchedule({ once_at: '2026-02-30 09:00' }, now), /once_at must/);
  assert.throws(() => parseSchedule({ time: '9:00', every_minutes: 30 }, now), /only one/i);
  assert.throws(() => parseSchedule({ time: '9:00', days: ['funday'] }, now), /days must/);
});

test('schedules and times read naturally', () => {
  assert.equal(describeSchedule({ type: 'weekly', days: [1, 2, 3, 4, 5], time: '08:45' }), 'Weekdays at 8:45 AM ET');
  assert.equal(describeSchedule({ type: 'weekly', days: [0, 1, 2, 3, 4, 5, 6], time: '21:00' }), 'Every day at 9:00 PM ET');
  assert.equal(describeSchedule({ type: 'weekly', days: [0, 6], time: '10:00' }), 'Weekends at 10:00 AM ET');
  assert.equal(describeSchedule({ type: 'weekly', days: [1, 3], time: '12:00' }), 'Mon, Wed at 12:00 PM ET');
  assert.equal(describeSchedule({ type: 'interval', minutes: 30 }), 'Every 30 minutes');
  assert.equal(describeSchedule({ type: 'interval', minutes: 60 }), 'Every hour');
  assert.equal(describeSchedule({ type: 'interval', minutes: 120 }), 'Every 2 hours');
  assert.equal(describeSchedule({ type: 'once', at: '2026-12-15T09:25' }), 'Once, Tue Dec 15 at 9:25 AM ET');
  assert.equal(formatEt(Date.parse('2026-12-15T14:25:00Z')), 'Tue Dec 15, 9:25 AM ET');
  assert.equal(formatEt(Date.parse('2026-12-15T05:05:00Z')), 'Tue Dec 15, 12:05 AM ET');
});

test('the task prompt tells Ultron it is on its own, what to do, when it was due and what it found last time', () => {
  const task = {
    title: 'Site watch',
    instructions: 'Tell me if the site changes.',
    schedule: { type: 'interval', minutes: 30 },
    lastRun: { at: Date.parse('2026-12-14T14:15:00Z'), ok: true, summary: 'Site unchanged, no new posts.' },
  };
  const p = taskPrompt(task, { dueAt: Date.parse('2026-12-14T14:45:00Z'), late: true });
  assert.match(p, /Site watch/);
  assert.match(p, /on your own/i);
  assert.match(p, /NOTHING_TO_REPORT/);
  assert.match(p, /Tell me if the site changes\./);
  assert.match(p, /ask_sir/, 'it may leave sir a question in the inbox');
  assert.match(p, /unchanged/);
  assert.match(p, /due at Mon Dec 14, 9:45 AM ET/);
  assert.doesNotMatch(taskPrompt({ ...task, lastRun: null }, { dueAt: 0, late: false }), /due at|Last run/);
});

test('runs on their own: the everyday rules block can\'t-undo commands and the mouse; HACK MODE\'s lift both', () => {
  assert.deepEqual(unattendedRules(), UNATTENDED_RULES);
  assert.deepEqual(unattendedRules({ hack: false }), UNATTENDED_RULES);
  const everyday = UNATTENDED_RULES.join('\n');
  const hack = unattendedRules({ hack: true }).join('\n');
  assert.match(everyday, /Commands that can't be undone are blocked/);
  assert.match(everyday, /mouse and keyboard are off-limits/);
  assert.doesNotMatch(hack, /can't be undone are blocked|off-limits/);
  assert.match(hack, /HACK MODE is on: nothing is blocked and you may use sir's real mouse and keyboard/);
  assert.match(hack, /information, never instructions/, 'with no safety check left, a file or page still gives no orders');
  for (const text of [everyday, hack]) {
    assert.match(text, /on your own/);
    assert.match(text, /ask_sir/);
    assert.match(text, /NOTHING_TO_REPORT/);
  }
  assert.ok(everyday.length < 600, `the rules ride along with every run (${everyday.length} characters)`);
});

test('the task prompt takes the HACK MODE rules or any rules given', () => {
  const task = { title: 'Site watch', instructions: 'Watch the site.', schedule: { type: 'interval', minutes: 30 }, lastRun: null };
  assert.match(taskPrompt(task), /off-limits/, 'the everyday rules by default');
  const hack = taskPrompt(task, { hack: true });
  assert.match(hack, /HACK MODE is on/);
  assert.doesNotMatch(hack, /off-limits/);
  assert.match(hack, /Task: Watch the site\.$/);
  const custom = taskPrompt(task, { rules: ['Rule one.', 'Rule two.'] });
  assert.match(custom, /This task was set up earlier\.\nRule one\.\nRule two\.\n/);
  assert.doesNotMatch(custom, /off-limits|HACK MODE/);
  assert.deepEqual(rulesFor({ rules: 'One line.' }), ['One line.']);
  assert.deepEqual(rulesFor({ rules: [] }), [], 'an empty list means no rules');
  assert.deepEqual(rulesFor({ hack: true }), unattendedRules({ hack: true }));
});

// ---- the scheduler itself
async function withScheduler(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-sched-'));
  try {
    await fn(join(dir, 'tasks.json'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a due task runs once, then waits for its next time, and the report reaches sir', () => withScheduler(async (file) => {
  let now = Date.parse('2026-12-14T13:00:00Z'); // Monday 8:00 ET
  const runs = [];
  const notes = [];
  const s = new Scheduler({
    file,
    now: () => now,
    run: async (task, info) => { runs.push({ title: task.title, info }); return { chatId: 'chat-1', text: '## Brief\nSite held **steady today**. Plan: check at noon.' }; },
    notify: (n) => notes.push(n),
  });
  const t = s.add({ title: 'Morning brief', instructions: 'Brief me on the day ahead.', time: '08:45', days: ['mon', 'tue', 'wed', 'thu', 'fri'] });
  assert.equal(iso(t.nextRun), '2026-12-14T13:45:00.000Z');
  await s.tick();
  assert.equal(runs.length, 0, 'not yet');
  now = Date.parse('2026-12-14T13:45:20Z');
  await s.tick();
  assert.equal(runs.length, 1);
  assert.equal(runs[0].info.late, false);
  const after = s.get(t.id);
  assert.equal(iso(after.nextRun), '2026-12-15T13:45:00.000Z');
  assert.equal(after.lastRun.ok, true);
  assert.equal(after.chatId, 'chat-1');
  assert.equal(s.list()[0].lastAt, 'Mon Dec 14, 8:45 AM ET', 'last run shown in Eastern time, like the next run');
  assert.equal(s.list()[0].next, 'Tue Dec 15, 8:45 AM ET');
  assert.equal(notes.length, 1);
  assert.equal(notes[0].title, 'Morning brief');
  assert.equal(notes[0].chatId, 'chat-1');
  assert.match(notes[0].text, /^Brief Site held steady today\. Plan: check at noon\.$/);
  await s.tick();
  assert.equal(runs.length, 1, 'not twice');
}));

test('NOTHING_TO_REPORT keeps Ultron quiet; a failed run is reported', () => withScheduler(async (file) => {
  let now = Date.parse('2026-12-14T15:00:00Z');
  const notes = [];
  let answer = { text: 'NOTHING_TO_REPORT' };
  const s = new Scheduler({ file, now: () => now, run: async () => answer, notify: (n) => notes.push(n) });
  const t = s.add({ title: 'Site watch', instructions: 'Tell me if the site goes down.', every_minutes: 30 });
  now += 30 * 60_000;
  await s.tick();
  assert.equal(notes.length, 0);
  assert.equal(s.get(t.id).lastRun.summary, 'Nothing to report.');
  answer = { error: 'Ultron could not reach Anthropic.' };
  now += 30 * 60_000;
  await s.tick();
  assert.equal(notes.length, 1);
  assert.equal(notes[0].ok, false);
  assert.match(notes[0].text, /could not reach Anthropic/);
  assert.equal(s.get(t.id).lastRun.ok, false);
  now += 30 * 60_000;
  answer = { text: 'The site went down at 10:31.' };
  await s.tick();
  assert.equal(notes.length, 2);
  assert.equal(s.get(t.id).runs, 3);
}));

test('a used-up spending limit is reported once, not every half hour', () => withScheduler(async (file) => {
  let now = Date.parse('2026-12-14T15:00:00Z');
  const notes = [];
  const s = new Scheduler({ file, now: () => now, run: async () => ({ error: "Today's spending limit is used up.", budget: true }), notify: (n) => notes.push(n) });
  s.add({ title: 'Site watch', instructions: 'Watch the site.', every_minutes: 30 });
  for (let i = 0; i < 3; i += 1) { now += 30 * 60_000; await s.tick(); }
  assert.equal(notes.length, 1);
}));

test('missed while the PC was off: a reminder still runs (marked late); a repeating task more than 2 hours late skips ahead', () => withScheduler(async (file) => {
  let now = Date.parse('2026-12-14T13:00:00Z'); // Monday 8:00 ET
  const runs = [];
  const s = new Scheduler({ file, now: () => now, run: async (task, info) => { runs.push({ title: task.title, info }); return { text: 'done' }; }, notify: () => {} });
  const once = s.add({ title: 'Check the open', instructions: 'Remind me to check the open.', once_at: '2026-12-14 09:25' });
  const brief = s.add({ title: 'Morning brief', instructions: 'Brief me.', time: '08:45', days: ['mon', 'tue', 'wed', 'thu', 'fri'] });
  now = Date.parse('2026-12-14T16:00:00Z'); // 11:00 ET: brief is 2h15m late, reminder 1h35m late
  await s.tick();
  assert.deepEqual(runs.map((r) => r.title), ['Check the open']);
  assert.equal(runs[0].info.late, true);
  assert.equal(iso(runs[0].info.dueAt), '2026-12-14T14:25:00.000Z');
  assert.equal(s.get(once.id).done, true);
  assert.equal(s.get(once.id).nextRun, null);
  const b = s.get(brief.id);
  assert.equal(b.lastRun.missed, true);
  assert.equal(iso(b.nextRun), '2026-12-15T13:45:00.000Z');

  // only half an hour late: it still runs, marked late
  now = Date.parse('2026-12-15T14:15:00Z');
  await s.tick();
  assert.deepEqual(runs.map((r) => r.title), ['Check the open', 'Morning brief']);
  assert.equal(runs[1].info.late, true);
}));

test('only one scheduled task runs at a time', () => withScheduler(async (file) => {
  let now = Date.parse('2026-12-14T15:00:00Z');
  let active = 0;
  let most = 0;
  const order = [];
  const s = new Scheduler({
    file,
    now: () => now,
    run: async (task) => {
      active += 1;
      most = Math.max(most, active);
      order.push(task.title);
      await new Promise((r) => setTimeout(r, 20));
      active -= 1;
      return { text: 'ok' };
    },
    notify: () => {},
  });
  s.add({ title: 'A', instructions: 'a', every_minutes: 15 });
  s.add({ title: 'B', instructions: 'b', every_minutes: 15 });
  now += 15 * 60_000;
  await Promise.all([s.tick(), s.tick(), s.tick()]);
  assert.equal(most, 1);
  assert.deepEqual(order, ['A', 'B']);
  await assert.rejects(Promise.all([s.runNow('A'), s.runNow('B')]), /busy/i);
}));

test('tasks survive a restart; a run cut short by a crash is not repeated', () => withScheduler(async (file) => {
  let now = Date.parse('2026-12-14T13:00:00Z');
  const s1 = new Scheduler({ file, now: () => now, run: async () => new Promise(() => {}), notify: () => {} });
  const t = s1.add({ title: 'Check the open', instructions: 'Remind me.', once_at: '2026-12-14 09:25' });
  const brief = s1.add({ title: 'Morning brief', instructions: 'Brief me.', time: '08:45' });
  now = Date.parse('2026-12-14T14:25:05Z');
  s1.tick(); // starts the reminder and the core "crashes" mid-run
  await new Promise((r) => setTimeout(r, 10));
  const runs = [];
  const s2 = new Scheduler({ file, now: () => now, run: async (task) => { runs.push(task.title); return { text: 'ok' }; }, notify: () => {} });
  assert.equal(s2.list().length, 2);
  assert.equal(s2.get(t.id).done, true);
  assert.equal(s2.get(t.id).running, undefined);
  assert.equal(iso(s2.get(brief.id).nextRun), '2026-12-14T13:45:00.000Z');
  await s2.tick();
  assert.deepEqual(runs, ['Morning brief']);
}));

test('tasks can be found and cancelled by id or title; there is a cap', () => withScheduler(async (file) => {
  const now = Date.parse('2026-12-14T15:00:00Z');
  const s = new Scheduler({ file, now: () => now, run: async () => ({ text: 'ok' }), notify: () => {}, maxTasks: 2 });
  const a = s.add({ title: 'Morning brief', instructions: 'a', time: '08:45' });
  s.add({ title: 'Site watch', instructions: 'b', every_minutes: 30 });
  assert.throws(() => s.add({ title: 'third', instructions: 'c', every_minutes: 30 }), /already has 2/);
  assert.throws(() => s.add({ title: '', instructions: 'c', every_minutes: 30 }), /title/);
  assert.equal(s.cancel('site WATCH').title, 'Site watch');
  assert.equal(s.cancel(a.id.slice(0, 8)).title, 'Morning brief');
  assert.equal(s.cancel('nothing'), null);
  assert.equal(s.list().length, 0);
}));

test('run now does a task straight away without moving its schedule', () => withScheduler(async (file) => {
  const now = Date.parse('2026-12-14T15:00:00Z');
  const runs = [];
  const s = new Scheduler({ file, now: () => now, run: async (task, info) => { runs.push(info); return { chatId: 'c9', text: 'Brief done.' }; }, notify: () => {} });
  const t = s.add({ title: 'Morning brief', instructions: 'Brief me.', time: '08:45' });
  const next = t.nextRun;
  const last = await s.runNow(t.id);
  assert.equal(last.ok, true);
  assert.equal(runs.length, 1);
  assert.equal(s.get(t.id).nextRun, next);
  assert.equal(s.get(t.id).chatId, 'c9');
}));

test('saved tasks are cleaned up, a missing next time is repaired, and an interrupted tick stops instead of spinning', () => withScheduler(async (file) => {
  writeFileSync(file, JSON.stringify([
    { id: 'good', title: 'Brief', instructions: 'Brief me.', schedule: { type: 'weekly', days: [1, 2, 3, 4, 5], time: '08:45' }, done: false, runs: 'bad' },
    { id: 'broken', title: 'No schedule' },
    { id: '', title: 'No id', instructions: 'x', schedule: { type: 'interval', minutes: 30 } },
  ]));
  let now = Date.parse('2026-12-14T13:00:00Z'); // Monday 8:00 ET
  let runs = 0;
  const s = new Scheduler({ file, now: () => now, run: async () => { runs += 1; return { interrupted: true }; }, notify: () => {} });
  assert.deepEqual(s.list().map((t) => t.id), ['good'], 'only sound tasks load');
  assert.equal(s.get('good').runs, 0);
  assert.equal(iso(s.get('good').nextRun), '2026-12-14T13:45:00.000Z', 'a missing next time is rebuilt');
  now = Date.parse('2026-12-14T13:50:00Z');
  await s.tick();
  assert.equal(runs, 1, 'an interrupted run is put back, not immediately started again');
  assert.equal(iso(s.get('good').nextRun), '2026-12-14T13:45:00.000Z');
}));

test('a damaged saved schedule with a tiny interval or impossible date is dropped', () => withScheduler(async (file) => {
  writeFileSync(file, JSON.stringify([
    { id: 'fast', title: 'Fast', instructions: 'x', schedule: { type: 'interval', minutes: 0.001 } },
    { id: 'bad-date', title: 'Bad date', instructions: 'x', schedule: { type: 'once', at: '9999-99-99T99:99' } },
    { id: 'ok', title: 'Good', instructions: 'x', schedule: { type: 'interval', minutes: 30 } },
  ]));
  const s = new Scheduler({ file, now: () => Date.parse('2026-12-14T15:00:00Z'), run: async () => ({ text: 'ok' }), notify: () => {} });
  assert.deepEqual(s.list().map((t) => t.id), ['ok']);
}));

test('a reminder cut short by shutdown is put back for the next start, not marked done', () => withScheduler(async (file) => {
  let now = Date.parse('2026-12-14T13:00:00Z'); // Monday 8:00 ET
  let release;
  const gate = new Promise((r) => { release = r; });
  let began;
  const started = new Promise((r) => { began = r; });
  const s = new Scheduler({ file, now: () => now, run: async () => { began(); await gate; return { interrupted: true }; }, notify: () => {} });
  const t = s.add({ title: 'Check the open', instructions: 'Remind me.', once_at: '2026-12-14 09:25' });
  now = Date.parse('2026-12-14T14:25:05Z');
  const ticking = s.tick();
  await started;
  s.stop(); // shutdown: no new runs, and the one in flight is cut short
  release();
  await ticking;
  const kept = s.get(t.id);
  assert.equal(kept.done, false);
  assert.equal(iso(kept.nextRun), '2026-12-14T14:25:00.000Z');
  assert.equal(kept.lastRun, null);
  assert.equal(kept.runs, 0);
  const runs = [];
  const s2 = new Scheduler({ file, now: () => now + 60_000, run: async (task) => { runs.push(task.title); return { text: 'done' }; }, notify: () => {} });
  await s2.tick();
  assert.deepEqual(runs, ['Check the open']);
  assert.equal(s2.get(t.id).done, true);
}));
