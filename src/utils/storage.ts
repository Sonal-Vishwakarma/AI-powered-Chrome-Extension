/**
 * Thin, typed wrapper over chrome.storage.local.
 *
 * Why storage.local (not sync): the resume and especially the OpenAI API key
 * should never leave the device via Chrome's sync servers. local storage keeps
 * everything on the machine. See SECURITY.md for the full rationale.
 */

import {
  DEFAULT_SETTINGS,
  type ExtensionSettings,
  type ResumeData,
} from './types';

const KEYS = {
  settings: 'waf.settings',
  resume: 'waf.resume',
} as const;

async function read<T>(key: string): Promise<T | undefined> {
  const result = await chrome.storage.local.get(key);
  return result[key] as T | undefined;
}

async function write(key: string, value: unknown): Promise<void> {
  await chrome.storage.local.set({ [key]: value });
}

/* ------------------------------- Settings --------------------------------- */

export async function getSettings(): Promise<ExtensionSettings> {
  const stored = await read<ExtensionSettings>(KEYS.settings);
  // Merge so newly-added setting keys get their defaults on upgrade.
  return { ...DEFAULT_SETTINGS, ...(stored ?? {}) };
}

export async function setSettings(
  patch: Partial<ExtensionSettings>,
): Promise<ExtensionSettings> {
  const current = await getSettings();
  const next = { ...current, ...patch };
  await write(KEYS.settings, next);
  return next;
}

/* -------------------------------- Resume ---------------------------------- */

export async function getResume(): Promise<ResumeData | null> {
  return (await read<ResumeData>(KEYS.resume)) ?? null;
}

export async function setResume(resume: ResumeData): Promise<void> {
  await write(KEYS.resume, resume);
}

export async function clearResume(): Promise<void> {
  await chrome.storage.local.remove(KEYS.resume);
}

/**
 * Full reset: wipe all stored data (resume + settings, incl. the API key) and
 * re-seed default settings. Returns the defaults so the popup can refresh.
 */
export async function resetAll(): Promise<ExtensionSettings> {
  await chrome.storage.local.clear();
  await write(KEYS.settings, DEFAULT_SETTINGS);
  return DEFAULT_SETTINGS;
}

/** Subscribe to changes (used by the popup to stay in sync with background). */
export function onStorageChanged(
  callback: (changes: chrome.storage.StorageChange, key: keyof typeof KEYS) => void,
): void {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    for (const [storageKey, change] of Object.entries(changes)) {
      const logicalKey = (Object.keys(KEYS) as (keyof typeof KEYS)[]).find(
        (k) => KEYS[k] === storageKey,
      );
      if (logicalKey) callback(change, logicalKey);
    }
  });
}
