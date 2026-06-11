interface Props {
  /** 0..1 confidence. */
  value: number;
  size?: 'sm' | 'md';
}

/** Small colour-coded pill showing a confidence percentage. */
export function ConfidenceBadge({ value, size = 'sm' }: Props) {
  const pct = Math.round(clamp01(value) * 100);
  const tier = value >= 0.85 ? 'high' : value >= 0.6 ? 'mid' : 'low';
  const title =
    tier === 'high'
      ? 'High confidence'
      : tier === 'mid'
        ? 'Medium confidence — please check'
        : 'Low confidence — please verify';
  return (
    <span className={`conf ${tier} ${size === 'md' ? 'conf-md' : ''}`} title={title}>
      {pct}%
    </span>
  );
}

function clamp01(n: number): number {
  if (Number.isNaN(n)) return 0;
  return Math.max(0, Math.min(1, n));
}
