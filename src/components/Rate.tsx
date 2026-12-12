type Props = {
  value: number;
  onChange: (val: number) => void;
};

export function Rate({ value, onChange }: Props) {
  const rates = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4, 5, 8];

  return (
    <select
      aria-label="Playback speed"
      className="bg-surface-elevated hover:bg-surface-hover h-8 cursor-pointer appearance-none rounded-lg border border-white/[0.08] px-2.5 text-center text-xs font-medium text-neutral-200 tabular-nums transition-colors outline-none focus:border-white/25"
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
    >
      {rates.map((i) => (
        <option key={i} value={i} className="bg-neutral-900 text-neutral-200">
          {i}x
        </option>
      ))}
    </select>
  );
}
