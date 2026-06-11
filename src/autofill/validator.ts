/**
 * validator.ts
 * ---------------------------------------------------------------------------
 * Pre-submission input validation (assignment requirement: "Validate inputs
 * before submission").
 *
 * Two complementary checks, run against the live DOM:
 *   1. STRUCTURAL — required fields that are still empty, plus basic format
 *      sanity for emails / phones / urls we filled.
 *   2. NATIVE — Workday's own inline error messages and `aria-invalid` flags,
 *      which surface server/client validation we can't predict ourselves.
 *
 * The result is a list of issues, each marked `blocking` (must fix before a
 * sensible submit) or a softer `warning`. The review UI uses this to gate the
 * Submit Application button and show the user exactly what needs attention.
 */

import {
  deepQueryAll,
  isSensitiveAuthField,
  isVisible,
  resolveLabel,
  visibleText,
} from '@/utils/dom';
import { classifyField } from '@/mapper/fieldTypes';
import type { FieldKind } from '@/utils/types';

export interface ValidationIssue {
  fieldId?: string;
  label: string;
  message: string;
  severity: 'blocking' | 'warning';
  kind: 'required-empty' | 'bad-format' | 'native-error';
}

export interface ValidationReport {
  ok: boolean; // true when there are no blocking issues
  blocking: number;
  warnings: number;
  issues: ValidationIssue[];
}

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const URL_RE = /^(https?:\/\/)?[\w-]+(\.[\w-]+)+.*$/;
const PHONE_RE = /[\d][\d\s()+.-]{6,}/;

/** Validate the current page (or a subtree) and return a structured report. */
export function validatePage(root: ParentNode = document): ValidationReport {
  const issues: ValidationIssue[] = [
    ...checkRequiredAndFormats(root),
    ...checkNativeErrors(root),
  ];

  const blocking = issues.filter((i) => i.severity === 'blocking').length;
  const warnings = issues.filter((i) => i.severity === 'warning').length;
  return { ok: blocking === 0, blocking, warnings, issues };
}

/* -------------------------------------------------------------------------- */
/*  1. Required-but-empty + format sanity                                      */
/* -------------------------------------------------------------------------- */

function checkRequiredAndFormats(root: ParentNode): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const controls = deepQueryAll<HTMLElement>(
    'input:not([type="hidden"]), textarea, select, [role="combobox"], [role="radio"], [role="checkbox"]',
    root as Document,
  );

  const seenRequiredGroups = new Set<string>();

  for (const el of controls) {
    if (!isVisible(el) || isSensitiveAuthField(el)) continue;
    if (el.closest('[data-waf-overlay]')) continue;

    const required =
      el.hasAttribute('required') || el.getAttribute('aria-required') === 'true';
    const kind = classifyField(el);
    const value = readValue(el, kind);

    // Required & empty (group radios/checkboxes by name to avoid noise).
    if (required && !value) {
      if (
        (kind === 'radio' || kind === 'checkbox') &&
        el instanceof HTMLInputElement &&
        el.name
      ) {
        if (seenRequiredGroups.has(el.name)) continue;
        seenRequiredGroups.add(el.name);
        // A group is satisfied if any member is checked.
        if (groupHasSelection(el)) continue;
      }
      issues.push({
        label: resolveLabel(el) || 'Required field',
        message: 'Required field is empty.',
        severity: 'blocking',
        kind: 'required-empty',
      });
      continue;
    }

    // Format sanity for filled text-like fields.
    if (value) {
      const fmt = checkFormat(kind, el, value);
      if (fmt) {
        issues.push({
          label: resolveLabel(el) || kind,
          message: fmt,
          severity: 'warning',
          kind: 'bad-format',
        });
      }
    }
  }
  return issues;
}

function checkFormat(kind: FieldKind, el: HTMLElement, value: string): string | null {
  const hint = `${el.getAttribute('name') ?? ''} ${el.getAttribute('autocomplete') ?? ''} ${resolveLabel(el)}`.toLowerCase();

  if (kind === 'email' || /mail/.test(hint)) {
    return EMAIL_RE.test(value) ? null : 'Does not look like a valid email address.';
  }
  if (kind === 'url' || /linkedin|github|url|website/.test(hint)) {
    return URL_RE.test(value) ? null : 'Does not look like a valid URL.';
  }
  if (kind === 'tel' || /phone|mobile/.test(hint)) {
    return PHONE_RE.test(value) ? null : 'Does not look like a valid phone number.';
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/*  2. Workday-native inline errors                                            */
/* -------------------------------------------------------------------------- */

function checkNativeErrors(root: ParentNode): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  // aria-invalid controls.
  deepQueryAll<HTMLElement>('[aria-invalid="true"]', root as Document).forEach((el) => {
    if (!isVisible(el)) return;
    issues.push({
      label: resolveLabel(el) || 'Field',
      message: 'Marked invalid by the page.',
      severity: 'blocking',
      kind: 'native-error',
    });
  });

  // Visible error messages Workday renders.
  const errorNodes = deepQueryAll<HTMLElement>(
    '[data-automation-id*="error" i], [role="alert"], .css-error, [class*="error" i][aria-live]',
    root as Document,
  );
  for (const node of errorNodes) {
    if (!isVisible(node)) continue;
    const text = visibleText(node);
    if (!text || text.length > 200) continue;
    issues.push({
      label: 'Page error',
      message: text,
      severity: 'blocking',
      kind: 'native-error',
    });
  }

  return dedupe(issues);
}

/* -------------------------------------------------------------------------- */
/*  Helpers                                                                     */
/* -------------------------------------------------------------------------- */

function readValue(el: HTMLElement, kind: FieldKind): string {
  if (el instanceof HTMLInputElement) {
    if (el.type === 'checkbox' || el.type === 'radio') return el.checked ? el.value || 'on' : '';
    return el.value.trim();
  }
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
    return el.value.trim();
  }
  if (kind === 'checkbox' || kind === 'radio') {
    return el.getAttribute('aria-checked') === 'true' ? 'on' : '';
  }
  return visibleText(el);
}

function groupHasSelection(input: HTMLInputElement): boolean {
  if (!input.name) return input.checked;
  const group = deepQueryAll<HTMLInputElement>(
    `input[type="${input.type}"][name="${cssEscape(input.name)}"]`,
  );
  return group.some((r) => r.checked);
}

function dedupe(issues: ValidationIssue[]): ValidationIssue[] {
  const seen = new Set<string>();
  return issues.filter((i) => {
    const key = `${i.kind}:${i.label}:${i.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function cssEscape(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value);
  return value.replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`);
}
