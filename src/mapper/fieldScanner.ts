/**
 * Field scanner — walks the live DOM, builds serializable ScannedField
 * descriptors for every visible, fillable control, and keeps an in-memory
 * registry mapping each stable id back to its live Element.
 *
 * The registry never crosses the message boundary; only the descriptors do.
 * When the autofill engine needs to fill field "waf-12" it asks the registry
 * for the element. This keeps the content script as the single owner of DOM
 * references and keeps messages JSON-serializable.
 */

import {
  classifyField,
  extractOptions,
  extractRadioGroupOptions,
} from './fieldTypes';
import {
  deepQueryAll,
  gatherContext,
  isSensitiveAuthField,
  isVisible,
  resolveLabel,
} from '@/utils/dom';
import { createLogger } from '@/utils/logger';
import type { FieldKind, ScannedField, WorkdayStep } from '@/utils/types';

const log = createLogger('mapper:scanner');

const DATA_ID_ATTR = 'data-waf-id';
const FILLABLE_SELECTOR = [
  'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"])',
  'textarea',
  'select',
  '[role="combobox"]',
  '[role="listbox"]',
  '[role="radio"]',
  '[role="checkbox"]',
  '[role="switch"]',
  '[role="spinbutton"]',
].join(',');

export class FieldRegistry {
  private elements = new Map<string, Element>();
  private counter = 0;

  /** Resolve a live element previously scanned, or null if gone from the DOM. */
  resolve(id: string): Element | null {
    const el = this.elements.get(id);
    if (el && el.isConnected) return el;
    this.elements.delete(id);
    return null;
  }

  clear(): void {
    this.elements.clear();
    this.counter = 0;
  }

  /**
   * Scan the document (optionally a subtree) and return descriptors. Radio and
   * checkbox groups are collapsed to a single descriptor keyed off the first
   * member so the AI maps the group once.
   */
  scan(root: ParentNode = document, step: WorkdayStep = 'unknown'): ScannedField[] {
    const fields: ScannedField[] = [];
    const seenRadioGroups = new Set<string>();

    // Pierce open shadow roots so controls inside web components are found.
    const candidates = deepQueryAll<HTMLElement>(FILLABLE_SELECTOR, root as Document);
    for (const el of candidates) {
      if (!isVisible(el)) continue;
      if (isInsideExtensionUi(el)) continue;
      // Never scan (and therefore never autofill) authentication fields.
      if (isSensitiveAuthField(el)) continue;

      const kind = classifyField(el);
      if (kind === 'unknown') continue;

      // Collapse radio/checkbox groups by name to avoid duplicate descriptors.
      if (
        (kind === 'radio' || kind === 'checkbox') &&
        el instanceof HTMLInputElement &&
        el.name
      ) {
        const groupKey = `${kind}:${el.name}`;
        if (seenRadioGroups.has(groupKey)) continue;
        seenRadioGroups.add(groupKey);
      }

      const id = this.assignId(el);
      fields.push(this.describe(el, id, kind, step));
    }

    log.debug(`Scanned ${fields.length} fillable field(s) on step "${step}"`);
    return fields;
  }

  private assignId(el: Element): string {
    const existing = el.getAttribute(DATA_ID_ATTR);
    if (existing && this.elements.get(existing) === el) return existing;
    const id = `waf-${this.counter++}`;
    el.setAttribute(DATA_ID_ATTR, id);
    this.elements.set(id, el);
    return id;
  }

  private describe(
    el: HTMLElement,
    id: string,
    kind: FieldKind,
    step: WorkdayStep,
  ): ScannedField {
    const options =
      kind === 'radio' || kind === 'checkbox'
        ? el instanceof HTMLInputElement
          ? extractRadioGroupOptions(el)
          : extractOptions(el, kind)
        : extractOptions(el, kind);

    return {
      id,
      kind,
      label: resolveLabel(el),
      name: el.getAttribute('name') ?? undefined,
      placeholder: el.getAttribute('placeholder') ?? undefined,
      ariaLabel: el.getAttribute('aria-label') ?? undefined,
      autocomplete: el.getAttribute('autocomplete') ?? undefined,
      context: gatherContext(el),
      required:
        el.hasAttribute('required') ||
        el.getAttribute('aria-required') === 'true',
      options: options.length ? options : undefined,
      currentValue: readCurrentValue(el),
      step,
    };
  }
}

function readCurrentValue(el: HTMLElement): string | undefined {
  if (
    el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    el instanceof HTMLSelectElement
  ) {
    if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
      return el.checked ? el.value : undefined;
    }
    return el.value || undefined;
  }
  return el.getAttribute('aria-valuenow') ?? undefined;
}

/** Ignore controls inside our own injected overlay. */
function isInsideExtensionUi(el: Element): boolean {
  return Boolean(el.closest('[data-waf-overlay]'));
}
