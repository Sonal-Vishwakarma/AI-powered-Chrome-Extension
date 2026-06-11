/**
 * Typed message bus for cross-context communication.
 *
 * Chrome's runtime messaging is untyped by default. We wrap it in a discriminated
 * union so every sender/handler shares the same contract and TypeScript catches
 * mismatches at compile time. All AI calls flow popup/content → background,
 * because the service worker is the only context that holds the API key and
 * centralizes rate limiting / error handling.
 */

import type {
  AiProvider,
  ExtensionSettings,
  FieldMapping,
  ResumeData,
  Result,
  ScannedField,
} from './types';
import type { ValidationReport } from '@/autofill/validator';

/* ----------------------------- Request messages --------------------------- */

export type WafMessage =
  /** Popup → background: parse extracted resume text into structured JSON. */
  | { type: 'PARSE_RESUME'; text: string }
  /** Content/popup → background: map scanned fields to resume values via AI. */
  | { type: 'MAP_FIELDS'; fields: ScannedField[]; resume: ResumeData }
  /** Popup → background: validate that an API key works. */
  | { type: 'VALIDATE_KEY'; apiKey: string; model: string; provider: AiProvider }
  /** Any → background: read current settings. */
  | { type: 'GET_SETTINGS' }
  /** Popup → background: persist settings. */
  | { type: 'SET_SETTINGS'; settings: Partial<ExtensionSettings> }
  /** Any → background: read stored resume. */
  | { type: 'GET_RESUME' }
  /** Popup → background: store resume. */
  | { type: 'SET_RESUME'; resume: ResumeData }
  /** Popup → background: remove the stored resume (keep key/settings). */
  | { type: 'CLEAR_RESUME' }
  /** Popup → background: wipe all data (resume + key + settings) to defaults. */
  | { type: 'RESET_ALL' }
  /** Popup → content (active tab): kick off a scan + map cycle. */
  | { type: 'START_AUTOFILL' }
  /** Popup → content: just scan and report what fields exist. */
  | { type: 'SCAN_PAGE' }
  /** Popup → content: apply approved mappings to the DOM. */
  | { type: 'APPLY_MAPPINGS'; mappings: FieldMapping[] }
  /** Popup → content: validate the current page before submission. */
  | { type: 'VALIDATE_PAGE' }
  /** Popup → content: fill + validate + advance through steps (never submits). */
  | { type: 'AUTOFILL_ALL_STEPS' }
  /**
   * Popup → content: the user has EXPLICITLY confirmed submission in the review
   * UI. Only this message may cause the page's Submit button to be clicked.
   */
  | { type: 'CONFIRM_SUBMIT' }
  /** Content → popup (broadcast): mapping progress / state changes. */
  | { type: 'AUTOFILL_STATE'; payload: AutofillStatePayload };

/* ----------------------------- Response shapes ---------------------------- */

export interface FillResultLite {
  fieldId: string;
  outcome: 'filled' | 'skipped-existing' | 'skipped-empty' | 'failed';
  reason?: string;
}

export interface AutofillStatePayload {
  status:
    | 'idle'
    | 'scanning'
    | 'mapping'
    | 'ready'
    | 'filling'
    | 'done'
    | 'submitting'
    | 'submitted'
    | 'error';
  step?: string;
  fieldsFound?: number;
  mappings?: FieldMapping[];
  /** Per-field results after an autofill pass. */
  fillResults?: FillResultLite[];
  /** Whether a Submit button exists on the page (so the UI can enable submit). */
  submitAvailable?: boolean;
  message?: string;
}

export type WafResponse =
  | { type: 'PARSE_RESUME_RESULT'; result: Result<ResumeData> }
  | { type: 'MAP_FIELDS_RESULT'; result: Result<FieldMapping[]> }
  | { type: 'VALIDATE_KEY_RESULT'; result: Result<true> }
  | { type: 'GET_SETTINGS_RESULT'; settings: ExtensionSettings }
  | { type: 'SET_SETTINGS_RESULT'; settings: ExtensionSettings }
  | { type: 'GET_RESUME_RESULT'; resume: ResumeData | null }
  | { type: 'SET_RESUME_RESULT'; ok: true }
  | { type: 'SCAN_PAGE_RESULT'; result: Result<ScannedField[]> }
  | { type: 'VALIDATE_PAGE_RESULT'; report: ValidationReport }
  | { type: 'GENERIC_OK'; ok: true }
  | { type: 'GENERIC_ERROR'; error: string };

/* ------------------------------- Helpers ---------------------------------- */

/** Send a message to the background service worker and await a typed reply. */
export function sendToBackground(message: WafMessage): Promise<WafResponse> {
  return chrome.runtime.sendMessage(message);
}

/** Send a message to the content script of a specific tab. */
export function sendToTab(
  tabId: number,
  message: WafMessage,
): Promise<WafResponse> {
  return chrome.tabs.sendMessage(tabId, message);
}

/** Resolve the active tab in the current window. */
export async function getActiveTab(): Promise<chrome.tabs.Tab | undefined> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

/**
 * Register a handler that may respond asynchronously. Chrome requires the
 * listener to return `true` to keep the message channel open for an async
 * reply — this wrapper handles that boilerplate.
 */
export function onMessage(
  handler: (
    message: WafMessage,
    sender: chrome.runtime.MessageSender,
  ) => Promise<WafResponse | void> | WafResponse | void,
): void {
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    Promise.resolve(handler(message as WafMessage, sender))
      .then((response) => {
        if (response) sendResponse(response);
      })
      .catch((error) => {
        sendResponse({
          type: 'GENERIC_ERROR',
          error: error instanceof Error ? error.message : String(error),
        } satisfies WafResponse);
      });
    return true; // keep channel open for async sendResponse
  });
}
