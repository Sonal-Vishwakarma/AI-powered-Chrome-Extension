/**
 * Workday navigator — keeps the extension in sync with Workday's single-page,
 * React-rendered, multi-step flow.
 *
 * Responsibilities:
 * - Watch for step changes (URL + DOM) and notify listeners so the content
 *   script can re-scan when the candidate advances to a new page.
 * - Debounce the noisy MutationObserver stream so we re-scan once per settled
 *   render rather than on every React commit.
 * - Locate (but DELIBERATELY never click) the "Save and Continue" / "Submit"
 *   buttons, so the UI can point the user at them without ever auto-submitting.
 */

import { detectStep } from './stepDetector';
import { findAdvanceButton as detectAdvanceButton } from './navigator';
import { delay } from '@/utils/dom';
import { createLogger } from '@/utils/logger';
import type { WorkdayStep } from '@/utils/types';

const log = createLogger('navigator');

type StepListener = (step: WorkdayStep, previous: WorkdayStep) => void;
type MutationListener = () => void;

export class WorkdayNavigator {
  private currentStep: WorkdayStep = 'unknown';
  private stepListeners = new Set<StepListener>();
  private mutationListeners = new Set<MutationListener>();
  private observer: MutationObserver | null = null;
  private debounceTimer: number | null = null;
  private started = false;

  get step(): WorkdayStep {
    return this.currentStep;
  }

  /** Begin observing the SPA. Idempotent. */
  start(): void {
    if (this.started) return;
    this.started = true;
    this.currentStep = detectStep();

    // React commits land in bursts; debounce so we react once per settled view.
    this.observer = new MutationObserver(() => this.onMutations());
    this.observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-automation-id', 'aria-hidden', 'class'],
    });

    // Workday changes the URL hash on step transitions without a navigation.
    window.addEventListener('hashchange', () => this.onMutations());
    window.addEventListener('popstate', () => this.onMutations());

    log.info(`Navigator started on step "${this.currentStep}"`);
  }

  stop(): void {
    this.observer?.disconnect();
    this.observer = null;
    this.started = false;
  }

  onStepChange(listener: StepListener): () => void {
    this.stepListeners.add(listener);
    return () => this.stepListeners.delete(listener);
  }

  /** Fires (debounced) whenever the DOM settles — used to catch delayed fields. */
  onSettled(listener: MutationListener): () => void {
    this.mutationListeners.add(listener);
    return () => this.mutationListeners.delete(listener);
  }

  /**
   * Find the primary advance button for the current step without clicking it.
   * Returns the element so the overlay can scroll to / highlight it. Delegates
   * to the navigation engine's classifier so there's one definition of "what is
   * a navigation button". Note this returns only NON-submit advance buttons —
   * submission always remains a manual user click, which is load-bearing.
   */
  findAdvanceButton(): HTMLElement | null {
    return detectAdvanceButton()?.el ?? null;
  }

  private onMutations(): void {
    if (this.debounceTimer !== null) window.clearTimeout(this.debounceTimer);
    this.debounceTimer = window.setTimeout(() => {
      void this.evaluate();
    }, 350);
  }

  private async evaluate(): Promise<void> {
    // Let any in-flight render finish before reading the DOM.
    await delay(50);
    const next = detectStep();

    if (next !== this.currentStep) {
      const prev = this.currentStep;
      this.currentStep = next;
      log.info(`Step changed: ${prev} → ${next}`);
      this.stepListeners.forEach((l) => l(next, prev));
    }

    this.mutationListeners.forEach((l) => l());
  }
}
