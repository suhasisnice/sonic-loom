'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { askFarmHelp, cleanQuestion, buildRequest, SYSTEM_RULES, MAX_QUESTION } = require('../lib/farmhelp');

test('questions are trimmed, spaces collapsed, and capped in length', () => {
  assert.equal(cleanQuestion('  meri   gehu  \n ki fasal '), 'meri gehu ki fasal');
  assert.equal(cleanQuestion('a'.repeat(MAX_QUESTION + 50)).length, MAX_QUESTION);
});

test('every request carries the safety rules: no free pesticide doses and a KVK reminder', () => {
  const body = buildRequest('kya karun?');
  assert.ok(SYSTEM_RULES.includes('Never give pesticide'));
  assert.ok(body.systemInstruction.parts[0].text.includes('Krishi Vigyan Kendra'));
  assert.equal(body.contents[0].parts[0].text, 'kya karun?');
});

test('an empty question is refused before anything is sent', async () => {
  await assert.rejects(askFarmHelp('   '), (err) => err.code === 'EMPTY');
});

test('without GEMINI_API_KEY the helper says it is not set up, and calls nothing', async () => {
  const saved = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  try {
    await assert.rejects(askFarmHelp('meri fasal mein peelapan hai'), (err) => err.code === 'NO_KEY');
  } finally {
    if (saved !== undefined) process.env.GEMINI_API_KEY = saved;
  }
});
