# Architecture

This document explains *why* the extension is structured the way it is. The
guiding principle is **separation of trust and responsibility**: the privileged
secret-holding code (OpenAI key) is isolated from the page-facing code (DOM
manipulation), and they communicate only through a typed message contract.

## The three runtime contexts (MV3)

| Context | File(s) | Trust | Responsibilities |
|---|---|---|---|
| **Background service worker** | `src/background/index.ts`, `src/ai/*` | Highest — holds the API key | All OpenAI calls, storage of settings + resume, retry/timeout, message routing |
| **Content script** | `src/content/*`, `src/mapper/*`, `src/autofill/*`, `src/navigator/*` | Page-facing | Detect Workday, scan fields, track steps, render review overlay, write values to the DOM |
| **Popup (React)** | `src/popup/*` | User-facing | Upload resume, configure key/model, drive + review the autofill flow |

The popup and content script **never** touch the OpenAI key. They send a typed
message (`PARSE_RESUME`, `MAP_FIELDS`, …) to the background worker, which is the
single auditable place where the secret is read and the network call is made.

```
┌────────────┐  PARSE_RESUME / MAP_FIELDS   ┌──────────────────────┐   HTTPS   ┌──────────┐
│   Popup    │ ───────────────────────────► │ Background (worker)  │ ────────► │  OpenAI  │
│  (React)   │ ◄─────────────────────────── │  • reads API key     │ ◄──────── │   API    │
└────────────┘     structured results        │  • retry/backoff     │           └──────────┘
       ▲                                      │  • persists storage  │
       │ AUTOFILL_STATE (progress)            └──────────────────────┘
       │                                                 ▲
┌────────────┐  SCAN / START / APPLY                     │ MAP_FIELDS
│  Content   │ ──────────────────────────────────────────┘
│  script    │  scan DOM → describe fields → fill approved values
└────────────┘
```

## Why a serializable field model

Chrome messages must be JSON-serializable, so we can't send live DOM nodes to
the background worker. The scanner ([fieldScanner.ts](src/mapper/fieldScanner.ts))
produces `ScannedField` descriptors (id, kind, label, options, context…) and
keeps a private `Map<id, Element>` registry in the content script. The AI sees
only descriptors; when it's time to fill, the autofill engine resolves the id
back to the live element through the registry. This keeps DOM ownership in one
place and the message boundary clean.

## Semantic mapping, not hardcoded labels

The mapping engine never compares label strings to a lookup table. Instead,
[semanticMapper.ts](src/ai/semanticMapper.ts) hands the model the full field
context (label, name, placeholder, aria, surrounding text, available options)
plus the resume JSON and asks it to reason about *intent*. The result for each
field is `{ resumePath, suggestedValue, confidence, reason }`.

Two safety layers wrap the model:
1. **Validation** — for select/radio/checkbox, the suggested value is snapped to
   a real option or the mapping is dropped (prevents hallucinated values).
2. **Approval gate** — only mappings the user approves (auto-checked above the
   confidence threshold, but always overridable) are ever written.

Batching (18 fields/request) keeps token cost and latency bounded on large
pages.

## Surviving React (the autofill trick)

Workday is a React SPA. Setting `input.value = x` directly is silently reverted
because React tracks the value through its own setter. [domEvents.ts](src/autofill/domEvents.ts)
calls the **native prototype setter** (the one React patches over) and then
dispatches a bubbling `input` event so React's `onChange` fires — followed by
`change` and `blur` to satisfy validation. Custom Workday comboboxes are driven
by simulating click + keyboard + option selection, with `waitFor` handling the
lazily-rendered option lists.

## Multi-step SPA awareness

[workdayNavigator.ts](src/navigator/workdayNavigator.ts) runs a debounced
`MutationObserver` plus `hashchange`/`popstate` listeners. React commits arrive
in bursts; the debounce coalesces them so we re-evaluate the step once per
*settled* view. [stepDetector.ts](src/navigator/stepDetector.ts) scores multiple
signals (URL, `data-automation-id`s, visible headings) rather than trusting a
single brittle selector, and returns `unknown` rather than guessing wrong.

## Failure handling

- Every cross-boundary call returns a `Result<T>` (`ok`/`error`) — no thrown
  exceptions cross the message bus.
- OpenAI transient failures retry with jittered backoff; a hard timeout prevents
  a hung worker.
- Resume structuring output is normalized so every `ResumeData` key always
  exists, even if the model omits one.
- The scanner ignores its own overlay UI and zero-size / hidden controls.

## Extensibility

- **New control types:** add a branch in [fieldTypes.ts](src/mapper/fieldTypes.ts)
  and a setter in [fieldSetters.ts](src/autofill/fieldSetters.ts).
- **New ATS (Greenhouse, Lever…):** add a detector + step signals; the AI mapping
  and autofill layers are ATS-agnostic.
- **Different LLM provider:** swap [openaiClient.ts](src/ai/openaiClient.ts); the
  prompt and orchestration layers are provider-neutral.
