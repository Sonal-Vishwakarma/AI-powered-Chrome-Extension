# AI Prompting Strategy

This document describes how the extension uses an LLM (OpenAI Chat Completions) and *why* the prompts are shaped the way they are. There are two model calls; both run in the background service worker and both force strict JSON output.

## Principles

1. **JSON-mode, schema-pinned.** Every call uses `response_format: { type: 'json_object' }` and the system prompt embeds the exact schema. We never parse prose.
2. **Low temperature (0.1).** Extraction and mapping are deterministic tasks; we want repeatable output, not creativity.
3. **The model is untrusted input.** Whatever it returns is validated in code (option snapping, confidence clamping, one-result-per-field) before it can affect the DOM.
4. **Heuristics + AI, not AI-only.** A deterministic heuristic layer ([heuristicMapper.ts](src/ai/heuristicMapper.ts)) reinforces or replaces weak AI answers and is the sole fallback when no key/network is available.
5. **Never fabricate.** Prompts explicitly forbid inventing employers, dates, degrees, credentials or contact details.

---

## Call 1 — Resume text → structured JSON

- **Files:** [prompts.ts](src/ai/prompts.ts) (`RESUME_EXTRACTION_SYSTEM`), [openaiResumeParser.ts](src/parser/openaiResumeParser.ts)
- **Input:** raw text extracted locally from the PDF/DOCX (pdf.js / mammoth).
- **System prompt:** pins the full `ResumeData` schema and instructs the model to:
  - emit only a JSON object, no markdown;
  - **infer implicit info** (split a combined full name into first/last; mark `current: true` for ongoing roles);
  - **normalize formats** (dates → `YYYY-MM`, "Present" for ongoing);
  - leave unknown values empty rather than guessing.
- **Post-processing:** `normalizeResume` guarantees every key exists and is well-typed even if the model omits one.

### Strategy notes
Splitting extraction (resume → JSON) from mapping (fields → values) keeps each prompt small and focused, which improves accuracy and lets us cache the structured resume once and reuse it across every step and page.

---

## Call 2 — Form fields + resume → field mappings

- **Files:** [mappingPrompt.ts](src/ai/mappingPrompt.ts) (`FIELD_MAPPING_SYSTEM`), [fieldMapper.ts](src/ai/fieldMapper.ts)
- **Input (the "Example Prompt Strategy" from the assignment):**
  - the candidate's resume JSON;
  - a batch of scanned fields, each with `{ label, name, placeholder, ariaLabel, context, options? }`.
- **Output per field:**
  ```json
  {
    "fieldId": "...",
    "matchedField": "firstName" | null,
    "value": "Rahul",
    "valueLabel": "Rahul",
    "confidence": 0.0-1.0,
    "category": "direct" | "derived" | "custom-question" | "unknown",
    "reason": "<=120 chars",
    "alternatives": [ /* ranked fallback suggestions */ ]
  }
  ```

### Why these design choices
- **Semantic, not label-matching.** The prompt gives examples (`Given Name → firstName`, `Work Experience Summary → workExperience`) but instructs the model to reason from *all* hints, so it generalizes to labels we've never seen — satisfying "no hardcoded selectors / labels".
- **`category` drives safety.** `direct` values can auto-approve; `derived` and `custom-question` answers always require explicit review and are never auto-filled silently.
- **`alternatives` = fallback suggestions** for when the top pick is uncertain (assignment: "Provide fallback suggestions when uncertain").
- **Option snapping.** For dropdowns/radios the prompt requires `value` to be one of the real option values; code then snaps/drops it, so a hallucinated option can't reach the form.
- **Batching (18 fields/call).** Bounds token cost and latency on large pages and keeps each request well inside the context window.

### Custom questions
Workday screening questions have no resume field. The prompt instructs the model to draft a concise answer grounded *only* in resume facts, tag it `custom-question`, and set confidence by how well the resume supports it — with `""` + low confidence when there's no basis. These never auto-approve.

---

## Tuning & extension

- Prompts live in dedicated files so they can be A/B tuned without touching orchestration.
- To swap providers, replace [openaiClient.ts](src/ai/openaiClient.ts); the prompts and validation are provider-neutral.
- To bias toward cost, lower the model in Settings (`gpt-4o-mini`) — the heuristic layer covers the common fields regardless.
