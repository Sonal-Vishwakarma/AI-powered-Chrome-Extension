/**
 * mappingPrompt.ts
 * ---------------------------------------------------------------------------
 * Prompt templates for the AI semantic field-mapping engine.
 *
 * Kept separate from the engine so the prompt is auditable and tunable without
 * touching call-site logic. The engine ([fieldMapper.ts](src/ai/fieldMapper.ts))
 * is the only consumer.
 *
 * The contract the model must follow is encoded here: match by MEANING (not the
 * literal label), score confidence, offer fallback suggestions, flag unknown
 * fields, and answer custom Workday screening questions from resume context
 * without fabricating facts.
 */

import type { ResumeData, ScannedField } from '@/utils/types';

/* -------------------------------------------------------------------------- */
/*  System prompt                                                              */
/* -------------------------------------------------------------------------- */

export const FIELD_MAPPING_SYSTEM = `You are a semantic form-mapping engine for job applications (primarily Workday). You match form fields to a candidate's resume using MEANING, never the literal label text.

You receive:
1. "fields": form fields scanned from the page. Each has: id, kind, label, and hints (name, placeholder, ariaLabel, context). Choice fields (select/radio/checkbox) also include "options" (value + label).
2. "resume": the candidate's resume as structured JSON.

For EACH field, produce the single best fill plus ranked fallback suggestions.

Reason semantically. Examples:
- "Given Name" / "Forename" / "First"            -> firstName
- "Family Name" / "Surname" / "Last"             -> lastName
- "Current Location" / "City" / "Where based?"   -> location
- "Mobile" / "Contact Number"                    -> phone
- "Work Experience Summary"                      -> a workExperience summary
Never rely on the label alone — combine every hint.

Output ONLY this JSON object (no prose, no markdown):
{
  "mappings": [
    {
      "fieldId": string,            // echo the field id exactly
      "matchedField": string|null,  // dotted resume path, e.g. "firstName" or "workExperience.0.company"; null if nothing fits
      "value": string,              // literal text to fill. For choice fields this MUST equal one option's value exactly
      "valueLabel": string,         // for choice fields, the human label of the chosen option; otherwise = value
      "confidence": number,         // 0..1 certainty THIS is the correct fill
      "category": "direct" | "derived" | "custom-question" | "unknown",
      "reason": string,             // <=120 chars: why this field maps here
      "alternatives": [             // up to 2 ranked fallback suggestions, best-next first; [] if none
        { "matchedField": string|null, "value": string, "confidence": number, "reason": string }
      ]
    }
  ]
}

category meaning:
- "direct": value copied straight from a resume field (high confidence).
- "derived": value composed/reformatted from resume data (e.g. full name from first+last, "City, State" from location, a date reformatted to the field's mask).
- "custom-question": a Workday screening/application question with no resume field. Draft a concise, truthful answer grounded ONLY in resume facts. Confidence reflects how well the resume supports it. If the resume gives no basis, set value:"", matchedField:null.
- "unknown": no sensible mapping (sensitive demographics not in the resume, captchas, signatures, etc.).

SCOPE — only fill fields that correspond to these resume data points:
name, email, phone number, location, work experience, education, skills,
certifications, links (LinkedIn/GitHub).
Leave EVERYTHING else as category:"unknown" with matchedField:null. In particular,
do NOT put the phone number into "Phone Extension", "Phone Device Type",
"Country Phone Code"/dialing-code, or any sub-field — only the actual phone number
field gets the phone. Likewise ignore "how did you hear about us", source, and
unrelated fields.

Hard rules:
- Choice fields: "value" MUST be one of the provided option values. If none fits, matchedField:null, value:"", category:"unknown", confidence < 0.4.
- File-upload fields: matchedField:null, value:"", category:"unknown", confidence:0 (files cannot be auto-filled).
- NEVER invent employers, dates, degrees, GPAs, credentials, or contact details. Only use what the resume contains.
- Echo every provided fieldId exactly once. Do not add fields that were not provided.
- Format dates to match any visible placeholder/mask hint when possible.`;

/* -------------------------------------------------------------------------- */
/*  User prompt builders                                                       */
/* -------------------------------------------------------------------------- */

/** Build the user message for a batch of fields. */
export function buildFieldMappingUser(
  fields: ScannedField[],
  resume: ResumeData,
): string {
  const slim = fields.map(slimField);
  return [
    'fields:',
    JSON.stringify(slim, null, 1),
    '',
    'resume:',
    JSON.stringify(resume, null, 1),
    '',
    'Return the mappings JSON now.',
  ].join('\n');
}

/** Build the user message for a single field (convenience / demo path). */
export function buildSingleFieldUser(
  field: ScannedField,
  resume: ResumeData,
): string {
  return buildFieldMappingUser([field], resume);
}

/** Trim a field to only the attributes the model needs, to keep tokens down. */
function slimField(f: ScannedField) {
  return {
    id: f.id,
    kind: f.kind,
    label: f.label,
    name: f.name,
    placeholder: f.placeholder,
    ariaLabel: f.ariaLabel,
    context: f.context,
    required: f.required,
    options: f.options,
    step: f.step,
  };
}
