/**
 * navigator.ts
 * ---------------------------------------------------------------------------
 * Workday multi-step navigation engine.
 *
 * Detects and classifies the page's navigation buttons (Next / Continue / Save /
 * Review / Submit) and drives the application forward *safely*:
 *
 *   • Waits for React to finish rendering before reading or clicking anything.
 *   • Clicks only forward/advance buttons (Next, Continue, Save, Review).
 *   • Verifies the page actually changed, and RETRIES if it didn't load.
 *   • NEVER clicks Submit. A submit button is detected and returned to the
 *     caller so the UI can point the user at it — submission is always a manual
 *     human action.
 *
 * The passive step observer lives in
 * [workdayNavigator.ts](src/navigator/workdayNavigator.ts) and reuses the button
 * detection exported here, so there is a single source of truth for "what is a
 * navigation button".
 */

import { detectStep } from './stepDetector';
import { deepQueryAll, delay, isVisible, visibleText, waitFor } from '@/utils/dom';
import { createLogger } from '@/utils/logger';

const log = createLogger('navigator:engine');

/* -------------------------------------------------------------------------- */
/*  Types                                                                      */
/* -------------------------------------------------------------------------- */

export type NavButtonType = 'next' | 'continue' | 'save' | 'review' | 'submit' | 'unknown';

export interface NavButton {
  el: HTMLElement;
  type: NavButtonType;
  label: string;
  /** True ONLY for submit buttons. The engine refuses to click these. */
  isSubmit: boolean;
  disabled: boolean;
}

export interface NavigateResult {
  advanced: boolean;
  reason:
    | 'advanced' // page moved forward
    | 'submit-only' // only a Submit button remained — left for the user
    | 'no-button' // no navigation button found
    | 'no-change' // clicked but the page never changed (after retries)
    | 'disabled'; // the advance button is disabled (e.g. validation errors)
  fromStep: string;
  toStep: string;
  /** Present when a Submit button is the next action — for the UI to highlight. */
  submitButton?: NavButton;
  attempts: number;
}

export interface NavigateOptions {
  /** Max click+verify attempts if the page doesn't load. Default 3. */
  maxAttempts?: number;
  /** Quiet period (ms) with no DOM mutations that counts as "render done". */
  quietMs?: number;
  /** Overall timeout (ms) to wait for the page to settle per attempt. */
  settleTimeout?: number;
}

/* -------------------------------------------------------------------------- */
/*  Button detection & classification                                          */
/* -------------------------------------------------------------------------- */

const BUTTON_SELECTOR = 'button, [role="button"], a[role="button"], input[type="submit"]';

/** Priority when choosing the single primary forward button (highest first). */
const ADVANCE_PRIORITY: NavButtonType[] = ['continue', 'next', 'save', 'review'];

/** Classify a button purely by its visible text + automation hints. */
export function classifyButton(el: HTMLElement): NavButtonType {
  const text = `${visibleText(el)} ${el.getAttribute('aria-label') ?? ''} ${
    el.getAttribute('data-automation-id') ?? ''
  }`
    .toLowerCase()
    .trim();

  if (/\bsubmit\b/.test(text)) return 'submit';
  if (/\breview\b/.test(text)) return 'review';
  // "Save and Continue" / "Save & Continue" should advance, not be a bare save.
  if (/save\s*(?:and|&)?\s*continue/.test(text) || /\bcontinue\b/.test(text)) {
    return 'continue';
  }
  if (/\bnext\b/.test(text)) return 'next';
  if (/\bsave\b/.test(text)) return 'save';
  return 'unknown';
}

/** Detect and classify every visible navigation button on the page. */
export function detectNavButtons(root: ParentNode = document): NavButton[] {
  const out: NavButton[] = [];
  // Pierce open shadow roots so buttons inside web components are detected.
  const nodes = deepQueryAll<HTMLElement>(BUTTON_SELECTOR, root as Document);

  for (const el of nodes) {
    if (!isVisible(el)) continue;
    if (el.closest('[data-waf-overlay]')) continue; // ignore our own UI

    const type = classifyButton(el);
    if (type === 'unknown') continue;

    out.push({
      el,
      type,
      label: visibleText(el) || el.getAttribute('aria-label') || type,
      isSubmit: type === 'submit',
      disabled: isDisabled(el),
    });
  }
  return out;
}

/** The best forward (non-submit) button, or null. */
export function findAdvanceButton(root: ParentNode = document): NavButton | null {
  const buttons = detectNavButtons(root);
  for (const type of ADVANCE_PRIORITY) {
    const match = buttons.find((b) => b.type === type && !b.isSubmit);
    if (match) return match;
  }
  return null;
}

/** The submit button, if present (only ever highlighted — never clicked). */
export function findSubmitButton(root: ParentNode = document): NavButton | null {
  return detectNavButtons(root).find((b) => b.isSubmit) ?? null;
}

/* -------------------------------------------------------------------------- */
/*  Navigation engine                                                          */
/* -------------------------------------------------------------------------- */

export class WorkdayNavigationEngine {
  /**
   * Advance to the next step safely.
   *
   * Returns without clicking anything if the only remaining action is Submit
   * (`reason: 'submit-only'`) — the caller should surface `submitButton` to the
   * user. Otherwise it clicks the forward button, waits for React to render, and
   * retries up to `maxAttempts` if the page hasn't changed.
   */
  async navigateForward(options: NavigateOptions = {}): Promise<NavigateResult> {
    const { maxAttempts = 3, quietMs = 400, settleTimeout = 9000 } = options;

    await this.waitForReady();
    const fromStep = detectStep();
    const fromSignature = this.pageSignature();

    // Decide the action. Never act on a submit button.
    let advance = findAdvanceButton();
    const submit = findSubmitButton();

    if (!advance && submit) {
      log.info('Only a Submit button is present — leaving it for the user.');
      return {
        advanced: false,
        reason: 'submit-only',
        fromStep,
        toStep: fromStep,
        submitButton: submit,
        attempts: 0,
      };
    }
    if (!advance) {
      return { advanced: false, reason: 'no-button', fromStep, toStep: fromStep, attempts: 0 };
    }
    if (advance.disabled) {
      log.warn(`Advance button "${advance.label}" is disabled — not clicking.`);
      return { advanced: false, reason: 'disabled', fromStep, toStep: fromStep, attempts: 0 };
    }

    // Click + verify, retrying if the page hasn't loaded.
    let attempts = 0;
    for (; attempts < maxAttempts; attempts++) {
      log.info(`Navigating via "${advance.label}" (attempt ${attempts + 1}/${maxAttempts})`);
      this.safeClick(advance);

      await this.waitForRender({ quietMs, timeout: settleTimeout });

      const toStep = detectStep();
      const changed =
        this.pageSignature() !== fromSignature || toStep !== fromStep;

      if (changed) {
        log.info(`Advanced ${fromStep} → ${toStep}`);
        return { advanced: true, reason: 'advanced', fromStep, toStep, attempts: attempts + 1 };
      }

      // Page didn't change — re-resolve the button (DOM may have re-rendered)
      // and only retry if a fresh, enabled, non-submit advance button exists.
      const refreshed = findAdvanceButton();
      if (!refreshed || refreshed.disabled) break;
      advance = refreshed;
      await delay(300);
    }

    log.warn('Page did not change after navigation attempts.');
    return {
      advanced: false,
      reason: 'no-change',
      fromStep,
      toStep: detectStep(),
      attempts,
    };
  }

  /**
   * Click a specific navigation button — with a hard guard that refuses to click
   * a submit button. Returns true if the click was performed.
   */
  click(button: NavButton): boolean {
    if (button.isSubmit) {
      log.warn('Refusing to click a Submit button — submission must be manual.');
      return false;
    }
    if (button.disabled) return false;
    this.safeClick(button);
    return true;
  }

  /**
   * Wait until the page is interactive: at least one navigation button or form
   * control has rendered. Handles Workday's delayed/lazy React mounts.
   */
  async waitForReady(timeout = 10000): Promise<boolean> {
    const ready = await waitFor(
      () => {
        const hasButton = detectNavButtons().length > 0;
        const hasField = document.querySelector(
          'input:not([type="hidden"]), textarea, select, [role="combobox"]',
        );
        return hasButton || hasField ? true : null;
      },
      { timeout },
    );
    return ready === true;
  }

  /**
   * Wait for React to finish rendering by watching for a "quiet" period — a
   * stretch of `quietMs` with no DOM mutations — bounded by `timeout`. This is
   * more reliable than a fixed sleep because Workday's render time varies.
   */
  waitForRender({
    quietMs = 400,
    timeout = 9000,
  }: { quietMs?: number; timeout?: number } = {}): Promise<void> {
    return new Promise((resolve) => {
      const start = Date.now();
      let quietTimer = window.setTimeout(finish, quietMs);

      const observer = new MutationObserver(() => {
        window.clearTimeout(quietTimer);
        if (Date.now() - start > timeout) return finish();
        quietTimer = window.setTimeout(finish, quietMs);
      });

      observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
      });

      // Hard cap so we always resolve even if the page never goes quiet.
      const hardCap = window.setTimeout(finish, timeout);

      function finish() {
        observer.disconnect();
        window.clearTimeout(quietTimer);
        window.clearTimeout(hardCap);
        resolve();
      }
    });
  }

  /* ----------------------------- internals ---------------------------- */

  /** Dispatch a user-like click sequence the framework treats as genuine. */
  private safeClick(button: NavButton): void {
    const el = button.el;
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
    el.click();
  }

  /** A cheap fingerprint of the current view to detect navigation. */
  private pageSignature(): string {
    const heading = visibleText(
      document.querySelector('h1, h2, [role="heading"], [data-automation-id="pageHeader"]'),
    );
    const buttonLabels = detectNavButtons()
      .map((b) => b.type)
      .join(',');
    return `${location.pathname}${location.hash}|${heading}|${buttonLabels}`;
  }
}

/* -------------------------------------------------------------------------- */
/*  Helpers                                                                     */
/* -------------------------------------------------------------------------- */

function isDisabled(el: HTMLElement): boolean {
  if ((el as HTMLButtonElement).disabled) return true;
  if (el.getAttribute('aria-disabled') === 'true') return true;
  if (el.getAttribute('disabled') !== null) return true;
  return false;
}

/** Convenience singleton. */
export const workdayNavigationEngine = new WorkdayNavigationEngine();
