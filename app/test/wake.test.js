import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../public/wake.js';

const { parseWake } = globalThis.UltronWake;

test('"Ultron, ..." in one breath is a command', () => {
  assert.deepEqual(parseWake("Ultron, what's the weather in Paris?", false), { command: "what's the weather in Paris?", arm: false });
  assert.deepEqual(parseWake('hey ultron open the notes', false), { command: 'open the notes', arm: false });
  assert.deepEqual(parseWake('okay Ultron. Trim the intro clip', false), { command: 'Trim the intro clip', arm: false });
});

test('the wake word alone arms Ultron; the next thing said is the command', () => {
  assert.deepEqual(parseWake('Ultron', false), { command: null, arm: true });
  assert.deepEqual(parseWake('hey Ultron.', false), { command: null, arm: true });
  assert.deepEqual(parseWake('check the garden plan', true), { command: 'check the garden plan', arm: false });
});

test('speech that is not for Ultron is ignored', () => {
  assert.deepEqual(parseWake('check the garden plan', false), { command: null, arm: false });
  assert.deepEqual(parseWake('the ultrasonic sensor', false), { command: null, arm: false });
  assert.deepEqual(parseWake('   ', true), { command: null, arm: false });
});

test('a common mishearing still wakes it, and only what follows the wake word is sent', () => {
  assert.deepEqual(parseWake('so um Ul tron start the sandbox', false), { command: 'start the sandbox', arm: false });
  assert.deepEqual(parseWake('Altron, read my screen', false), { command: 'read my screen', arm: false });
});

test('a wake word mentioned after other words is not an order', () => {
  assert.deepEqual(parseWake('I asked Ultron yesterday', false), { command: null, arm: false });
  assert.deepEqual(parseWake('Tell Ultron to call me', false), { command: null, arm: false });
  assert.deepEqual(parseWake('the Ultron build is ready', false), { command: null, arm: false });
  assert.deepEqual(parseWake('I asked Ultron yesterday', true), { command: 'I asked Ultron yesterday', arm: false });
});

test('polite lead-ins, possessives and punctuation-only speech are handled', () => {
  assert.deepEqual(parseWake('Please, Ultron, open the notes', false), { command: 'open the notes', arm: false });
  assert.deepEqual(parseWake('OK. Ultron, start the sandbox', false), { command: 'start the sandbox', arm: false });
  assert.deepEqual(parseWake('hey there Ultron, check the range', false), { command: 'check the range', arm: false });
  assert.deepEqual(parseWake("Ultron's open the notes", false), { command: 'open the notes', arm: false });
  assert.deepEqual(parseWake('Ultron.', false), { command: null, arm: true });
  assert.deepEqual(parseWake('Ultron, ,', false), { command: null, arm: true });
  assert.deepEqual(parseWake('...', true), { command: null, arm: false });
  assert.deepEqual(parseWake('?!', false), { command: null, arm: false });
});
