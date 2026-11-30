'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { isSchemeQuestion, parseProfile, matchSchemes, checkScheme, sanitizeProfile, SCHEMES } = require('../lib/schemes');

test('scheme questions are recognised, in English and Hindi', () => {
  assert.equal(isSchemeQuestion('kaunsi scholarship milegi?'), true);
  assert.equal(isSchemeQuestion('कौन सी छात्रवृत्ति मिलेगी'), true);
  assert.equal(isSchemeQuestion('Ramesh ko 200 udhaar'), false);
});

test('profile is read from speech: occupation, age, income and state', () => {
  const p = parseProfile('Main Bangalore mein student hoon, family income 2 lakh hai, 19 saal');
  assert.equal(p.occupation, 'student');
  assert.equal(p.state, 'Karnataka');
  assert.equal(p.income, 200000);
  assert.equal(p.age, 19);
});

test('"scholarship" is not read as the SC category, and "up" is not read as a state', () => {
  const p = parseProfile('kaunsi scholarship milegi');
  assert.equal(p.category, undefined);
  assert.equal(p.state, undefined);
});

test('Hindi profile with Devanagari digits and lakh', () => {
  const p = parseProfile('मैं दिल्ली में छात्र हूँ, आय 2 लाख, २० साल');
  assert.equal(p.occupation, 'student');
  assert.equal(p.state, 'Delhi');
  assert.equal(p.income, 200000);
  assert.equal(p.age, 20);
});

test('a farmer aged 45 is matched to PM-KISAN', () => {
  const groups = matchSchemes({ occupation: 'farmer', age: 45 });
  assert.ok(groups.eligible.some((s) => s.id === 'pm-kisan'));
});

test('a rule that fails puts the scheme in "not", with no false match', () => {
  const groups = matchSchemes({ occupation: 'farmer', age: 45 });
  assert.ok(groups.not.some((s) => s.id === 'apy'));           // Atal Pension is for ages 18 to 40
  assert.ok(!groups.eligible.some((s) => s.id === 'pm-mudra')); // Mudra is for business, not farming
});

test('missing details give "check", never a rejection', () => {
  const result = checkScheme(SCHEMES.find((s) => s.id === 'pm-kisan'), {});
  assert.equal(result.status, 'check');
  assert.deepEqual(result.missing, ['occupation']);
});

test('form input is cleaned before it is used', () => {
  assert.deepEqual(sanitizeProfile({ occupation: '<script>', age: '999' }), {});
  assert.deepEqual(sanitizeProfile({ occupation: 'farmer', age: '45', income: '200000', gender: 'x', state: ' Karnataka ' }),
    { occupation: 'farmer', age: 45, income: 200000, state: 'Karnataka' });
});

test('every scheme has an official https portal, documents and a note', () => {
  for (const s of SCHEMES) {
    assert.ok(s.portal.startsWith('https://'), s.id);
    assert.ok(Array.isArray(s.documents) && s.documents.length > 0, s.id);
    assert.ok(s.note && s.benefit && s.name, s.id);
  }
});
