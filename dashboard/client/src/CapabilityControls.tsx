export function EnableSwitch({
  enabled,
  label,
  onToggle,
  disabled,
}: {
  enabled: boolean;
  label: string;
  onToggle: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={enabled}
      aria-label={label}
      onClick={onToggle}
      disabled={disabled}
      className={`relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-50 ${
        enabled ? "bg-[var(--accent)]" : "bg-[var(--border)]"
      }`}
      style={{ minHeight: "1.5rem" }}
    >
      <span
        aria-hidden
        className="absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all"
        style={{ left: enabled ? "1.375rem" : "0.125rem" }}
      />
    </button>
  );
}

// Honest wording for what the switch actually does per origin, including
// the pending → executed linkage for custom skills / GitHub installs.
