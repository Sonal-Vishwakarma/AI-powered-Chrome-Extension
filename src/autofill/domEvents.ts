/**
 * Low-level DOM event simulation.
 *
 * The single hardest part of autofilling a React app: React tracks input values
 * through its own internal value tracker, so naively setting `el.value = x` is
 * silently reverted on the next render. The trick is to call the *native* value
 * setter from the element's prototype (which React's tracker is monkeypatched
 * over) and then dispatch a bubbling `input` event so React's onChange fires.
 *
 * This module exposes that pattern plus the standard input/change/blur sequence
 * the assignment requires.
 */

/** Set a value on an input/textarea so React (and Vue/Angular) observe it. */
export function setNativeValue(
  el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  value: string,
): void {
  const proto = Object.getPrototypeOf(el);
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
  const setter = descriptor?.set;

  // The element's own (React-patched) setter, if React wrapped it.
  const ownDescriptor = Object.getOwnPropertyDescriptor(el, 'value');
  const ownSetter = ownDescriptor?.set;

  if (setter && setter !== ownSetter) {
    setter.call(el, value);
  } else {
    // Fallback for plain elements.
    (el as { value: string }).value = value;
  }
}

/** Dispatch a trusted-looking event of the given type. */
export function fire(el: Element, type: string, init: EventInit = {}): void {
  const event = new Event(type, { bubbles: true, cancelable: true, ...init });
  el.dispatchEvent(event);
}

/** Dispatch the InputEvent React listens for on text controls. */
export function fireInput(el: Element): void {
  const event = new InputEvent('input', { bubbles: true, cancelable: true });
  el.dispatchEvent(event);
}

/**
 * The canonical fill sequence required by the assignment: focus → input →
 * change → blur. Keyboard events are added because some Workday widgets only
 * commit on keydown/keyup.
 */
export function fireFillSequence(el: HTMLElement): void {
  el.focus();
  fire(el, 'focus');
  fireInput(el);
  fire(el, 'change');
  el.blur();
  fire(el, 'blur');
}

/** Simulate a click that frameworks treat as user-initiated. */
export function simulateClick(el: HTMLElement): void {
  el.dispatchEvent(
    new MouseEvent('mousedown', { bubbles: true, cancelable: true }),
  );
  el.dispatchEvent(
    new MouseEvent('mouseup', { bubbles: true, cancelable: true }),
  );
  el.click();
}

/** Simulate typing one key (used to open/commit Workday combobox widgets). */
export function simulateKey(el: HTMLElement, key: string): void {
  const opts = { bubbles: true, cancelable: true, key } as KeyboardEventInit;
  el.dispatchEvent(new KeyboardEvent('keydown', opts));
  el.dispatchEvent(new KeyboardEvent('keypress', opts));
  el.dispatchEvent(new KeyboardEvent('keyup', opts));
}
