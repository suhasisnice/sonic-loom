'use strict';

// Sarkari Yojana Mitra: finds central government schemes that may fit what the person says.
// Reads the profile (state, occupation, income, age, gender, category) from speech or a form,
// checks it against lib/schemes.json, and lists the documents and official portal for each match.
// This is guidance only. The official portal decides eligibility.

const SCHEMES = require('./schemes.json');
const { normaliseDigits } = require('./parse');

const CATEGORY_WORDS = {
  SC: ['sc', 'scheduled caste', 'अनुसूचित जाति', 'ಎಸ್‌ಸಿ', 'எஸ்சி', 'ఎస్సీ'],
  ST: ['st', 'scheduled tribe', 'अनुसूचित जनजाति', 'ಎಸ್‌ಟಿ', 'எஸ்டி', 'ఎస్టీ'],
  OBC: ['obc', 'other backward', 'पिछड़ा', 'पिछड़ा वर्ग', 'ಒಬಿಸಿ', 'ஓபிசி', 'ఓబీసీ'],
  EWS: ['ews', 'आर्थिक रूप से कमजोर'],
  General: ['general', 'samanya', 'सामान्य'],
};

const OCCUPATION_WORDS = {
  student: ['student', 'vidyarthi', 'chhatra', 'छात्र', 'विद्यार्थी', 'ವಿದ್ಯಾರ್ಥಿ', 'மாணவர்', 'విద్యార్థి', 'ছাত্র', 'વિદ્યાર્થી', 'ਵਿਦਿਆਰਥੀ', 'വിദ്യാർത്ഥി', 'طالب علم'],
  farmer: ['farmer', 'kisan', 'किसान', 'ರೈತ', 'விவசாயி', 'రైతు', 'কৃষক', 'ખેડૂત', 'ਕਿਸਾਨ', 'കർഷകൻ', 'کسان'],
  shopkeeper: ['shopkeeper', 'dukandar', 'dukaan', 'दुकानदार', 'दुकान', 'ಅಂಗಡಿ', 'கடைக்காரர்', 'దుకాణదారు', 'দোকানদার', 'દુકાનદાર', 'ਦੁਕਾਨਦਾਰ'],
  artisan: ['artisan', 'karigar', 'कारीगर', 'ಕುಶಲಕರ್ಮಿ', 'கைவினைஞர்', 'కళాకారుడు', 'কারিগর', 'કારીગર', 'ਕਾਰੀਗਰ'],
  vendor: ['vendor', 'thela', 'rehdi', 'ठेला', 'रेहड़ी', 'फेरीवाला', 'वेंडर'],
  labour: ['labour', 'labor', 'mazdoor', 'मजदूर', 'ಕೂಲಿ', 'தொழிலாளி', 'కూలీ', 'শ্রমিক', 'મજૂર', 'ਮਜ਼ਦੂਰ'],
};

const GENDER_WORDS = {
  female: ['mahila', 'woman', 'aurat', 'housewife', 'gruhini', 'महिला', 'औरत', 'गृहिणी', 'ಮಹಿಳೆ', 'பெண்', 'మహిళ', 'মহিলা', 'મહિલા', 'ਔਰਤ', 'സ്ത്രീ', 'عورت'],
};

// States, and the big cities that people mention instead of the state.
const STATES = {
  'Karnataka': ['karnataka', 'bangalore', 'bengaluru', 'mysore', 'mysuru', 'ಕರ್ನಾಟಕ', 'कर्नाटक'],
  'Maharashtra': ['maharashtra', 'mumbai', 'pune', 'nagpur', 'महाराष्ट्र', 'मुंबई', 'पुणे'],
  'Tamil Nadu': ['tamil nadu', 'tamilnadu', 'chennai', 'madurai', 'coimbatore', 'तमिलनाडु'],
  'Kerala': ['kerala', 'kochi', 'thiruvananthapuram', 'केरल'],
  'Telangana': ['telangana', 'hyderabad', 'तेलंगाना'],
  'Andhra Pradesh': ['andhra', 'andhra pradesh', 'vijayawada', 'visakhapatnam', 'आंध्र'],
  'Uttar Pradesh': ['uttar pradesh', 'up', 'lucknow', 'kanpur', 'noida', 'उत्तर प्रदेश', 'लखनऊ'],
  'Bihar': ['bihar', 'patna', 'बिहार', 'पटना'],
  'Rajasthan': ['rajasthan', 'jaipur', 'jodhpur', 'राजस्थान', 'जयपुर'],
  'Gujarat': ['gujarat', 'ahmedabad', 'surat', 'vadodara', 'गुजरात', 'अहमदाबाद'],
  'Madhya Pradesh': ['madhya pradesh', 'bhopal', 'indore', 'मध्य प्रदेश', 'भोपाल'],
  'West Bengal': ['west bengal', 'kolkata', 'bengal', 'पश्चिम बंगाल', 'कोलकाता'],
  'Delhi': ['delhi', 'new delhi', 'दिल्ली'],
  'Punjab': ['punjab', 'ludhiana', 'amritsar', 'पंजाब'],
  'Haryana': ['haryana', 'gurugram', 'gurgaon', 'हरियाणा'],
  'Odisha': ['odisha', 'bhubaneswar', 'ओडिशा'],
  'Assam': ['assam', 'guwahati', 'असम'],
};

const SCHEME_WORDS = ['yojana', 'yojna', 'scheme', 'schemes', 'scholarship', 'subsidy', 'sarkari', 'sarkar', 'sahayata', 'madad',
  'milegi', 'mil', 'kaunsi', 'kaunsa', 'योजना', 'योजनाएं', 'स्कीम', 'छात्रवृत्ति', 'सब्सिडी', 'सरकारी', 'सहायता', 'मिलेगी', 'कौन', 'कौनसी',
  'ಯೋಜನೆ', 'திட்டம்', 'పథకం', 'যোজনা', 'યોજના', 'ਯੋਜਨਾ', 'പദ്ധതി', 'اسکیم', 'یوجنا'];

function tokens(text) {
  return normaliseDigits(String(text || '')).toLowerCase().replace(/[,।،۔.!?;:]/g, ' ').split(/\s+/).filter(Boolean);
}

// True when the sentence is asking about government schemes.
function isSchemeQuestion(text) {
  const words = tokens(text);
  return words.some((w) => SCHEME_WORDS.includes(w));
}

// Finds the first key whose word appears as a whole word in the text
// (so "scholarship" does not count as the category "SC", and "up" is not found inside other words).
function findKey(text, lists) {
  const padded = ` ${tokens(text).join(' ')} `;
  for (const [key, words] of Object.entries(lists)) {
    if (words.some((w) => padded.includes(` ${w.toLowerCase()} `))) return key;
  }
  return null;
}

// Reads the profile from a sentence such as "Main Bangalore mein student hoon, family income 2 lakh hai, 22 saal".
function parseProfile(text) {
  const clean = normaliseDigits(String(text || '')).toLowerCase();
  const profile = {};

  const occupation = findKey(clean, OCCUPATION_WORDS);
  if (occupation) profile.occupation = occupation;

  const gender = findKey(clean, GENDER_WORDS);
  if (gender) profile.gender = gender;

  const category = findKey(text, CATEGORY_WORDS);
  if (category) profile.category = category;

  const state = findKey(clean, STATES);
  if (state) profile.state = state;

  // Age: "22 saal", "age 22", "umar 22", "22 years old"
  const ageMatch = clean.match(/(\d{1,2})\s*(saal|sal|years|year|yrs|साल|वर्ष|वर्षीय)/) || clean.match(/(?:age|umar|उम्र)\s*(\d{1,2})/);
  if (ageMatch) profile.age = Number(ageMatch[1]);

  // Income per year: "2 lakh", "2 लाख", "2.5 lakh", "5 crore", or a plain number near "income" or "kamai"
  const lakh = clean.match(/(\d+(?:\.\d+)?)\s*(lakh|lakhs|लाख)/);
  const crore = clean.match(/(\d+(?:\.\d+)?)\s*(crore|करोड़)/);
  if (lakh) profile.income = Math.round(Number(lakh[1]) * 100000);
  else if (crore) profile.income = Math.round(Number(crore[1]) * 10000000);
  else {
    const plain = clean.match(/(?:income|aay|आय|kamai|कमाई|vetan|वेतन)\D{0,12}([\d,]{4,})/);
    if (plain) profile.income = Number(plain[1].replace(/,/g, ''));
  }

  return profile;
}

// Checks one scheme against the profile. Returns 'eligible', 'check' (details missing) or 'not' (a rule fails).
function checkScheme(scheme, profile) {
  const rules = scheme.rules || {};
  const missing = [];
  const failed = [];

  if (rules.occupation) {
    if (!profile.occupation) missing.push('occupation');
    else if (!rules.occupation.includes(profile.occupation)) failed.push('occupation');
  }
  if (rules.gender) {
    if (!profile.gender) missing.push('gender');
    else if (!rules.gender.includes(profile.gender)) failed.push('gender');
  }
  if (rules.minAge !== undefined || rules.maxAge !== undefined) {
    if (profile.age === undefined) missing.push('age');
    else if ((rules.minAge !== undefined && profile.age < rules.minAge) || (rules.maxAge !== undefined && profile.age > rules.maxAge)) failed.push('age');
  }
  if (rules.maxIncome !== undefined) {
    if (profile.income === undefined) missing.push('income');
    else if (profile.income > rules.maxIncome) failed.push('income');
  }

  if (failed.length) return { status: 'not', missing, failed };
  if (missing.length) return { status: 'check', missing, failed };
  return { status: 'eligible', missing, failed };
}

// Returns the schemes grouped by how well they fit the profile.
function matchSchemes(profile = {}) {
  const groups = { eligible: [], check: [], not: [] };
  for (const scheme of SCHEMES) {
    const result = checkScheme(scheme, profile);
    groups[result.status].push({
      id: scheme.id,
      name: scheme.name,
      ministry: scheme.ministry,
      benefit: scheme.benefit,
      documents: scheme.documents,
      portal: scheme.portal,
      note: scheme.note,
      missing: result.missing,
    });
  }
  return groups;
}

function summaryMessage(groups) {
  const names = groups.eligible.concat(groups.check).slice(0, 3).map((s) => s.name.split(' (')[0]);
  if (names.length === 0) return 'Abhi koi yojana nahi mili. Thoda aur batayein, jaise umar, aay aur kaam.';
  return `Aapke liye ${groups.eligible.length + groups.check.length} yojana mili. Sabse upar: ${names.join(', ')}. Neeche documents aur official portal dekh sakte hain.`;
}

// Keeps only known, sensible values from a form, so the matcher never receives junk.
const OCCUPATIONS = Object.keys(OCCUPATION_WORDS);
function sanitizeProfile(input = {}) {
  const out = {};
  if (OCCUPATIONS.includes(input.occupation)) out.occupation = input.occupation;
  const age = Number(input.age);
  if (input.age !== '' && input.age !== undefined && Number.isInteger(age) && age >= 0 && age <= 120) out.age = age;
  const income = Number(input.income);
  if (input.income !== '' && input.income !== undefined && Number.isFinite(income) && income >= 0 && income <= 1e9) out.income = Math.round(income);
  if (input.gender === 'female' || input.gender === 'male') out.gender = input.gender;
  if (typeof input.state === 'string' && input.state.trim() && input.state.length <= 40) out.state = input.state.trim();
  return out;
}

module.exports = { sanitizeProfile, OCCUPATIONS, SCHEMES, isSchemeQuestion, parseProfile, matchSchemes, summaryMessage, checkScheme };
