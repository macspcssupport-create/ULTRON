import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PRICES, listEstimate, typicalCosts, costGuideText, costGuideState } from '../src/costs.js';
import { ChatStore } from '../src/chats.js';

test('list-price estimates per brain', () => {
  assert.deepEqual(PRICES['claude-opus-5-5'], { in: 4, out: 20, cacheRead: 0.2, cacheWrite: 5 });
  const opus = listEstimate('claude-opus-5-5');
  const sonnet = listEstimate('claude-sonnet-5-5');
  const haiku = listEstimate('claude-haiku-5-5');
  assert.ok(Math.abs(opus.followUsd - 0.043) < 1e-9);
  assert.ok(haiku.followUsd < 0.002);
  assert.ok(opus.firstUsd > sonnet.firstUsd && sonnet.firstUsd > haiku.firstUsd);
  assert.equal(listEstimate('nope'), null);
});

test('history averages win once there are 5 replies', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-costs-'));
  try {
    const chats = new ChatStore(dir);
    const c = chats.create('history');
    for (let i = 0; i < 5; i += 1) c.messages.push({ role: 'assistant', segments: [], costUsd: 0.1, brain: { kind: 'claude', model: 'claude-sonnet-5-5' } });
    c.messages.push({ role: 'assistant', segments: [], costUsd: 0.5, brain: { kind: 'claude', model: 'claude-opus-5-5' } });
    c.messages.push({ role: 'assistant', segments: [], costUsd: 0, brain: { kind: 'local', model: 'qwen2.5:7b' } });
    chats.save(c);
    const typical = typicalCosts(chats);
    assert.deepEqual(typical['claude-sonnet-5-5'], { avgUsd: 0.1, replies: 5 });
    assert.deepEqual(typical['claude-opus-5-5'], { avgUsd: 0.5, replies: 1 });
    assert.equal(typical['qwen2.5:7b'], undefined, 'local replies are free and not counted');
    const state = costGuideState(typical);
    assert.equal(state['claude-sonnet-5-5'], 0.1, 'from your history');
    assert.ok(Math.abs(state['claude-opus-5-5'] - 0.043) < 1e-9, 'one reply is not enough history');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the guide lists every brain, today\'s spend and the limits', () => {
  const text = costGuideText({ typical: {}, spentTodayUsd: 1.2, limits: { dailyBudgetUsd: 5, saverAfterUsd: 2 } });
  for (const want of ['Opus 5.5', 'Sonnet 5.5', 'Haiku 5.5', 'Fable 5.2', '$1.20', 'limit $5.00', 'Haiku after $2.00', 'new chat']) assert.ok(text.includes(want), want);
  assert.match(costGuideText({ typical: {}, spentTodayUsd: 0, limits: { dailyBudgetUsd: 0, saverAfterUsd: 0 } }), /no daily limit/);
  assert.match(text, /local brain is free/i);
});

test('history averages ignore bad costs, bad chats and bad options', () => {
  const chats = {
    list: () => [{ id: 'a' }, { id: 'b' }, { id: 'c' }, {}],
    get: (id) => {
      if (id === 'a') {
        return {
          messages: [
            { role: 'assistant', costUsd: NaN, brain: { kind: 'claude', model: 'claude-sonnet-5-5' } },
            { role: 'assistant', costUsd: Infinity, brain: { kind: 'claude', model: 'claude-sonnet-5-5' } },
            { role: 'assistant', costUsd: -1, brain: { kind: 'claude', model: 'claude-sonnet-5-5' } },
            { role: 'assistant', costUsd: '0.5', brain: { kind: 'claude', model: 'claude-sonnet-5-5' } },
            null,
            { role: 'assistant', costUsd: 0.2, brain: { kind: 'claude', model: 'claude-sonnet-5-5' } },
            { role: 'assistant', costUsd: 0.3, brain: { kind: 'claude', model: '__proto__' } },
          ],
        };
      }
      if (id === 'b') return { messages: 'not a list' };
      return null;
    },
  };
  const typical = typicalCosts(chats, { recent: 0, maxChats: 'bad' });
  assert.deepEqual(typical['claude-sonnet-5-5'], { avgUsd: 0.2, replies: 1 });
  assert.equal(Object.hasOwn(typical, '__proto__'), true, 'odd model names become plain own keys');
  assert.equal({}.polluted, undefined);
  assert.deepEqual(typicalCosts(null), {});
  assert.deepEqual(typicalCosts({ list: () => { throw new Error('broken index'); } }), {});
  assert.deepEqual(typicalCosts({ list: () => 'nope' }), {});
});

test('typical costs sample the newest chats by updatedAt even when the store lists a pinned chat first', () => {
  const metas = [
    { id: 'old-pinned', updatedAt: 1 },
    { id: 'newest', updatedAt: 300 },
    { id: 'newer', updatedAt: 200 },
  ];
  const cost = { 'old-pinned': 9.99, newest: 0.2, newer: 0.1 };
  const chats = {
    list: () => metas, // pinned first, like ChatStore.list()
    get: (id) => ({ messages: [{ role: 'assistant', costUsd: cost[id], brain: { kind: 'claude', model: 'claude-sonnet-5-5' } }] }),
  };
  const typical = typicalCosts(chats, { maxChats: 2, recent: 5 });
  assert.deepEqual(typical['claude-sonnet-5-5'], { avgUsd: 0.15, replies: 2 });
});

test('cost guide survives missing or malformed state', () => {
  assert.equal(listEstimate('toString'), null, 'prototype names are not model prices');
  assert.equal(listEstimate('__proto__'), null);
  const state = costGuideState(undefined);
  for (const value of Object.values(state)) assert.ok(Number.isFinite(value) && value > 0);
  const bare = costGuideText();
  assert.doesNotMatch(bare, /NaN|Infinity|undefined/);
  const bad = costGuideText({
    typical: { 'claude-sonnet-5-5': { avgUsd: -5, replies: 'lots' } },
    spentTodayUsd: -2,
    limits: { dailyBudgetUsd: 'nope', saverAfterUsd: -1 },
  });
  assert.match(bad, /Spent today: \$0\.0000/);
  assert.match(bad, /no daily limit/);
  assert.doesNotMatch(bad, /NaN|Infinity|undefined/);
});
