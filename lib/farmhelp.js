'use strict';

// Kisan Sahayak: answers farming questions with Google Gemini.
// The key is read from GEMINI_API_KEY on the server only. It is never sent to the browser.
// Answers follow safety rules: no free pesticide or fertiliser doses, and a reminder to check with local experts.

const MODEL = process.env.GEMINI_FARM_MODEL || 'gemini-2.5-flash';
const URL = (model) => `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
const MAX_QUESTION = 500;

const SYSTEM_RULES = [
  'You are Kisan Sahayak, a helper for small farmers in India.',
  'Answer in simple Hinglish (Hindi words in Roman letters), short sentences, easy steps.',
  'If the question is not about farming, say politely that you only help with farming questions.',
  'Never give pesticide, insecticide or fertiliser doses. Say to follow the product label and ask the local Krishi Vigyan Kendra (KVK) or a licensed agri dealer.',
  'If a plant disease or animal health problem could be serious, say to contact the local expert quickly.',
  'If you are not sure, say so. Never invent prices, government schemes or phone numbers.',
  'End every answer with one line: "Pakka salah ke liye apne nazdeeki KVK ya Kisan Call Centre (1800-180-1551) se baat karein."',
].join(' ');

function farmKeyReady() {
  return Boolean(process.env.GEMINI_API_KEY);
}

// Cleans the question: a string, trimmed, and not too long.
function cleanQuestion(text) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, MAX_QUESTION);
}

function buildRequest(question) {
  return {
    systemInstruction: { parts: [{ text: SYSTEM_RULES }] },
    contents: [{ role: 'user', parts: [{ text: question }] }],
    generationConfig: { temperature: 0.4, maxOutputTokens: 600 },
  };
}

// Asks Gemini. Throws an error with a code the server can turn into a clear message.
async function askFarmHelp(text) {
  const question = cleanQuestion(text);
  if (!question) {
    const err = new Error('Please type your farming question.');
    err.code = 'EMPTY';
    throw err;
  }
  if (!farmKeyReady()) {
    const err = new Error('Kisan Sahayak is not set up yet. Ask the app owner to add GEMINI_API_KEY.');
    err.code = 'NO_KEY';
    throw err;
  }

  let res;
  try {
    res = await fetch(URL(MODEL), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
      body: JSON.stringify(buildRequest(question)),
    });
  } catch {
    const err = new Error('Could not reach the farm helper. Check the internet connection.');
    err.code = 'UNREACHABLE';
    throw err;
  }
  if (res.status === 429) {
    const err = new Error('The farm helper is busy right now. Please try again in a few minutes.');
    err.code = 'LIMIT';
    throw err;
  }
  if (!res.ok) {
    const err = new Error(`The farm helper returned an error (${res.status}). Try again later.`);
    err.code = 'UPSTREAM';
    throw err;
  }

  const data = await res.json();
  const answer = (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('').trim();
  if (!answer) {
    const err = new Error('No answer came back. Please ask in a different way.');
    err.code = 'EMPTY_ANSWER';
    throw err;
  }
  return { answer, question };
}

module.exports = { askFarmHelp, farmKeyReady, cleanQuestion, buildRequest, SYSTEM_RULES, MAX_QUESTION };
