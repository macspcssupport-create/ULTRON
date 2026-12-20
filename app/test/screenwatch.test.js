// Adaptive screen watching: only requests that need the screen or the real mouse and
// keyboard get a fresh look. Writing, plain questions and chat-only requests do not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shouldWatchScreen } from '../src/screenwatch.js';

test('requests that need the screen get a fresh look', () => {
  const yes = [
    'what is on my screen?',
    'what is on my other monitor?',
    'what do you see?',
    'what do you see on the second screen?',
    'look at my screen and tell me what is wrong',
    'read the screen',
    'take a screenshot',
    'summarize the page in front of me',
    'what am I looking at?',
    "what's this?",
    'what does this say?',
    'fix this error',
    'click the blue button',
    'double-click the installer',
    'move the mouse to the top right',
    'take over my computer and install Steam',
    'control my PC',
    'type hello into the search box',
    'press ctrl+s',
    'press Enter',
    'scroll down',
    'fill in the form',
    'play the next song',
    'play some music',
    'mute the volume',
    'turn up the volume',
    'set the brightness to 50 percent',
    'where is the download button?',
    'help me with this',
    'read this error message',
    'summarize this page',
  ];
  for (const text of yes) assert.equal(shouldWatchScreen(text), true, `should look at the screen: ${text}`);
});

test('writing, plain questions and chat-only requests do not get a screen look', () => {
  const no = [
    'hello there',
    'what is 2+2?',
    'write a short poem about rain',
    'write a poem about the ocean',
    'explain how rain works',
    'draft an email to my boss',
    'plan my week',
    'tell me a joke',
    'what is the capital of France?',
    'write a Python function to sort a list',
    'make a grocery list',
    'translate hello to Spanish',
    'summarize this chat',
    'what did we talk about in this conversation?',
    'fix this code',
    'open a new chat',
    'start a project for my recipe app',
    'what type of pasta is best?',
    'search the web for flights to Tokyo',
    'open Spotify',
    'launch notepad',
    'open the downloads folder',
    'open https://example.com',
    'go to github.com',
    'switch to Edge',
  ];
  for (const text of no) assert.equal(shouldWatchScreen(text), false, `no screen look needed: ${text}`);
});

test('empty and odd inputs are safe', () => {
  for (const text of ['', '   ', null, undefined, 42, {}, []]) assert.equal(shouldWatchScreen(text), false);
  assert.equal(shouldWatchScreen('Look at my screen.\n\n(Look at my screen first.)'), true);
});
