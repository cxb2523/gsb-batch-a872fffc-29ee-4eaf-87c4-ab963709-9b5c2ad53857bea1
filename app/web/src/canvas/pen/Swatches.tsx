type Color = string | null;
type Choice = { value: Color; label: string };
export function Swatches({
  choices,
  value,
  custom,
  disabled,
  change,
  pick,
  label,
}: {
  choices: readonly Choice[];
  value: Color;
  custom: Color;
  disabled: boolean;
  change: (v: Color) => void;
  pick: (v: string) => void;
  label: string;
}) {
  const preset = choices.some((c) => c.value === value);
  const customValue = preset ? custom : value;
  return (
    <span className="swatches">
      {choices.map((c) => (
        <button
          key={c.label}
          type="button"
          aria-label={c.label}
          title={c.label}
          disabled={disabled}
          aria-pressed={c.value === value}
          className={c.value ? undefined : 'clear-color'}
          style={{ backgroundColor: c.value ?? undefined }}
          onClick={() => change(c.value)}
        />
      ))}
      <label
        className="custom-color"
        title={label}
        style={{ background: customValue ?? undefined }}
        data-selected={!!customValue && value === customValue && !preset}
      >
        <input
          aria-label={label}
          type="color"
          disabled={disabled}
          value={customValue ?? '#ffffff'}
          onClick={() => {
            if (customValue && customValue !== value) change(customValue);
          }}
          onChange={(e) => pick(e.target.value)}
        />
      </label>
    </span>
  );
}
