/**
 * Content script entry point — the on-page orchestrator.
 *
 * Wires together every page-side module:
 *   detector   → confirm we're on a real Workday application
 *   navigator  → track multi-step flow + delayed React renders
 *   mapper     → scan fields, ask background (AI) to map them
 *   overlay    → show the mandatory review screen
 *   autofill   → apply only user-approved values, never submit
 *
 * It also handles messages from the popup (SCAN_PAGE / START_AUTOFILL /
 * APPLY_MAPPINGS) so the user can drive the flow from either surface.
 */

import { isWorkdayApplication, isWorkdayHost } from './detector';
import { ReviewOverlay } from './reviewOverlay';
import { MappingEngine } from '@/mapper/mappingEngine';
import { AutofillEngine } from '@/autofill/autofillEngine';
import { validatePage } from '@/autofill/validator';
import { ensureSections } from '@/autofill/repeatableSections';
import { WorkdayNavigator } from '@/navigator/workdayNavigator';
import { WorkdayNavigationEngine, findSubmitButton } from '@/navigator/navigator';
import {
  onMessage,
  sendToBackground,
  type AutofillStatePayload,
} from '@/utils/messaging';
import { getResume, getSettings } from '@/utils/storage';
import { createLogger } from '@/utils/logger';
import { delay } from '@/utils/dom';
import {
  type FieldMapping,
  type ScannedField,
  type WorkdayStep,
} from '@/utils/types';

const log = createLogger('content');

class WorkdayAutofillController {
  private navigator = new WorkdayNavigator();
  private navEngine = new WorkdayNavigationEngine();
  private mapping = new MappingEngine();
  private autofill = new AutofillEngine(this.mapping.registry);
  private overlay: ReviewOverlay;
  private mappings: FieldMapping[] = [];
  private fieldsById = new Map<string, ScannedField>();
  private active = false;

  constructor() {
    this.overlay = new ReviewOverlay({
      onToggle: (id, approved) => this.setApproval(id, approved),
      onEdit: (id, value) => this.editValue(id, value),
      onFill: () => void this.applyApproved(),
      onRescan: () => void this.runScanAndMap(),
      onClose: () => this.overlay.unmount(),
    });
  }

  async init(): Promise<void> {
    if (!isWorkdayHost()) return;

    this.navigator.start();
    // Re-scan automatically when the candidate advances to a new step.
    this.navigator.onStepChange((step) => {
      log.info(`Detected new step: ${step}`);
      this.broadcast({ status: 'idle', step });
    });

    this.registerMessageHandlers();
    log.info('Content controller ready');
  }

  /* ----------------------------- Message API ---------------------------- */

  private registerMessageHandlers(): void {
    onMessage(async (message) => {
      switch (message.type) {
        case 'SCAN_PAGE': {
          const fields = await this.scanOnly();
          return { type: 'SCAN_PAGE_RESULT', result: { ok: true, value: fields } };
        }
        case 'START_AUTOFILL': {
          void this.runScanAndMap();
          return { type: 'GENERIC_OK', ok: true };
        }
        case 'APPLY_MAPPINGS': {
          this.mappings = message.mappings;
          await this.applyApproved();
          return { type: 'GENERIC_OK', ok: true };
        }
        case 'VALIDATE_PAGE': {
          return { type: 'VALIDATE_PAGE_RESULT', report: validatePage() };
        }
        case 'AUTOFILL_ALL_STEPS': {
          void this.runAllSteps();
          return { type: 'GENERIC_OK', ok: true };
        }
        case 'CONFIRM_SUBMIT': {
          const result = await this.confirmSubmit();
          return result.ok
            ? { type: 'GENERIC_OK', ok: true }
            : { type: 'GENERIC_ERROR', error: result.error };
        }
        default:
          return; // not for us
      }
    });
  }

  /* ------------------------------ Core flow ----------------------------- */

  private async scanOnly(): Promise<ScannedField[]> {
    await this.waitForApplication();
    const step = this.navigator.step;
    const fields = this.mapping.scan(document, step);
    this.indexFields(fields);
    return fields;
  }

  /** Full cycle: scan → AI map → render review overlay. Never fills directly. */
  async runScanAndMap(): Promise<void> {
    if (this.active) return;
    this.active = true;
    try {
      await this.waitForApplication();
      const settings = await getSettings();
      const step = this.navigator.step;

      // Constraint: never automate authentication. On sign-in screens we refuse
      // to scan or fill, and tell the user to log in manually.
      if (step === 'sign-in') {
        const msg = 'Sign-in detected — please log in manually. Autofill is disabled here.';
        this.broadcast({ status: 'ready', step, fieldsFound: 0, message: msg });
        this.overlay.setStatus(msg);
        return;
      }

      this.broadcast({ status: 'scanning', step });
      this.overlay.render([], new Map(), step);
      this.overlay.setStatus('Scanning fields…');

      await this.ensureRepeatableSections(step);
      const fields = this.mapping.scan(document, step);
      this.indexFields(fields);
      log.info(`Found ${fields.length} fields on step "${step}"`);

      if (fields.length === 0) {
        this.broadcast({ status: 'ready', step, fieldsFound: 0 });
        this.overlay.setStatus('No fillable fields found on this step.');
        return;
      }

      this.broadcast({ status: 'mapping', step, fieldsFound: fields.length });
      this.overlay.setStatus(`Asking AI to map ${fields.length} fields…`);

      const result = await this.mapping.mapCurrent();
      if (!result.ok) {
        this.broadcast({ status: 'error', step, message: result.error });
        this.overlay.setStatus(`Error: ${result.error}`);
        return;
      }

      this.mappings = result.value;
      if (settings.showOverlay) {
        this.overlay.render(this.mappings, this.fieldsById, step);
      }
      this.broadcast({
        status: 'ready',
        step,
        fieldsFound: fields.length,
        mappings: this.mappings,
        submitAvailable: Boolean(findSubmitButton()),
      });
      this.overlay.setStatus('Review the values, then click Fill.');
    } finally {
      this.active = false;
    }
  }

  /** Apply only approved mappings. Re-affirms: this NEVER submits the form. */
  private async applyApproved(): Promise<void> {
    const step = this.navigator.step;
    this.overlay.setStatus('Filling approved fields…');
    this.broadcast({ status: 'filling', step });

    const summary = await this.autofill.fill(this.mappings, this.fieldsById);

    const advance = this.navigator.findAdvanceButton();
    const hint = advance
      ? ` When ready, click "${(advance.textContent ?? 'Continue').trim()}" yourself.`
      : '';
    const preserved = summary.skipped ? ` ${summary.skipped} preserved.` : '';
    this.overlay.setStatus(
      `Filled ${summary.filled}/${summary.attempted}.${preserved}${hint} Nothing was submitted.`,
    );
    this.broadcast({
      status: 'done',
      step,
      message: `Filled ${summary.filled}/${summary.attempted} fields.${preserved} Review and submit manually.`,
      fillResults: summary.results.map((r) => ({
        fieldId: r.fieldId,
        outcome: r.outcome,
        reason: r.reason,
      })),
      submitAvailable: Boolean(findSubmitButton()),
    });
  }

  /**
   * Click the page's Submit button — ONLY reachable via the explicit
   * CONFIRM_SUBMIT message, which the popup sends only after the user passes the
   * confirmation modal. This is the single code path that may submit, and it is
   * always gated behind deliberate human confirmation.
   */
  private async confirmSubmit(): Promise<{ ok: true } | { ok: false; error: string }> {
    const step = this.navigator.step;

    // Defence in depth: validate one more time on the page itself before the
    // only submit click. Blocking validation errors abort the submission.
    const report = validatePage();
    if (!report.ok) {
      const error = `Cannot submit: ${report.blocking} required/invalid field(s) need attention.`;
      this.broadcast({ status: 'error', step, message: error });
      return { ok: false, error };
    }

    const submit = findSubmitButton();
    if (!submit) {
      const error = 'No Submit button was found on this page.';
      this.broadcast({ status: 'error', step, message: error });
      return { ok: false, error };
    }

    log.info(`User-confirmed submission via "${submit.label}"`);
    this.broadcast({ status: 'submitting', step, message: 'Submitting application…' });

    submit.el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    await delay(150);
    submit.el.click();

    this.broadcast({
      status: 'submitted',
      step,
      message: 'Submit clicked after your confirmation.',
    });
    return { ok: true };
  }

  /**
   * Fill and advance through the application step-by-step until a Submit/Review
   * surface is reached. Each step: scan → AI/heuristic map → fill approved →
   * validate → click the forward button (never Submit). Stops for the user at
   * the review step, on validation errors, or if navigation can't proceed.
   */
  private async runAllSteps(): Promise<void> {
    if (this.active) return;
    this.active = true;
    const MAX_STEPS = 10;
    try {
      for (let i = 0; i < MAX_STEPS; i++) {
        await this.waitForApplication();
        const step = this.navigator.step;

        if (step === 'sign-in') {
          this.broadcast({
            status: 'ready',
            step,
            message: 'Sign-in required — please log in manually, then continue.',
          });
          return;
        }

        // Scan + map + fill the current step.
        await this.ensureRepeatableSections(step);
        const fields = this.mapping.scan(document, step);
        this.indexFields(fields);
        if (fields.length > 0) {
          this.broadcast({ status: 'mapping', step, fieldsFound: fields.length });
          const mapped = await this.mapping.mapCurrent();
          if (mapped.ok) {
            this.mappings = mapped.value;
            // Auto mode: actually FILL every resume-mapped field (not only the
            // pre-approved high-confidence ones) before advancing — otherwise we
            // would click "Continue" on an unfilled section. The user still
            // reviews everything at the final step before any submit.
            const toFill = this.mappings.map((m) => ({
              ...m,
              approved: Boolean(m.suggestedValue && m.resumePath),
            }));
            this.broadcast({ status: 'filling', step, mappings: this.mappings });
            const summary = await this.autofill.fill(toFill, this.fieldsById);
            log.info(`Auto-filled ${summary.filled}/${summary.attempted} on "${step}"`);
          }
        }

        // Stop for explicit confirmation at the review / submit surface.
        if (step === 'review' || findSubmitButton()) {
          this.broadcast({
            status: 'ready',
            step,
            message: 'Reached the review step. Confirm to submit.',
            submitAvailable: Boolean(findSubmitButton()),
            mappings: this.mappings,
          });
          return;
        }

        // Validate before advancing; stop so the user can fix blocking issues.
        const report = validatePage();
        if (!report.ok) {
          this.broadcast({
            status: 'error',
            step,
            message: `Stopped at "${step}": ${report.blocking} field(s) need attention.`,
          });
          return;
        }

        // Advance to the next step (never clicks Submit).
        const nav = await this.navEngine.navigateForward();
        if (nav.reason === 'submit-only') {
          this.broadcast({
            status: 'ready',
            step: nav.toStep,
            message: 'Reached the final step. Confirm to submit.',
            submitAvailable: true,
            mappings: this.mappings,
          });
          return;
        }
        if (!nav.advanced) {
          this.broadcast({
            status: 'error',
            step,
            message: `Could not advance from "${step}" (${nav.reason}).`,
          });
          return;
        }
        await this.navEngine.waitForRender();
      }
      this.broadcast({ status: 'done', message: 'Reached the step limit. Continue manually.' });
    } finally {
      this.active = false;
    }
  }

  /* ----------------------------- Overlay edits -------------------------- */

  private setApproval(fieldId: string, approved: boolean): void {
    const m = this.mappings.find((x) => x.fieldId === fieldId);
    if (m) m.approved = approved;
  }

  private editValue(fieldId: string, value: string): void {
    const m = this.mappings.find((x) => x.fieldId === fieldId);
    if (!m) return;
    m.suggestedValue = value;
    m.suggestedLabel = value;
    // A manual edit implies intent to use the value.
    if (value.trim()) m.approved = true;
  }

  /* ------------------------------- Helpers ------------------------------ */

  private indexFields(fields: ScannedField[]): void {
    this.fieldsById = new Map(fields.map((f) => [f.id, f]));
  }

  /**
   * On Experience / Education steps, expand the repeatable sections so there are
   * enough instances to hold every resume entry before we scan and fill.
   */
  private async ensureRepeatableSections(step: WorkdayStep): Promise<void> {
    if (step !== 'experience' && step !== 'education') return;
    const resume = await getResume();
    if (!resume) return;
    const needed =
      step === 'experience' ? resume.workExperience.length : resume.education.length;
    if (needed > 1) {
      this.overlay.setStatus(`Preparing ${needed} ${step} section(s)…`);
      await ensureSections(step, needed);
    }
  }

  /** Wait until the application surface is actually rendered (delayed React). */
  private async waitForApplication(): Promise<void> {
    for (let i = 0; i < 20; i++) {
      if (isWorkdayApplication()) return;
      await delay(250);
    }
    log.warn('Proceeding without strong application signal (timed out waiting).');
  }

  private broadcast(payload: AutofillStatePayload): void {
    void this.sendState(payload);
  }

  private async sendState(payload: AutofillStatePayload): Promise<void> {
    try {
      await sendToBackground({ type: 'AUTOFILL_STATE', payload });
    } catch {
      // Popup may be closed; state broadcasts are best-effort.
    }
  }
}

// Bootstrap once per frame.
const controller = new WorkdayAutofillController();
void controller.init();
