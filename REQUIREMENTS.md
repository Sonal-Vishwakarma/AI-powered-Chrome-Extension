# Requirements Coverage

Mapping of every assignment requirement to where it is implemented, after the gap-closing pass.

## Functional Requirements

| # | Requirement | Status | Where |
|---|---|---|---|
| 1 | Accept PDF/DOCX resume | ✅ | [resumeParser.ts](src/parser/resumeParser.ts), [pdfParser.ts](src/parser/pdfParser.ts), [docxParser.ts](src/parser/docxParser.ts) |
| 1 | Extract Name/Email/Phone/Location/Exp/Edu/Skills/Certs/Links | ✅ | `ResumeData` in [types.ts](src/utils/types.ts) |
| 2 | AI → structured JSON | ✅ | [openaiResumeParser.ts](src/parser/openaiResumeParser.ts) |
| 2 | Infer missing/implicit info | ✅ | `RESUME_EXTRACTION_SYSTEM` (name split, current-role inference) |
| 2 | Normalize inconsistent formats | ✅ | prompt + `normalizeResume` |
| 3 | Detect/navigate Login, Profile, Experience, Education, Questions | ✅ | [stepDetector.ts](src/navigator/stepDetector.ts), [navigator.ts](src/navigator/navigator.ts) |
| 3 | Text inputs | ✅ | [autofillEngine.ts](src/autofill/autofillEngine.ts) `fillTextInput` |
| 3 | Dropdowns (native + custom) | ✅ | `fillSelect`, `fillCombobox` |
| 3 | Date pickers | ✅ | `fillDateField` (ISO coercion) |
| 3 | File uploads | ✅ (detected, not auto-filled — browser security) | `fillControl` file branch |
| 3 | Radio buttons / checkboxes | ✅ | `fillRadioGroup`, `fillCheckbox` |
| 3 | **Repeatable sections (multiple experiences)** | ✅ | [repeatableSections.ts](src/autofill/repeatableSections.ts) |
| 4 | Analyze field labels dynamically | ✅ | [fieldScanner.ts](src/mapper/fieldScanner.ts), `resolveLabel` |
| 4 | Semantic match (not static) | ✅ | [fieldMapper.ts](src/ai/fieldMapper.ts) + [mappingPrompt.ts](src/ai/mappingPrompt.ts) |
| 4 | Generate best-fit answers | ✅ | fieldMapper `value` |
| 4 | Handle custom questions | ✅ | `category: 'custom-question'` |
| 4 | Fallback suggestions when uncertain | ✅ | `alternatives[]` |
| 5 | Correct field-to-data mapping | ✅ | option snapping + validation in fieldMapper |
| 5 | **Avoid overwriting valid pre-filled data** | ✅ | `hasExistingValue` guard in autofillEngine |
| 5 | **Validate inputs before submission** | ✅ | [validator.ts](src/autofill/validator.ts) |
| 6 | Navigate through all steps | ✅ | `runAllSteps` in [content/index.ts](src/content/index.ts) + navigator |
| 6 | Final review screen | ✅ | [ReviewScreen.tsx](src/popup/components/ReviewScreen.tsx) + in-page overlay |
| 6 | Submit only after user confirmation | ✅ | [ConfirmSubmitModal.tsx](src/popup/components/ConfirmSubmitModal.tsx) + `CONFIRM_SUBMIT` |

## Technical / Strategy

| Requirement | Status | Where |
|---|---|---|
| Manifest V3 | ✅ | [manifest.config.ts](manifest.config.ts) |
| Content scripts for DOM | ✅ | [content/index.ts](src/content/index.ts) |
| Background / service worker | ✅ | [background/index.ts](src/background/index.ts) |
| Event simulation (input/change/blur) | ✅ | [domEvents.ts](src/autofill/domEvents.ts), autofillEngine |
| **Handle Shadow DOM** | ✅ | `deepQueryAll` in [dom.ts](src/utils/dom.ts) (scanner, validator, navigator pierce shadow roots) |
| Dynamic rendering (MutationObserver) | ✅ | [workdayNavigator.ts](src/navigator/workdayNavigator.ts), [domScanner.ts](src/mapper/domScanner.ts), navigator `waitForRender` |
| Delayed rendering | ✅ | `waitFor`, `waitForReady`, `waitForApplication` |
| Multi-page navigation | ✅ | navigator + `runAllSteps` |
| **Semantic matching (AI + heuristics)** | ✅ | [fieldMapper.ts](src/ai/fieldMapper.ts) + [heuristicMapper.ts](src/ai/heuristicMapper.ts) |
| **Retry mechanisms for failed interactions** | ✅ | autofill per-field retry + navigator `navigateForward` retries |
| Modular architecture (Parser/Mapper/Filler/Navigator) | ✅ | `parser/`, `mapper/`+`ai/`, `autofill/`, `navigator/` |

## Constraints

| Constraint | Status | Where |
|---|---|---|
| **Must not bypass authentication** | ✅ | `isSensitiveAuthField` (never fills password/OTP/captcha) + sign-in step skipped |
| Must require user confirmation before submission | ✅ | confirm modal + content-side re-validation in `confirmSubmit` |
| Must handle sensitive data securely | ✅ | [SECURITY.md](SECURITY.md) — key in `storage.local`, background-only, CSP-locked egress |
| Must adapt to UI changes (no hardcoded-only) | ✅ | AI semantic mapping + keyword heuristics + automation-id hints, never fixed selectors alone |

## Deliverables

| Deliverable | Status |
|---|---|
| Source code | ✅ this repo |
| Chrome extension build | ✅ `npm run build` → `dist/` |
| Docs: setup | ✅ [README.md](README.md) |
| Docs: architecture | ✅ [ARCHITECTURE.md](ARCHITECTURE.md) |
| Docs: AI prompting strategy | ✅ [PROMPTING.md](PROMPTING.md) |
| Docs: limitations | ✅ [README.md](README.md#-limitations--notes) + below |
| Demo video | ⛔ Not included (record against a live Workday posting) |

## Known limitations

- Scanned-image PDFs (no text layer) can't be parsed — use a text PDF or DOCX.
- File-upload fields must be attached manually (browsers forbid programmatic file selection).
- Closed shadow roots are inaccessible by design; only open shadow roots are pierced.
- `runAllSteps` auto-advance is best-effort and intentionally stops at the review/submit surface and on any blocking validation error — it never submits.
- Step detection is heuristic; on unusual tenants it degrades to "unknown" but scan/fill still work.
- The candidate is responsible for reviewing every value before confirming submission.
