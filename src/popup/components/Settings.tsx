import { useState } from 'react';
import { sendToBackground } from '@/utils/messaging';
import { sanitizeApiKey } from '@/ai/openaiClient';
import { DEFAULT_MODEL, type AiProvider, type ExtensionSettings } from '@/utils/types';

interface Props {
  settings: ExtensionSettings;
  hasResume: boolean;
  onSaved: (settings: ExtensionSettings) => void;
  onResumeCleared: () => void;
  onReset: (defaults: ExtensionSettings) => void;
}

const PROVIDERS: { id: AiProvider; label: string }[] = [
  { id: 'openai', label: 'OpenAI (paid)' },
  { id: 'groq', label: 'Groq (free)' },
];

const MODELS: Record<AiProvider, string[]> = {
  openai: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini', 'gpt-4.1'],
  groq: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'openai/gpt-oss-20b'],
};

const KEY_HELP: Record<AiProvider, { placeholder: string; where: string; host: string }> = {
  openai: { placeholder: 'sk-…', where: 'platform.openai.com/api-keys (needs billing)', host: 'api.openai.com' },
  groq: { placeholder: 'gsk_…', where: 'console.groq.com/keys (free, no card)', host: 'api.groq.com' },
};

export function Settings({ settings, hasResume, onSaved, onResumeCleared, onReset }: Props) {
  const [provider, setProvider] = useState<AiProvider>(settings.provider);
  const [apiKey, setApiKey] = useState(settings.openAiApiKey);
  const [model, setModel] = useState(settings.model);
  const [threshold, setThreshold] = useState(settings.autoApproveThreshold);
  const [showOverlay, setShowOverlay] = useState(settings.showOverlay);
  const [validating, setValidating] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [reveal, setReveal] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);

  function clearResume() {
    onResumeCleared();
    setMessage({ kind: 'ok', text: 'Resume removed.' });
  }

  async function resetEverything() {
    const res = await sendToBackground({ type: 'RESET_ALL' });
    if (res.type === 'SET_SETTINGS_RESULT') {
      // Reset local form state to the returned defaults.
      setProvider(res.settings.provider);
      setApiKey(res.settings.openAiApiKey);
      setModel(res.settings.model);
      setThreshold(res.settings.autoApproveThreshold);
      setShowOverlay(res.settings.showOverlay);
      setConfirmReset(false);
      onReset(res.settings);
      setMessage({ kind: 'ok', text: 'All data reset to defaults.' });
    }
  }

  function changeProvider(next: AiProvider) {
    setProvider(next);
    // Switch to that provider's default model if the current one isn't valid.
    if (!MODELS[next].includes(model)) setModel(DEFAULT_MODEL[next]);
    setMessage(null);
  }

  async function save(validate: boolean) {
    setMessage(null);
    // Clean invisible/non-ASCII characters that copy-paste often injects, so the
    // key is always a valid HTTP header value.
    const cleanKey = sanitizeApiKey(apiKey);
    if (cleanKey !== apiKey) setApiKey(cleanKey);

    if (validate && cleanKey) {
      setValidating(true);
      const res = await sendToBackground({ type: 'VALIDATE_KEY', apiKey: cleanKey, model, provider });
      setValidating(false);
      if (res.type === 'VALIDATE_KEY_RESULT' && !res.result.ok) {
        setMessage({ kind: 'err', text: res.result.error });
        return;
      }
    }

    const res = await sendToBackground({
      type: 'SET_SETTINGS',
      settings: {
        provider,
        openAiApiKey: cleanKey,
        model,
        autoApproveThreshold: threshold,
        showOverlay,
      },
    });
    if (res.type === 'SET_SETTINGS_RESULT') {
      onSaved(res.settings);
      setMessage({ kind: 'ok', text: 'Settings saved.' });
    }
  }

  const help = KEY_HELP[provider];

  return (
    <div className="section">
      <label className="field">
        <span>AI provider</span>
        <select value={provider} onChange={(e) => changeProvider(e.target.value as AiProvider)}>
          {PROVIDERS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
        {provider === 'groq' && (
          <small className="muted">
            Free, no credit card. Get a key at console.groq.com/keys.
          </small>
        )}
      </label>

      <label className="field">
        <span>{provider === 'groq' ? 'Groq' : 'OpenAI'} API key</span>
        <div className="key-row">
          <input
            type={reveal ? 'text' : 'password'}
            placeholder={help.placeholder}
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
          <button className="link-btn" type="button" onClick={() => setReveal((r) => !r)}>
            {reveal ? 'Hide' : 'Show'}
          </button>
        </div>
        <small className="muted">
          Get it from {help.where}. Stored only in this browser (chrome.storage.local); never synced
          or sent anywhere except {help.host}.
        </small>
      </label>

      <label className="field">
        <span>Model</span>
        <select value={model} onChange={(e) => setModel(e.target.value)}>
          {MODELS[provider].map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
      </label>

      <label className="field">
        <span>Auto-approve threshold: {Math.round(threshold * 100)}%</span>
        <input
          type="range"
          min={0.5}
          max={1}
          step={0.05}
          value={threshold}
          onChange={(e) => setThreshold(Number(e.target.value))}
        />
        <small className="muted">
          Mappings at or above this confidence are pre-checked in the review screen. You can always
          override.
        </small>
      </label>

      <label className="field checkbox">
        <input
          type="checkbox"
          checked={showOverlay}
          onChange={(e) => setShowOverlay(e.target.checked)}
        />
        <span>Show the in-page review overlay on Workday</span>
      </label>

      {message && <p className={message.kind === 'ok' ? 'success' : 'error'}>{message.text}</p>}

      <div className="actions">
        <button className="btn ghost" onClick={() => void save(false)}>
          Save
        </button>
        <button className="btn primary" disabled={validating} onClick={() => void save(true)}>
          {validating ? 'Validating…' : 'Validate & save'}
        </button>
      </div>

      <div className="reset-zone">
        <h3>Reset data</h3>
        <p className="muted">Your data is stored only on this device and persists across reloads.</p>
        <div className="actions">
          <button className="btn ghost" disabled={!hasResume} onClick={clearResume}>
            Clear resume
          </button>
          {!confirmReset ? (
            <button className="btn ghost danger-text" onClick={() => setConfirmReset(true)}>
              Reset everything
            </button>
          ) : (
            <button className="btn danger" onClick={() => void resetEverything()}>
              Confirm — wipe all
            </button>
          )}
        </div>
        {confirmReset && (
          <p className="muted">
            This clears your resume, API key and all settings.{' '}
            <button className="link-btn" onClick={() => setConfirmReset(false)}>
              Cancel
            </button>
          </p>
        )}
      </div>
    </div>
  );
}
