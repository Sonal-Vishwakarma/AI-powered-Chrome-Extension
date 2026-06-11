/**
 * heuristicMapper.ts
 * ---------------------------------------------------------------------------
 * Deterministic, no-network heuristic field matcher — the "+ heuristics" half of
 * the assignment's "semantic matching layer (AI + heuristics)".
 *
 * It uses keyword/regex rules over a field's label, name, autocomplete and
 * placeholder to map the *obvious* fields (first/last name, email, phone,
 * location, LinkedIn, GitHub, etc.). It is used two ways by the engine:
 *
 *   1. As a FALLBACK — when the AI returns null/low-confidence for a field, or
 *      when the AI call fails entirely (e.g. no API key, network down), the
 *      extension still fills the easy fields instead of doing nothing.
 *   2. As a CROSS-CHECK — heuristic agreement can reinforce an AI mapping.
 *
 * Heuristics never touch choice fields' option validation (the engine does that)
 * and never guess sensitive or ambiguous fields.
 */

import type { FieldMapResult, MappingCandidate } from './fieldMapper';
import type { ResumeData, ScannedField } from '@/utils/types';

interface Rule {
  /** Resume path this rule targets. */
  path: keyof ResumeData | string;
  /** Patterns matched against the field's combined hint text. */
  patterns: RegExp[];
  /** autocomplete tokens that strongly imply this field. */
  autocomplete?: string[];
  /** If this matches the field hint, the rule is skipped (avoids false matches). */
  exclude?: RegExp;
  /** Produce the value to fill from the resume. */
  value: (r: ResumeData) => string;
}

/**
 * Sub-fields that share a keyword with a real field but must NOT be filled with
 * it (e.g. "Phone Extension" / "Phone Device Type" are not the phone number).
 * Per project scope, only the resume data fields are autofilled.
 */
const PHONE_EXCLUDE = /extension|\bext\b|device|country|\bcode\b|type|prefix/i;

// Ordered: more specific rules first (e.g. "first name" before generic "name").
const RULES: Rule[] = [
  {
    path: 'firstName',
    patterns: [/\b(first|given|fore)\s*name\b/, /\bfirstname\b/],
    autocomplete: ['given-name'],
    value: (r) => r.firstName,
  },
  {
    path: 'lastName',
    patterns: [/\b(last|family|sur)\s*name\b/, /\blastname\b/, /\bsurname\b/],
    autocomplete: ['family-name'],
    value: (r) => r.lastName,
  },
  {
    path: 'email',
    patterns: [/\be[-\s]?mail\b/],
    autocomplete: ['email'],
    value: (r) => r.email,
  },
  {
    path: 'phone',
    patterns: [/\bphone\b/, /\bmobile\b/, /\btelephone\b/, /\bcontact\s*number\b/],
    autocomplete: ['tel', 'tel-national'],
    // Don't fire on "Phone Extension", "Phone Device Type", "Country Phone Code".
    exclude: PHONE_EXCLUDE,
    value: (r) => r.phone,
  },
  {
    path: 'linkedin',
    patterns: [/linked\s*in/],
    value: (r) => r.linkedin,
  },
  {
    path: 'github',
    patterns: [/git\s*hub/],
    value: (r) => r.github,
  },
  {
    path: 'location',
    patterns: [
      /\bcurrent\s*location\b/,
      /\b(city|town)\b/,
      /\blocation\b/,
      /where\s+are\s+you\s+based/,
    ],
    autocomplete: ['address-level2'],
    value: (r) => r.location,
  },
  {
    path: 'fullName',
    patterns: [/\b(full|legal)\s*name\b/, /^name$/, /\byour\s+name\b/],
    autocomplete: ['name'],
    value: (r) => `${r.firstName} ${r.lastName}`.trim(),
  },
];

/** Combined, normalized hint text used for matching. */
function hintText(f: ScannedField): string {
  return [f.label, f.name, f.ariaLabel, f.placeholder, f.autocomplete, f.context]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

/**
 * Produce a heuristic candidate for a single field, or null if no rule applies
 * or the resume has no value for the matched path.
 */
export function heuristicMatch(
  field: ScannedField,
  resume: ResumeData,
): MappingCandidate | null {
  // Heuristics only handle free-text-ish fields; choice fields are left to the AI
  // + option validation, and files/unknowns are skipped.
  if (field.kind === 'file' || field.kind === 'unknown') return null;
  if (field.options && field.options.length) return null;

  const hint = hintText(field);
  const autocomplete = (field.autocomplete ?? '').toLowerCase();

  for (const rule of RULES) {
    // Skip sub-fields that share a keyword but aren't the real field
    // (e.g. "Phone Extension" must not get the phone number).
    if (rule.exclude && rule.exclude.test(hint)) continue;

    const matched =
      rule.patterns.some((p) => p.test(hint)) ||
      (rule.autocomplete?.includes(autocomplete) ?? false);
    if (!matched) continue;

    const value = rule.value(resume).trim();
    if (!value) return null; // rule applies but resume lacks the data

    // Strong match if autocomplete agrees, otherwise a solid label match.
    const confidence = rule.autocomplete?.includes(autocomplete) ? 0.9 : 0.78;
    return {
      matchedField: String(rule.path),
      value,
      valueLabel: value,
      confidence,
      reason: `Heuristic: matched "${rule.path}" by label/keyword.`,
    };
  }
  return null;
}

/**
 * Build full heuristic results for every field — used as a standalone fallback
 * when the AI is unavailable. Fields with no heuristic match come back as
 * unknown so the caller still gets one result per field.
 */
export function heuristicMapFields(
  fields: ScannedField[],
  resume: ResumeData,
): FieldMapResult[] {
  return fields.map((f) => {
    const match = heuristicMatch(f, resume);
    if (!match) {
      return {
        fieldId: f.id,
        matchedField: null,
        value: '',
        valueLabel: '',
        confidence: 0,
        category: 'unknown' as const,
        reason: 'No heuristic match.',
        alternatives: [],
        needsReview: true,
      };
    }
    return {
      fieldId: f.id,
      ...match,
      category: 'direct' as const,
      alternatives: [],
      // Heuristic fills still require review unless very confident.
      needsReview: match.confidence < 0.85,
    };
  });
}
