/**
 * semanticMapper.ts
 * ---------------------------------------------------------------------------
 * Thin adapter that exposes the field-mapping engine in the `FieldMapping[]`
 * shape the content script and autofill engine consume.
 *
 * The actual semantic reasoning, validation, fallback suggestions and
 * custom-question handling live in [fieldMapper.ts](src/ai/fieldMapper.ts).
 * This module exists so the background worker keeps a stable, narrow interface
 * (`mapFields(...) -> Result<FieldMapping[]>`) regardless of how the engine
 * evolves underneath.
 */

import {
  mapFields as engineMapFields,
  toFieldMappings,
} from './fieldMapper';
import type { LlmProvider } from './openaiClient';
import type {
  FieldMapping,
  ResumeData,
  Result,
  ScannedField,
} from '@/utils/types';

export async function mapFields(
  fields: ScannedField[],
  resume: ResumeData,
  apiKey: string,
  model: string,
  autoApproveThreshold: number,
  provider: LlmProvider = 'openai',
): Promise<Result<FieldMapping[]>> {
  const results = await engineMapFields(fields, resume, {
    apiKey,
    model,
    provider,
    confidenceThreshold: autoApproveThreshold,
  });
  if (!results.ok) return results;
  return { ok: true, value: toFieldMappings(results.value, autoApproveThreshold) };
}

// Re-export the engine's richer API for callers that want fallbacks/categories.
export { mapField, mapFields as mapFieldsDetailed } from './fieldMapper';
export type {
  FieldMapResult,
  MappingCandidate,
  MappingCategory,
} from './fieldMapper';
