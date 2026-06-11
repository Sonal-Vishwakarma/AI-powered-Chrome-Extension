import { useState } from 'react';

interface Props {
  open: boolean;
  filled: number;
  total: number;
  step?: string;
  onCancel: () => void;
  onConfirm: () => void;
}

/**
 * Explicit submission confirmation gate.
 *
 * Submission is irreversible, so this modal deliberately adds friction: the
 * "Submit Application" action is disabled until the user ticks an acknowledgement
 * checkbox confirming they have reviewed every value. Only then can the page's
 * real Submit button be clicked. This is the single human gate between autofill
 * and a submitted application.
 */
export function ConfirmSubmitModal({
  open,
  filled,
  total,
  step,
  onCancel,
  onConfirm,
}: Props) {
  const [acknowledged, setAcknowledged] = useState(false);
  if (!open) return null;

  return (
    <div className="modal-backdrop" role="presentation" onClick={onCancel}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="confirm-title">Submit application?</h2>
        <p className="modal-body">
          This will click <strong>Submit</strong> on the Workday page
          {step ? <> ({step} step)</> : null} and send your application. This action
          cannot be undone.
        </p>
        <p className="modal-stats">
          {filled} of {total} reviewed field{total === 1 ? '' : 's'} filled.
        </p>

        <label className="ack">
          <input
            type="checkbox"
            checked={acknowledged}
            onChange={(e) => setAcknowledged(e.target.checked)}
          />
          <span>I have reviewed every value and want to submit this application.</span>
        </label>

        <div className="modal-actions">
          <button className="btn ghost" onClick={onCancel}>
            Cancel
          </button>
          <button
            className="btn danger"
            disabled={!acknowledged}
            onClick={onConfirm}
          >
            Confirm &amp; Submit
          </button>
        </div>
      </div>
    </div>
  );
}
