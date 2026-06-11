/**
 * Centralized prompt templates.
 *
 * This file owns the resume-extraction prompt. The field-mapping prompt lives
 * beside its engine in [mappingPrompt.ts](src/ai/mappingPrompt.ts) and is
 * re-exported here so older import paths (`@/ai/prompts`) keep resolving.
 */

/* -------------------------------------------------------------------------- */
/*  1. Resume text  →  structured ResumeData                                   */
/* -------------------------------------------------------------------------- */

export const RESUME_EXTRACTION_SYSTEM = `You are an expert resume parser. You convert raw resume text into a strict JSON object.

Rules:
- Output ONLY a JSON object. No prose, no markdown.
- Use exactly this schema (omit nothing; use "" or [] when unknown):
{
  "firstName": string,
  "lastName": string,
  "email": string,
  "phone": string,
  "location": string,          // "City, State/Country"
  "linkedin": string,          // full URL if present
  "github": string,            // full URL if present
  "education": [
    { "institution": string, "degree": string, "fieldOfStudy": string,
      "startDate": string, "endDate": string, "gpa": string, "location": string }
  ],
  "workExperience": [
    { "company": string, "title": string, "location": string,
      "startDate": string, "endDate": string, "current": boolean,
      "summary": string, "highlights": string[] }
  ],
  "skills": string[],
  "certifications": [
    { "name": string, "issuer": string, "issueDate": string,
      "expirationDate": string, "credentialId": string }
  ]
}

Guidance:
- Normalize dates to "YYYY-MM" when possible; use "Present" for ongoing roles and set current:true.
- Split a combined full name into firstName / lastName as best you can.
- "summary" is a concise 1-2 sentence description of the role; "highlights" are the bullet achievements.
- Do not invent data. If a value is not present, leave it empty.`;

export function buildResumeExtractionUser(resumeText: string): string {
  return `Parse the following resume text into the JSON schema.\n\n---RESUME START---\n${resumeText}\n---RESUME END---`;
}

/* -------------------------------------------------------------------------- */
/*  2. Scanned fields + resume  →  semantic field mappings                     */
/* -------------------------------------------------------------------------- */

export {
  FIELD_MAPPING_SYSTEM,
  buildFieldMappingUser,
  buildSingleFieldUser,
} from './mappingPrompt';
