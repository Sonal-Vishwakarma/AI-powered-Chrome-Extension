interface Props {
  onWorkday: boolean;
  hasResume: boolean;
  hasKey: boolean;
}

/** Compact readiness indicator pinned to the bottom of the popup. */
export function StatusBar({ onWorkday, hasResume, hasKey }: Props) {
  const items = [
    { label: 'API key', ok: hasKey },
    { label: 'Resume', ok: hasResume },
    { label: 'Workday tab', ok: onWorkday },
  ];
  return (
    <footer className="status-bar">
      {items.map((item) => (
        <span key={item.label} className={`pill ${item.ok ? 'ok' : 'off'}`}>
          <span className="dot" />
          {item.label}
        </span>
      ))}
    </footer>
  );
}
