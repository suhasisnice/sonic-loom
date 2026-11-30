# sonic-loom: speak a sale, save it to the khata

A voice-first ledger for small shops and street vendors in India.
The shopkeeper starts a conversation with one tap, says a sale, udhaar, payment or balance in Hindi or English,
and the app writes it in the khata and answers aloud.

**Live app:** https://sonic-loom.onrender.com

Examples:

- "teen chai, do samosa, 150 rupaye" becomes 3 chai, 2 samosa, ₹150. The app reads it back and asks "Save karun?". Say "haan" to save or "nahi" to cancel.
- "Ramesh ko 200 udhaar" records ₹200 credit for Ramesh.
- "Ramesh ne 50 diye" records a ₹50 payment from Ramesh.
- "Ramesh ka baaki kitna hai" tells Ramesh's balance.

---

## Contents

1. [Use the app](#1-use-the-app)
2. [Run it on your computer](#2-run-it-on-your-computer)
3. [Run it with Docker](#3-run-it-with-docker)
4. [Deploy your own copy on Render](#4-deploy-your-own-copy-on-render)
5. [Fork it and make changes](#5-fork-it-and-make-changes)
6. [Project layout](#6-project-layout)
7. [Tests](#7-tests)
8. [API](#8-api)
9. [Limits](#9-limits)

---

## 1. Use the app

Open https://sonic-loom.onrender.com in **Chrome or Edge**. Other browsers can type commands but cannot use voice.

1. Press **Start conversation** (the yellow button in the sidebar, or the centre button on a phone, or the Space key).
3. Speak a command. The app answers on screen and out loud, then listens again.
4. For a sale, say **"haan"** to save or **"nahi"** to cancel. You can also use the buttons on the confirm sheet.
5. Press **Start conversation** again (or Space) to end the conversation.

You can also type commands in the box at the bottom of the Conversation page and press Enter.

### Speech languages

The app listens in any language you speak, without a language setting. It understands sales, udhaar, payments, balances and totals in:

- Hindi, English
- Kannada (ಕನ್ನಡ), Tamil (தமிழ்), Telugu (తెలుగు), Marathi (मराठी), Bengali (বাংলা), Gujarati (ગુજરાતી), Punjabi (ਪੰਜਾਬੀ), Malayalam (മലയാളം)

The numbers, money words, udhaar, payment and balance words for each language are in `lib/lexicon.js`. Words for the less common cases should be checked with a native speaker before a wider launch.

A udhaar or payment is never saved until the shopkeeper confirms it on the trust card (**Haan, sahi hai** or **Badlo**), by button or by voice.

The app tries three speech services in order. If one is over its free limit, out of credit, or fails, the next one is used:

1. **Sarvam AI**, built for Indian languages. Key: `SARVAM_API_KEY` (https://dashboard.sarvam.ai).
2. **Google Gemini**, backup. Key: `GEMINI_API_KEY` (https://aistudio.google.com).
3. **Groq (Whisper)**, last backup. Key: `GROQ_API_KEY` (https://console.groq.com).

Add whichever keys you have. Each provider's key is optional, and the app uses the ones that are set.
- **Without a key:** the app uses the browser's built-in voice. It listens in Indian English, which understands Hindi words written in English letters (Hinglish), but pure Hindi script is less accurate.

The app runs either way. The key is never stored in the code or the repo.

### Voice commands

| Say | Result |
| --- | --- |
| "teen chai, do samosa, 150 rupaye" | A sale, to confirm |
| "Ramesh ko 200 udhaar" | Udhaar for Ramesh |
| "Ramesh ne 50 diye" | Payment from Ramesh |
| "Ramesh ka baaki kitna hai" | Ramesh's balance |
| "aaj kitna becha" | Today's total |
| "last wali cancel karo" | Removes the last entry of today |

### The sections

The sidebar lists the features. **sonic-loom** expands to its sections. (The Bol Khata ledger is the first feature.) Features 2 to 15 are placeholders for future features.

| Section | What it does |
| --- | --- |
| Conversation | Voice and typed commands, with a chat log |
| Today's sales | Every sale today, filter by All, Paid or Udhaar, delete entries |
| Udhaar | Customers from the last 30 days with live balances. Record a payment or add udhaar from their cards |
| Payments | Payments from the last 30 days, with a total |
| Reports | The last 7 days as a chart, totals and top-selling items |

### Shortcuts and controls

- **`/`** focuses the search box at the top. Search filters the page you are on. Press Escape to clear it.
- **Space** starts or ends the conversation (when you are not typing).
- The **bell** at the top shows how many udhaar sales were given today. Click it to open Udhaar.
- The **◐** button switches between light and dark theme.

### Tips

- Allow microphone access when the browser asks.
- The app may take 30 to 60 seconds to wake up after it has been idle, because it runs on Render's free plan.
- Entries are stored on the server. On the free plan they can reset when the server restarts.

---

## 2. Run it on your computer

You need **Node.js 18 or newer** (<https://nodejs.org>). No API keys and no `.env` file are needed.

```powershell
cd "path\to\sonic-loom"
npm start
```

Then open **http://localhost:3001**.

To use another port, set `PORT` first. In PowerShell:

```powershell
$env:PORT = "4000"
npm start
```

Stop the server with **Ctrl + C**.

### Turn on multilingual speech (optional, free)

1. Create a free key at https://console.groq.com (API Keys).
2. Set it for the window you run the app from, then start the app:

```powershell
$env:GROQ_API_KEY = "paste-your-key-here"
npm start
```

Without this step the app still works, using the browser's voice. Do not put the key in the code or commit it.

---

## 3. Run it with Docker

Install Docker Desktop, then from the project folder run:

```powershell
docker compose up
```

Open **http://localhost:3001**. Entries are kept in the `data` folder on your computer.

---

## 4. Deploy your own copy on Render

The repo includes `render.yaml`, which Render reads as a Blueprint.

1. Sign up at https://dashboard.render.com with GitHub.
2. Click **New → Blueprint**.
3. Choose your copy of the repo and click **Apply**.
4. Wait for the status to show **Live**, then open the link at the top of the page.

Render gives the service the name in `render.yaml` (`sonic-loom`). If that name is taken, change `name:` in `render.yaml` before you apply.

To turn on multilingual speech on Render, open your service, go to **Environment**, add `SARVAM_API_KEY` (and optionally `GEMINI_API_KEY` and `GROQ_API_KEY`), and save. Render restarts the service. The key is stored only on Render, never in the repo.

Notes for the free plan:
- It sleeps after about 15 minutes without visits, and the first load after that takes 30 to 60 seconds.
- Entries reset when the service restarts. For permanent storage, use a paid plan with a disk, or a host with volumes.

---

## 5. Fork it and make changes

Use this when you want your own version of the app, or want to propose a change.

### Step 1: Fork on GitHub

On https://github.com/lalit71718-bit/sonic-loom, click **Fork**. You now have a copy under your own account.

### Step 2: Clone your fork

Install Git (<https://git-scm.com>) and run:

```powershell
git clone https://github.com/YOUR-USERNAME/sonic-loom.git
cd sonic-loom
npm test
npm start
```

Replace `YOUR-USERNAME` with your GitHub username. `npm test` should show 16 passing tests. Then open http://localhost:3001 and check that the app runs.

### Step 3: Create a branch for your change

Keep your change on its own branch so `main` stays clean:

```powershell
git checkout -b my-change
```

Use a short name that describes the change, such as `add-udhaar-reminder`.

### Step 4: Make your change

Edit the files (see the project layout below). Then check it:

```powershell
npm test
npm start
```

Try the change in the browser, and test it with the voice or typed commands it affects.

### Step 5: Commit and push

```powershell
git add -A
git commit -m "Describe what you changed"
git push -u origin my-change
```

### Step 6: Open a pull request

On your fork's page, GitHub shows a **Compare & pull request** button for the branch you pushed. Click it, describe what changed and why, and submit.

### Step 7: Deploy your fork (optional)

Follow section 4 with your fork, and you get your own live link.

### Where to change things

| To change | Edit |
| --- | --- |
| Look and layout (colours, sidebar, cards, phone layout) | `public/styles.css` |
| Screen structure (sections, top bar, forms) | `public/index.html` |
| Behaviour (voice loop, confirm sheet, features, search) | `public/app.js` |
| Feature list in the sidebar | The `FEATURES` list at the top of `public/app.js` |
| How sales are understood (numbers, udhaar words) | `lib/parse.js` |
| Voice command rules (udhaar, payment, balance, total, undo) | `lib/commands.js` |
| Balances and descriptions | `lib/ledger.js` |
| Server, storage and validation | `server.js` |
| Tests | `test/` |

After you change a rule in `lib/`, add or update a test in `test/` so the behaviour stays covered.

---

## 6. Project layout

```
sonic-loom/
├── public/            the web app (HTML, CSS, JavaScript; no build step)
│   ├── index.html
│   ├── app.js
│   ├── styles.css
│   └── favicon.svg
├── lib/               rules for the commands and sales
│   ├── parse.js       sale parser (Hindi and English numbers, rupees, udhaar)
│   ├── commands.js    command rules (udhaar, payment, balance, total, undo)
│   └── ledger.js      balances, last entry, descriptions
├── test/              automated tests
├── server.js          HTTP server, JSON storage, validation
├── Dockerfile         container setup
├── docker-compose.yml runs the container locally
├── render.yaml        Render Blueprint for deploying
└── package.json       npm scripts (start, test)
```

Saved entries go to `data/entries.json`. That folder is git-ignored, so your data never goes into the repo.

---

## 7. Tests

```powershell
npm test
```

All tests should pass before you open a pull request.

---

## 8. API

| Method and path | Purpose |
| --- | --- |
| `GET /api/health` | Checks the server is running |
| `GET /api/entries?date=YYYY-MM-DD` | Entries and totals for a day (default: today) |
| `POST /api/entries` | Save a confirmed sale or udhaar entry |
| `DELETE /api/entries/:id` | Delete an entry |
| `POST /api/command` | Run a spoken or typed command: undo, total, balance, udhaar, payment, or a sale to confirm |
| `POST /api/parse` | Parse a sale without saving it |

---

## 9. Limits

- Parsing is rule-based. It handles simple "quantity item" phrases and the command patterns above, not full sentences.
- Speech accuracy depends on the browser and background noise.
- Udhaar and payment lists cover the last 30 days, and reports cover the last 7 days. Balances are all-time.
- Storage is one JSON file, which suits one shop on one device.
- There is no sign-in yet. Authentication is planned for later.
