import { ConfidenceBadge } from './ConfidenceBadge';
import type { FillResultLite } from '@/utils/messaging';
import type { FieldMapping } from '@/utils/types';

interface Props {
  mappings: FieldMapping[];
  labels: Record<string, string>;
  /** Per-field fill outcomes, shown after an autofill pass. */
  outcomes?: Record<string, FillResultLite>;
  onToggle: (fieldId: string, approved: boolean) => void;
  onEdit: (fieldId: string, value: string) => void;
}

/**
 * The "Filled Fields" list: every proposed value with its confidence score, an
 * approve toggle, an inline editor, and (after autofill) a fill-status icon.
 * Approval here is what gates the eventual fill — nothing is written without an
 * approved row.
 */
export function FieldReview({ mappings, labels, outcomes, onToggle, onEdit }: Props) {
  const fillable = mappings.filter((m) => m.suggestedValue !== '' && m.resumePath);

  if (fillable.length === 0) {
    return <p className="muted center">No confident matches yet. Click “Review” to scan this step.</p>;
  }

  return (
    <ul className="review-list">
      {fillable.map((m) => {
        const outcome = outcomes?.[m.fieldId];
        return (
          <li key={m.fieldId} className={`review-row ${m.confidence < 0.6 ? 'low' : ''}`}>
            <div className="review-head">
              <input
                type="checkbox"
                checked={m.approved}
                onChange={(e) => onToggle(m.fieldId, e.target.checked)}
                aria-label={`Approve ${labels[m.fieldId] ?? m.fieldId}`}
              />
              <span className="review-label">{labels[m.fieldId] ?? m.fieldId}</span>
              {outcome && <FillStatus outcome={outcome} />}
              <ConfidenceBadge value={m.confidence} />
            </div>
            <input
              className="review-value"
              type="text"
              value={m.suggestedLabel || m.suggestedValue}
              onChange={(e) => onEdit(m.fieldId, e.target.value)}
            />
            {m.reason && <p className="review-reason">{m.reason}</p>}
          </li>
        );
      })}
    </ul>
  );
}

function FillStatus({ outcome }: { outcome: FillResultLite }) {
  const map: Record<FillResultLite['outcome'], { icon: string; cls: string; title: string }> = {
    filled: { icon: '✓', cls: 'ok', title: 'Filled' },
    'skipped-existing': { icon: '•', cls: 'muted', title: 'Preserved existing value' },
    'skipped-empty': { icon: '–', cls: 'muted', title: 'Nothing to fill' },
    failed: { icon: '!', cls: 'err', title: outcome.reason ?? 'Could not fill' },
  };
  const s = map[outcome.outcome];
  return (
    <span className={`fill-status ${s.cls}`} title={s.title}>
      {s.icon}
    </span>
  );
}
