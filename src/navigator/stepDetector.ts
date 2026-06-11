/**
 * Workday step detector.
 *
 * Workday is a single-page React app: the URL hash and visible headings change
 * as the candidate moves through Profile → Experience → Education → Questions →
 * Review, but the page never fully reloads. We infer the current step from a
 * combination of signals (URL, automation ids, visible headings, progress
 * indicators) and score them, rather than trusting any single brittle selector.
 */

import { visibleText } from '@/utils/dom';
import type { WorkdayStep } from '@/utils/types';

interface StepSignal {
  step: WorkdayStep;
  /** Regexes matched against URL + heading text. */
  patterns: RegExp[];
  /** Workday data-automation-id substrings that strongly imply this step. */
  automationIds?: string[];
}

// Ordered roughly by application flow. Multiple may match; we pick the highest
// score (see detectStep).
const SIGNALS: StepSignal[] = [
  {
    step: 'sign-in',
    patterns: [/sign\s?in/i, /log\s?in/i, /create\s+account/i, /password/i],
    automationIds: ['signInContent', 'createAccountModal'],
  },
  {
    step: 'my-information',
    patterns: [/my\s+information/i, /personal\s+information/i, /contact\s+info/i],
    automationIds: ['myInformationPage', 'contactInformation'],
  },
  {
    step: 'experience',
    patterns: [/work\s+experience/i, /employment/i, /^experience$/i],
    automationIds: ['workExperience', 'workExperienceSection'],
  },
  {
    step: 'education',
    patterns: [/education/i, /school/i, /university|college|degree/i],
    automationIds: ['education', 'educationSection'],
  },
  {
    step: 'application-questions',
    patterns: [
      /application\s+questions/i,
      /screening/i,
      /additional\s+questions/i,
      /questionnaire/i,
    ],
    automationIds: ['primaryQuestionnaire', 'questionnairePage'],
  },
  {
    step: 'voluntary-disclosures',
    patterns: [/voluntary\s+disclosures?/i, /diversity/i, /veteran|disability/i],
    automationIds: ['voluntaryDisclosures'],
  },
  {
    step: 'self-identify',
    patterns: [/self[-\s]?identif/i, /equal\s+employment/i, /demographic/i],
    automationIds: ['selfIdentificationPage'],
  },
  {
    step: 'profile',
    patterns: [/create\s+profile/i, /your\s+profile/i, /quick\s+apply/i, /my\s+experience/i],
    automationIds: ['quickApplyModal', 'profilePage', 'myExperiencePage'],
  },
  {
    step: 'review',
    patterns: [/review/i, /summary/i, /submit\s+application/i, /almost\s+done/i],
    automationIds: ['reviewPage', 'summaryPage'],
  },
];

export function detectStep(): WorkdayStep {
  const url = location.href.toLowerCase();
  const headings = collectHeadings();
  const automationIds = collectAutomationIds();

  let best: { step: WorkdayStep; score: number } = { step: 'unknown', score: 0 };

  for (const signal of SIGNALS) {
    let score = 0;

    for (const pattern of signal.patterns) {
      if (pattern.test(url)) score += 2;
      if (headings.some((h) => pattern.test(h))) score += 3;
    }
    for (const id of signal.automationIds ?? []) {
      if (automationIds.has(id.toLowerCase())) score += 4;
    }

    if (score > best.score) best = { step: signal.step, score };
  }

  return best.score >= 3 ? best.step : 'unknown';
}

/** True if a "Review"/"Submit" surface is currently shown. */
export function isReviewStep(): boolean {
  return detectStep() === 'review';
}

function collectHeadings(): string[] {
  const nodes = document.querySelectorAll(
    'h1, h2, h3, [role="heading"], [data-automation-id="pageHeader"], [data-automation-id$="Title"]',
  );
  return Array.from(nodes)
    .map((n) => visibleText(n))
    .filter(Boolean)
    .slice(0, 40);
}

function collectAutomationIds(): Set<string> {
  const ids = new Set<string>();
  document.querySelectorAll('[data-automation-id]').forEach((el) => {
    const id = el.getAttribute('data-automation-id');
    if (id) ids.add(id.toLowerCase());
  });
  return ids;
}
