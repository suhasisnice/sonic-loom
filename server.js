'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { parseSale, summarize } = require('./lib/parse');
const { parseCommand } = require('./lib/commands');
const { balanceFor, lastEntryOn, describeEntry, capitalise } = require('./lib/ledger');
const { speechEnabled, transcribe } = require('./lib/transcribe');
const { isSchemeQuestion, parseProfile, matchSchemes, summaryMessage, sanitizeProfile } = require('./lib/schemes');
const { askFarmHelp, farmKeyReady } = require('./lib/farmhelp');

const PORT = Number(process.env.PORT) || 3001;
const HOST = '0.0.0.0';
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data', 'entries.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_BODY_BYTES = 100 * 1024;
const MAX_AUDIO_BYTES = 2 * 1024 * 1024; // about 1 minute of compressed speech

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
};

// ---------- storage: a JSON file, so no database or keys are needed ----------

function loadEntries() {
  try {
    return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch {
    return [];
  }
}

function saveEntries(list) {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  fs.writeFileSync(DATA_FILE, JSON.stringify(list, null, 2));
}

let entries = loadEntries();

// ---------- helpers ----------

function todayISO() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

// Reads raw audio bytes (not JSON), with a size limit.
function readAudio(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_AUDIO_BYTES) {
        reject(new Error('Audio is too long. Speak a shorter command.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > MAX_BODY_BYTES) {
        reject(new Error('Request body too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch {
        reject(new Error('Body must be valid JSON'));
      }
    });
    req.on('error', reject);
  });
}

// Accepts the confirmed sale from the browser and checks every field.
function validateEntry(body) {
  const errors = [];
  if (!Array.isArray(body.items) || body.items.length === 0) {
    errors.push('At least one item is required.');
  }
  const items = (Array.isArray(body.items) ? body.items : []).map((item) => ({
    name: String(item.name || '').trim().slice(0, 40),
    qty: Number(item.qty),
  }));
  if (items.some((i) => !i.name || !Number.isInteger(i.qty) || i.qty < 1)) {
    errors.push('Each item needs a name and a whole-number quantity of 1 or more.');
  }
  let amount = body.amount === null || body.amount === '' || body.amount === undefined ? null : Number(body.amount);
  if (amount !== null && (!Number.isFinite(amount) || amount < 0)) {
    errors.push('Amount must be a positive number.');
  }
  const status = body.status === 'credit' ? 'credit' : 'paid';
  const entry = { items, amount, status, text: String(body.text || '').slice(0, 300) };
  const customer = String(body.customer || '').trim().slice(0, 40);
  if (customer) entry.customer = customer;
  return { errors, entry };
}

function addEntry(fields) {
  const saved = {
    id: crypto.randomUUID(),
    date: todayISO(),
    createdAt: new Date().toISOString(),
    ...fields,
  };
  entries.push(saved);
  saveEntries(entries);
  return saved;
}

// Runs a spoken command. Plain sales are returned for the user to confirm, not saved here.
function runCommand(text, options = {}) {
  // Sarkari Yojana Mitra: a question about government schemes, answered with matching schemes (no saving).
  if (isSchemeQuestion(text)) {
    const groups = matchSchemes(parseProfile(text));
    return { type: 'schemes', profile: parseProfile(text), groups, message: summaryMessage(groups) };
  }

  const cmd = parseCommand(text);
  const date = todayISO();

  switch (cmd.type) {
    case 'undo': {
      const last = lastEntryOn(entries, date);
      if (!last) return { type: 'undo', message: 'Aaj koi entry nahi hai.' };
      entries = entries.filter((e) => e.id !== last.id);
      saveEntries(entries);
      return { type: 'undo', deleted: last.id, message: `Last entry hata di: ${describeEntry(last)}.` };
    }
    case 'total': {
      const summary = summarize(entries.filter((e) => e.date === date));
      return {
        type: 'total',
        summary,
        message: `Aaj ${summary.count} sales hui. Paid ₹${summary.paid}, udhaar ₹${summary.credit}.`,
      };
    }
    case 'balance': {
      const balance = balanceFor(entries, cmd.customer);
      const name = capitalise(cmd.customer);
      let message = `${name} par koi baaki nahi hai.`;
      if (balance > 0) message = `${name} par ₹${balance} baaki hai.`;
      if (balance < 0) message = `${name} ka ₹${-balance} advance hai.`;
      return { type: 'balance', customer: cmd.customer, balance, message };
    }
    case 'udhaar': {
      // Money is only written after the shopkeeper confirms. Until then, return a preview.
      if (!options.confirm) {
        const after = balanceFor(entries, cmd.customer) + cmd.amount;
        return {
          type: 'udhaar', preview: true, customer: cmd.customer, amount: cmd.amount, balanceAfter: after,
          message: `${capitalise(cmd.customer)} ke khate mein ₹${cmd.amount} udhaar likhun? Ab baaki ₹${after} hoga.`,
        };
      }
      addEntry({ kind: 'sale', status: 'credit', customer: cmd.customer, amount: cmd.amount, items: [], text });
      const balance = balanceFor(entries, cmd.customer);
      return {
        type: 'udhaar',
        balance,
        message: `${capitalise(cmd.customer)} ke khate mein ₹${cmd.amount} udhaar likh diya. Ab baaki ₹${balance}.`,
      };
    }
    case 'payment': {
      if (!options.confirm) {
        const after = Math.max(balanceFor(entries, cmd.customer) - cmd.amount, 0);
        return {
          type: 'payment', preview: true, customer: cmd.customer, amount: cmd.amount, balanceAfter: after,
          message: `${capitalise(cmd.customer)} se ₹${cmd.amount} lun? Ab baaki ₹${after} hoga.`,
        };
      }
      addEntry({ kind: 'payment', customer: cmd.customer, amount: cmd.amount, items: [], status: 'paid', text });
      const balance = balanceFor(entries, cmd.customer);
      return {
        type: 'payment',
        balance,
        message: `${capitalise(cmd.customer)} se ₹${cmd.amount} mile. Ab baaki ₹${Math.max(balance, 0)}.`,
      };
    }
    default:
      return { ...cmd, message: 'Sale samajh aayi. Check karke save karo.' };
  }
}

// ---------- routes ----------

async function handleApi(req, res, url) {
  const { pathname, searchParams } = url;

  if (req.method === 'GET' && pathname === '/api/health') {
    return send(res, 200, { ok: true });
  }

  if (req.method === 'GET' && pathname === '/api/entries') {
    const date = searchParams.get('date') || todayISO();
    const day = entries.filter((e) => e.date === date);
    return send(res, 200, { date, entries: day, summary: summarize(day) });
  }

  // Kisan Sahayak: farming questions answered by Gemini. The key stays on the server.
  if (req.method === 'POST' && pathname === '/api/farm-help') {
    if (!farmKeyReady()) return send(res, 503, { error: 'Kisan Sahayak is not set up yet. Ask the app owner to add GEMINI_API_KEY.' });
    const body = await readBody(req);
    try {
      return send(res, 200, await askFarmHelp(body.text || body.question));
    } catch (err) {
      return send(res, err.code === 'EMPTY' ? 400 : 502, { error: err.message });
    }
  }

  // Scheme finder form: a profile (occupation, age, income, gender, state) or a sentence.
  if (req.method === 'POST' && pathname === '/api/schemes') {
    const body = await readBody(req);
    const profile = typeof body.text === 'string' && body.text.trim() ? parseProfile(body.text) : sanitizeProfile(body.profile || {});
    const groups = matchSchemes(profile);
    return send(res, 200, { profile, groups, message: summaryMessage(groups) });
  }

  // Which voice engine the browser should use: the server (multilingual) or its own built-in voice.
  if (req.method === 'GET' && pathname === '/api/speech-status') {
    return send(res, 200, { engine: speechEnabled() ? 'server' : 'browser' });
  }

  if (req.method === 'POST' && pathname === '/api/transcribe') {
    if (!speechEnabled()) return send(res, 503, { error: 'Server speech is not set up.' });
    const audio = await readAudio(req);
    if (audio.length === 0) return send(res, 400, { error: 'No audio received.' });
    try {
      const result = await transcribe(audio, req.headers['content-type'] || 'audio/webm');
      return send(res, 200, result);
    } catch (err) {
      return send(res, 502, { error: err.message });
    }
  }

  if (req.method === 'POST' && pathname === '/api/parse') {
    const body = await readBody(req);
    if (typeof body.text !== 'string' || !body.text.trim()) {
      return send(res, 400, { error: 'text is required' });
    }
    return send(res, 200, parseSale(body.text));
  }

  if (req.method === 'POST' && pathname === '/api/entries') {
    const { errors, entry } = validateEntry(await readBody(req));
    if (errors.length) return send(res, 400, { error: errors.join(' ') });
    return send(res, 201, addEntry(entry));
  }

  if (req.method === 'POST' && pathname === '/api/command') {
    const body = await readBody(req);
    if (typeof body.text !== 'string' || !body.text.trim()) {
      return send(res, 400, { error: 'text is required' });
    }
    // confirm: false (default) returns a preview for udhaar and payments; confirm: true saves it.
    return send(res, 200, runCommand(body.text, { confirm: body.confirm === true }));
  }

  const match = pathname.match(/^\/api\/entries\/([\w-]+)$/);
  if (req.method === 'DELETE' && match) {
    const before = entries.length;
    entries = entries.filter((e) => e.id !== match[1]);
    if (entries.length === before) return send(res, 404, { error: 'Entry not found' });
    saveEntries(entries);
    return send(res, 200, { deleted: match[1] });
  }

  return send(res, 404, { error: 'Unknown API route' });
}

function serveStatic(res, pathname) {
  const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const file = path.normalize(path.join(PUBLIC_DIR, relative));
  if (!file.startsWith(PUBLIC_DIR)) return send(res, 403, { error: 'Forbidden' });
  fs.readFile(file, (err, buffer) => {
    if (err) return send(res, 404, { error: 'Not found' });
    send(res, 200, buffer, MIME[path.extname(file)] || 'application/octet-stream');
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
    } else {
      serveStatic(res, url.pathname);
    }
  } catch (err) {
    send(res, 400, { error: err.message || 'Bad request' });
  }
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(`sonic-loom running at http://localhost:${PORT}`);
  });
}

module.exports = { server, validateEntry };
