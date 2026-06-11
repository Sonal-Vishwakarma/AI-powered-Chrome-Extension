/**
 * repeatableSections.ts
 * ---------------------------------------------------------------------------
 * Handles Workday's repeatable sections (assignment field type: "Repeatable
 * sections (multiple experiences)").
 *
 * Pages like Work Experience and Education let a candidate add multiple entries
 * via an "Add" / "Add Another" button. To fill N experiences we must first make
 * sure N section instances exist, clicking "Add" as needed and waiting for each
 * lazily-rendered block to mount, BEFORE scanning + mapping the page.
 *
 * Detection is heuristic (button text + automation-id keywords), never a fixed
 * selector, so it adapts to layout changes.
 */

import { deepQueryAll, delay, isVisible, visibleText, waitFor } from '@/utils/dom';
import { createLogger } from '@/utils/logger';
import type { WorkdayStep } from '@/utils/types';

const log = createLogger('autofill:repeatable');

export interface RepeatableConfig {
  /** Which step this applies to. */
  step: Extract<WorkdayStep, 'experience' | 'education'>;
  /** Regexes that identify the relevant "Add" button. */
  addButtonPatterns: RegExp[];
  /** Regexes that identify an existing section instance container. */
  sectionPatterns: RegExp[];
}

const CONFIGS: RepeatableConfig[] = [
  {
    step: 'experience',
    addButtonPatterns: [/add\s+(another\s+)?(work\s+)?experience/i, /add\s+employment/i, /^add$/i],
    sectionPatterns: [/workexperience-?\d/i, /experience-?section-?\d/i],
  },
  {
    step: 'education',
    addButtonPatterns: [/add\s+(another\s+)?education/i, /add\s+school/i, /add\s+degree/i, /^add$/i],
    sectionPatterns: [/education-?\d/i, /education-?section-?\d/i],
  },
];

/** Count the existing repeatable section instances for a step. */
export function countSections(config: RepeatableConfig): number {
  const blocks = deepQueryAll<HTMLElement>('[data-automation-id]').filter((el) => {
    const id = el.getAttribute('data-automation-id') ?? '';
    return config.sectionPatterns.some((p) => p.test(id)) && isVisible(el);
  });
  // Fall back to counting "Delete"/"Remove" controls, one per existing entry.
  if (blocks.length === 0) {
    const removers = deepQueryAll<HTMLElement>('button, [role="button"]').filter((b) =>
      /remove|delete/i.test(visibleText(b)),
    );
    return removers.filter(isVisible).length;
  }
  return blocks.length;
}

/** Find the "Add (another)" button for a step, if present. */
export function findAddButton(config: RepeatableConfig): HTMLElement | null {
  const buttons = deepQueryAll<HTMLElement>('button, [role="button"], a[role="button"]');
  for (const b of buttons) {
    if (!isVisible(b)) continue;
    const text = `${visibleText(b)} ${b.getAttribute('aria-label') ?? ''} ${b.getAttribute('data-automation-id') ?? ''}`;
    if (config.addButtonPatterns.some((p) => p.test(text))) return b;
  }
  return null;
}

/**
 * Ensure at least `needed` section instances exist for the given step by
 * clicking the "Add" button until the count matches (bounded, so a missing/
 * mislabelled button can't loop forever). Returns how many instances exist after.
 */
export async function ensureSections(
  step: WorkdayStep,
  needed: number,
): Promise<number> {
  const config = CONFIGS.find((c) => c.step === step);
  if (!config || needed <= 0) return 0;

  let current = countSections(config);
  log.info(`"${step}": ${current} section(s) present, ${needed} needed`);

  // Safety cap: never add more than 12, and never more than `needed`.
  const target = Math.min(needed, 12);
  let guard = 0;
  while (current < target && guard < target + 2) {
    guard++;
    const addBtn = findAddButton(config);
    if (!addBtn) {
      log.warn(`No "Add" button found for "${step}" — stopping at ${current}.`);
      break;
    }

    const before = current;
    clickAdd(addBtn);

    // Wait for a new section to render before clicking again.
    const grew = await waitFor(
      () => (countSections(config) > before ? countSections(config) : null),
      { timeout: 4000 },
    );
    current = grew ?? countSections(config);
    if (current <= before) {
      log.warn(`Section count did not grow for "${step}" — stopping.`);
      break;
    }
    await delay(200);
  }

  log.info(`"${step}": ${current} section(s) after ensureSections`);
  return current;
}

function clickAdd(el: HTMLElement): void {
  el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
  el.click();
}

/** Convenience: how many entries does the resume imply for a step? */
export function neededForStep(
  step: WorkdayStep,
  counts: { experience: number; education: number },
): number {
  if (step === 'experience') return counts.experience;
  if (step === 'education') return counts.education;
  return 0;
}
