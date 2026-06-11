/**
 * autofillEngine.ts
 * ---------------------------------------------------------------------------
 * Workday autofill engine.
 *
 * Applies a set of *approved* field mappings to the live DOM. It knows how to
 * fill every Workday control type and fires the exact event sequence frameworks
 * (React in Workday's case) need to register a change:
 *
 *        focus → input → change → blur
 *
 * Two load-bearing guarantees:
 *   1. PREVENT OVERWRITING — a control that already holds a value is preserved
 *      and skipped, unless `overwrite: true` is passed. Re-running autofill
 *      therefore never clobbers something the user already typed.
 *   2. NEVER SUBMITS — the engine only ever fills inputs. There is no code path
 *      that clicks Continue / Submit; advancing a step is always a manual user
 *      action.
 *
 * The only low-level dependency is `domEvents` for the React-safe native value
 * setter (setting `.value` directly is silently reverted by React's tracker).
 */

import {
  fire,
  fireInput,
  setNativeValue,
  simulateClick,
  simulateKey,
} from './domEvents';
import type { FieldRegistry } from '@/mapper/fieldScanner';
import { delay, isVisible, nextFrame, visibleText, waitFor } from '@/utils/dom';
import { createLogger } from '@/utils/logger';
import type { FieldKind, FieldMapping, ScannedField } from '@/utils/types';

const log = createLogger('autofill:engine');

/* -------------------------------------------------------------------------- */
/*  Types                                                                      */
/* -------------------------------------------------------------------------- */

export interface FillOptions {
  /** When false (default) controls that already hold a value are skipped. */
  overwrite?: boolean;
  /** Pause between fields (ms) so React commits and Workday keeps up. */
  pacingMs?: number;
  /** Briefly outline filled fields so the user can watch the form populate. */
  highlight?: boolean;
  /** Retry a failed field this many times before giving up. Default 1. */
  maxRetries?: number;
}

export type FillOutcome = 'filled' | 'skipped-existing' | 'skipped-empty' | 'failed';

export interface FillResult {
  fieldId: string;
  outcome: FillOutcome;
  reason?: string;
}

export interface FillSummary {
  attempted: number;
  filled: number;
  skipped: number;
  failed: number;
  results: FillResult[];
}

const DEFAULTS: Required<FillOptions> = {
  overwrite: false,
  pacingMs: 60,
  highlight: true,
  maxRetries: 1,
};

/* -------------------------------------------------------------------------- */
/*  Engine                                                                     */
/* -------------------------------------------------------------------------- */

export class AutofillEngine {
  constructor(private registry: FieldRegistry) {}

  /**
   * Fill only the approved, non-empty mappings. `fieldsById` supplies each
   * field's kind so the correct filler is dispatched. Returns a per-field
   * summary including which fields were preserved (already had a value).
   */
  async fill(
    mappings: FieldMapping[],
    fieldsById: Map<string, ScannedField>,
    options: FillOptions = {},
  ): Promise<FillSummary> {
    const opts = { ...DEFAULTS, ...options };
    const approved = mappings.filter(
      (m) => m.approved && m.suggestedValue !== '' && m.resumePath !== null,
    );

    const results: FillResult[] = [];

    for (const mapping of approved) {
      const field = fieldsById.get(mapping.fieldId);
      const el = this.registry.resolve(mapping.fieldId);

      if (!field || !el || !(el instanceof HTMLElement)) {
        results.push({
          fieldId: mapping.fieldId,
          outcome: 'failed',
          reason: 'Field no longer present on the page.',
        });
        continue;
      }

      // Guard: preserve anything the user (or a previous run) already filled.
      if (!opts.overwrite && hasExistingValue(el, field.kind)) {
        results.push({
          fieldId: mapping.fieldId,
          outcome: 'skipped-existing',
          reason: 'Field already has a value — preserved.',
        });
        continue;
      }

      // Attempt with retries — Workday controls sometimes aren't ready on the
      // first try (lazy combobox lists, mid-render inputs), so a second attempt
      // after a short wait meaningfully improves reliability.
      let ok = false;
      let lastError: string | undefined;
      for (let attempt = 0; attempt <= opts.maxRetries; attempt++) {
        try {
          scrollIntoView(el);
          await nextFrame();
          ok = await fillControl(el, field.kind, mapping.suggestedValue);
          if (ok) break;
          lastError = 'Setter could not apply the value.';
        } catch (error) {
          lastError = error instanceof Error ? error.message : String(error);
          log.warn(`Fill attempt ${attempt + 1} failed for ${mapping.fieldId}`, error);
        }
        if (attempt < opts.maxRetries) await delay(250); // settle before retry
      }

      if (opts.highlight) flash(el, ok ? 'success' : 'warn');
      results.push({
        fieldId: mapping.fieldId,
        outcome: ok ? 'filled' : 'failed',
        reason: ok ? undefined : lastError,
      });
      await delay(opts.pacingMs);
    }

    const summary: FillSummary = {
      attempted: approved.length,
      filled: results.filter((r) => r.outcome === 'filled').length,
      skipped: results.filter((r) => r.outcome.startsWith('skipped')).length,
      failed: results.filter((r) => r.outcome === 'failed').length,
      results,
    };
    log.info(
      `Autofill: ${summary.filled} filled, ${summary.skipped} preserved, ${summary.failed} failed`,
    );
    return summary;
  }
}

/* -------------------------------------------------------------------------- */
/*  Dispatcher                                                                 */
/* -------------------------------------------------------------------------- */

/** Route a value to the right filler for the control kind. */
export async function fillControl(
  el: HTMLElement,
  kind: FieldKind,
  value: string,
): Promise<boolean> {
  switch (kind) {
    case 'text':
    case 'email':
    case 'tel':
    case 'url':
    case 'number':
    case 'textarea':
      return fillTextInput(el, value);

    case 'date':
      return fillDateField(el, value);

    case 'select':
      if (el instanceof HTMLSelectElement) return fillSelect(el, value);
      return fillCombobox(el, value); // Workday custom dropdown

    case 'radio':
      return fillRadioGroup(el, value);

    case 'checkbox':
      return fillCheckbox(el, value);

    case 'file':
      // Browsers forbid programmatic file selection; draw attention instead.
      if (isVisible(el)) el.focus();
      return false;

    default:
      return false;
  }
}

/* -------------------------------------------------------------------------- */
/*  Per-type fillers — each fires input → change → blur                        */
/* -------------------------------------------------------------------------- */

/** Text / email / tel / url / number / textarea. */
export function fillTextInput(el: HTMLElement, value: string): boolean {
  if (!(el instanceof HTMLInputElement) && !(el instanceof HTMLTextAreaElement)) {
    return false;
  }
  el.focus();
  fire(el, 'focus');
  setNativeValue(el, value); // React-safe assignment
  fireInput(el); // input event
  fire(el, 'change'); // change event
  el.blur();
  fire(el, 'blur'); // blur event
  return el.value === value;
}

/**
 * Native <select>. Matches by option value first, then visible label, so the
 * AI can supply either.
 */
export function fillSelect(el: HTMLSelectElement, value: string): boolean {
  const norm = (s: string) => s.trim().toLowerCase();
  const target =
    Array.from(el.options).find((o) => o.value === value) ??
    Array.from(el.options).find((o) => norm(o.text) === norm(value));
  if (!target) return false;

  el.focus();
  setNativeValue(el, target.value);
  fire(el, 'input');
  fire(el, 'change');
  el.blur();
  fire(el, 'blur');
  return el.value === target.value;
}

/**
 * Workday custom combobox / listbox: open it, wait for the lazily-rendered
 * option list, click the matching option, then blur.
 */
export async function fillCombobox(el: HTMLElement, value: string): Promise<boolean> {
  el.focus();
  simulateClick(el);
  simulateKey(el, 'ArrowDown');

  const listId = el.getAttribute('aria-controls') ?? el.getAttribute('aria-owns');
  const options = await waitFor(
    () => {
      const container = listId ? document.getElementById(listId) : document.body;
      const found = container?.querySelectorAll('[role="option"]');
      return found && found.length ? Array.from(found) : null;
    },
    { timeout: 3000 },
  );
  if (!options) {
    simulateKey(el, 'Escape');
    return false;
  }

  const wanted = value.trim().toLowerCase();
  const option = (options as Element[]).find((o) => {
    const text = visibleText(o).toLowerCase();
    const dataValue = (o.getAttribute('data-value') ?? '').toLowerCase();
    return text === wanted || dataValue === wanted || text.includes(wanted);
  });
  if (!(option instanceof HTMLElement)) {
    simulateKey(el, 'Escape');
    return false;
  }

  simulateClick(option);
  fire(el, 'change');
  el.blur();
  fire(el, 'blur');
  await delay(40);
  return true;
}

/** Radio group — select the member whose value/label matches. */
export function fillRadioGroup(el: HTMLElement, value: string): boolean {
  // Native radio group keyed by name.
  if (el instanceof HTMLInputElement && el.name) {
    const group = document.querySelectorAll<HTMLInputElement>(
      `input[type="radio"][name="${cssEscape(el.name)}"]`,
    );
    const norm = (s: string) => s.trim().toLowerCase();
    const target = Array.from(group).find(
      (r) => r.value === value || norm(controlLabel(r)) === norm(value),
    );
    if (!target) return false;
    target.focus();
    target.checked = true;
    fire(target, 'input');
    fire(target, 'change');
    simulateClick(target);
    fire(target, 'blur');
    return target.checked;
  }

  // ARIA radio (custom widget).
  simulateClick(el);
  fire(el, 'change');
  return el.getAttribute('aria-checked') === 'true';
}

/** Checkbox / switch — set to the desired boolean derived from the value. */
export function fillCheckbox(el: HTMLElement, value: string): boolean {
  const desired = isTruthy(value);

  if (el instanceof HTMLInputElement) {
    if (el.checked !== desired) {
      el.focus();
      el.checked = desired;
      fire(el, 'input');
      fire(el, 'change');
      simulateClick(el);
      fire(el, 'blur');
    }
    return el.checked === desired;
  }

  // ARIA checkbox / switch.
  const current = el.getAttribute('aria-checked') === 'true';
  if (current !== desired) {
    simulateClick(el);
    fire(el, 'change');
  }
  return el.getAttribute('aria-checked') === 'true' === desired;
}

/**
 * Date field. Native <input type="date|month"> needs an ISO value, so we coerce
 * the resume's looser dates (e.g. "2020-05", "May 2020") into the right mask.
 * Workday's custom (text-masked) date inputs are filled as plain text.
 */
export function fillDateField(el: HTMLElement, value: string): boolean {
  if (el instanceof HTMLInputElement && (el.type === 'date' || el.type === 'month')) {
    const iso = toIsoDate(value, el.type);
    if (!iso) return false;
    el.focus();
    setNativeValue(el, iso);
    fireInput(el);
    fire(el, 'change');
    el.blur();
    fire(el, 'blur');
    return el.value === iso;
  }
  // Custom masked text date input.
  return fillTextInput(el, value);
}

/* -------------------------------------------------------------------------- */
/*  Overwrite guard                                                            */
/* -------------------------------------------------------------------------- */

/** True if the control already holds a meaningful value worth preserving. */
export function hasExistingValue(el: HTMLElement, kind: FieldKind): boolean {
  switch (kind) {
    case 'text':
    case 'email':
    case 'tel':
    case 'url':
    case 'number':
    case 'textarea':
    case 'date':
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
        return el.value.trim() !== '';
      }
      return visibleText(el) !== '';

    case 'select':
      if (el instanceof HTMLSelectElement) {
        const opt = el.selectedOptions[0];
        // An empty value or a placeholder first option counts as "not set".
        return Boolean(opt && opt.value !== '' && !(el.selectedIndex === 0 && opt.value === ''));
      }
      // Custom combobox: does it already display a chosen value?
      return comboboxHasSelection(el);

    case 'radio':
      if (el instanceof HTMLInputElement && el.name) {
        const group = document.querySelectorAll<HTMLInputElement>(
          `input[type="radio"][name="${cssEscape(el.name)}"]`,
        );
        return Array.from(group).some((r) => r.checked);
      }
      return el.getAttribute('aria-checked') === 'true';

    case 'checkbox':
      if (el instanceof HTMLInputElement) return el.checked;
      return el.getAttribute('aria-checked') === 'true';

    default:
      return false;
  }
}

function comboboxHasSelection(el: HTMLElement): boolean {
  // A populated combobox usually shows its value as text, an input value, or a
  // removable "pill" with a delete button.
  if (el instanceof HTMLInputElement && el.value.trim() !== '') return true;
  if (el.querySelector('[data-automation-id="selectedItem"], [class*="selected" i]')) {
    return true;
  }
  const active = el.getAttribute('aria-activedescendant');
  return Boolean(active);
}

/* -------------------------------------------------------------------------- */
/*  Small helpers                                                              */
/* -------------------------------------------------------------------------- */

function isTruthy(value: string): boolean {
  return /^(true|yes|y|1|on|checked|x|✓)$/i.test(value.trim());
}

/** Coerce a fuzzy date string to "YYYY-MM-DD" (date) or "YYYY-MM" (month). */
function toIsoDate(value: string, type: 'date' | 'month'): string | null {
  const v = value.trim();
  // Already ISO-ish.
  const isoMonth = v.match(/^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?$/);
  if (isoMonth) {
    const [, y, m, d] = isoMonth;
    const mm = m.padStart(2, '0');
    return type === 'month' ? `${y}-${mm}` : `${y}-${mm}-${(d ?? '01').padStart(2, '0')}`;
  }
  // "May 2020" / "May 2020-05" style.
  const named = v.match(/([A-Za-z]{3,})\.?\s+(\d{4})/);
  if (named) {
    const month = MONTHS[named[1].slice(0, 3).toLowerCase()];
    if (month) {
      return type === 'month' ? `${named[2]}-${month}` : `${named[2]}-${month}-01`;
    }
  }
  // "MM/DD/YYYY".
  const slash = v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (slash) {
    const [, m, d, y] = slash;
    const mm = m.padStart(2, '0');
    return type === 'month' ? `${y}-${mm}` : `${y}-${mm}-${d.padStart(2, '0')}`;
  }
  return null;
}

const MONTHS: Record<string, string> = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
};

/** Visible label text for a single input (wrapping label / for / aria-label). */
function controlLabel(input: HTMLInputElement): string {
  const wrap = input.closest('label');
  if (wrap) {
    const clone = wrap.cloneNode(true) as HTMLElement;
    clone.querySelectorAll('input').forEach((n) => n.remove());
    const t = visibleText(clone);
    if (t) return t;
  }
  if (input.id) {
    const l = document.querySelector(`label[for="${cssEscape(input.id)}"]`);
    if (l) return visibleText(l);
  }
  return input.getAttribute('aria-label') ?? '';
}

function scrollIntoView(el: Element): void {
  el.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

function flash(el: Element, kind: 'success' | 'warn'): void {
  if (!(el instanceof HTMLElement)) return;
  const color = kind === 'success' ? '#16a34a' : '#d97706';
  const prev = el.style.boxShadow;
  el.style.transition = 'box-shadow 0.3s ease';
  el.style.boxShadow = `0 0 0 3px ${color}66`;
  window.setTimeout(() => {
    el.style.boxShadow = prev;
  }, 1200);
}

function cssEscape(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return value.replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`);
}
