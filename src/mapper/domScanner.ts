/**
 * domScanner.ts
 * ---------------------------------------------------------------------------
 * Workday DOM scanner.
 *
 * Walks the live document and returns a descriptor for every *visible, fillable*
 * form control — text inputs, textareas, selects, radios, checkboxes and date
 * pickers (native and Workday's custom ARIA widgets).
 *
 * Workday is a React single-page app that renders fields lazily and re-renders
 * on every step, so the scanner also exposes a MutationObserver-based `observe`
 * mode: it watches for added nodes / attribute changes, debounces the noisy
 * React commit stream, and re-emits a fresh scan once the DOM settles.
 *
 * Reuses the shared DOM helpers (`isVisible`, `resolveLabel`) and the field
 * classifier so labelling/typing stays consistent with the rest of the pipeline.
 */

import {
  deepQueryAll,
  isSensitiveAuthField,
  isVisible,
  resolveLabel,
} from '@/utils/dom';
import { classifyField } from './fieldTypes';
import { createLogger } from '@/utils/logger';
import type { FieldKind } from '@/utils/types';

const log = createLogger('mapper:domScanner');

/* -------------------------------------------------------------------------- */
/*  Public type — exactly the requested shape (+ aria-label, which was asked    */
/*  to be extracted)                                                            */
/* -------------------------------------------------------------------------- */

export interface ScannedControl {
  /** Stable id assigned by the scanner and written back as `data-waf-id`. */
  id: string;
  /** Best-effort human label (label/for, wrapping label, aria, heading…). */
  label: string;
  /** Logical control type. */
  type: FieldKind;
  /** Whether the control is marked required (attribute or aria-required). */
  required: boolean;
  /** The placeholder text, or "" if none. */
  placeholder: string;
  /** The aria-label, or "" if none (extracted per requirements). */
  ariaLabel: string;
}

export interface ObserveOptions {
  /** Debounce window (ms) to coalesce React render bursts. Default 350. */
  debounceMs?: number;
  /** Root to scan/observe. Default `document`. */
  root?: ParentNode;
  /** Collapse radio/checkbox groups sharing a `name` to one entry. Default true. */
  groupChoices?: boolean;
}

/* -------------------------------------------------------------------------- */
/*  Selector — everything we consider a fillable control                       */
/* -------------------------------------------------------------------------- */

const CONTROL_SELECTOR = [
  // Native inputs (text, email, tel, url, number, date, month, radio, checkbox…),
  // excluding non-data buttons / hidden fields.
  'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"])',
  'textarea',
  'select',
  // Workday custom widgets (rendered as ARIA roles rather than native elements).
  '[role="combobox"]',
  '[role="listbox"]',
  '[role="radio"]',
  '[role="checkbox"]',
  '[role="switch"]',
  '[role="spinbutton"]',
  // Workday date pickers expose a data-automation-id we can target directly.
  '[data-automation-id*="date" i] input',
].join(',');

const ID_ATTR = 'data-waf-id';

/* -------------------------------------------------------------------------- */
/*  Scanner                                                                    */
/* -------------------------------------------------------------------------- */

export class DomScanner {
  private counter = 0;
  private observer: MutationObserver | null = null;
  private debounceTimer: number | null = null;

  /**
   * Scan the DOM once and return one descriptor per visible, fillable control.
   * Radio/checkbox groups sharing a `name` are collapsed to a single entry.
   */
  scan(root: ParentNode = document, groupChoices = true): ScannedControl[] {
    const controls: ScannedControl[] = [];
    const seenGroups = new Set<string>();

    // Pierce open shadow roots so web-component controls are also scanned.
    const nodes = deepQueryAll<HTMLElement>(CONTROL_SELECTOR, root as Document);
    for (const el of nodes) {
      if (!this.isScannable(el)) continue;

      const type = classifyField(el);
      if (type === 'unknown') continue;

      // Collapse radio/checkbox groups so a group is described once.
      if (
        groupChoices &&
        (type === 'radio' || type === 'checkbox') &&
        el instanceof HTMLInputElement &&
        el.name
      ) {
        const key = `${type}:${el.name}`;
        if (seenGroups.has(key)) continue;
        seenGroups.add(key);
      }

      controls.push(this.describe(el, type));
    }

    log.debug(`Scanned ${controls.length} control(s)`);
    return controls;
  }

  /**
   * Start observing for dynamically-rendered controls. `onChange` is called with
   * a fresh scan whenever the DOM settles after mutations (added nodes, removed
   * nodes, or attribute changes). Returns a disposer that stops observation.
   *
   * Emits once immediately so callers get the initial state without a race.
   */
  observe(
    onChange: (controls: ScannedControl[]) => void,
    options: ObserveOptions = {},
  ): () => void {
    const {
      debounceMs = 350,
      root = document,
      groupChoices = true,
    } = options;

    // Initial emit.
    onChange(this.scan(root, groupChoices));

    const target =
      root instanceof Document ? root.documentElement : (root as Element) ?? document.documentElement;

    this.observer = new MutationObserver(() => {
      if (this.debounceTimer !== null) window.clearTimeout(this.debounceTimer);
      this.debounceTimer = window.setTimeout(() => {
        onChange(this.scan(root, groupChoices));
      }, debounceMs);
    });

    this.observer.observe(target, {
      childList: true,
      subtree: true,
      attributes: true,
      // The attributes that flip a control's visibility / required / type in React.
      attributeFilter: [
        'required',
        'aria-required',
        'aria-hidden',
        'hidden',
        'disabled',
        'type',
        'style',
        'class',
        'data-automation-id',
      ],
    });

    log.info('MutationObserver attached — watching for dynamic fields');
    return () => this.disconnect();
  }

  /** Stop observing and clear any pending debounce. */
  disconnect(): void {
    this.observer?.disconnect();
    this.observer = null;
    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }

  /** Resolve a live element by the id this scanner assigned, or null. */
  resolve(id: string, root: ParentNode = document): HTMLElement | null {
    const el = root.querySelector<HTMLElement>(`[${ID_ATTR}="${cssEscape(id)}"]`);
    return el && el.isConnected ? el : null;
  }

  /* ----------------------------- internals ---------------------------- */

  private isScannable(el: HTMLElement): boolean {
    if (!isVisible(el)) return false;
    if (el.closest('[data-waf-overlay]')) return false; // ignore our own UI
    if ((el as HTMLInputElement).disabled) return false;
    if (isSensitiveAuthField(el)) return false; // never touch auth fields
    return true;
  }

  private describe(el: HTMLElement, type: FieldKind): ScannedControl {
    return {
      id: this.assignId(el),
      label: resolveLabel(el),
      type,
      required:
        el.hasAttribute('required') ||
        el.getAttribute('aria-required') === 'true',
      placeholder: el.getAttribute('placeholder') ?? '',
      ariaLabel: el.getAttribute('aria-label') ?? '',
    };
  }

  private assignId(el: HTMLElement): string {
    const existing = el.getAttribute(ID_ATTR);
    if (existing) return existing;
    const id = `waf-${this.counter++}`;
    el.setAttribute(ID_ATTR, id);
    return id;
  }
}

/** CSS.escape with a safe fallback. */
function cssEscape(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return value.replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`);
}

/** Convenience singleton for simple call sites. */
export const domScanner = new DomScanner();
