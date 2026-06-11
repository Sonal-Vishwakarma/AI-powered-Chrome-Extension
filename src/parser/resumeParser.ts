/**
 * resumeParser.ts
 * ---------------------------------------------------------------------------
 * Entry point of the Resume Parser module.
 *
 * Responsibilities:
 *   1. Detect the uploaded file kind (PDF vs DOCX).
 *   2. Extract raw text — PDF via pdf.js, DOCX via mammoth (both run locally in
 *      the browser; the file is never uploaded anywhere).
 *   3. Normalize that text.
 *   4. Hand the text to a structuring step (OpenAI) and return typed JSON.
 *
 * Why structuring is injected:
 *   The OpenAI API key only ever lives in the background service worker. In the
 *   popup, `parseResume` is given a `structure` callback that messages the
 *   background to run `openaiResumeParser`. In the background (or a test) you can
 *   pass `structureWith(apiKey, model)` to call OpenAI directly. Either way this
 *   module never reads the key itself.
 */

import { extractPdfText } from './pdfParser';
import { extractDocxText } from './docxParser';
import { parseResumeText } from './openaiResumeParser';
import { err, ok, type ResumeData, type Result } from '@/utils/types';

/* -------------------------------------------------------------------------- */
/*  Types                                                                       */
/* -------------------------------------------------------------------------- */

export type ResumeFileKind = 'pdf' | 'docx';

/** A function that turns raw resume text into structured JSON. */
export type StructureFn = (text: string) => Promise<Result<ResumeData>>;

const MAX_BYTES = 8 * 1024 * 1024; // 8 MB upload guardrail

const PDF_TYPES = ['application/pdf'];
const DOCX_TYPES = [
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
];

/* -------------------------------------------------------------------------- */
/*  File-kind detection                                                         */
/* -------------------------------------------------------------------------- */

export function detectFileKind(file: File): ResumeFileKind | null {
  const name = file.name.toLowerCase();
  if (PDF_TYPES.includes(file.type) || name.endsWith('.pdf')) return 'pdf';
  if (DOCX_TYPES.includes(file.type) || name.endsWith('.docx')) return 'docx';
  return null;
}

/* -------------------------------------------------------------------------- */
/*  Step 1–3: extract raw text                                                  */
/* -------------------------------------------------------------------------- */

/** Extract and lightly clean text from a PDF or DOCX resume. Never throws. */
export async function extractResumeText(file: File): Promise<Result<string>> {
  if (file.size > MAX_BYTES) {
    return err('Resume is larger than 8 MB. Please upload a smaller file.');
  }

  const kind = detectFileKind(file);
  if (!kind) {
    return err('Unsupported file type. Please upload a PDF or DOCX resume.');
  }

  const extracted =
    kind === 'pdf' ? await extractPdfText(file) : await extractDocxText(file);
  if (!extracted.ok) return extracted;

  const cleaned = normalizeText(extracted.value);
  if (cleaned.length < 30) {
    return err(
      'Extracted text was too short to be a resume. The file may be image-based or corrupt.',
    );
  }
  return ok(cleaned);
}

/* -------------------------------------------------------------------------- */
/*  Step 4: full pipeline (extract → structure)                                 */
/* -------------------------------------------------------------------------- */

/**
 * Full resume → structured JSON pipeline. Extracts text, then runs the supplied
 * `structure` step. The two phases are returned distinctly so the UI can show
 * "extracting…" vs "structuring…" progress.
 */
export async function parseResume(
  file: File,
  structure: StructureFn,
): Promise<Result<ResumeData>> {
  const text = await extractResumeText(file);
  if (!text.ok) return text;
  return structure(text.value);
}

/**
 * Convenience structuring step that calls OpenAI directly. Use this in the
 * background worker (which holds the key); do NOT use it in the popup.
 *
 *   const resume = await parseResume(file, structureWith(apiKey, model));
 */
export function structureWith(apiKey: string, model: string): StructureFn {
  return (text: string) => parseResumeText(text, { apiKey, model });
}

/* -------------------------------------------------------------------------- */
/*  Helpers                                                                      */
/* -------------------------------------------------------------------------- */

/** Collapse excessive whitespace while preserving paragraph/line structure. */
function normalizeText(raw: string): string {
  return raw
    .replace(/ /g, ' ') // non-breaking spaces
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .trim();
}
