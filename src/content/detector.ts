/**
 * Workday page detector.
 *
 * The content script is injected on Workday host patterns, but not every page
 * on those hosts is a live application form (there are search pages, job
 * descriptions, landing pages, etc.). This module confirms we're actually on an
 * application surface before the extension does any work, and re-checks as the
 * SPA navigates.
 */

import { createLogger } from '@/utils/logger';

const log = createLogger('content:detector');

const WORKDAY_HOST = /(^|\.)(myworkdayjobs|myworkday)\.com$/i;

/** Cheap host check — does this look like a Workday tenant at all? */
export function isWorkdayHost(): boolean {
  return WORKDAY_HOST.test(location.hostname);
}

/**
 * Stronger check: is an application form actually present? Looks for Workday's
 * signature automation-id attributes and the presence of real form controls.
 * Used to decide whether to mount the overlay / enable autofill.
 */
export function isWorkdayApplication(): boolean {
  if (!isWorkdayHost()) return false;

  const automationSignals = document.querySelector(
    [
      '[data-automation-id="jobApplicationPage"]',
      '[data-automation-id="myInformationPage"]',
      '[data-automation-id="workExperience"]',
      '[data-automation-id="education"]',
      '[data-automation-id="quickApplyModal"]',
      '[data-automation-id="pageHeader"]',
      '[data-automation-id^="formField"]',
    ].join(','),
  );

  // Fallback: a meaningful number of fillable controls on a Workday host.
  const controlCount = document.querySelectorAll(
    'input:not([type="hidden"]), textarea, select, [role="combobox"]',
  ).length;

  const detected = Boolean(automationSignals) || controlCount >= 4;
  if (detected) log.debug('Workday application surface detected');
  return detected;
}
