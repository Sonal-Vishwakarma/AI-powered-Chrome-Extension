import { useEffect, useMemo, useState } from 'react';
import { ResumeSummary } from './ResumeSummary';
import { FieldReview } from './FieldReview';
import { ConfirmSubmitModal } from './ConfirmSubmitModal';
import {
  getActiveTab,
  sendToTab,
  type AutofillStatePayload,
  type FillResultLite,
  type WafMessage,
} from '@/utils/messaging';
import type { ValidationReport } from '@/autofill/validator';
import type { FieldMapping, ResumeData, ScannedField } from '@/utils/types';

interface Props {
  resume: ResumeData | null;
  onWorkday: boolean;
  onNeedResume: () => void;
}

/**
 * Final review screen.
 *
 * Sections: Resume Data → Filled Fields (with confidence scores) → Actions.
 * Flow driven by three buttons:
 *   1. Review          — scan the current Workday step and AI-map fields.
 *   2. Start Autofill   — write the APPROVED values to the form (never submits).
 *   3. Submit Application — opens an explicit confirmation gate; only on confirm
 *                          is the page's Submit button clicked.
 */
export function ReviewScreen({ resume, onWorkday, onNeedResume }: Props) {
  const [state, setState] = useState<AutofillStatePayload>({ status: 'idle' });
  const [mappings, setMappings] = useState<FieldMapping[]>([]);
  const [labels, setLabels] = useState<Record<string, string>>({});
  const [outcomes, setOutcomes] = useState<Record<string, FillResultLite>>({});
  const [submitAvailable, setSubmitAvailable] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [validation, setValidation] = useState<ValidationReport | null>(null);
  const [error, setError] = useState('');

  // Reflect live state broadcast by the content script.
  useEffect(() => {
    const listener = (msg: WafMessage) => {
      if (msg.type !== 'AUTOFILL_STATE') return;
      const p = msg.payload;
      setState(p);
      if (p.mappings) setMappings(p.mappings);
      if (typeof p.submitAvailable === 'boolean') setSubmitAvailable(p.submitAvailable);
      if (p.fillResults) {
        setOutcomes(Object.fromEntries(p.fillResults.map((r) => [r.fieldId, r])));
      }
      if (p.status === 'error') setError(p.message ?? 'Something went wrong.');
      else setError('');
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => chrome.runtime.onMessage.removeListener(listener);
  }, []);

  async function withTab(message: WafMessage) {
    const tab = await getActiveTab();
    if (!tab?.id) {
      setError('No active tab.');
      return null;
    }
    try {
      return await sendToTab(tab.id, message);
    } catch {
      setError('Could not reach the page. Reload the Workday tab and try again.');
      return null;
    }
  }

  async function handleReview() {
    setError('');
    setOutcomes({});
    if (!resume) return onNeedResume();
    const scan = await withTab({ type: 'SCAN_PAGE' });
    if (scan?.type === 'SCAN_PAGE_RESULT' && scan.result.ok) {
      setLabels(buildLabelMap(scan.result.value));
    }
    await withTab({ type: 'START_AUTOFILL' });
  }

  async function handleStartAutofill() {
    setError('');
    setValidation(null);
    await withTab({ type: 'APPLY_MAPPINGS', mappings });
  }

  async function handleAutofillAllSteps() {
    setError('');
    setValidation(null);
    setOutcomes({});
    if (!resume) return onNeedResume();
    await withTab({ type: 'AUTOFILL_ALL_STEPS' });
  }

  /** Validate the page first; only open the confirm modal if nothing blocks. */
  async function handleSubmitClick() {
    setError('');
    const res = await withTab({ type: 'VALIDATE_PAGE' });
    if (res?.type === 'VALIDATE_PAGE_RESULT') {
      setValidation(res.report);
      if (!res.report.ok) {
        setError(`${res.report.blocking} field(s) must be fixed before submitting.`);
        return;
      }
    }
    setConfirmOpen(true);
  }

  async function handleConfirmSubmit() {
    setConfirmOpen(false);
    const res = await withTab({ type: 'CONFIRM_SUBMIT' });
    if (res?.type === 'GENERIC_ERROR') setError(res.error);
  }

  const toggle = (fieldId: string, approved: boolean) =>
    setMappings((prev) => prev.map((m) => (m.fieldId === fieldId ? { ...m, approved } : m)));

  const edit = (fieldId: string, value: string) =>
    setMappings((prev) =>
      prev.map((m) =>
        m.fieldId === fieldId
          ? { ...m, suggestedValue: value, suggestedLabel: value, approved: value.trim() ? true : m.approved }
          : m,
      ),
    );

  const approvedCount = useMemo(() => mappings.filter((m) => m.approved).length, [mappings]);
  const filledCount = useMemo(
    () => Object.values(outcomes).filter((o) => o.outcome === 'filled').length,
    [outcomes],
  );
  const busy =
    state.status === 'scanning' ||
    state.status === 'mapping' ||
    state.status === 'filling' ||
    state.status === 'submitting';
  const hasFilled = Object.keys(outcomes).length > 0;

  if (!onWorkday) {
    return (
      <div className="section">
        <p className="notice">
          Open a <strong>Workday job application</strong> tab to review and autofill.
          The extension activates automatically on <code>*.myworkdayjobs.com</code>.
        </p>
        {resume && <ResumeSummary resume={resume} />}
      </div>
    );
  }

  return (
    <div className="section">
      {resume ? (
        <ResumeSummary resume={resume} />
      ) : (
        <p className="notice">
          No resume yet. <button className="link-btn" onClick={onNeedResume}>Upload one</button> first.
        </p>
      )}

      <section className="card">
        <header className="card-head">
          <h2>Filled Fields</h2>
          {state.step && (
            <span className="muted">
              {state.step}
              {typeof state.fieldsFound === 'number' ? ` · ${state.fieldsFound}` : ''}
            </span>
          )}
        </header>
        {busy && <p className="muted center">{statusLabel(state.status)}</p>}
        <FieldReview
          mappings={mappings}
          labels={labels}
          outcomes={outcomes}
          onToggle={toggle}
          onEdit={edit}
        />
      </section>

      {error && <p className="error">{error}</p>}

      {validation && validation.issues.length > 0 && (
        <div className={`validation ${validation.ok ? 'warn' : 'block'}`}>
          <strong>
            {validation.ok
              ? `${validation.warnings} warning(s) — review before submitting`
              : `${validation.blocking} issue(s) must be fixed before submitting`}
          </strong>
          <ul>
            {validation.issues.slice(0, 6).map((iss, i) => (
              <li key={i}>
                <span className={iss.severity === 'blocking' ? 'sev-block' : 'sev-warn'}>
                  {iss.severity === 'blocking' ? '✕' : '!'}
                </span>{' '}
                <em>{iss.label}</em> — {iss.message}
              </li>
            ))}
          </ul>
        </div>
      )}

      {hasFilled && (
        <p className="success center">
          {filledCount} field{filledCount === 1 ? '' : 's'} filled.
          {state.status === 'submitted' ? ' Application submitted.' : ' Nothing submitted yet.'}
        </p>
      )}

      <div className="warn-box">
        ⚠️ Autofill writes values but <strong>never submits</strong>. Submitting requires
        your explicit confirmation below.
      </div>

      <div className="review-actions">
        <button className="btn ghost" disabled={busy || !resume} onClick={handleReview}>
          🔎 Review
        </button>
        <button
          className="btn primary"
          disabled={busy || approvedCount === 0}
          onClick={handleStartAutofill}
        >
          ✍️ Start Autofill ({approvedCount})
        </button>
      </div>

      <button
        className="btn ghost block"
        disabled={busy || !resume}
        onClick={handleAutofillAllSteps}
        title="Fill and advance through each step automatically (stops at the review step — never submits)"
      >
        ⏩ Autofill all steps (stops before submit)
      </button>

      <button
        className="btn danger block"
        disabled={busy || !submitAvailable}
        onClick={handleSubmitClick}
        title={submitAvailable ? '' : 'No Submit button detected on this step'}
      >
        🚀 Submit Application
      </button>

      <ConfirmSubmitModal
        open={confirmOpen}
        filled={filledCount || approvedCount}
        total={mappings.filter((m) => m.suggestedValue && m.resumePath).length}
        step={state.step}
        onCancel={() => setConfirmOpen(false)}
        onConfirm={handleConfirmSubmit}
      />
    </div>
  );
}

function statusLabel(status: AutofillStatePayload['status']): string {
  switch (status) {
    case 'scanning':
      return 'Scanning fields…';
    case 'mapping':
      return '🤖 AI mapping fields…';
    case 'filling':
      return 'Filling approved fields…';
    case 'submitting':
      return 'Submitting…';
    default:
      return 'Working…';
  }
}

function buildLabelMap(fields: ScannedField[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of fields) out[f.id] = f.label || f.name || f.id;
  return out;
}
