/**
 * fieldMapper.ts
 * ---------------------------------------------------------------------------
 * AI semantic field-mapping engine.
 *
 * Given a candidate's resume JSON and one or more scanned form fields, it asks
 * OpenAI to decide — by MEANING, not by hardcoded labels — the best resume value
 * for each field, with a confidence score, ranked fallback suggestions, and a
 * category that distinguishes direct copies, derived values, custom Workday
 * screening questions, and genuinely unknown fields.
 *
 * Single-field example (the contract this engine satisfies):
 *   resume = { firstName: "Rahul", skills: ["React","Node"] }
 *   field  = { label: "Given Name", placeholder: "Enter your first name" }
 *   ->  { matchedField: "firstName", value: "Rahul", confidence: 0.98, ... }
 *
 * Safety: every model result is validated against the field's REAL options, so a
 * hallucinated dropdown value can never reach the DOM; file inputs are never
 * filled; and nothing is invented beyond what the resume contains.
 */

import { chat, parseJson, type LlmProvider } from './openaiClient';
import {
  FIELD_MAPPING_SYSTEM,
  buildFieldMappingUser,
} from './mappingPrompt';
import { heuristicMapFields, heuristicMatch } from './heuristicMapper';
import { createLogger } from '@/utils/logger';
import {
  err,
  ok,
  type FieldMapping,
  type FieldOption,
  type ResumeData,
  type Result,
  type ScannedField,
} from '@/utils/types';

const log = createLogger('ai:fieldMapper');

/** Fields are mapped in batches to bound latency and token cost on large pages. */
const BATCH_SIZE = 18;

/* -------------------------------------------------------------------------- */
/*  Public types                                                               */
/* -------------------------------------------------------------------------- */

export type MappingCategory =
  | 'direct' // value copied straight from a resume field
  | 'derived' // value composed/reformatted from resume data
  | 'custom-question' // Workday screening question answered from resume context
  | 'unknown'; // no sensible mapping

/** A single candidate fill — the shape of both the top pick and each fallback. */
export interface MappingCandidate {
  /** Dotted resume path (e.g. "firstName", "workExperience.0.company") or null. */
  matchedField: string | null;
  /** Literal text to fill. For choice fields, an exact option value. */
  value: string;
  /** For choice fields, the human label of the chosen option; else === value. */
  valueLabel: string;
  /** 0..1 confidence that this candidate is correct. */
  confidence: number;
  /** Short justification (surfaced in the review UI). */
  reason: string;
}

/** The full mapping result for one field: best pick + fallbacks + metadata. */
export interface FieldMapResult extends MappingCandidate {
  fieldId: string;
  category: MappingCategory;
  /** Ranked fallback suggestions (best-next first). */
  alternatives: MappingCandidate[];
  /** True when a human should look before this is filled. */
  needsReview: boolean;
}

export interface MapOptions {
  apiKey: string;
  model: string;
  provider?: LlmProvider;
  temperature?: number;
  /** At/above this confidence a "direct" mapping is considered review-clean. */
  confidenceThreshold?: number;
}

/* -------------------------------------------------------------------------- */
/*  Raw model output shape (pre-validation)                                    */
/* -------------------------------------------------------------------------- */

interface RawCandidate {
  matchedField: string | null;
  value: string;
  confidence: number;
  reason: string;
}
interface RawMapping extends RawCandidate {
  fieldId: string;
  valueLabel?: string;
  category?: MappingCategory;
  alternatives?: RawCandidate[];
}

/* -------------------------------------------------------------------------- */
/*  Engine — single field                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Map ONE field. Accepts a loose descriptor so callers don't need a full
 * ScannedField (the demo `{ label, placeholder }` works). Returns the
 * example-shaped result with confidence + fallback suggestions.
 */
export async function mapField(
  field: Partial<ScannedField> & { id?: string },
  resume: ResumeData,
  options: MapOptions,
): Promise<Result<FieldMapResult>> {
  const normalized = normalizeField(field, 0);
  const batch = await mapFields([normalized], resume, options);
  if (!batch.ok) return batch;
  const result = batch.value[0];
  return result ? ok(result) : err('Model returned no mapping for the field.');
}

/* -------------------------------------------------------------------------- */
/*  Engine — batch                                                             */
/* -------------------------------------------------------------------------- */

/**
 * Map MANY fields. One model call per batch; results validated and guaranteed
 * to contain exactly one entry per input field (missing ones become "unknown").
 */
export async function mapFields(
  fields: ScannedField[],
  resume: ResumeData,
  options: MapOptions,
): Promise<Result<FieldMapResult[]>> {
  if (fields.length === 0) return ok([]);
  const threshold = options.confidenceThreshold ?? 0.85;

  // No API key → degrade gracefully to the heuristic layer so the obvious fields
  // still map instead of the extension doing nothing.
  if (!options.apiKey) {
    log.info('No API key configured — using heuristic-only mapping.');
    return ok(heuristicMapFields(fields, resume));
  }

  const batches = chunk(fields, BATCH_SIZE);
  const all: FieldMapResult[] = [];

  for (let i = 0; i < batches.length; i++) {
    const batch = batches[i];
    log.debug(`Mapping batch ${i + 1}/${batches.length} (${batch.length} fields)`);

    const completion = await chat({
      apiKey: options.apiKey,
      model: options.model,
      provider: options.provider,
      temperature: options.temperature ?? 0.1,
      json: true,
      messages: [
        { role: 'system', content: FIELD_MAPPING_SYSTEM },
        { role: 'user', content: buildFieldMappingUser(batch, resume) },
      ],
    });

    // AI failed (network / quota / parse) → fall back to heuristics for this
    // batch rather than aborting the whole mapping.
    if (!completion.ok) {
      log.warn(`AI batch failed (${completion.error}); falling back to heuristics.`);
      all.push(...heuristicMapFields(batch, resume));
      continue;
    }
    const parsed = parseJson<{ mappings: RawMapping[] }>(completion.value);
    if (!parsed.ok) {
      log.warn('AI returned invalid JSON; falling back to heuristics for batch.');
      all.push(...heuristicMapFields(batch, resume));
      continue;
    }

    const validated = validateBatch(parsed.value.mappings ?? [], batch, threshold);
    // Reinforce weak/empty AI results with the heuristic layer.
    all.push(...mergeHeuristics(validated, batch, resume));
  }

  // Guarantee one result per field even if the model dropped some.
  const seen = new Set(all.map((m) => m.fieldId));
  for (const f of fields) {
    if (!seen.has(f.id)) all.push(unknownResult(f.id, 'Model returned no mapping.'));
  }

  log.info(`Mapped ${all.length} field(s)`);
  return ok(all);
}

/* -------------------------------------------------------------------------- */
/*  Validation — the safety net between the model and the DOM                   */
/* -------------------------------------------------------------------------- */

function validateBatch(
  raw: RawMapping[],
  batch: ScannedField[],
  threshold: number,
): FieldMapResult[] {
  const byId = new Map(batch.map((f) => [f.id, f]));
  const out: FieldMapResult[] = [];

  for (const m of raw) {
    const field = byId.get(m.fieldId);
    if (!field) continue; // ignore anything not in this batch

    // File uploads are never auto-filled.
    if (field.kind === 'file') {
      out.push(unknownResult(field.id, 'File uploads must be attached manually.'));
      continue;
    }

    let matchedField = m.matchedField ?? null;
    let value = asString(m.value);
    let valueLabel = asString(m.valueLabel) || value;
    let confidence = clamp01(Number(m.confidence));
    let category: MappingCategory = m.category ?? inferCategory(matchedField, value);

    // Choice fields: snap to a real option, or drop the mapping.
    if (field.options && field.options.length) {
      const snapped = snapToOption(field.options, value, valueLabel);
      if (snapped) {
        value = snapped.value;
        valueLabel = snapped.label;
      } else {
        matchedField = null;
        value = '';
        valueLabel = '';
        category = 'unknown';
        confidence = Math.min(confidence, 0.3);
      }
    }

    const alternatives = (m.alternatives ?? [])
      .slice(0, 3)
      .map((a) => validateCandidate(a, field))
      .filter((a): a is MappingCandidate => a !== null);

    const isClean =
      category === 'direct' &&
      value !== '' &&
      matchedField !== null &&
      confidence >= threshold;

    out.push({
      fieldId: field.id,
      matchedField,
      value,
      valueLabel,
      confidence,
      category,
      reason: asString(m.reason).slice(0, 160),
      alternatives,
      needsReview: !isClean,
    });
  }

  return out;
}

/**
 * Reinforce AI results with the heuristic layer. For any field the AI left
 * empty / unknown / low-confidence, if a deterministic heuristic produces a
 * value we adopt it (and demote the AI's guess to an alternative). This is the
 * "AI + heuristics" semantic matching layer working together.
 */
function mergeHeuristics(
  results: FieldMapResult[],
  batch: ScannedField[],
  resume: ResumeData,
): FieldMapResult[] {
  const byId = new Map(batch.map((f) => [f.id, f]));

  return results.map((r) => {
    const aiIsWeak = r.matchedField === null || r.category === 'unknown' || r.confidence < 0.6;
    if (!aiIsWeak) return r;

    const field = byId.get(r.fieldId);
    if (!field) return r;

    const h = heuristicMatch(field, resume);
    if (!h || h.confidence <= r.confidence) return r;

    // Adopt the heuristic; keep the AI's non-empty guess as a fallback suggestion.
    const alternatives = [...r.alternatives];
    if (r.value) {
      alternatives.unshift({
        matchedField: r.matchedField,
        value: r.value,
        valueLabel: r.valueLabel,
        confidence: r.confidence,
        reason: r.reason || 'AI suggestion',
      });
    }
    return {
      ...r,
      matchedField: h.matchedField,
      value: h.value,
      valueLabel: h.valueLabel,
      confidence: h.confidence,
      category: 'direct' as const,
      reason: h.reason,
      alternatives: alternatives.slice(0, 3),
      needsReview: h.confidence < 0.85,
    };
  });
}

/** Validate a fallback candidate against the field's options. */
function validateCandidate(
  c: RawCandidate,
  field: ScannedField,
): MappingCandidate | null {
  let value = asString(c.value);
  let valueLabel = value;
  if (field.options && field.options.length) {
    const snapped = snapToOption(field.options, value, value);
    if (!snapped) return null;
    value = snapped.value;
    valueLabel = snapped.label;
  }
  if (!value && !c.matchedField) return null;
  return {
    matchedField: c.matchedField ?? null,
    value,
    valueLabel,
    confidence: clamp01(Number(c.confidence)),
    reason: asString(c.reason).slice(0, 160),
  };
}

/* -------------------------------------------------------------------------- */
/*  Adapter — rich results -> the project's FieldMapping model                  */
/* -------------------------------------------------------------------------- */

/**
 * Convert engine results into the `FieldMapping[]` the content script /
 * autofill engine consume. Only confident "direct" mappings are pre-approved;
 * derived values and custom-question answers always require explicit review.
 */
export function toFieldMappings(
  results: FieldMapResult[],
  threshold: number,
): FieldMapping[] {
  return results.map((r) => ({
    fieldId: r.fieldId,
    resumePath: r.matchedField,
    suggestedValue: r.value,
    suggestedLabel: r.valueLabel || r.value,
    confidence: r.confidence,
    reason: r.reason,
    approved:
      !r.needsReview &&
      r.category === 'direct' &&
      r.value !== '' &&
      r.matchedField !== null &&
      r.confidence >= threshold,
  }));
}

/* -------------------------------------------------------------------------- */
/*  Helpers                                                                     */
/* -------------------------------------------------------------------------- */

function snapToOption(
  options: FieldOption[],
  value: string,
  label: string,
): FieldOption | null {
  const norm = (s: string) => s.trim().toLowerCase();
  const v = norm(value);
  const l = norm(label);
  if (!v && !l) return null;
  return (
    options.find((o) => norm(o.value) === v) ??
    options.find((o) => norm(o.label) === l) ??
    options.find((o) => norm(o.label) === v) ??
    options.find((o) => v.length > 1 && norm(o.label).includes(v)) ??
    null
  );
}

function inferCategory(matchedField: string | null, value: string): MappingCategory {
  if (!matchedField && !value) return 'unknown';
  if (!matchedField && value) return 'custom-question';
  return 'direct';
}

function unknownResult(fieldId: string, reason: string): FieldMapResult {
  return {
    fieldId,
    matchedField: null,
    value: '',
    valueLabel: '',
    confidence: 0,
    category: 'unknown',
    reason,
    alternatives: [],
    needsReview: true,
  };
}

/** Coerce a loose descriptor into a ScannedField the prompt builder expects. */
function normalizeField(
  field: Partial<ScannedField> & { id?: string },
  index: number,
): ScannedField {
  return {
    id: field.id ?? `field-${index}`,
    kind: field.kind ?? 'text',
    label: field.label ?? '',
    name: field.name,
    placeholder: field.placeholder,
    ariaLabel: field.ariaLabel,
    autocomplete: field.autocomplete,
    context: field.context,
    required: field.required ?? false,
    options: field.options,
    currentValue: field.currentValue,
    step: field.step,
  };
}

function asString(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

function clamp01(n: number): number {
  if (Number.isNaN(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
