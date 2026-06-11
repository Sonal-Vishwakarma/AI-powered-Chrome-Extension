/**
 * Classification helpers that turn a raw DOM element into a FieldKind and
 * resolve the set of selectable options for choice controls.
 *
 * Workday renders most "selects" as custom button/listbox widgets rather than
 * native <select>, so detection has to understand both native and ARIA-based
 * patterns.
 */

import type { FieldKind, FieldOption } from '@/utils/types';
import { isVisible, visibleText } from '@/utils/dom';

/** Determine the logical kind of a control element. */
export function classifyField(el: Element): FieldKind {
  if (el instanceof HTMLTextAreaElement) return 'textarea';

  if (el instanceof HTMLSelectElement) return 'select';

  if (el instanceof HTMLInputElement) {
    switch (el.type) {
      case 'email':
        return 'email';
      case 'tel':
        return 'tel';
      case 'url':
        return 'url';
      case 'number':
        return 'number';
      case 'radio':
        return 'radio';
      case 'checkbox':
        return 'checkbox';
      case 'date':
      case 'month':
        return 'date';
      case 'file':
        return 'file';
      case 'text':
      case 'search':
      case '':
        return inferTextSubtype(el);
      default:
        return 'unknown';
    }
  }

  // ARIA / custom widgets (Workday "multiselect", "listbox", date pickers).
  const role = el.getAttribute('role');
  if (role === 'combobox' || role === 'listbox') return 'select';
  if (role === 'radio') return 'radio';
  if (role === 'checkbox' || role === 'switch') return 'checkbox';
  if (role === 'spinbutton') return 'number';

  // Workday date pickers expose data-automation-id="dateInput".
  const autoId = el.getAttribute('data-automation-id') ?? '';
  if (/date/i.test(autoId)) return 'date';

  return 'unknown';
}

/** Refine a generic text input by its hints (placeholder, name, inputmode). */
function inferTextSubtype(el: HTMLInputElement): FieldKind {
  const hint = `${el.name} ${el.placeholder} ${el.autocomplete} ${el.inputMode}`.toLowerCase();
  if (/mail/.test(hint)) return 'email';
  if (/phone|tel|mobile/.test(hint)) return 'tel';
  if (/url|http|linkedin|github|website/.test(hint)) return 'url';
  if (/date|mm\/dd|yyyy/.test(hint)) return 'date';
  return 'text';
}

/** Extract the available options for select / radio-group / listbox controls. */
export function extractOptions(el: Element, kind: FieldKind): FieldOption[] {
  if (kind === 'select' && el instanceof HTMLSelectElement) {
    return Array.from(el.options)
      .filter((o) => o.value !== '' || o.text.trim() !== '')
      .map((o) => ({ value: o.value, label: o.text.trim() }));
  }

  // ARIA listbox / combobox — options may be rendered lazily; capture what's
  // present now. The autofill engine re-opens the widget to select at fill time.
  const role = el.getAttribute('role');
  if (role === 'combobox' || role === 'listbox') {
    const listId = el.getAttribute('aria-controls') ?? el.getAttribute('aria-owns');
    const list = listId ? document.getElementById(listId) : el;
    const opts = list?.querySelectorAll('[role="option"]') ?? [];
    return Array.from(opts)
      .map((o) => {
        const label = visibleText(o);
        const value = o.getAttribute('data-value') ?? label;
        return { value, label };
      })
      .filter((o) => o.label);
  }

  return [];
}

/**
 * For a radio/checkbox, group siblings sharing the same `name` so the AI sees
 * the full choice set rather than one isolated button.
 */
export function extractRadioGroupOptions(input: HTMLInputElement): FieldOption[] {
  if (!input.name) {
    const label = labelForInput(input);
    return label ? [{ value: input.value || label, label }] : [];
  }
  const group = document.querySelectorAll<HTMLInputElement>(
    `input[type="${input.type}"][name="${CSS.escape(input.name)}"]`,
  );
  return Array.from(group)
    .filter(isVisible)
    .map((node) => ({
      value: node.value || labelForInput(node),
      label: labelForInput(node) || node.value,
    }))
    .filter((o) => o.label || o.value);
}

function labelForInput(input: HTMLInputElement): string {
  const wrap = input.closest('label');
  if (wrap) {
    const clone = wrap.cloneNode(true) as HTMLElement;
    clone.querySelectorAll('input').forEach((n) => n.remove());
    const t = visibleText(clone);
    if (t) return t;
  }
  if (input.id) {
    const l = document.querySelector(`label[for="${CSS.escape(input.id)}"]`);
    if (l) return visibleText(l);
  }
  return input.getAttribute('aria-label') ?? '';
}
