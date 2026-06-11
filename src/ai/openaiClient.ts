/**
 * Minimal Chat Completions client for OpenAI-compatible providers.
 *
 * Works with any provider that speaks the OpenAI Chat Completions format —
 * currently OpenAI and Groq (free). Switching provider is just a different base
 * URL + key + model, so the entire retry/timeout/JSON-mode machinery is shared.
 *
 * Design choices:
 * - Lives in (and is only ever imported by) the background service worker so the
 *   API key never enters a content script or web page context.
 * - Uses `response_format: { type: 'json_object' }` so the model returns strict
 *   JSON we can parse without brittle regex.
 * - Built-in retry with exponential backoff for 429 / 5xx, and a hard timeout
 *   via AbortController so a hung request can't wedge the worker.
 */

import { createLogger } from '@/utils/logger';
import { err, ok, type Result } from '@/utils/types';

const log = createLogger('ai:client');

export type LlmProvider = 'openai' | 'groq';

/** Chat Completions endpoint per provider (Groq is OpenAI-compatible). */
export const PROVIDER_BASE_URL: Record<LlmProvider, string> = {
  openai: 'https://api.openai.com/v1/chat/completions',
  groq: 'https://api.groq.com/openai/v1/chat/completions',
};

export function providerUrl(provider: LlmProvider | undefined): string {
  return PROVIDER_BASE_URL[provider ?? 'openai'] ?? PROVIDER_BASE_URL.openai;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatOptions {
  apiKey: string;
  model: string;
  messages: ChatMessage[];
  /** Which provider's endpoint to call. Defaults to OpenAI. */
  provider?: LlmProvider;
  /** Lower = more deterministic. Extraction/mapping want low temperature. */
  temperature?: number;
  /** Request strict JSON object output. */
  json?: boolean;
  maxRetries?: number;
  timeoutMs?: number;
}

interface OpenAIChatResponse {
  choices: { message: { content: string } }[];
  error?: { message: string; type?: string };
}

/** Perform a chat completion and return the raw assistant string. */
export async function chat(options: ChatOptions): Promise<Result<string>> {
  const {
    apiKey,
    model,
    messages,
    provider = 'openai',
    temperature = 0.1,
    json = true,
    maxRetries = 3,
    timeoutMs = 45_000,
  } = options;

  if (!apiKey) return err('No API key configured.');

  // HTTP headers must be ISO-8859-1. A pasted key often carries an invisible
  // non-ASCII character (smart quote, non-breaking/zero-width space, newline)
  // that makes fetch throw before any request goes out. Strip anything that
  // isn't a printable ASCII character so a stray paste can't break the call.
  const cleanKey = sanitizeApiKey(apiKey);
  if (!cleanKey) {
    return err('API key is empty or contains only invalid characters.');
  }

  const endpoint = providerUrl(provider);

  const body = JSON.stringify({
    model,
    messages,
    temperature,
    ...(json ? { response_format: { type: 'json_object' } } : {}),
  });

  let attempt = 0;
  let lastError = 'Unknown error';

  while (attempt <= maxRetries) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cleanKey}`,
        },
        body,
        signal: controller.signal,
      });
      clearTimeout(timer);

      const providerName = provider === 'groq' ? 'Groq' : 'OpenAI';

      if (res.status === 401) {
        return err(`${providerName} rejected the API key (401). Check it in Settings.`);
      }
      if (res.status === 429) {
        // 429 is either "no credits/quota" (not retryable — needs billing) or a
        // temporary rate limit (retryable). Read the body to tell them apart.
        const bodyText = await res.text().catch(() => '');
        if (/insufficient_quota|billing|exceeded your current quota|not_active/i.test(bodyText)) {
          return err(
            provider === 'groq'
              ? 'Groq rate/quota limit hit. Wait a moment and retry, or check console.groq.com.'
              : 'OpenAI quota exhausted: your API account has no available credits. Add billing/credits at platform.openai.com → Settings → Billing, then try again. (Note: a ChatGPT subscription does not include API credits.) Or switch to the free Groq provider in Settings.',
          );
        }
        lastError = `${providerName} rate limit (429)`;
        log.warn(`${lastError} — retrying (attempt ${attempt + 1})`);
        await backoff(attempt);
        attempt++;
        continue;
      }
      if (res.status >= 500) {
        lastError = `${providerName} transient error ${res.status}`;
        log.warn(`${lastError} — retrying (attempt ${attempt + 1})`);
        await backoff(attempt);
        attempt++;
        continue;
      }

      const data = (await res.json()) as OpenAIChatResponse;
      if (!res.ok || data.error) {
        return err(data.error?.message ?? `${providerName} error ${res.status}`);
      }
      const content = data.choices?.[0]?.message?.content;
      if (!content) return err('OpenAI returned an empty response.');
      return ok(content);
    } catch (error) {
      clearTimeout(timer);
      if (error instanceof DOMException && error.name === 'AbortError') {
        lastError = `Request timed out after ${timeoutMs}ms`;
      } else {
        lastError = error instanceof Error ? error.message : String(error);
      }
      log.warn(`Request failed: ${lastError} (attempt ${attempt + 1})`);
      await backoff(attempt);
      attempt++;
    }
  }

  return err(`Request failed after ${maxRetries + 1} attempts: ${lastError}`);
}

/** Validate an API key with a cheap 1-token request. */
export async function validateKey(
  apiKey: string,
  model: string,
  provider: LlmProvider = 'openai',
): Promise<Result<true>> {
  const result = await chat({
    apiKey,
    model,
    provider,
    json: false,
    maxRetries: 2, // tolerate a transient rate-limit during validation
    messages: [
      { role: 'system', content: 'Reply with the single word: ok' },
      { role: 'user', content: 'ping' },
    ],
  });
  return result.ok ? ok(true) : err(result.error);
}

/** Parse a JSON string defensively, tolerating ```json fences. */
export function parseJson<T>(raw: string): Result<T> {
  try {
    const cleaned = raw
      .trim()
      .replace(/^```(?:json)?/i, '')
      .replace(/```$/i, '')
      .trim();
    return ok(JSON.parse(cleaned) as T);
  } catch (error) {
    return err(
      `Model did not return valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function backoff(attempt: number): Promise<void> {
  // 0.5s, 1s, 2s, 4s ... capped at 8s. Jitter avoids thundering herd.
  const base = Math.min(8000, 500 * 2 ** attempt);
  const jitter = base * 0.25 * Math.random();
  return new Promise((resolve) => setTimeout(resolve, base + jitter));
}

/**
 * Strip everything that isn't a printable ASCII character from an API key.
 * Real OpenAI keys are `[A-Za-z0-9_-]`, so this safely removes invisible
 * characters (smart quotes, non-breaking/zero-width spaces, newlines, BOM) that
 * sneak in via copy-paste and would otherwise make the header unsendable.
 * Also drops a leading "Bearer " if the user pasted the whole header value.
 */
export function sanitizeApiKey(raw: string): string {
  return raw
    .replace(/^\s*bearer\s+/i, '')
    .replace(/[^\x21-\x7E]/g, '') // keep printable ASCII only (no spaces/control)
    .trim();
}
