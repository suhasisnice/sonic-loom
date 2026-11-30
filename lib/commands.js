'use strict';

// Works out what the shopkeeper wants from a spoken sentence.
// Returns one of: undo, balance, payment, udhaar, total, sale.
// Plain sales fall through to parseSale() so the existing flow still works.
// Words come from lib/lexicon.js, which covers Hindi, English and other major Indian languages.

const { toNumber, parseSale, normaliseDigits } = require('./parse');
const LEX = require('./lexicon');

// Roman-letter and Devanagari words, plus the regional-language words from the lexicon.
const UNDO_WORDS = ['undo', 'cancel', 'hatao', 'delete', ...LEX.UNDO_WORDS];
const LAST_WORDS = ['last', 'pichli', 'wali', 'wala', 'पिछली', 'पिछला', 'आखिरी'];
const PAYMENT_WORDS = ['diye', 'diya', 'wapas', 'return', 'mila', 'de', 'jama', ...LEX.PAYMENT_WORDS];
const UDHAAR_WORDS = ['udhaar', 'udhar', ...LEX.CREDIT_WORDS];
const BALANCE_WORDS = ['baaki', 'balance', ...LEX.BALANCE_WORDS];
const TOTAL_WORDS = ['hisaab', 'total', ...LEX.TOTAL_WORDS];
const SALES_WORDS = ['becha', 'bika', 'sale', 'sales', 'aaj', 'today', ...LEX.SOLD_WORDS];
const HOW_MUCH_WORDS = ['kitna', 'kitne', ...LEX.HOW_MUCH_WORDS];

// Markers, grouped by meaning. "to" markers name who gets the udhaar or who paid.
const KO_MARKERS = new Set(['ko', 'को', ...LEX.MARKERS.filter((m) => !['ne', 'ने', 'ka', 'ke', 'का', 'के'].includes(m))]);
const KA_MARKERS = new Set(['ka', 'ke', 'का', 'के', ...LEX.POSSESSIVE]);
const NE_MARKERS = new Set(['ne', 'ने']);
const MARKERS = new Set([...KO_MARKERS, ...KA_MARKERS, ...NE_MARKERS, ...LEX.MARKER_SUFFIXES]);

const KEYWORDS = new Set([
  'ko', 'ne', 'ka', 'ke', 'ki', 'aur', 'and', 'aaj', 'kitna', 'kitne', 'hisaab', 'total',
  'becha', 'bika', 'sale', 'sales', 'udhaar', 'udhar', 'baaki', 'balance', 'diye', 'diya',
  'wapas', 'return', 'mila', 'jama', 'last', 'wali', 'wala', 'pichli', 'undo', 'cancel',
  'hatao', 'delete', 'kya', 'hai', 'hain', 'me', 'mein', 'today', 'de', 'liye', 'advance',
  'को', 'ने', 'का', 'के', 'की', 'और', 'आज', 'कितना', 'कितने', 'हिसाब', 'कुल', 'बेचा', 'बेची', 'बिका',
  'उधार', 'उधारी', 'बाकी', 'बकाया', 'दिए', 'दिया', 'वापस', 'मिला', 'मिले', 'जमा', 'है', 'हैं', 'में',
  'कैंसल', 'हटाओ', 'डिलीट', 'पिछली', 'पिछला', 'आखिरी',
  ...UNDO_WORDS, ...PAYMENT_WORDS, ...UDHAAR_WORDS, ...BALANCE_WORDS, ...TOTAL_WORDS, ...SALES_WORDS,
  ...HOW_MUCH_WORDS, ...LEX.MARKERS, ...LEX.FILLER_WORDS, ...LEX.RUPEE_WORDS,
]);

// Splits a word such as "ramesh-ku" (Tamil) into "ramesh" and "ku", when a marker is stuck to a name.
function splitSuffix(token) {
  // Longest endings first, so "ിന്" is not cut as "ന്".
  const byLength = [...LEX.MARKER_SUFFIXES].sort((a, b) => b.length - a.length);
  for (const suffix of byLength) {
    if (token.length > suffix.length + 1 && token.endsWith(suffix)) {
      return [token.slice(0, -suffix.length), suffix];
    }
  }
  return [token];
}

function tokenize(text) {
  return normaliseDigits(String(text || ''))
    .toLowerCase()
    .replace(/₹/g, ' rs ')
    .replace(/[,।،۔.!?;:]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .flatMap(splitSuffix);
}

// A customer name is a plain word that is not a number or a keyword.
function isNameWord(token) {
  return Boolean(token)
    && toNumber(token) === null
    && !KEYWORDS.has(token)
    && !MARKERS.has(token)
    && /^[\p{L}\p{M}]+$/u.test(token);
}

function parseCommand(text) {
  const tokens = tokenize(text);
  const has = (...words) => words.some((w) => tokens.includes(w));
  const numberToken = tokens.find((t) => toNumber(t) !== null);
  const amount = numberToken !== undefined ? toNumber(numberToken) : null;

  // Customer = the name word right before a marker like "ko", "ne" or "ka".
  const markerIndex = tokens.findIndex((t, i) => MARKERS.has(t) && i > 0 && isNameWord(tokens[i - 1]));
  const marker = markerIndex >= 0 ? tokens[markerIndex] : null;
  const customer = markerIndex >= 0 ? tokens[markerIndex - 1] : null;
  const isKa = KA_MARKERS.has(marker);
  const isKo = KO_MARKERS.has(marker);

  if (has(...UNDO_WORDS) || (has('cancel', 'hatao', 'delete', ...LEX.UNDO_WORDS) && has(...LAST_WORDS))) {
    return { type: 'undo' };
  }

  if (customer && isKa) {
    if (has(...BALANCE_WORDS, ...UDHAAR_WORDS) && amount === null) {
      return { type: 'balance', customer };
    }
  }

  // Some languages drop the marker ("Ramesh 50 kottha"), so the first name in the sentence is the customer.
  const firstName = tokens.find((t) => isNameWord(t)) || null;
  const who = customer || firstName;

  // "Ramesh ne 50 diye" (or "ko"/"ke" in other languages) is a payment from Ramesh.
  if (who && amount !== null && has(...PAYMENT_WORDS)) {
    return { type: 'payment', customer: who, amount };
  }

  // "Ramesh ka baaki kitna hai", or the same question without the marker in other languages.
  if (!customer && who && amount === null && has(...BALANCE_WORDS) && has(...HOW_MUCH_WORDS)) {
    return { type: 'balance', customer: who };
  }

  // "Ramesh ko 200 udhaar" and "Ramesh ke 200 udhaar" both mean udhaar for Ramesh.
  if (customer && (isKo || isKa) && amount !== null && has(...UDHAAR_WORDS)) {
    return { type: 'udhaar', customer, amount };
  }

  if (has(...TOTAL_WORDS) || (has(...HOW_MUCH_WORDS) && has(...SALES_WORDS))) {
    return { type: 'total' };
  }

  return { type: 'sale', ...parseSale(text) };
}

module.exports = { parseCommand, isNameWord };
