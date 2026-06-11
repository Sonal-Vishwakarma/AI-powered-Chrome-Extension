/**
 * DOM utilities shared by the scanner, autofill engine and navigator.
 *
 * These helpers are intentionally framework-agnostic and resilient to the
 * heavily-nested, dynamically-rendered markup Workday produces.
 */

/**
 * Query for elements matching `selector`, piercing OPEN shadow roots.
 *
 * Workday (and many design systems) render controls inside shadow DOM, where a
 * plain `document.querySelectorAll` cannot reach. This walks the tree, descends
 * into every element's `shadowRoot`, and collects matches from all of them.
 * Closed shadow roots are inherently inaccessible and are skipped.
 */
export function deepQueryAll<T extends Element = Element>(
  selector: string,
  root: Document | ShadowRoot | Element = document,
): T[] {
  const results: T[] = [];
  const seenRoots = new Set<Document | ShadowRoot | Element>();

  const visit = (node: Document | ShadowRoot | Element) => {
    if (seenRoots.has(node)) return;
    seenRoots.add(node);

    node.querySelectorAll<T>(selector).forEach((el) => results.push(el));

    // Descend into shadow roots of every element under this node.
    const scope = node instanceof Element ? node : (node as Document | ShadowRoot);
    scope.querySelectorAll('*').forEach((el) => {
      const sr = (el as Element & { shadowRoot: ShadowRoot | null }).shadowRoot;
      if (sr) visit(sr);
    });
  };

  visit(root);
  // De-dupe (an element can be reached twice via overlapping scopes).
  return Array.from(new Set(results));
}

/** The DocumentOrShadowRoot an element actually lives in (for scoped lookups). */
export function rootNodeOf(el: Element): Document | ShadowRoot {
  const root = el.getRootNode();
  return root instanceof ShadowRoot ? root : document;
}

/**
 * True if a control is part of an authentication / verification flow that the
 * extension must never autofill (assignment constraint: "must not bypass
 * authentication"). Covers passwords, OTP/2FA codes, and captchas, identified by
 * type and by name/id/automation-id keywords rather than fixed selectors.
 */
export function isSensitiveAuthField(el: Element): boolean {
  if (el instanceof HTMLInputElement && el.type === 'password') return true;

  const autocomplete = (el.getAttribute('autocomplete') ?? '').toLowerCase();
  if (['current-password', 'new-password', 'one-time-code'].includes(autocomplete)) {
    return true;
  }

  const hint = [
    el.getAttribute('name'),
    el.getAttribute('id'),
    el.getAttribute('data-automation-id'),
    el.getAttribute('aria-label'),
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  return /pass\s*word|passwd|\botp\b|one[-\s]?time|verification\s*code|2fa|mfa|captcha|security\s*code/.test(
    hint,
  );
}

/** True if an element is actually rendered and interactable (not display:none). */
export function isVisible(el: Element): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.hidden) return false;
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden') return false;
  if (style.opacity === '0') return false;
  const rect = el.getBoundingClientRect();
  // A control collapsed to 0x0 is treated as not visible.
  return rect.width > 0 && rect.height > 0;
}

/** Collect the trimmed visible text of an element, ignoring nested controls. */
export function visibleText(el: Element | null | undefined): string {
  if (!el) return '';
  return (el.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * Resolve the best human label for a form control without relying on a single
 * strategy. Tries, in order: associated <label for>, wrapping <label>,
 * aria-labelledby, aria-label, the nearest preceding heading/legend, and
 * finally placeholder. This is fed to the AI as *context*, never as a hard rule.
 */
export function resolveLabel(el: HTMLElement): string {
  // Scope id-based lookups to the element's own root so they work inside an
  // open shadow root (where document-level getElementById would miss).
  const root = rootNodeOf(el);

  const id = el.getAttribute('id');
  if (id) {
    const forLabel = root.querySelector<HTMLLabelElement>(
      `label[for="${cssEscape(id)}"]`,
    );
    if (forLabel) return visibleText(forLabel);
  }

  const wrapping = el.closest('label');
  if (wrapping) {
    // Strip the control's own text out of the wrapping label text.
    const clone = wrapping.cloneNode(true) as HTMLElement;
    clone.querySelectorAll('input,select,textarea,button').forEach((n) => n.remove());
    const text = visibleText(clone);
    if (text) return text;
  }

  const labelledBy = el.getAttribute('aria-labelledby');
  if (labelledBy) {
    const text = labelledBy
      .split(/\s+/)
      .map((ref) => visibleText(root.getElementById(ref)))
      .filter(Boolean)
      .join(' ');
    if (text) return text;
  }

  const ariaLabel = el.getAttribute('aria-label');
  if (ariaLabel) return ariaLabel.trim();

  // Workday frequently wraps a field + its label in a labelled group.
  const group = el.closest('[data-automation-id]');
  if (group) {
    const legend = group.querySelector('legend, label, [id$="-label"]');
    const text = visibleText(legend);
    if (text) return text;
  }

  const placeholder = el.getAttribute('placeholder');
  if (placeholder) return placeholder.trim();

  return '';
}

/**
 * Gather extra surrounding context — section headings, helper text, legends —
 * to help the model disambiguate ambiguous fields (e.g. multiple "From" dates).
 */
export function gatherContext(el: HTMLElement): string {
  const parts: string[] = [];

  const fieldset = el.closest('fieldset');
  const legend = fieldset?.querySelector('legend');
  if (legend) parts.push(visibleText(legend));

  // Nearest preceding section heading.
  const section = el.closest('section, [role="group"], [data-automation-id]');
  const heading = section?.querySelector('h1, h2, h3, h4, [role="heading"]');
  if (heading) parts.push(visibleText(heading));

  // aria-describedby helper text.
  const describedBy = el.getAttribute('aria-describedby');
  if (describedBy) {
    describedBy.split(/\s+/).forEach((ref) => {
      parts.push(visibleText(document.getElementById(ref)));
    });
  }

  return Array.from(new Set(parts.filter(Boolean))).join(' • ').slice(0, 400);
}

/** CSS.escape with a safe fallback for older engines. */
export function cssEscape(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return value.replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`);
}

/** Promise that resolves after the next animation frame (lets React flush). */
export function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

/** Promise-based delay. */
export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Wait for a DOM condition to become true, polling on mutation + interval.
 * Used by the navigator to wait for delayed, React-rendered controls.
 */
export function waitFor<T>(
  predicate: () => T | null | undefined,
  { timeout = 8000, interval = 150 }: { timeout?: number; interval?: number } = {},
): Promise<T | null> {
  return new Promise((resolve) => {
    const start = Date.now();
    const immediate = predicate();
    if (immediate) return resolve(immediate);

    const observer = new MutationObserver(() => {
      const result = predicate();
      if (result) {
        cleanup();
        resolve(result);
      }
    });
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
    });

    const timer = window.setInterval(() => {
      const result = predicate();
      if (result) {
        cleanup();
        resolve(result);
      } else if (Date.now() - start > timeout) {
        cleanup();
        resolve(null);
      }
    }, interval);

    function cleanup() {
      observer.disconnect();
      window.clearInterval(timer);
    }
  });
}
