/**
 * @deprecated Canonical implementation moved to
 * `src/parser/openaiResumeParser.ts`. This thin re-export keeps existing import
 * paths working. Prefer importing `parseResumeText` from the parser module.
 */
export {
  resumeTextToJson,
  parseResumeText,
  normalizeResume,
} from '@/parser/openaiResumeParser';
