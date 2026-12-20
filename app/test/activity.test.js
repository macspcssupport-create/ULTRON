import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, appendFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ActivityLog, describeTool } from '../src/activity.js';
import { localDate } from '../src/usage.js';

test('summaries read naturally', () => {
  assert.equal(describeTool('Bash', { command: 'git status\ngit log' }), 'Ran: git status');
  assert.equal(describeTool('PowerShell', { command: 'Move-Item a.csv C:\\Archive' }), 'Ran: Move-Item a.csv C:\\Archive');
  assert.equal(describeTool('Write', { file_path: 'C:\\x\\ict.pine' }), 'Wrote C:\\x\\ict.pine');
  assert.equal(describeTool('Edit', { file_path: 'C:\\x\\ict.pine' }), 'Edited C:\\x\\ict.pine');
  assert.equal(describeTool('MultiEdit', { file_path: 'b.js' }), 'Edited b.js');
  assert.equal(describeTool('NotebookEdit', { notebook_path: 'n.ipynb' }), 'Edited n.ipynb');
  assert.equal(describeTool('Read', { file_path: 'c.txt' }), 'Read c.txt');
  assert.equal(describeTool('Glob', { pattern: '**/*.pine' }), 'Searched files: **/*.pine');
  assert.equal(describeTool('WebFetch', { url: 'https://example.com/a' }), 'Opened https://example.com/a');
  assert.equal(describeTool('WebSearch', { query: 'CPI release time' }), 'Searched the web: CPI release time');
  assert.equal(describeTool('mcp__ultron__browser_open', { url: 'http://localhost:5173' }), 'Opened http://localhost:5173');
  assert.equal(describeTool('mcp__ultron__open', { target: 'youtube.com', app: 'chrome' }), 'Opened youtube.com in chrome');
  assert.equal(describeTool('mcp__ultron__computer', { action: 'left_click', coordinate: [10, 20] }), 'Mouse/keyboard: left click');
  assert.equal(describeTool('mcp__ultron__schedule_task', { title: 'Morning brief' }), 'Scheduled: Morning brief');
  assert.equal(describeTool('mcp__ultron__watch_folder', { folder: 'C:\\Downloads' }), 'Watching C:\\Downloads');
  assert.equal(describeTool('mcp__ultron__ask_sir', { question: 'Which account?' }), 'Asked: Which account?');
  assert.equal(describeTool('Agent', { subagent_type: 'reviewer', description: 'Review the draft' }), 'Asked reviewer: Review the draft');
  assert.equal(describeTool('Task', { subagent_type: 'researcher', description: 'Find the CPI date' }), 'Asked researcher: Find the CPI date');
  assert.equal(describeTool('SomethingNew', {}), 'Something new');
  assert.equal(describeTool('Bash', {}), 'Ran a command');
  assert.equal(describeTool('Write', null), 'Wrote a file');
  const long = describeTool('Bash', { command: `echo ${'x'.repeat(400)}` });
  assert.ok(long.length <= 160);
  assert.ok(long.endsWith('…'));
});

test('screen steps read naturally, one action or a batch, and typed text stays private', () => {
  const c = (input) => describeTool('mcp__ultron__computer', input);
  assert.equal(c({ action: 'screenshot' }), 'Looked at the screen');
  assert.equal(describeTool('mcp__ultron__screenshot', { screen: 'all' }), 'Looked at the screen');
  assert.equal(c({ action: 'observe' }), 'Listed the controls on screen');
  assert.equal(c({ action: 'read_text' }), 'Read text on screen');
  assert.equal(c({ action: 'zoom', region: [1, 2, 3, 4] }), 'Zoomed in on the screen');
  assert.equal(c({ action: 'windows' }), 'Listed the open windows');
  assert.equal(c({ action: 'click_element', element: 12 }), 'Clicked element 12');
  assert.equal(c({ action: 'double_click', element: 3 }), 'Double-clicked element 3');
  assert.equal(c({ action: 'click_text', text: 'Save' }), 'Clicked "Save"');
  assert.equal(c({ action: 'focus_window', window: 'Notepad' }), 'Focused Notepad');
  assert.equal(c({ action: 'key', text: 'ctrl+s' }), 'Pressed ctrl+s');
  assert.equal(c({ action: 'type', text: 'my secret words' }), 'Typed 15 characters');
  assert.equal(c({ action: 'type', text: '😀😀' }), 'Typed 2 characters', 'emoji are characters, not pairs');
  assert.equal(c({ action: 'scroll', scroll_direction: 'up' }), 'Scrolled up');
  assert.equal(c({ action: 'mouse_move', coordinate: [1, 2] }), 'Mouse/keyboard: mouse move');
  assert.equal(
    c({ actions: [{ action: 'click_element', element: 4 }, { action: 'type', text: 'abc' }, { action: 'key', text: 'Return' }, { action: 'left_click', coordinate: [5, 5] }] }),
    'Clicked element 4, typed 3 characters, pressed Return, left click',
  );
  assert.doesNotMatch(c({ actions: [{ action: 'type', text: 'hunter2' }, { action: 'key', text: 'Return' }] }), /hunter2/);
});

test("what Ultron does in its own browser and with its own tools reads naturally", () => {
  assert.equal(describeTool('mcp__ultron__browser_read', {}), 'Read the page');
  assert.equal(describeTool('mcp__ultron__browser_read', { mode: 'text' }), 'Read the page text');
  assert.equal(describeTool('mcp__ultron__browser_click', { ref: 'e12' }), 'Browser: clicked e12');
  assert.equal(describeTool('mcp__ultron__browser_click', { selector: 'text=Login' }), 'Browser: clicked text=Login');
  assert.equal(describeTool('mcp__ultron__browser_click', { x: 640, y: 400 }), 'Browser: clicked at 640,400');
  assert.equal(describeTool('mcp__ultron__browser_type', { ref: 'e4', text: 'abc' }), 'Browser: typed 3 characters into e4');
  assert.equal(describeTool('mcp__ultron__browser_select', { ref: 'e5', label: 'Green' }), 'Browser: selected "Green" in e5');
  assert.equal(describeTool('mcp__ultron__browser_select', { selector: '#color', value: 'b' }), 'Browser: selected "b" in #color');
  assert.equal(describeTool('mcp__ultron__browser_select', { selector: '#color', index: 2 }), 'Browser: selected option 2 in #color');
  assert.equal(describeTool('mcp__ultron__browser_select', { selector: '#color', index: 0, label: 'Red' }), 'Browser: selected "Red" in #color');
  assert.equal(describeTool('mcp__ultron__browser_hover', { ref: 'e7' }), 'Browser: hovered over e7');
  assert.equal(describeTool('mcp__ultron__browser_hover', { selector: '#menu' }), 'Browser: hovered over #menu');
  assert.equal(describeTool('mcp__ultron__browser_wait', { selector: '#late' }), 'Browser: waited for #late');
  assert.equal(describeTool('mcp__ultron__browser_wait', { text: 'Loaded done' }), 'Browser: waited for "Loaded done"');
  assert.equal(describeTool('mcp__ultron__browser_wait', { ms: 1500 }), 'Browser: waited 1.5s');
  assert.equal(describeTool('mcp__ultron__browser_wait', { ms: 300 }), 'Browser: waited 300ms');
  assert.equal(describeTool('mcp__ultron__browser_press', { keys: 'Enter' }), 'Browser: pressed Enter');
  assert.equal(describeTool('mcp__ultron__browser_eval', { expression: 'document.title' }), 'Browser: ran document.title');
  assert.equal(describeTool('mcp__ultron__browser_console', {}), 'Checked the browser console');
  assert.equal(describeTool('mcp__ultron__browser_nav', { action: 'back' }), 'Browser: back');
  assert.equal(describeTool('mcp__ultron__browser_nav', { action: 'close' }), 'Closed the browser');
  assert.equal(describeTool('mcp__ultron__browser_screenshot', {}), 'Looked at the browser');
  assert.equal(describeTool('mcp__ultron__recall', { query: 'buffer' }), 'Searched past chats: buffer');
  assert.equal(describeTool('mcp__ultron__save_skill', { name: 'trade-recap' }), 'Learned the trade-recap skill');
  assert.equal(describeTool('mcp__ultron__project_open', { name: 'ICT' }), 'Opened the ICT project');
  assert.equal(describeTool('mcp__ultron__generate_image', { prompt: 'red Lamborghini Temerario' }), 'Generated a picture: red Lamborghini Temerario');
  assert.equal(describeTool('mcp__ultron__generate_image', {}), 'Generated a picture');
  assert.equal(describeTool('mcp__ultron__find_image', { query: 'Lamborghini Temerario' }), 'Found a picture: Lamborghini Temerario');
  assert.equal(describeTool('mcp__ultron__find_image', {}), 'Found a picture');
  assert.equal(describeTool('mcp__ultron__web_search', { query: 'CPI release time' }), 'Searched the web: CPI release time');
  assert.equal(describeTool('mcp__ultron__web_search', {}), 'Searched the web');
});

test('entries are kept per day, finished, and pruned after 30 days', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-activity-'));
  let now = Date.parse('2026-12-15T15:00:00Z');
  const log = new ActivityLog(dir, { now: () => now });
  const today = localDate(new Date(now));
  const a = log.add({ chatId: 'c1', replyId: 'r1', tool: 'Bash', summary: 'Ran: dir' });
  now += 1000;
  const b = log.add({ chatId: 'c1', replyId: 'r1', tool: 'Write', summary: 'Wrote a.txt' });
  now += 1000;
  log.add({ chatId: 'c2', replyId: 'r2', tool: 'Read', summary: 'Read b.txt' });
  log.finish(a, { ok: true });
  log.finish(b, { ok: false });
  const entries = log.day(today);
  assert.deepEqual(entries.map((e) => [e.summary, e.ok]), [['Read b.txt', null], ['Wrote a.txt', false], ['Ran: dir', true]], 'newest first; unfinished is null');
  assert.equal(entries[1].chatId, 'c1');
  assert.equal(entries[1].replyId, 'r1');
  assert.equal(entries[1].tool, 'Write');
  assert.equal(typeof entries[1].at, 'number');

  appendFileSync(join(dir, `${today}.jsonl`), 'not json\n');
  assert.equal(log.day(today).length, 3, 'a damaged line is skipped');
  assert.deepEqual(log.day('../../etc/passwd'), [], 'only real dates are read');
  assert.deepEqual(log.day('2026-01-01'), []);

  now = Date.parse('2026-11-01T15:00:00Z');
  log.add({ chatId: 'c3', replyId: 'r3', tool: 'Bash', summary: 'old' });
  now = Date.parse('2026-12-15T15:00:00Z');
  assert.equal(log.day('2026-11-01').length, 1);
  for (const bad of ['abc', null, -1, NaN, Infinity]) assert.equal(log.prune(bad), 0, `bad prune value ${String(bad)} deletes nothing`);
  assert.equal(existsSync(join(dir, '2026-11-01.jsonl')), true, 'a bad prune value must not remove old logs');
  log.prune(30);
  assert.equal(existsSync(join(dir, '2026-11-01.jsonl')), false);
  assert.equal(log.day(today).length, 3, "today's entries stay");
});

test('damaged activity lines are ignored safely and finish tolerates missing options', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-activity-bad-'));
  const now = Date.parse('2026-12-15T15:00:00Z');
  const log = new ActivityLog(dir, { now: () => now });
  const today = localDate(new Date(now));
  appendFileSync(join(dir, `${today}.jsonl`), [
    'null', '[]', '"text"', '{"id": 5, "summary": "bad id"}',
    JSON.stringify({ id: 'bad-at', at: 'yesterday', summary: 'Bad time', tool: 'Bash' }),
    JSON.stringify({ id: 'bad-finish', at: now - 1000, summary: 'Bad finish', tool: 'Bash' }),
    JSON.stringify({ id: 'bad-finish', ok: 'false', endedAt: 'later' }),
    JSON.stringify({ id: 'good', at: now - 500, summary: 'Good', tool: 'Bash' }),
    JSON.stringify({ id: 'good', ok: true, endedAt: now - 400 }),
  ].join('\n') + '\n');
  const entries = log.day(today);
  assert.deepEqual(entries.map((e) => [e.id, e.ok, e.at]), [['good', true, now - 500], ['bad-finish', false, now - 1000], ['bad-at', null, 0]]);
  assert.equal('endedAt' in entries[1], false, 'a non-numeric endedAt is dropped');
  const id = log.add({ chatId: null, replyId: null, tool: 'Read', summary: 'Read a' });
  log.finish(id);
  assert.equal(log.day(today).find((e) => e.id === id).ok, false, 'finish without options is a safe false, not a crash');
  const id2 = log.add({ chatId: null, replyId: null, tool: 'Read', summary: 'Read b' });
  log.finish(id2, null);
  assert.equal(log.day(today).find((e) => e.id === id2).ok, false, 'finish tolerates null options');
  log.finish('', { ok: true });
  log.finish(null, { ok: true });
});
