'use strict';

// Bol Khata, browser side. No build step, no API keys.
// One tap starts a conversation: the app listens, understands, answers aloud and listens again.
// Voice uses the Web Speech API (Chrome and Edge). Typing works everywhere.

const $ = (id) => document.getElementById(id);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
// The app's features. Bol Khata is the first one and holds its own sections.
// Add the other features to this list; each one gets its own page automatically.
const FEATURES = [
  {
    id: 'bolkhata', name: 'sonic-loom', icon: '📒', group: 'OVERVIEW',
    children: [
      { view: 'voice', name: 'Conversation', icon: '🎙️' },
      { view: 'today', name: "Today's sales", icon: '🧾' },
      { view: 'udhaar', name: 'Udhaar', icon: '📒' },
      { view: 'payments', name: 'Payments', icon: '💸' },
      { view: 'reports', name: 'Reports', icon: '📊' },
    ],
  },
  // Placeholders for the other features. Rename them to the real feature names.
  ...Array.from({ length: 14 }, (_, i) => ({ id: `f-${i + 2}`, name: `Feature ${i + 2}`, icon: '✨', group: 'COMING SOON', children: [] })),
];
const BOL_VIEWS = FEATURES[0].children.map((c) => c.view);
FEATURES[1].name = 'Sarkari Yojana Mitra'; // Feature 2: government schemes that may fit the person
FEATURES[2].name = 'Raksha SOS'; // Feature 3: emergency help (frontend only)
// Features 2 and 3 are built, so they sit in their own group. Features 4 to 15 are planned.
FEATURES[1].group = 'FEATURES';
FEATURES[2].group = 'FEATURES';
FEATURES[3].name = 'Kisan Sahayak'; // Feature 4: farming questions answered by Gemini (server-side key)
FEATURES[3].group = 'FEATURES';
FEATURES[4].name = 'Study & Task Reminders'; // Feature 5: reminders by voice, saved on this device
FEATURES[4].group = 'FEATURES';
const expanded = new Set(['bolkhata']); // which features are open in the sidebar

const storage = {
  get(key, fallback) {
    try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(key, value); } catch { /* private mode: keep working */ }
  },
};

const state = {
  // One listening language for everyone: it understands Hindi words written in English letters
  // (Hinglish, how the commands are spoken) as well as English. The browser cannot switch languages by itself.
  lang: 'en-IN',         // the browser's own voice (used when the server engine is not set up)
  engine: 'browser',     // 'server' (multilingual, via /api/transcribe) or 'browser'
  session: false,        // conversation is on
  listening: false,      // microphone open right now
  speaking: false,       // app is talking
  busy: false,           // a command is being processed
  recognition: null,
  pending: null,         // a sale waiting for "haan" / "nahi" or the buttons
  pendingCommand: null,  // a udhaar or payment waiting on the trust card (Haan, sahi hai / Badlo)
  days: new Map(),       // date -> { entries, summary } cache, cleared after every change
  generation: 0,         // bumped on every change, so old answers are not cached
  todayFilter: 'all',    // Today's sales filter: all, sale (paid) or credit (udhaar)
};

// ---------- small helpers ----------

function el(tag, options = {}, children = []) {
  const node = document.createElement(tag);
  if (options.text !== undefined) node.textContent = options.text;
  if (options.className) node.className = options.className;
  if (options.attrs) for (const [k, v] of Object.entries(options.attrs)) node.setAttribute(k, v);
  if (options.onClick) node.addEventListener('click', options.onClick);
  node.append(...children);
  return node;
}

function capitalise(name) {
  const clean = String(name || '').trim();
  return clean ? clean[0].toUpperCase() + clean.slice(1) : '';
}

function rupees(value) {
  return `₹${Number(value || 0).toLocaleString('en-IN')}`;
}

function clock(iso) {
  return iso ? new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : '';
}

function isoDate(daysAgo = 0) {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

async function api(path, options = {}) {
  let res;
  try {
    res = await fetch(path, {
      headers: { 'Content-Type': 'application/json' },
      ...options,
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
  } catch {
    throw new Error('Cannot reach the sonic-loom server. Start it with "docker compose up" or "npm start".');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

// Data for one day, cached until something changes.
async function loadDay(date) {
  if (state.days.has(date)) return state.days.get(date);
  const generation = state.generation;
  const data = await api(`/api/entries?date=${date}`);
  if (generation === state.generation) state.days.set(date, data); // ignore answers from before a change
  return data;
}

// Data for the last n days, newest first.
function loadDays(n) {
  const dates = Array.from({ length: n }, (_, i) => isoDate(i));
  return Promise.all(dates.map(async (date) => ({ date, ...(await loadDay(date)) })));
}

function toast(message, kind = 'info') {
  const node = el('div', { className: `toast ${kind}`, text: message });
  $('toasts').append(node);
  setTimeout(() => node.remove(), 3600);
}

// ---------- status, speech and the conversation thread ----------

function setStatus(key, label) {
  document.body.dataset.state = key;
  $('status-pill').textContent = label;
  const on = state.session;
  for (const button of $$('[data-session-toggle]')) {
    button.setAttribute('aria-pressed', String(on));
  }
  for (const label of $$('[data-session-label]')) {
    label.textContent = on ? 'End conversation' : 'Start conversation';
  }
  for (const button of $$('.big-mic, .tab-mic')) {
    button.setAttribute('aria-label', on ? 'End conversation' : 'Start conversation');
  }
}

function refreshStatus() {
  if (!state.session) {
    if (state.busy) return setStatus('busy', 'Working on it…');
    if (state.speaking) return setStatus('speaking', 'Speaking…');
    return setStatus('idle', 'Tap to start');
  }
  if (state.speaking) return setStatus('speaking', 'Speaking…');
  if (state.listening) return setStatus('listening', 'Listening… say your command');
  if (state.busy) return setStatus('busy', 'Working on it…');
  if (state.pending) return setStatus('confirm', 'Say "haan" to save, "nahi" to cancel');
  return setStatus('idle', 'Ready, go ahead');
}

function addBubble(role, text) {
  const thread = $('thread');
  thread.querySelector('.placeholder')?.remove();
  thread.append(el('div', { className: `bubble ${role}`, text }));
  thread.scrollTop = thread.scrollHeight;
}

// Speaks a message and resolves when it has finished (or cannot be spoken).
// Makes the spoken reply sound polite and calm. The text on screen is not changed.
// Questions and the sale confirmation are spoken as they are, because the answer is expected next.
function calmSpeech(message) {
  const text = String(message || '').trim();
  if (!text || text.includes('?') || /^(haan|ji|sale:)/i.test(text)) return text;
  return `Ji. ${text} Dhanyavaad.`;
}

let speechId = 0; // lets a late "finished" callback from an older message be ignored

function speak(message) {
  return new Promise((resolve) => {
    if (!('speechSynthesis' in window) || !message) return resolve();
    if (state.recognition) {
      try { state.recognition.abort(); } catch { /* already stopped */ }
    }
    speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(calmSpeech(message));
    utterance.lang = state.lang;
    utterance.rate = 0.9; // a little slower feels calmer and easier to follow
    const id = ++speechId;
    let done = false;
    const finish = () => {
      if (done || id !== speechId) return resolve();
      done = true;
      state.speaking = false;
      refreshStatus();
      setTimeout(resolve, 400); // short pause so the mic does not pick up the end of the reply
      if (state.session) setTimeout(listen, 500); // keep the conversation going after a reply
    };
    utterance.onend = finish;
    utterance.onerror = finish;
    setTimeout(finish, 4000 + message.length * 120); // safety net: some browsers never fire onend
    state.speaking = true;
    refreshStatus();
    speechSynthesis.speak(utterance);
  });
}

// ---------- conversation loop ----------

function toggleSession() {
  if (state.session) endSession();
  else startSession();
}

function startSession() {
  if (!SR && state.engine !== 'server') {
    toast('Voice needs Chrome or Edge. You can still type below.', 'warn');
    location.hash = '#voice';
    $('text').focus();
    return;
  }
  // Start works from any page: it does not change the page, and the voice listens for every feature.
  state.session = true;
  addBubble('assistant', 'Haan, bolo. Main sun raha hoon.');
  speak('Haan, bolo. Main sun raha hoon.').then(() => { if (state.session) listen(); });
  refreshStatus();
}

function endSession() {
  state.session = false;
  state.pending = null;
  if (state.recognition) {
    try { state.recognition.abort(); } catch { /* already stopped */ }
  }
  state.recognition = null;   // do not wait for onend: some browsers never send it after an error
  state.listening = false;
  if ('speechSynthesis' in window) speechSynthesis.cancel();
  state.speaking = false;
  closeConfirm();
  addBubble('assistant', 'Conversation band kar di. Phir se start karne ke liye tap karo.');
  refreshStatus();
}

// Opens the microphone for one utterance. When it ends, the text is handled and the loop continues.
function listen() {
  if (!state.session || state.listening || state.speaking || state.busy) return;
  if (state.engine === 'server') return listenServer();
  if (!SR) return;
  const recognition = new SR();
  recognition.lang = state.lang;
  recognition.interimResults = true;
  recognition.continuous = true; // keep listening through pauses; we decide when the phrase is over

  // The phrase ends only after a real pause, not at the first short silence.
  const PAUSE_MS = 2000;
  let quietTimer = null;
  const armQuietTimer = () => {
    clearTimeout(quietTimer);
    quietTimer = setTimeout(() => { try { recognition.stop(); } catch { /* already stopped */ } }, PAUSE_MS);
  };

  let heard = '';
  recognition.onresult = (event) => {
    heard = Array.from(event.results).map((r) => r[0].transcript).join(' ');
    $('live').textContent = heard;
    armQuietTimer();
  };
  recognition.onerror = (event) => {
    if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
      toast('Microphone is blocked. Allow it in the browser settings, or type below.', 'warn');
      endSession();
    }
  };
  recognition.onend = () => {
    clearTimeout(quietTimer);
    state.recognition = null;
    state.listening = false;
    $('live').textContent = '';
    const text = heard.trim();
    if (!state.session) return; // conversation ended while we were listening
    if (text) handle(text);
    else setTimeout(listen, 250); // silence: keep listening
    refreshStatus();
  };

  try {
    recognition.start();
  } catch {
    return;
  }
  state.recognition = recognition;
  state.listening = true;
  refreshStatus();
}

// Server engine (multilingual): records one phrase, stops after a short silence, and sends it to /api/transcribe.
// The server detects the language (Hindi, English, and others), so the shopkeeper never picks one.
function pickRecordingType() {
  if (!window.MediaRecorder) return '';
  return ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((t) => MediaRecorder.isTypeSupported(t)) || '';
}

async function listenServer() {
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch {
    toast('Microphone is blocked. Allow it in the browser settings, or type below.', 'warn');
    endSession();
    return;
  }

  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  const audioCtx = new AudioCtx();
  const analyser = audioCtx.createAnalyser();
  analyser.fftSize = 512;
  audioCtx.createMediaStreamSource(stream).connect(analyser);
  const samples = new Uint8Array(analyser.fftSize);

  const type = pickRecordingType();
  const recorder = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
  const chunks = [];
  recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };

  const SPEECH_LEVEL = 0.02;   // quietest loudness that can count as speech
  const SILENCE_MS = 2000;     // a pause this long ends the phrase (the shopkeeper can pause mid-sentence)
  const WAIT_MS = 12000;       // give up waiting for speech after this long
  const MAX_MS = 30000;        // longest phrase we send
  let noiseFloor = 0;          // loudness of the room, measured at the start
  let calibrationSamples = 0;
  const startedAt = performance.now();
  let heardSpeech = false;
  let lastSpeechAt = startedAt;
  let timer = null;

  const stopRecording = () => {
    clearInterval(timer);
    if (recorder.state !== 'inactive') recorder.stop();
  };

  recorder.onstop = async () => {
    stream.getTracks().forEach((track) => track.stop());
    audioCtx.close();
    state.recognition = null;
    state.listening = false;
    refreshStatus();

    if (!heardSpeech || !state.session) {
      if (state.session) setTimeout(listen, 200);
      return;
    }

    state.busy = true;
    refreshStatus();
    try {
      const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
      const res = await fetch('/api/transcribe', {
        method: 'POST',
        headers: { 'Content-Type': blob.type },
        body: blob,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not understand that. Please try again.');
      state.busy = false;
      if (data.text) {
        handle(data.text); // handle() resumes listening when it is done
        return;
      }
      toast('Did not catch that. Please say it again.', 'warn');
    } catch (err) {
      toast(err.message, 'warn');
    }
    state.busy = false;
    refreshStatus();
    if (state.session) setTimeout(listen, 300);
  };

  // Keeps a handle so that speak() and endSession() can stop the recording.
  state.recognition = { abort: () => { heardSpeech = false; stopRecording(); } };

  timer = setInterval(() => {
    analyser.getByteTimeDomainData(samples);
    let sum = 0;
    for (const sample of samples) {
      const value = (sample - 128) / 128;
      sum += value * value;
    }
    const level = Math.sqrt(sum / samples.length);
    const now = performance.now();
    if (now - startedAt < 600) {
      // First listen to the room, then judge speech against its noise level (shops are noisy).
      noiseFloor = (noiseFloor * calibrationSamples + level) / (calibrationSamples + 1);
      calibrationSamples += 1;
      return;
    }
    const threshold = Math.max(SPEECH_LEVEL, noiseFloor * 2.5);
    if (level > threshold) {
      heardSpeech = true;
      lastSpeechAt = now;
    }
    const quietFor = now - lastSpeechAt;
    if ((heardSpeech && quietFor > SILENCE_MS) || (!heardSpeech && now - startedAt > WAIT_MS) || now - startedAt > MAX_MS) {
      stopRecording();
    }
  }, 100);

  recorder.start();
  state.listening = true;
  refreshStatus();
}

// Handles one utterance, typed or spoken. Always resumes listening if the conversation is still on.
async function handle(rawText) {
  const text = rawText.trim();
  if (!text) return;
  // Emergency words switch straight to Raksha SOS, from any screen, before anything is sent to the server.
  if (isSosTrigger(text)) {
    $('text').value = '';
    activateSos();
    return;
  }
  // During an alert, ordinary speech must not open Bol Khata forms. Only "safe" or "band karo" ends the alert.
  if (sos.active) {
    $('text').value = '';
    const clean = ` ${text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim()} `;
    if (SOS_SAFE_WORDS.some((w) => clean.includes(` ${w} `))) {
      deactivateSos();
      speak('Theek hai. SOS band kar diya.');
    } else {
      addBubble('user', text);
      const message = 'Raksha SOS chalu hai. Helpline button dabayein, ya safe hone par "safe" bolein.';
      addBubble('assistant', message);
      speak(message);
    }
    return;
  }
  if (state.busy) {
    toast('One moment, still working on the last command.', 'warn');
    return;
  }
  state.busy = true;
  refreshStatus();
  addBubble('user', text);
  $('text').value = '';

  try {
    // A udhaar or payment waiting on the trust card: "haan" saves it, anything else cancels it.
    if (state.pendingCommand) {
      const word = text.toLowerCase();
      if (/\b(haan|ha|han|yes|theek|ok|sahi|kar do|save)\b/.test(word)) {
        await confirmTrust(false); // by voice: a pay request still needs the button tap
        return;
      }
      if (/\b(nahi|no|cancel|badlo|ruko|mat)\b/.test(word)) {
        cancelTrust();
        return;
      }
      closeTrust(); // anything else is a new command
    }

    // A pending sale can be confirmed by voice.
    if (state.pending) {
      const word = text.toLowerCase();
      if (/\b(haan|ha|han|yes|save|theek|ok|kar do|sahi)\b/.test(word)) {
        const message = await commitSale();
        addBubble('assistant', message);
        speak(message);
        return;
      }
      if (/\b(nahi|no|cancel|ruko|mat)\b/.test(word)) {
        closeConfirm();
        addBubble('assistant', 'Theek hai, cancel kar diya.');
        speak('Theek hai, cancel kar diya.');
        return;
      }
      closeConfirm(); // anything else is a new command
    }

    // A reminder (a reminder word plus a time) is saved on this device, not sent to the server.
    if (isReminderRequest(text)) {
      addReminderFromText(text);
      return;
    }

    // A farming question (a farm word plus a question word) goes to Kisan Sahayak, not to the shop ledger.
    if (isFarmQuestion(text)) {
      await askFarmAndSpeak(text);
      return;
    }

    const result = await api('/api/command', { method: 'POST', body: { text } });
    if (result.type === 'schemes') {
      state.lastSchemes = result;
      addBubble('assistant', result.message);
      speak(result.message);
      if (route().feature.id === 'f-2') renderView('feature');
      return;
    }
    if (result.preview) {
      // Udhaar or payment: show the trust card and read it back before anything is saved.
      openTrust(result, text);
      addBubble('assistant', result.message);
      speak(result.message);
      return;
    }
    if (result.type === 'sale') {
      state.pending = result;
      openConfirm(result);
      const message = saleSentence(result);
      addBubble('assistant', message);
      speak(message);
      return;
    }

    addBubble('assistant', result.message);
    dataChanged(); // refresh before speaking, so the screen never waits on the voice
    speak(result.message);
  } catch (err) {
    addBubble('assistant', err.message);
    toast(err.message, 'error');
    speak('Kuch gadbad ho gayi.');
  } finally {
    state.busy = false;
    refreshStatus();
    if (state.session) listen();
  }
}

// Plain-language summary of a parsed sale, read aloud before saving.
function saleSentence(sale) {
  const items = sale.items.map((i) => `${i.qty} ${i.name}`).join(', ') || 'koi item nahi';
  const amount = sale.amount !== null ? `, ${rupees(sale.amount)}` : '';
  return `Sale: ${items}${amount}. Save karun? Haan bolo ya nahi.`;
}

// Something changed on the server: forget cached days and redraw the current screen.
function dataChanged() {
  state.generation += 1;
  state.days.clear();
  renderView(currentView());
}

// ---------- confirm sheet ----------

function openConfirm(sale) {
  $('sale-items').replaceChildren(
    ...(sale.items.length
      ? sale.items.map((item) => el('li', {}, [el('span', { text: item.name }), el('strong', { text: `× ${item.qty}` })]))
      : [el('li', { text: 'No items heard. Add a name below or try again.' })]),
  );
  $('customer').value = '';
  $('amount').value = sale.amount ?? '';
  for (const radio of document.querySelectorAll('input[name="kind"]')) {
    radio.checked = radio.value === sale.status;
  }
  $('warnings').replaceChildren(...sale.warnings.map((w) => el('li', { text: w })));
  $('confirm-error').hidden = true;
  if (!$('confirm').open) $('confirm').showModal();
  refreshStatus();
}

function closeConfirm() {
  state.pending = null;
  if ($('confirm').open) $('confirm').close();
}

// Saves the pending sale using whatever is on the confirm sheet. Throws a readable message on problems.
async function commitSale() {
  const sale = state.pending;
  if (!sale) throw new Error('Nothing to save.');
  const items = sale.items.map((item) => ({ ...item }));
  if (items.length === 0) throw new Error('Add at least one item before saving.');

  const customer = $('customer').value.trim();
  const amountValue = $('amount').value.trim();
  const status = document.querySelector('input[name="kind"]:checked')?.value || 'paid';
  if (status === 'credit' && !customer) throw new Error('Udhaar needs a customer name, so the balance can be tracked.');

  await api('/api/entries', {
    method: 'POST',
    body: {
      text: sale.text,
      items,
      amount: amountValue === '' ? null : Number(amountValue),
      status,
      ...(customer ? { customer } : {}),
    },
  });
  closeConfirm();
  dataChanged();
  toast(customer ? `Saved for ${capitalise(customer)}.` : 'Saved in khata.', 'good');
  return customer ? `${capitalise(customer)} ke khate mein save ho gaya.` : 'Khata mein save ho gaya.';
}

// ---------- feature: Conversation glance ----------

function statCard(value, label, tone = '') {
  return el('div', { className: `stat ${tone}` }, [el('strong', { text: value }), el('span', { text: label })]);
}

function summaryCards(summary) {
  return [
    statCard(rupees(summary.paid), 'Paid sales', 'good'),
    statCard(rupees(summary.credit), 'Udhaar given', 'credit'),
    statCard(rupees(summary.received), 'Payments in', 'pay'),
    statCard(String(summary.count), 'Sales'),
  ];
}

async function renderGlance() {
  try {
    const { summary } = await loadDay(isoDate(0));
    $('glance').replaceChildren(...summaryCards(summary));
    $('greet-sub').textContent = `${summary.count} sales today · ${rupees(summary.credit)} udhaar given · ${rupees(summary.received)} received`;
  } catch (err) {
    $('glance').replaceChildren(el('p', { className: 'empty', text: err.message }));
  }
}

// ---------- feature: Today's sales ----------

function rowFor(entry) {
  const who = capitalise(entry.customer);
  const items = (entry.items || []).map((i) => `${i.name} × ${i.qty}`).join(', ');
  if (entry.kind === 'payment') {
    return { kind: 'payment', badge: '₹', title: `${who} paid ${rupees(entry.amount)}`, meta: `Payment · ${clock(entry.createdAt)}`, amount: `+${rupees(entry.amount)}` };
  }
  const amount = entry.amount !== null ? rupees(entry.amount) : 'No amount';
  if (entry.status === 'credit') {
    return {
      kind: 'credit', badge: 'UD', title: who ? `Udhaar for ${who}` : 'Udhaar',
      meta: [items || 'Credit sale', clock(entry.createdAt)].filter(Boolean).join(' · '), amount,
    };
  }
  return { kind: 'sale', badge: '✓', title: items || 'Sale', meta: [who, clock(entry.createdAt)].filter(Boolean).join(' · '), amount };
}

function entryRow(entry, row) {
  const del = el('button', {
    className: 'del', text: '🗑',
    attrs: { type: 'button', 'aria-label': `Delete ${row.title}` },
    onClick: () => deleteEntry(entry.id, row.title),
  });
  return el('li', { className: `row ${row.kind}` }, [
    el('div', { className: 'badge', text: row.badge, attrs: { 'aria-hidden': 'true' } }),
    el('div', { className: 'info' }, [el('div', { className: 'title', text: row.title }), el('div', { className: 'meta', text: row.meta })]),
    el('div', { className: 'amount', text: row.amount }),
    del,
  ]);
}

async function deleteEntry(id, title) {
  if (!confirm(`Delete "${title}"? This cannot be undone.`)) return;
  try {
    await api(`/api/entries/${id}`, { method: 'DELETE' });
    toast('Entry deleted.', 'warn');
    dataChanged();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function renderToday() {
  const { entries, summary } = await loadDay(isoDate(0));
  $('today-stats').replaceChildren(...summaryCards(summary));
  const sales = entries
    .filter((e) => e.kind !== 'payment')
    .filter((e) => state.todayFilter === 'all' || (state.todayFilter === 'credit' ? e.status === 'credit' : e.status !== 'credit'))
    .sort(byNewest);
  $('today-list').replaceChildren(...sales.map((e) => entryRow(e, rowFor(e))));
  $('today-empty').hidden = sales.length > 0;
}

function byNewest(a, b) {
  return String(b.createdAt).localeCompare(String(a.createdAt));
}

// ---------- feature: Udhaar ----------

// Every customer seen in the last 30 days, with their live balance from the server.
async function renderUdhaar() {
  const days = await loadDays(30);
  const names = new Map();
  for (const day of days) {
    for (const entry of day.entries) {
      if (!entry.customer) continue;
      const key = entry.customer.trim().toLowerCase();
      if (!names.has(key)) names.set(key, entry.customer);
    }
  }

  const balances = await Promise.all([...names.values()].map(async (name) => {
    const result = await api('/api/command', { method: 'POST', body: { text: `${name} ka baaki kitna hai` } });
    return { name, balance: Number(result.balance) || 0 };
  }));
  balances.sort((a, b) => b.balance - a.balance);

  const total = balances.reduce((sum, c) => sum + Math.max(c.balance, 0), 0);
  $('udhaar-total').textContent = rupees(total);
  $('udhaar-empty').hidden = balances.length > 0;
  $('customers').replaceChildren(...balances.map(customerCard));
}

function customerCard({ name, balance }) {
  const owes = balance > 0 ? el('div', { className: 'owes', text: rupees(balance) })
    : el('div', { className: 'owes clear', text: balance < 0 ? `Advance ${rupees(-balance)}` : 'Clear ✓' });
  const amountInput = el('input', { attrs: { type: 'number', min: '1', step: '1', placeholder: '₹ received', 'aria-label': `Amount received from ${capitalise(name)}` } });
  const form = el('form', { className: 'pay-form' }, [
    amountInput,
    el('button', { className: 'btn primary', text: 'Received', attrs: { type: 'submit' } }),
  ]);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const amount = Number(amountInput.value);
    if (!amount || amount < 1) return toast('Enter the amount received.', 'warn');
    await runAndRefresh(`${name} ne ${amount} diye`);
  });
  return el('li', { className: 'customer' }, [
    el('div', { className: 'top' }, [el('div', { className: 'who', text: capitalise(name) }), el('span', { className: 'muted', text: balance > 0 ? 'owes you' : '' })]),
    owes,
    el('div', { className: 'sub', text: balance > 0 ? 'Tap Received after they pay part or all' : 'Nothing to collect' }),
    form,
  ]);
}

// Sends a command typed on a form (not by voice) and refreshes the screen.
async function runAndRefresh(text) {
  try {
    const result = await api('/api/command', { method: 'POST', body: { text } });
    if (result.preview) {
      openTrust(result, text);
      speak(result.message);
      return;
    }
    toast(result.message, result.type === 'undo' ? 'warn' : 'good');
    dataChanged();
    speak(result.message);
  } catch (err) {
    toast(err.message, 'error');
  }
}

// ---------- trust card: udhaar and payments are confirmed before they are saved ----------

function openTrust(result, text) {
  state.pendingCommand = { text, result };
  $('trust-summary').textContent = result.message;
  $('trust-yes').textContent = '✓ Haan, sahi hai';
  if (!$('trust').open) $('trust').showModal();
}

function closeTrust() {
  state.pendingCommand = null;
  if ($('trust').open) $('trust').close();
}

async function confirmTrust(byButton = true) {
  const pending = state.pendingCommand;
  if (!pending) return;

  closeTrust();
  try {
    const result = await api('/api/command', { method: 'POST', body: { text: pending.text, confirm: true } });
    addBubble('assistant', result.message);
    toast(result.message, 'good');
    dataChanged(); // refresh before speaking
    speak(result.message);
  } catch (err) {
    addBubble('assistant', err.message);
    toast(err.message, 'error');
  }
}

function cancelTrust() {
  closeTrust();
  const message = 'Theek hai, cancel kar diya.';
  addBubble('assistant', message);
  speak(message);
}

$('trust-yes').addEventListener('click', () => confirmTrust(true));
$('trust-no').addEventListener('click', cancelTrust);
$('trust').addEventListener('cancel', () => { state.pendingCommand = null; });

// ---------- feature: Payments ----------

async function renderPayments() {
  const days = await loadDays(30);
  const payments = days.flatMap((d) => d.entries.filter((e) => e.kind === 'payment'))
    .sort(byNewest);
  const received = payments.reduce((sum, p) => sum + (p.amount || 0), 0);
  $('payments-total').textContent = rupees(received);
  $('payment-list').replaceChildren(...payments.map((p) => entryRow(p, {
    ...rowFor(p),
    meta: `${capitalise(p.customer)} · ${p.date} · ${clock(p.createdAt)}`,
  })));
  $('payments-empty').hidden = payments.length > 0;
}

// ---------- feature: Reports ----------

async function renderReports() {
  const days = (await loadDays(7)).reverse(); // oldest first for the chart
  const totals = days.reduce((t, d) => ({
    paid: t.paid + d.summary.paid,
    credit: t.credit + d.summary.credit,
    received: t.received + d.summary.received,
    count: t.count + d.summary.count,
  }), { paid: 0, credit: 0, received: 0, count: 0 });
  $('report-stats').replaceChildren(...summaryCards(totals));

  $('chart').innerHTML = barChart(days);

  const items = new Map();
  for (const d of days) for (const item of d.summary.items) items.set(item.name, (items.get(item.name) || 0) + item.qty);
  const top = [...items.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
  const max = top[0]?.[1] || 1;
  $('top-items').replaceChildren(...top.map(([name, qty]) => el('li', {}, [
    el('div', { className: 'bar-top' }, [el('span', { text: capitalise(name) }), el('span', { text: `${qty} sold` })]),
    el('div', { className: 'track' }, [el('div', { className: 'fill', attrs: { style: `width:${Math.round((qty / max) * 100)}%` } })]),
  ])));
  $('items-empty').hidden = top.length > 0;
}

// Stacked bars (paid + udhaar) with a dot for payments received. Built as SVG text.
function barChart(days) {
  const W = 640, H = 260, pad = { l: 44, r: 12, t: 16, b: 34 };
  const innerW = W - pad.l - pad.r, innerH = H - pad.t - pad.b;
  const values = days.map((d) => d.summary.paid + d.summary.credit);
  const received = days.map((d) => d.summary.received);
  const max = Math.max(1, ...values, ...received);
  const slot = innerW / Math.max(days.length, 1);
  const barW = Math.min(44, slot * 0.55);
  const y = (v) => pad.t + innerH - (v / max) * innerH;

  let svg = `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">`;
  for (let i = 0; i <= 4; i++) {
    const value = Math.round((max / 4) * i);
    const yy = y(value);
    svg += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${yy}" y2="${yy}" stroke="currentColor" stroke-opacity=".12"/>`;
    svg += `<text x="${pad.l - 8}" y="${yy + 4}" text-anchor="end" font-size="11" fill="currentColor" fill-opacity=".6">₹${value}</text>`;
  }
  days.forEach((d, i) => {
    const cx = pad.l + slot * i + slot / 2;
    const paidTop = y(d.summary.paid);
    const creditTop = y(d.summary.paid + d.summary.credit);
    const paidHeight = pad.t + innerH - paidTop;
    const creditHeight = paidTop - creditTop;
    svg += `<rect x="${cx - barW / 2}" y="${paidTop}" width="${barW}" height="${Math.max(paidHeight, 0)}" rx="6" fill="#1d7a4c"/>`;
    svg += `<rect x="${cx - barW / 2}" y="${creditTop}" width="${barW}" height="${Math.max(creditHeight, 0)}" rx="6" fill="#b45309"/>`;
    if (d.summary.received > 0) svg += `<circle cx="${cx}" cy="${y(d.summary.received)}" r="5" fill="#1d4ed8" stroke="#fff" stroke-width="2"/>`;
    const label = new Date(`${d.date}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'short' });
    svg += `<text x="${cx}" y="${H - 10}" text-anchor="middle" font-size="12" fill="currentColor" fill-opacity=".75">${label}</text>`;
  });
  return `${svg}</svg>`;
}

// ---------- routing ----------

// Current screen: a Bol Khata section ("voice", "today", ...) or "feature" for the other features.
function route() {
  const hash = location.hash.slice(1);
  const other = FEATURES.find((f) => f.id === hash && f.children.length === 0);
  if (other) return { view: 'feature', feature: other };
  const view = BOL_VIEWS.includes(hash) ? hash : 'voice';
  return { view, feature: FEATURES[0] };
}

function currentView() {
  return route().view;
}

function viewName(view) {
  return FEATURES[0].children.find((c) => c.view === view)?.name || 'sonic-loom';
}

function showView() {
  const r = route();
  for (const section of $$('[data-view]')) section.hidden = section.dataset.view !== r.view;
  for (const link of $$('[data-nav]')) link.setAttribute('aria-current', link.dataset.nav === r.view ? 'page' : 'false');
  if (r.feature.children.length) expanded.add(r.feature.id); // opening a section opens its feature
  renderNav(r);
  updateBell();
  closeMenu();
  document.title = `${r.view === 'feature' ? r.feature.name : viewName(r.view)} · sonic-loom`;
  renderView(r.view);
}

// Sidebar: Bol Khata expands to its sections; the other features sit below it.
function renderNav(r) {
  $('feature-nav').replaceChildren(...FEATURES.map((feature) => {
    const active = r.feature.id === feature.id;
    if (feature.children.length === 0) {
      return el('a', {
        className: `feature-link${active ? ' active' : ''}`,
        attrs: { href: `#${feature.id}` },
      }, [el('span', { className: 'nav-ico', text: feature.icon, attrs: { 'aria-hidden': 'true' } }), el('span', { text: feature.name })]);
    }
    const open = expanded.has(feature.id);
    const header = el('button', {
      className: `feature-btn${active ? ' active' : ''}`,
      attrs: { type: 'button', 'aria-expanded': String(open) },
      onClick: () => {
        if (open) expanded.delete(feature.id);
        else expanded.add(feature.id);
        if (!active) location.hash = `#${feature.children[0].view}`;
        else renderNav(route());
      },
    }, [
      el('span', { className: 'nav-ico', text: feature.icon, attrs: { 'aria-hidden': 'true' } }),
      el('span', { className: 'grow', text: feature.name }),
      el('span', { className: 'caret', text: open ? '▾' : '▸', attrs: { 'aria-hidden': 'true' } }),
    ]);
    const items = open ? el('div', { className: 'sub-nav' }, feature.children.map((child) => el('a', {
      className: `sub-link${r.view === child.view ? ' active' : ''}`,
      attrs: { href: `#${child.view}` },
    }, [el('span', { className: 'nav-ico small', text: child.icon, attrs: { 'aria-hidden': 'true' } }), el('span', { text: child.name })]))) : null;
    return el('div', { className: 'feature-group' }, items ? [header, items] : [header]);
  }));
  // Group labels (OVERVIEW, MORE FEATURES) sit above the first feature of each group.
  const nodes = [...$('feature-nav').children];
  let lastGroup = '';
  FEATURES.forEach((feature, index) => {
    if (feature.group === lastGroup) return;
    lastGroup = feature.group;
    nodes[index].before(el('p', { className: 'nav-label', text: feature.group }));
  });
}

function renderFeature(feature) {
  if (feature.id === 'f-2') return renderSchemeFinder();
  if (feature.id === 'f-3') return renderRaksha();
  if (feature.id === 'f-4') return renderFarmHelp();
  if (feature.id === 'f-5') return renderStudy();
  const number = FEATURES.indexOf(feature) + 1;
  $('feature-page').replaceChildren(
    el('p', { className: 'eyebrow', text: `Feature ${number} of ${FEATURES.length} · Coming soon` }),
    el('h1', { text: feature.name }),
    el('div', { className: 'card coming' }, [
      el('p', { className: 'lede', text: 'This feature is planned and not built yet. It will open here when it is ready.' }),
      el('p', { className: 'muted', text: 'Built so far: sonic-loom (Feature 1), Sarkari Yojana Mitra (Feature 2), Raksha SOS (Feature 3).' }),
    ]),
  );
}

// ---------- Sarkari Yojana Mitra (Feature 2): schemes that may fit the person ----------
// The matching runs on the server (lib/schemes.js). Results are guidance; the official portal confirms eligibility.

const OCC_LABELS = { student: 'Student', farmer: 'Kisan (farmer)', shopkeeper: 'Dukandar (shop)', artisan: 'Karigar (artisan)', vendor: 'Thela / vendor', labour: 'Mazdoor (labour)' };

function schemeCard(s) {
  return el('li', { className: 'scheme' }, [
    el('div', { className: 'title', text: s.name }),
    el('div', { className: 'meta', text: s.ministry }),
    el('p', { text: s.benefit }),
    el('p', { className: 'muted', text: s.note }),
    el('strong', { text: 'Documents chahiye:' }),
    el('ul', { className: 'docs' }, s.documents.map((d) => el('li', { text: d }))),
    s.missing.length ? el('p', { className: 'muted', text: 'Ye jaankari bataane par pakka pata chalega: ' + s.missing.join(', ') }) : null,
    el('div', {}, [el('a', { className: 'btn accent small', text: 'Official portal kholein', attrs: { href: s.portal, target: '_blank', rel: 'noopener' } })]),
  ].filter(Boolean));
}

function renderSchemeFinder() {
  const occupation = el('select', { attrs: { 'aria-label': 'Kaam' } }, [
    el('option', { text: 'Kaam chunein', attrs: { value: '' } }),
    ...Object.entries(OCC_LABELS).map(([value, label]) => el('option', { text: label, attrs: { value } })),
  ]);
  const age = el('input', { attrs: { type: 'number', min: '0', max: '120', placeholder: 'Umar (saal)', 'aria-label': 'Age' } });
  const income = el('input', { attrs: { type: 'number', min: '0', placeholder: 'Saalana aay (₹)', 'aria-label': 'Yearly income' } });
  const gender = el('select', { attrs: { 'aria-label': 'Gender' } }, [
    el('option', { text: 'Ling chunein', attrs: { value: '' } }),
    el('option', { text: 'Mahila', attrs: { value: 'female' } }),
    el('option', { text: 'Purush', attrs: { value: 'male' } }),
  ]);
  const stateInput = el('input', { attrs: { type: 'text', maxlength: '40', placeholder: 'State, e.g. Karnataka', 'aria-label': 'State' } });
  const form = el('form', { className: 'card inline-form' }, [
    el('div', { className: 'card-head' }, [el('h2', { text: 'Apni jaankari bharein' })]),
    el('div', { className: 'form-row' }, [occupation, age, income]),
    el('div', { className: 'form-row' }, [gender, stateInput, el('button', { className: 'btn primary', text: 'Yojana dhoondhein', attrs: { type: 'submit' } })]),
  ]);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const profile = { occupation: occupation.value, age: age.value, income: income.value, gender: gender.value, state: stateInput.value };
    try {
      state.lastSchemes = await api('/api/schemes', { method: 'POST', body: { profile } });
      renderSchemeFinder();
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  const result = state.lastSchemes;
  const sections = [];
  if (result) {
    sections.push(el('p', { className: 'lede', text: result.message }));
    const { eligible, check, not } = result.groups;
    if (eligible.length) sections.push(el('div', { className: 'card' }, [el('h2', { text: 'Aapke jawab se fit (' + eligible.length + ')' }), el('ul', { className: 'schemes' }, eligible.map(schemeCard))]));
    if (check.length) sections.push(el('div', { className: 'card' }, [el('h2', { text: 'Aur jaankari chahiye (' + check.length + ')' }), el('ul', { className: 'schemes' }, check.map(schemeCard))]));
    if (not.length) sections.push(el('details', { className: 'card' }, [el('summary', { text: 'Aapke liye fit nahi (' + not.length + ')' }), el('ul', { className: 'schemes' }, not.map(schemeCard))]));
  }

  $('feature-page').replaceChildren(
    el('p', { className: 'eyebrow', text: 'Feature 2' }),
    el('h1', { text: 'Sarkari Yojana Mitra' }),
    el('p', { className: 'lede', text: 'Apni baat bolein ya form bharein. Main aapke liye yojana, documents aur official portal dikhaunga. Final eligibility official portal par hi confirm hogi.' }),
    el('p', { className: 'muted', text: 'Bolne ka example: "Main Bangalore mein student hoon, family income 2 lakh hai, kaunsi scholarship milegi?"' }),
    form,
    ...sections,
  );
}

// ---------- Raksha SOS (Feature 3): emergency help. Frontend only: no server calls. ----------

const SOS_TRIGGERS = [
  'bachao', 'bachaao', 'bachau', 'bachaiye', 'emergency', 'ambulance', 'ambulance bulao', 'ambulance chahiye',
  'police bulao', 'police chahiye', 'sos', 'help me', 'help', 'madad', 'madad karo',
];
// Words that end the alert when said during it.
const SOS_SAFE_WORDS = ['safe', 'theek', 'band', 'exit'];
const SOS_CONTACT_KEY = 'raksha_emergency_contact';
const SOS_HELPLINES = [
  { number: '112', label: 'National Emergency', detail: 'Police / Fire / Medical' },
  { number: '108', label: 'Emergency Ambulance', detail: 'Ambulance' },
  { number: '1930', label: 'Cyber Crime & Scam Helpline', detail: 'Online fraud and scams' },
  { number: '181', label: 'Women Helpline', detail: 'Women in distress' },
  { number: '14567', label: 'Senior Citizens Helpline', detail: 'Help for elderly people' },
];
const sos = { active: false, location: null, locationStatus: 'idle' }; // idle | looking | ok | denied | unsupported

// True when the words (not letters inside other words) contain an emergency trigger, in any case.
function isSosTrigger(text) {
  const clean = ` ${String(text || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim()} `;
  return SOS_TRIGGERS.some((trigger) => clean.includes(` ${trigger} `));
}

function getSosContact() {
  try {
    return localStorage.getItem(SOS_CONTACT_KEY) || '';
  } catch {
    return '';
  }
}

function saveSosContact(raw) {
  let digits = String(raw || '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  if (!/^[6-9]\d{9}$/.test(digits)) {
    toast('Enter a valid 10-digit mobile number.', 'warn');
    return false;
  }
  try {
    localStorage.setItem(SOS_CONTACT_KEY, digits);
  } catch {
    toast('Could not save the number on this device.', 'warn');
    return false;
  }
  toast('Family number saved.', 'good');
  refreshSosCard();
  return true;
}

function sosLocationText() {
  if (sos.locationStatus === 'ok' && sos.location) return `Location: ${sos.location.lat}, ${sos.location.lng}`;
  if (sos.locationStatus === 'looking') return 'Location dhoondh rahe hain…';
  if (sos.locationStatus === 'denied') return 'Location unavailable — sending SOS without GPS.';
  if (sos.locationStatus === 'unsupported') return 'Location is not supported on this device — sending SOS without GPS.';
  return 'Location abhi nahi mili. "Refresh Location" dabayein.';
}

// The WhatsApp SOS link: to the family number if saved, otherwise WhatsApp lets the user pick a contact.
function sosWhatsAppHref() {
  const contact = getSosContact();
  const where = sos.locationStatus === 'ok' && sos.location
    ? `My live location: https://maps.google.com/?q=${sos.location.lat},${sos.location.lng}`
    : 'Location unavailable — sending SOS without GPS.';
  const text = `EMERGENCY! I need help immediately. ${where}`;
  const base = contact ? `https://wa.me/91${contact}` : 'https://wa.me/';
  return `${base}?text=${encodeURIComponent(text)}`;
}

// Updates the parts of the SOS page that change (location text, WhatsApp link, family number).
function refreshSosCard() {
  const loc = $('sos-location');
  if (loc) loc.textContent = sosLocationText();
  const wa = $('sos-whatsapp');
  if (wa) wa.href = sosWhatsAppHref();
  const contactLabel = $('sos-contact-label');
  if (contactLabel) {
    const saved = getSosContact();
    contactLabel.textContent = saved ? `Saved: +91 ${saved.slice(0, 5)} ${saved.slice(5)}` : 'Abhi koi family number save nahi hai.';
  }
}

function getSosLocation() {
  if (!('geolocation' in navigator)) {
    sos.locationStatus = 'unsupported';
    refreshSosCard();
    return;
  }
  sos.locationStatus = 'looking';
  refreshSosCard();
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      sos.location = { lat: pos.coords.latitude.toFixed(5), lng: pos.coords.longitude.toFixed(5) };
      sos.locationStatus = 'ok';
      refreshSosCard();
    },
    () => {
      sos.location = null;
      sos.locationStatus = 'denied';
      refreshSosCard();
    },
    { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 },
  );
}

function speakSos(message) {
  if (!('speechSynthesis' in window)) return;
  speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(message);
  utterance.lang = 'hi-IN';
  utterance.rate = 0.95;
  speechSynthesis.speak(utterance);
}

function setSosMode(on) {
  sos.active = on;
  document.body.dataset.sos = on ? 'on' : 'off';
  $('sos-banner').hidden = !on;
}

// Switches to Raksha SOS from any screen, turns on the red alert, finds the location, and speaks a calm confirmation.
function activateSos() {
  closeConfirm(); // close any open sale sheet, so it cannot cover the emergency screen
  closeTrust();
  setSosMode(true);
  location.hash = '#f-3';
  renderRaksha();
  getSosLocation();
  speakSos('Raksha SOS chalu ho gaya hai. Aap 112 ya 108 par turant call kar sakte hain, ya family ko location bhej sakte hain.');
}

function deactivateSos() {
  setSosMode(false);
  if (currentView() === 'feature' && route().feature.id === 'f-3') renderRaksha();
  toast('SOS band kar diya.', 'good');
}

function renderRaksha() {
  const helplines = SOS_HELPLINES.map((h) => el('a', {
    className: 'helpline',
    attrs: { href: `tel:${h.number}`, 'aria-label': `Call ${h.number}, ${h.label}` },
  }, [
    el('span', { className: 'helpline-number', text: h.number }),
    el('span', { className: 'helpline-label', text: h.label }),
    el('span', { className: 'helpline-detail', text: h.detail }),
  ]));

  const contactInput = el('input', {
    attrs: { type: 'tel', inputmode: 'numeric', maxlength: '14', placeholder: '10-digit mobile number', 'aria-label': 'Family emergency mobile number' },
  });
  contactInput.value = getSosContact();
  const saveContact = el('button', { className: 'btn primary', text: 'Save number', attrs: { type: 'button' } });
  saveContact.addEventListener('click', () => saveSosContact(contactInput.value));

  const refresh = el('button', { className: 'btn ghost', text: 'Refresh Location', attrs: { type: 'button' } });
  refresh.addEventListener('click', getSosLocation);

  const whatsapp = el('a', {
    className: 'sos-wa',
    text: 'Send WhatsApp SOS',
    attrs: { id: 'sos-whatsapp', href: sosWhatsAppHref(), target: '_blank', rel: 'noopener' },
  });

  const exit = el('button', { className: 'btn sos-exit', text: "I'm Safe / Exit Alert", attrs: { type: 'button' } });
  exit.addEventListener('click', deactivateSos);

  $('feature-page').replaceChildren(
    el('div', { className: 'sos-alert' + (sos.active ? ' on' : '') }, [
      el('span', { className: 'sos-badge', text: 'SOS', attrs: { 'aria-hidden': 'true' } }),
      el('div', { className: 'sos-alert-text' }, [
        el('strong', { text: sos.active ? 'Emergency mode chalu hai' : 'Emergency help' }),
        el('span', { text: sos.active ? 'Neeche se turant call ya message bhejein.' : 'Zaroorat ho to yahan se call karein.' }),
      ]),
      exit,
    ]),
    el('h1', { text: 'Raksha SOS' }),
    el('div', { className: 'card' }, [
      el('h2', { text: '1-tap helpline' }),
      el('div', { className: 'helpline-grid' }, helplines),
    ]),
    el('div', { className: 'card sos-card' }, [
      el('h2', { text: 'Live location + WhatsApp SOS' }),
      el('p', { className: 'lede', text: sosLocationText(), attrs: { id: 'sos-location' } }),
      el('div', { className: 'sos-row' }, [refresh]),
      whatsapp,
      el('div', { className: 'sos-contact' }, [
        el('label', { text: 'Family emergency number' }),
        el('p', { className: 'muted', text: '', attrs: { id: 'sos-contact-label' } }),
        el('div', { className: 'sos-row' }, [contactInput, saveContact]),
      ]),
    ]),
  );
  refreshSosCard();
}

$('sos-exit').addEventListener('click', deactivateSos);

// ---------- Kisan Sahayak (Feature 4): farming questions answered by Gemini on the server ----------

const FARM_WORDS = ['fasal', 'kheti', 'kisan', 'khet', 'beej', 'khad', 'keeda', 'sinchai', 'peelapan', 'gehu', 'dhan', 'makka',
  'bimari', 'mitti', 'paudha', 'फसल', 'खेती', 'किसान', 'खेत', 'बीज', 'खाद', 'कीड़ा', 'सिंचाई', 'पीलापन', 'गेहूं', 'धान', 'मक्का',
  'बीमारी', 'मिट्टी', 'पौधा'];
const FARM_QUESTION_WORDS = ['kya', 'kaise', 'kab', 'kyon', 'kyun', 'karun', 'karu', 'kaun', 'bataiye', 'batao', 'kaunsi',
  'क्या', 'कैसे', 'कब', 'क्यों', 'करूं', 'कौन', 'बताइए', 'बताओ', 'कौनसी'];

// True when the sentence has a farming word and a question word, so it is a farming question.
function isFarmQuestion(text) {
  const clean = ` ${String(text || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim()} `;
  return FARM_WORDS.some((w) => clean.includes(` ${w} `)) && FARM_QUESTION_WORDS.some((w) => clean.includes(` ${w} `));
}

async function askFarmAndSpeak(text) {
  addBubble('assistant', 'Kisan Sahayak jawab dhoondh raha hai…');
  try {
    const result = await api('/api/farm-help', { method: 'POST', body: { text } });
    state.farmAnswer = { question: text, answer: result.answer };
    addBubble('assistant', result.answer);
    if (route().feature.id === 'f-4') renderView('feature');
    speak(result.answer.slice(0, 400));
  } catch (err) {
    addBubble('assistant', err.message);
    speak(err.message);
  }
}

function renderFarmHelp() {
  const input = el('textarea', {
    attrs: { rows: '3', maxlength: '500', placeholder: 'Jaise: meri gehu ki fasal mein peelapan hai, kya karun?', 'aria-label': 'Your farming question' },
  });
  const ask = el('button', { className: 'btn primary', text: 'Poochhein', attrs: { type: 'submit' } });
  const form = el('form', { className: 'card inline-form' }, [
    el('div', { className: 'card-head' }, [el('h2', { text: 'Kheti ka sawal poochhein' })]),
    input,
    el('div', {}, [ask]),
  ]);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const question = input.value.trim();
    if (!question) {
      toast('Sawal likhein.', 'warn');
      return;
    }
    ask.disabled = true;
    try {
      const result = await api('/api/farm-help', { method: 'POST', body: { text: question } });
      state.farmAnswer = { question, answer: result.answer };
      renderFarmHelp();
      speak(result.answer.slice(0, 400));
    } catch (err) {
      toast(err.message, 'error');
      ask.disabled = false;
    }
  });

  const last = state.farmAnswer;
  $('feature-page').replaceChildren(...[
    el('p', { className: 'eyebrow', text: 'Feature 4 of 15' }),
    el('h1', { text: 'Kisan Sahayak' }),
    el('p', { className: 'lede', text: 'Kheti ka sawal bolein ya likhein. Main simple Hinglish mein jawab dunga. Pesticide ya khad ki dose ke liye hamesha product ka label aur KVK ki salah lein.' }),
    form,
    last ? el('div', { className: 'card' }, [
      el('h2', { text: 'Aapka sawal' }),
      el('p', { text: last.question }),
      el('h2', { text: 'Jawab' }),
      el('p', { className: 'farm-answer', text: last.answer }),
    ]) : null,
    el('div', { className: 'card' }, [
      el('h2', { text: 'Kisan Call Centre' }),
      el('p', { className: 'lede', text: 'Free salah ke liye call karein.' }),
      el('a', { className: 'btn accent', text: 'Call 1800-180-1551', attrs: { href: 'tel:18001801551' } }),
    ]),
  ].filter(Boolean));
}

// ---------- Study and Task Reminders by Voice (Feature 5): saved on this device ----------

const REMINDERS_KEY = 'bk-reminders';
const REMINDER_WORDS = ['reminder', 'remind', 'yaad', 'yaadd', 'remember', 'alarm', 'alaram', 'alram', 'alaarm'];
const REMINDER_FILLER = ['reminder', 'remind', 'yaad', 'dilana', 'dilao', 'dila', 'set', 'karo', 'kar', 'do', 'roz', 'daily', 'har', 'din', 'baje', 'bje', 'bg', 'bj', 'bajne', 'am', 'pm', 'ka', 'ki', 'ke', 'ko', 'mujhe', 'mere', 'mero', 'meri', 'mera', 'liye', 'hai', 'karna', 'chahiye', 'kal', 'alarm', 'alaram', 'alram', 'alaarm'];

function loadReminders() {
  try { return JSON.parse(localStorage.getItem(REMINDERS_KEY) || '[]'); } catch { return []; }
}

function saveReminders(list) {
  try {
    localStorage.setItem(REMINDERS_KEY, JSON.stringify(list));
  } catch {
    toast('Could not save the reminder on this device.', 'warn');
  }
}

// Reads a time such as "7 baje", "7:30 pm" or "5 am". Returns { hour, minute } in 24-hour form, or null.
// Without am or pm: 1 to 6 means afternoon or evening, 7 to 11 means morning, 12 means noon.
function parseReminderTime(text) {
  const clean = String(text || '').replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x0966)).toLowerCase();
  const match = clean.match(/(\d{1,2})(?::(\d{2}))?\s*(baje|bje|am|pm)?/);
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = match[2] ? Number(match[2]) : 0;
  if (hour > 23 || minute > 59) return null;
  const suffix = match[3] === 'am' || match[3] === 'pm' ? match[3] : null; // "baje" is not am or pm
  if (suffix === 'pm' && hour < 12) hour += 12;
  if (suffix === 'am' && hour === 12) hour = 0;
  if (!suffix) {
    if (hour >= 1 && hour <= 6) hour += 12;
    if (hour === 12) hour = 12;
  }
  return { hour, minute };
}

// The next time a reminder should fire, from now.
function nextReminderTime(hour, minute, from = new Date(), tomorrow = false) {
  const next = new Date(from);
  next.setHours(hour, minute, 0, 0);
  if (tomorrow || next.getTime() <= from.getTime()) next.setDate(next.getDate() + 1);
  return next.getTime();
}

// True when the sentence asks to set a reminder: a reminder word and a time.
function isReminderRequest(text) {
  const clean = ` ${String(text || '').toLowerCase().replace(/[^\p{L}\p{N}\s:]/gu, ' ').replace(/\s+/g, ' ').trim()} `;
  const hasWord = REMINDER_WORDS.some((w) => clean.includes(` ${w} `));
  // "roz 7 baje padhai" is also a reminder: a daily word plus a study or task word.
  const dailyTask = ['roz', 'daily', 'har din'].some((w) => clean.includes(w))
    && ['padhai', 'study', 'revision', 'dawai', 'kaam', 'task'].some((w) => clean.includes(` ${w} `));
  return (hasWord || dailyTask) && parseReminderTime(text) !== null;
}

// Creates a reminder from a spoken or typed sentence, and confirms it.
function addReminderFromText(text) {
  const time = parseReminderTime(text);
  const clean = ` ${String(text || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim()} `;
  const daily = ['roz', 'daily', 'har din'].some((w) => clean.includes(` ${w} `) || clean.includes(w));
  const subjectWords = String(text || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/)
    .filter((w) => w && !REMINDER_FILLER.includes(w) && !/^\d+$/.test(w));
  const isAlarm = ['alarm', 'alaram', 'alram', 'alaarm'].some((w) => clean.includes(` ${w} `));
  const tomorrow = clean.includes(' kal ');
  const subject = subjectWords.join(' ') || (isAlarm ? 'Alarm' : 'Reminder');
  const reminder = {
    id: String(Date.now()) + Math.random().toString(36).slice(2, 6),
    subject: subject.charAt(0).toUpperCase() + subject.slice(1),
    hour: time.hour,
    minute: time.minute,
    daily,
    nextAt: nextReminderTime(time.hour, time.minute, new Date(), tomorrow),
  };
  saveReminders([...loadReminders(), reminder]);
  const when = `${String(time.hour).padStart(2, '0')}:${String(time.minute).padStart(2, '0')}`;
  const day = daily ? 'roz' : tomorrow ? 'kal' : 'aaj';
  const message = `${reminder.subject} ka reminder ${day} ${when} baje set ho gaya.`;
  addBubble('assistant', message);
  speak(message);
  renderView('feature');
  return reminder;
}

function deleteReminder(id) {
  saveReminders(loadReminders().filter((r) => r.id !== id));
  renderView('feature');
}

// Fires every reminder whose time has come. Runs while the page is open.
function checkReminders() {
  const now = Date.now();
  const list = loadReminders();
  let changed = false;
  for (const r of list) {
    if (r.nextAt && now >= r.nextAt) {
      const message = `Yaad dilana: ${r.subject}. Abhi ka time hai.`;
      toast(message, 'good');
      addBubble('assistant', message);
      speak(message);
      if (r.daily) {
        r.nextAt = nextReminderTime(r.hour, r.minute, new Date(now + 60000));
      } else {
        r.nextAt = 0; // one-time reminder: done
      }
      changed = true;
    }
  }
  if (changed) {
    saveReminders(list);
    if (route().feature.id === 'f-5') renderView('feature');
  }
}

function startReminderLoop() {
  setInterval(checkReminders, 15000);
}

function renderStudy() {
  const input = el('input', {
    attrs: { type: 'text', maxlength: '120', placeholder: 'Jaise: roz 7 baje padhai, ya 5 baje maths revision', 'aria-label': 'Reminder in your words' },
  });
  const form = el('form', { className: 'card inline-form' }, [
    el('div', { className: 'card-head' }, [el('h2', { text: 'Naya reminder set karein' })]),
    el('div', { className: 'form-row' }, [input, el('button', { className: 'btn primary', text: 'Set reminder', attrs: { type: 'submit' } })]),
    el('p', { className: 'muted', text: 'Time ke saath likhein, jaise "7 baje" ya "7:30 pm". "roz" likhne par ye har din aayega.' }),
  ]);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const text = input.value.trim();
    if (!isReminderRequest(text)) {
      toast('Time bhi likhein, jaise "roz 7 baje padhai".', 'warn');
      return;
    }
    addReminderFromText(text);
  });

  const list = loadReminders().filter((r) => r.nextAt !== 0 || r.daily);
  const rows = list.map((r) => el('li', { className: 'row' }, [
    el('div', { className: 'badge', text: r.daily ? 'R' : '1', attrs: { 'aria-hidden': 'true' } }),
    el('div', { className: 'info' }, [
      el('div', { className: 'title', text: r.subject }),
      el('div', { className: 'meta', text: `${String(r.hour).padStart(2, '0')}:${String(r.minute).padStart(2, '0')} · ${r.daily ? 'Roz' : 'Ek baar'}` }),
    ]),
    el('button', {
      className: 'del', text: '🗑',
      attrs: { type: 'button', 'aria-label': `Delete reminder: ${r.subject}` },
      onClick: () => deleteReminder(r.id),
    }),
  ]));

  $('feature-page').replaceChildren(...[
    el('p', { className: 'eyebrow', text: 'Feature 5 of 15' }),
    el('h1', { text: 'Study and Task Reminders by Voice' }),
    el('p', { className: 'lede', text: 'Padhai aur roz ke kaam ke reminder bolkar ya likhkar set karein. Time aane par app yaad dilayega.' }),
    form,
    el('div', { className: 'card' }, [
      el('h2', { text: 'Aapke reminders' }),
      rows.length ? el('ul', { className: 'rows' }, rows) : el('p', { className: 'empty', text: 'Abhi koi reminder nahi hai.' }),
    ]),
  ]);
}

function renderView(view) {
  const jobs = {
    voice: renderGlance,
    today: renderToday,
    udhaar: renderUdhaar,
    payments: renderPayments,
    reports: renderReports,
    feature: () => renderFeature(route().feature),
  };
  const job = jobs[view];
  if (!job) return;
  Promise.resolve().then(job).then(applySearch).catch((err) => toast(err.message, 'error'));
}

// Bell: how many udhaar sales were given today.
async function updateBell() {
  try {
    const { entries } = await loadDay(isoDate(0));
    const count = entries.filter((e) => e.kind !== 'payment' && e.status === 'credit').length;
    $('bell-count').textContent = count;
    $('bell-count').dataset.zero = String(count === 0);
  } catch {
    // the bell is decoration; a failed load should not interrupt the page
  }
}

// Search: hides rows and customer cards on the current page that do not match.
function applySearch() {
  const query = $('search').value.trim().toLowerCase();
  $('search-clear').hidden = $('search').value === '';
  for (const item of document.querySelectorAll('[data-view]:not([hidden]) .row, [data-view]:not([hidden]) .customer')) {
    item.hidden = query !== '' && !item.textContent.toLowerCase().includes(query);
  }
}
$('search').addEventListener('input', applySearch);
$('search-form').addEventListener('submit', (event) => event.preventDefault());
$('search-clear').addEventListener('click', () => {
  $('search').value = '';
  applySearch();
  $('search').focus();
});
$('search').addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    $('search').value = '';
    applySearch();
  }
});
$('bell').addEventListener('click', () => { location.hash = '#udhaar'; });
$('close-menu').addEventListener('click', closeMenu);
for (const chip of $$('#today-filter .chip')) {
  chip.addEventListener('click', () => {
    state.todayFilter = chip.dataset.filter;
    for (const other of $$('#today-filter .chip')) other.setAttribute('aria-pressed', String(other === chip));
    renderView('today');
  });
}

// Phone: the sidebar opens as a drawer from the menu button.
function closeMenu() {
  document.body.classList.remove('menu-open');
}
$('menu-btn').addEventListener('click', () => document.body.classList.toggle('menu-open'));
$('scrim').addEventListener('click', closeMenu);

// ---------- wiring ----------

$('today-label').textContent = new Date().toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

function applyTheme(theme) {
  if (theme) document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
}
function toggleTheme() {
  const next = storage.get('bk-theme', 'light') === 'dark' ? 'light' : 'dark';
  storage.set('bk-theme', next);
  applyTheme(next);
}
applyTheme(storage.get('bk-theme', ''));
$('theme').addEventListener('click', toggleTheme);
$('theme-mobile').addEventListener('click', toggleTheme);


for (const button of $$('[data-session-toggle]')) button.addEventListener('click', toggleSession);

$('command-form').addEventListener('submit', (event) => {
  event.preventDefault();
  handle($('text').value);
});
for (const chip of $$('[data-example]')) {
  chip.addEventListener('click', () => {
    $('text').value = chip.dataset.example;
    $('text').focus();
  });
}
$('clear-thread').addEventListener('click', () => {
  $('thread').replaceChildren(el('p', { className: 'placeholder', text: 'Conversation saaf kar di. Phir se bolo.' }));
});
for (const button of $$('[data-refresh]')) button.addEventListener('click', dataChanged);

$('new-udhaar').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const name = form.elements.name.value.trim();
  const amount = Number(form.elements.amount.value);
  if (!name || !amount) return;
  await runAndRefresh(`${name} ko ${amount} udhaar`);
  form.reset();
});
$('new-payment').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const name = form.elements.name.value.trim();
  const amount = Number(form.elements.amount.value);
  if (!name || !amount) return;
  await runAndRefresh(`${name} ne ${amount} diye`);
  form.reset();
});

$('confirm-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('save').disabled = true;
  try {
    const message = await commitSale();
    addBubble('assistant', message);
    speak(message);
  } catch (err) {
    $('confirm-error').textContent = err.message;
    $('confirm-error').hidden = false;
  } finally {
    $('save').disabled = false;
  }
});
$('cancel').addEventListener('click', () => {
  closeConfirm();
  addBubble('assistant', 'Cancel kar diya.');
  refreshStatus();
});
$('confirm-close').addEventListener('click', () => { closeConfirm(); refreshStatus(); });
$('confirm').addEventListener('cancel', () => { state.pending = null; refreshStatus(); });

// Keyboard: Space starts or ends the conversation, "/" jumps to the typed command box.
document.addEventListener('keydown', (event) => {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  const tag = document.activeElement?.tagName;
  const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  if (typing || document.querySelector('dialog[open]')) return;
  if (event.key === ' ') {
    event.preventDefault();
    toggleSession();
  } else if (event.key === '/') {
    event.preventDefault();
    $('search').focus();
  }
});

window.addEventListener('hashchange', showView);

// Ask the server which voice engine to use. If it can't be reached, use the browser's voice.
api('/api/speech-status')
  .then((status) => { state.engine = status.engine; })
  .catch(() => { state.engine = 'browser'; })
  .finally(() => {
    if (state.engine !== 'server' && !SR) {
      $('status-pill').textContent = 'Voice needs Chrome or Edge. Type below.';
    }
  });

if (!$('thread').children.length) {
  $('thread').append(el('p', { className: 'placeholder', text: 'Tap Start conversation, then just talk. Or type a command below.' }));
}
startReminderLoop();
refreshStatus();
showView();
