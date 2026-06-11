/**
 * Background service worker — the privileged hub.
 *
 * This is the ONLY context that:
 *   - reads the OpenAI API key from storage and talks to api.openai.com
 *   - runs the resume-structuring and field-mapping model calls
 *   - persists settings and the parsed resume
 *
 * Content scripts and the popup never touch the key directly; they message the
 * worker, which keeps the secret in one auditable place and centralizes retry,
 * timeouts and error handling. It also relays AUTOFILL_STATE broadcasts so the
 * popup can reflect live progress from the page.
 */

import { parseResumeText } from '@/parser/openaiResumeParser';
import { heuristicParseResume } from '@/parser/heuristicResumeParser';
import { mapFields } from '@/ai/semanticMapper';
import { validateKey } from '@/ai/openaiClient';
import {
  clearResume,
  getResume,
  getSettings,
  resetAll,
  setResume,
  setSettings,
} from '@/utils/storage';
import { onMessage, type WafResponse } from '@/utils/messaging';
import { createLogger } from '@/utils/logger';

const log = createLogger('background');

log.info('Service worker booted');

onMessage(async (message): Promise<WafResponse | void> => {
  switch (message.type) {
    /* ----------------------------- Resume ----------------------------- */
    case 'PARSE_RESUME': {
      const settings = await getSettings();
      // No key → use the no-AI heuristic parser so the user is never blocked.
      if (!settings.openAiApiKey) {
        log.info('No API key — parsing resume with the heuristic fallback parser.');
        const resume = heuristicParseResume(message.text);
        await setResume(resume);
        return { type: 'PARSE_RESUME_RESULT', result: { ok: true, value: resume } };
      }

      // With a key, try the AI parser; if it fails (401, quota, network) fall
      // back to the heuristic parser rather than failing the whole upload.
      const result = await parseResumeText(message.text, {
        apiKey: settings.openAiApiKey,
        model: settings.model,
        provider: settings.provider,
      });
      if (result.ok) {
        await setResume(result.value);
        return { type: 'PARSE_RESUME_RESULT', result };
      }

      log.warn(`AI resume parse failed (${result.error}); using heuristic fallback.`);
      const fallback = heuristicParseResume(message.text);
      await setResume(fallback);
      return { type: 'PARSE_RESUME_RESULT', result: { ok: true, value: fallback } };
    }

    /* ------------------------- Field mapping -------------------------- */
    case 'MAP_FIELDS': {
      const settings = await getSettings();
      // No key is allowed here: the mapper degrades to its heuristic layer so
      // obvious fields still map. AI just makes it smarter.
      const result = await mapFields(
        message.fields,
        message.resume,
        settings.openAiApiKey,
        settings.model,
        settings.autoApproveThreshold,
        settings.provider,
      );
      return { type: 'MAP_FIELDS_RESULT', result };
    }

    /* ----------------------------- Key -------------------------------- */
    case 'VALIDATE_KEY': {
      const result = await validateKey(message.apiKey, message.model, message.provider);
      return { type: 'VALIDATE_KEY_RESULT', result };
    }

    /* --------------------------- Settings ----------------------------- */
    case 'GET_SETTINGS': {
      return { type: 'GET_SETTINGS_RESULT', settings: await getSettings() };
    }
    case 'SET_SETTINGS': {
      const settings = await setSettings(message.settings);
      return { type: 'SET_SETTINGS_RESULT', settings };
    }

    /* ---------------------------- Resume IO --------------------------- */
    case 'GET_RESUME': {
      return { type: 'GET_RESUME_RESULT', resume: await getResume() };
    }
    case 'SET_RESUME': {
      await setResume(message.resume);
      return { type: 'SET_RESUME_RESULT', ok: true };
    }
    case 'CLEAR_RESUME': {
      await clearResume();
      return { type: 'GENERIC_OK', ok: true };
    }
    case 'RESET_ALL': {
      const settings = await resetAll();
      log.info('All stored data reset to defaults.');
      return { type: 'SET_SETTINGS_RESULT', settings };
    }

    /* ----------------------- State relay (no-op) ---------------------- */
    case 'AUTOFILL_STATE': {
      // Broadcast from content → relayed implicitly; popup also listens to
      // runtime messages directly, so we simply acknowledge here.
      return { type: 'GENERIC_OK', ok: true };
    }

    default:
      return; // ignore messages addressed to other contexts
  }
});

// Seed sensible defaults on install so the popup never sees undefined settings.
chrome.runtime.onInstalled.addListener(async (details) => {
  log.info(`Installed (${details.reason})`);
  await getSettings(); // triggers default merge + persistence path
});
