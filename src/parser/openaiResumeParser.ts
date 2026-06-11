/**
 * openaiResumeParser.ts
 * ---------------------------------------------------------------------------
 * Turns the raw text of a resume into a strict, typed JSON object using the
 * OpenAI Chat Completions API.
 *
 * This is the "send text to OpenAI → return structured JSON" half of the Resume
 * Parser module. It is intentionally context-agnostic: it receives the API key
 * and model as arguments instead of reading them from storage, so it can run
 * inside the background service worker (where the key actually lives) without
 * leaking the secret into the popup or a content script.
 *
 * Reuses the shared OpenAI fetch wrapper (retry / backoff / timeout / JSON mode)
 * and the auditable prompt templates.
 */

import { chat, parseJson, type LlmProvider } from '@/ai/openaiClient';
import {
  RESUME_EXTRACTION_SYSTEM,
  buildResumeExtractionUser,
} from '@/ai/prompts';
import { createLogger } from '@/utils/logger';
import {
  EMPTY_RESUME,
  ok,
  type CertificationEntry,
  type EducationEntry,
  type ResumeData,
  type Result,
  type WorkExperienceEntry,
} from '@/utils/types';

const log = createLogger('parser:openai');

/* -------------------------------------------------------------------------- */
/*  Public types                                                               */
/* -------------------------------------------------------------------------- */

/**
 * The structured resume shape returned by the parser. Re-exported here so a
 * consumer can import the whole resume-parsing contract from a single module.
 */
export type {
  ResumeData,
  EducationEntry,
  WorkExperienceEntry,
  CertificationEntry,
} from '@/utils/types';

export interface ResumeParseOptions {
  /** API key (`sk-…` for OpenAI, `gsk_…` for Groq). Supplied by background. */
  apiKey: string;
  /** Chat model id, e.g. "gpt-4o-mini" or "llama-3.3-70b-versatile". */
  model: string;
  /** LLM provider. Defaults to OpenAI. */
  provider?: LlmProvider;
  /** Sampling temperature. Extraction wants determinism; defaults to 0.1. */
  temperature?: number;
}

/* -------------------------------------------------------------------------- */
/*  Parser                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Convert resume text into structured `ResumeData`.
 *
 * @returns `Result<ResumeData>` — `ok` with a fully-normalized object (every
 *          key present), or `err` with a human-readable message. Never throws.
 */
export async function parseResumeText(
  text: string,
  options: ResumeParseOptions,
): Promise<Result<ResumeData>> {
  const trimmed = text.trim();
  if (trimmed.length < 30) {
    return { ok: false, error: 'Resume text is too short to parse.' };
  }

  const completion = await chat({
    apiKey: options.apiKey,
    model: options.model,
    provider: options.provider,
    temperature: options.temperature ?? 0.1,
    json: true,
    messages: [
      { role: 'system', content: RESUME_EXTRACTION_SYSTEM },
      { role: 'user', content: buildResumeExtractionUser(trimmed) },
    ],
  });
  if (!completion.ok) return completion;

  const parsed = parseJson<Partial<ResumeData>>(completion.value);
  if (!parsed.ok) return parsed;

  const resume = normalizeResume(parsed.value);
  log.info('Resume structured', {
    name: `${resume.firstName} ${resume.lastName}`.trim() || '(unknown)',
    jobs: resume.workExperience.length,
    schools: resume.education.length,
    skills: resume.skills.length,
  });
  return ok(resume);
}

/**
 * Backwards-compatible alias. `src/ai/resumeToJson.ts` re-exports this so older
 * import paths keep working.
 */
export const resumeTextToJson = (
  text: string,
  apiKey: string,
  model: string,
): Promise<Result<ResumeData>> => parseResumeText(text, { apiKey, model });

/* -------------------------------------------------------------------------- */
/*  Normalization                                                              */
/* -------------------------------------------------------------------------- */

/**
 * Defensive merge that guarantees the returned object always matches the
 * `ResumeData` contract — every scalar is a trimmed string, every collection is
 * a well-typed array — even if the model omits or mistypes a key.
 */
export function normalizeResume(raw: Partial<ResumeData>): ResumeData {
  const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
  const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

  return {
    ...EMPTY_RESUME,
    firstName: str(raw.firstName),
    lastName: str(raw.lastName),
    email: str(raw.email),
    phone: str(raw.phone),
    location: str(raw.location),
    linkedin: str(raw.linkedin),
    github: str(raw.github),
    skills: arr<string>(raw.skills)
      .map(str)
      .filter(Boolean),
    education: arr<EducationEntry>(raw.education).map((e) => ({
      institution: str(e.institution),
      degree: str(e.degree),
      fieldOfStudy: str(e.fieldOfStudy),
      startDate: str(e.startDate),
      endDate: str(e.endDate),
      gpa: str(e.gpa),
      location: str(e.location),
    })),
    workExperience: arr<WorkExperienceEntry>(raw.workExperience).map((w) => ({
      company: str(w.company),
      title: str(w.title),
      location: str(w.location),
      startDate: str(w.startDate),
      endDate: str(w.endDate),
      current: Boolean(w.current),
      summary: str(w.summary),
      highlights: arr<string>(w.highlights).map(str).filter(Boolean),
    })),
    certifications: arr<CertificationEntry>(raw.certifications).map((c) => ({
      name: str(c.name),
      issuer: str(c.issuer),
      issueDate: str(c.issueDate),
      expirationDate: str(c.expirationDate),
      credentialId: str(c.credentialId),
    })),
  };
}
