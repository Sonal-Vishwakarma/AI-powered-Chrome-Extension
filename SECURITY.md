# Security considerations

This extension handles two sensitive assets — your **OpenAI API key** and your
**resume / PII** — and it can write into job-application forms. The design below
minimizes the blast radius of each.

## 1. API key handling

- **Stored in `chrome.storage.local`, not `storage.sync`.** `sync` would
  replicate the key through Google's servers to every browser you're signed into.
  `local` keeps it on this device only.
- **Held by exactly one context.** Only the background service worker reads the
  key and calls `api.openai.com`. The popup writes it once (Settings) and the
  content script never sees it. There is no code path that injects the key into a
  web page.
- **Never bundled.** No key is baked into the build. The optional
  `VITE_DEV_OPENAI_API_KEY` in `.env.example` is for local development only and is
  git-ignored.
- **Masked in the UI** with a show/hide toggle and `autocomplete="off"`.
- **Validated, not trusted blindly** — `validateKey` does a minimal request so a
  bad key fails fast instead of leaking into noisy errors.

> **Recommended hardening for production:** issue users a scoped/limited key, or
> proxy OpenAI through your own backend so the raw key never reaches the client
> at all. The `openaiClient` boundary makes that swap a one-file change.

## 2. PII / resume data

- **Text extraction is local.** PDF/DOCX parsing runs entirely in the browser
  (pdf.js, mammoth). The raw file is never uploaded anywhere.
- **The only egress is the OpenAI request you trigger.** Resume text (structuring)
  and resume JSON (mapping) are sent to OpenAI over TLS as part of calls you
  initiate. Nothing is sent to any other third party, and there is no analytics or
  telemetry.
- **Stored locally** in `chrome.storage.local`; the popup offers a one-click
  **Clear** to remove it.
- Be aware that prompts sent to OpenAI are subject to OpenAI's data-use policy.
  For maximum privacy, use an API key on a zero-retention / enterprise plan.

## 3. Least-privilege permissions

From [manifest.config.ts](manifest.config.ts):

- `host_permissions` are scoped to Workday tenants (`*.myworkdayjobs.com`,
  `*.myworkday.com`) and `api.openai.com` — **not** `<all_urls>`.
- Content scripts inject only on Workday host patterns.
- No `tabs` permission; the popup uses `activeTab` + a URL check.
- **CSP** (`content_security_policy.extension_pages`) restricts `connect-src` to
  `'self'` and `https://api.openai.com`, so even a compromised dependency can't
  exfiltrate to an arbitrary origin from extension pages.

## 4. No silent submission (safety-critical)

The single most important guarantee: **the extension never submits an
application.**

- The autofill engine ([autofillEngine.ts](src/autofill/autofillEngine.ts)) only
  ever fills inputs. It contains no code that clicks Continue/Submit.
- The navigator can *locate* the advance button purely to scroll to / name it for
  the user — it never clicks it.
- A mandatory **review screen** (in-page overlay + popup) shows every value and
  confidence before anything is written, and only **approved** fields are filled.
- File-upload fields are never auto-filled (browsers forbid it, and it avoids
  attaching the wrong document).

## 5. DOM injection hygiene

- The in-page overlay renders inside a **Shadow DOM** (`mode: open`) so Workday's
  styles can't break it and its styles can't leak.
- All dynamic text in the overlay is HTML-escaped ([reviewOverlay.ts](src/content/reviewOverlay.ts))
  to prevent injection from field labels or AI output.
- The scanner explicitly ignores controls inside the extension's own overlay.

## 6. Supply chain

- Dependencies are minimal and well-known: `react`, `pdfjs-dist`, `mammoth`,
  plus build-time tooling. Pin and audit (`npm audit`) before shipping.
- The model output is treated as **untrusted input**: validated against real
  field options and clamped (confidence `0..1`) before use.

## Threat model quick reference

| Threat | Mitigation |
|---|---|
| Key exfiltration via XSS on a page | Key never enters page/content context; CSP locks egress |
| Key synced off-device | `storage.local` only |
| Malicious dependency phones home | CSP `connect-src` allowlist; scoped host perms |
| AI hallucinates a dropdown value | Option snapping/validation in `semanticMapper` |
| Accidental application submission | No submit code path; mandatory review; approval gate |
| PII leakage to third parties | Local parsing; only OpenAI egress; no telemetry |
