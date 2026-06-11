# Workday AI Autofill

A production-grade **Manifest V3 Chrome Extension** that reads your resume, structures it with AI, and intelligently autofills **Workday** job applications — using *semantic* field matching, not hardcoded labels. It **never submits**: you always review and click Submit yourself.

> Built with TypeScript, React (popup), a modular `src/` architecture, and the OpenAI Chat Completions API.

---

## ✨ What it does

1. **Upload** a PDF or DOCX resume in the popup.
2. **Extract** text locally in the browser (pdf.js / mammoth — no upload to any server).
3. **Structure** the text into clean JSON with OpenAI (`firstName`, `lastName`, `email`, `phone`, `location`, `linkedin`, `github`, `education[]`, `workExperience[]`, `skills[]`, `certifications[]`).
4. **Detect** Workday application pages automatically.
5. **Scan** every visible form control — text, textarea, dropdown (native + Workday custom), radio, checkbox, date picker, file upload.
6. **Map** each field to the best resume value by *meaning* using an AI semantic engine ("Given Name" → `firstName`, "Current Location" → `location`, …). No label hardcoding.
7. **Review** — a mandatory review screen (in-page overlay **and** popup) shows every proposed value, its confidence score, and a reason. You approve/edit before anything is written.
8. **Fill** approved fields with proper DOM event simulation (`focus → input → change → blur`) that survives React's controlled inputs.
9. **Multi-step aware** — tracks Profile → My Information → Experience → Education → Screening Questions → Review via a debounced `MutationObserver`, and re-scans on each step.
10. **Never auto-submits.** The extension locates the Continue/Submit button only to point you at it.

---

## 🗂 Project structure

```
workday-ai-autofill/
├── manifest.config.ts          # MV3 manifest (typed, via @crxjs)
├── vite.config.ts              # Vite + React + CRX build
├── tsconfig.json
├── scripts/generate-icons.mjs  # creates placeholder PNG icons
├── public/icons/               # extension icons
└── src/
    ├── background/             # service worker — the ONLY holder of the API key
    │   └── index.ts            # message router; runs all OpenAI calls
    ├── content/                # injected into Workday pages
    │   ├── index.ts            # on-page orchestrator
    │   ├── detector.ts         # is this really a Workday application?
    │   └── reviewOverlay.ts    # in-page review panel (Shadow DOM)
    ├── popup/                  # React UI
    │   ├── App.tsx
    │   └── components/         # ResumeUpload, AutofillPanel, FieldReview, Settings, StatusBar
    ├── ai/                     # OpenAI integration
    │   ├── openaiClient.ts     # fetch wrapper: retry, backoff, timeout, JSON mode
    │   ├── prompts.ts          # auditable prompt templates
    │   ├── resumeToJson.ts     # resume text → structured ResumeData
    │   └── semanticMapper.ts   # fields + resume → confidence-scored mappings
    ├── parser/                 # resume text extraction
    │   ├── pdfParser.ts        # pdf.js
    │   ├── docxParser.ts       # mammoth
    │   └── resumeParser.ts     # type detection + normalization
    ├── navigator/              # Workday SPA awareness
    │   ├── stepDetector.ts     # scores signals to identify the current step
    │   └── workdayNavigator.ts # MutationObserver + step-change events
    ├── autofill/               # writing values back to the DOM
    │   ├── domEvents.ts        # React-safe native value setter + event sequence
    │   ├── fieldSetters.ts     # per-kind setters (text/select/radio/checkbox/combobox)
    │   └── autofillEngine.ts   # applies APPROVED mappings only; never submits
    ├── mapper/                 # field discovery
    │   ├── fieldScanner.ts     # DOM walk → serializable descriptors + id registry
    │   ├── fieldTypes.ts       # classification + option extraction
    │   └── mappingEngine.ts    # content-side coordinator → background AI
    └── utils/                  # shared types, typed messaging, storage, logger, DOM helpers
```

---

## 🚀 Setup

### Prerequisites
- Node.js ≥ 18
- An OpenAI API key (`sk-…`)

### Install & build
```bash
npm install
node scripts/generate-icons.mjs   # one-time: creates public/icons/*.png
npm run build                     # outputs to dist/
```

### Load into Chrome
1. Open `chrome://extensions`.
2. Enable **Developer mode** (top-right).
3. Click **Load unpacked** and select the `dist/` folder.
4. Pin the extension and click it to open the popup.

### Configure
1. Open the popup → **Settings** tab.
2. Paste your OpenAI API key, pick a model (`gpt-4o-mini` is a good default), click **Validate & save**.
3. Go to the **Resume** tab and upload a PDF/DOCX. It will extract and structure automatically.

### Development (hot reload)
```bash
npm run dev      # @crxjs HMR; load the dist/ folder it writes
npm run typecheck
```

---

## 🧠 How a fill happens (end to end)

```
Popup (Resume tab)                 Background (service worker)        OpenAI
  upload PDF/DOCX
  └─ extract text (local) ───────────────────────────────────────────►
                                    PARSE_RESUME ─────────────────────► chat (JSON mode)
                                    ◄──────────── structured ResumeData
  save to chrome.storage.local ◄────┘

Workday tab (content script)
  detect application + step
  scan fields → ScannedField[]
  MAP_FIELDS ──────────────────────► validate key, batch fields
                                     mapFields ───────────────────────► chat (JSON mode)
                                     ◄──── confidence-scored mappings
  ◄──── snap option values to real options, drop file inputs
  render REVIEW overlay  ⟵ user approves / edits
  user clicks "Fill approved"
  autofill engine: focus→input→change→blur per field
  ⛔ STOP. User reviews and clicks Workday's Submit themselves.
```

---

## 🤖 OpenAI integration

- **Where:** all model calls run in the **background service worker** ([src/ai/](src/ai/)). Content scripts and the popup never see the API key.
- **Two calls:**
  - *Resume structuring* — [resumeToJson.ts](src/ai/resumeToJson.ts) sends the extracted text and forces a strict JSON object matching `ResumeData`.
  - *Semantic mapping* — [semanticMapper.ts](src/ai/semanticMapper.ts) sends batches of scanned fields + the resume and asks for `{ fieldId, resumePath, suggestedValue, confidence, reason }` per field.
- **Reliability:** [openaiClient.ts](src/ai/openaiClient.ts) uses `response_format: json_object`, exponential backoff with jitter on 429/5xx, a hard `AbortController` timeout, and key validation via a cheap ping.
- **Safety net:** mapper output is validated against the *actual* field options — hallucinated dropdown values are snapped to a real option or dropped, and file inputs are never auto-filled.

See [ARCHITECTURE.md](ARCHITECTURE.md) for the full design, [PROMPTING.md](PROMPTING.md) for the AI prompting strategy, [SECURITY.md](SECURITY.md) for the threat model, and [REQUIREMENTS.md](REQUIREMENTS.md) for a requirement-by-requirement coverage matrix.

---

## 🛡️ Reliability & safety features

- **AI + heuristics** — a deterministic heuristic layer ([heuristicMapper.ts](src/ai/heuristicMapper.ts)) reinforces weak AI answers and is the sole fallback when the API key/network is unavailable, so obvious fields still map.
- **Repeatable sections** — auto-expands "Add Another" Experience/Education sections to fit every resume entry before filling.
- **Avoids overwriting** — pre-filled fields are detected and preserved (re-running autofill is idempotent).
- **Validation before submission** — required-empty + format checks + Workday inline-error detection; the Submit button is gated on a clean validation.
- **Retry** — failed field interactions and stalled step navigation are retried.
- **Shadow DOM** — scanning, validation and button detection pierce open shadow roots.
- **Auth-safe** — never fills password/OTP/captcha fields and skips the sign-in step entirely.
- **Multi-step auto-advance** — an optional "Autofill all steps" flow fills → validates → clicks Continue across steps, stopping at the review surface (never submits).

---

## 🔒 Security (summary)

- API key lives in `chrome.storage.local` (device-only, **not** `storage.sync`), held only by the background worker.
- `host_permissions` are scoped to Workday domains + `api.openai.com`; CSP `connect-src` is locked to OpenAI.
- Resume data never leaves the device except as part of the OpenAI request you initiate.
- The extension **cannot** and **does not** submit applications. Submission is always a manual user action.

Full details in [SECURITY.md](SECURITY.md).

---

## ⚠️ Limitations & notes

- Scanned-image PDFs (no selectable text) can't be parsed — use a text PDF or DOCX.
- File-upload fields (e.g. attaching the resume PDF) must be done manually; browsers forbid programmatic file selection.
- Workday tenants vary; the step detector is heuristic and degrades gracefully to "unknown" (you can still scan/fill).
- You are responsible for the accuracy of every value before submitting — always review.
