import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TIERS, classify, nextTier, tierOf, chooseBrain } from '../src/brain.js';

test('errands go to the quick brain', () => {
  for (const t of ['move my screenshots to the Desktop', 'what time is it', 'open Spotify', 'rename report.txt to old-report.txt', 'remind me at 3 to call mom']) {
    assert.equal(classify(t), 'quick', t);
  }
});

test('everyday work goes to Sonnet', () => {
  for (const t of ['research the best webcam under $100', 'look at my screen', 'summarize this article in three lines', 'write an email to my landlord about the heater']) {
    assert.equal(classify(t), 'everyday', t);
  }
});

test('real jobs go to Opus', () => {
  for (const t of ['build me a dashboard for my shop', 'fix the bug in my script', 'think hard about my plan for tomorrow', 'make me a website for my brand', 'x '.repeat(800)]) {
    assert.equal(classify(t), 'heavy', t.slice(0, 40));
  }
});

test('heavy words win over quick words', () => {
  assert.equal(classify('quickly fix the script'), 'heavy');
  assert.equal(classify('open my script and debug it'), 'heavy');
  assert.equal(classify('open my script and add tests for it'), 'heavy');
});

test('simple mentions stay cheap and real work goes to Opus', () => {
  // Short errands and ordinary questions must not be pushed to Opus by one stray word.
  assert.equal(classify('what time is it in Tokyo'), 'quick');
  assert.equal(classify('close the settings window'), 'quick');
  assert.equal(classify('open the game'), 'quick');
  assert.equal(classify('remind me to test the app'), 'quick');
  assert.equal(classify('who won the game'), 'everyday');
  assert.equal(classify('fix my printer'), 'everyday');
  assert.equal(classify('test my microphone'), 'everyday');
  assert.equal(classify('compare two laptops under $800'), 'everyday');
  assert.equal(classify('research and compare the best webcams under $100'), 'everyday');
  assert.equal(classify('plan my weekend'), 'everyday');
  assert.equal(classify('design a birthday card'), 'everyday');
  assert.equal(classify('write an email about an app error'), 'everyday');
  assert.equal(classify('update my notes with today\'s ideas'), 'everyday');

  // Real jobs, including compound ones, go to Opus.
  for (const t of [
    'why does my script crash?',
    'write unit tests for the login function',
    'run the tests',
    'design the architecture for a recipe app',
    'compare Postgres vs SQLite for this app',
    'compare benchmark results for my two algorithms',
    'analyze my app for mistakes',
    'review my website for mistakes',
    'research and compare the top three frameworks in depth',
    'plan the migration of the app to a new database',
    'implement authentication and tests for the API',
    'optimize the performance of the API',
    'make a plan for a new mobile app',
    'step by step plan to refactor the backend',
    'first build the app then test it',
    'the tests are failing in my app',
  ]) assert.equal(classify(t), 'heavy', t);
});

test('an image lifts quick to everyday', () => {
  assert.equal(classify('move this', [{ name: 'chart.png', type: 'image/png' }]), 'everyday');
  assert.equal(classify('move this', [{ name: 'notes.txt', type: 'text/plain' }]), 'quick');
});

test('tiers step up one at a time and models map back to tiers', () => {
  assert.equal(nextTier('quick'), 'everyday');
  assert.equal(nextTier('everyday'), 'heavy');
  assert.equal(nextTier('heavy'), null);
  assert.equal(tierOf('claude-haiku-5-5'), 'quick');
  assert.equal(tierOf('claude-sonnet-5-5'), 'everyday');
  assert.equal(tierOf('claude-opus-5-5'), 'heavy');
  assert.equal(tierOf('claude-fable-5-2'), 'heavy');
  assert.equal(tierOf('something'), null);
  assert.deepEqual(TIERS.quick, { model: 'claude-haiku-5-5', effort: 'low' });
  assert.deepEqual(TIERS.everyday, { model: 'claude-sonnet-5-5', effort: 'medium' });
  assert.deepEqual(TIERS.heavy, { model: 'claude-opus-5-5', effort: 'high' });
});

test('chooseBrain follows the setting, the saver and Think harder', () => {
  const base = { brain: 'auto', model: 'claude-opus-5-5', effort: 'high', saverAfterUsd: 0, localModel: '' };
  assert.deepEqual(chooseBrain({ settings: base, text: 'open Spotify' }), { kind: 'claude', model: 'claude-haiku-5-5', effort: 'low', tier: 'quick', auto: true, saver: false });
  assert.deepEqual(chooseBrain({ settings: { ...base, brain: 'pinned', model: 'claude-sonnet-5-5', effort: 'medium' }, text: 'build me an app' }), { kind: 'claude', model: 'claude-sonnet-5-5', effort: 'medium', tier: 'everyday', auto: false, saver: false });
  assert.deepEqual(chooseBrain({ settings: { ...base, brain: 'local', localModel: 'qwen2.5:7b' }, text: 'hi' }), { kind: 'local', model: 'qwen2.5:7b', effort: null, tier: null, auto: false, saver: false });
  const saver = { ...base, saverAfterUsd: 2 };
  assert.equal(chooseBrain({ settings: saver, text: 'build me an app', spentTodayUsd: 1.99 }).model, 'claude-opus-5-5');
  assert.deepEqual(chooseBrain({ settings: saver, text: 'build me an app', spentTodayUsd: 2 }), { kind: 'claude', model: 'claude-haiku-5-5', effort: 'low', tier: 'quick', auto: true, saver: true });
  assert.equal(chooseBrain({ settings: { ...saver, brain: 'pinned' }, text: 'x', spentTodayUsd: 5 }).saver, true, 'the saver applies to a pinned brain too');
  assert.deepEqual(chooseBrain({ settings: saver, text: 'redo it', spentTodayUsd: 5, force: 'everyday' }), { kind: 'claude', model: 'claude-sonnet-5-5', effort: 'medium', tier: 'everyday', auto: true, saver: false });
});
