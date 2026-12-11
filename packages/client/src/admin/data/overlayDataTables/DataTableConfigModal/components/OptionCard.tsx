import { ReactNode } from "react";

/**
 * Radio-style choice with room to explain what the option means and what it
 * does to the numbers map users see.
 */
export default function OptionCard({
  title,
  description,
  consequence,
  selected,
  onSelect,
  badge,
}: {
  title: ReactNode;
  description: ReactNode;
  /** What choosing this option does to the results. */
  consequence?: ReactNode;
  selected: boolean;
  onSelect: () => void;
  badge?: ReactNode;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onSelect}
      className={`flex h-full w-full items-start gap-3 rounded-md border p-4 text-left transition focus:outline-none focus:ring-2 focus:ring-primary-500 focus:ring-offset-1 ${
        selected
          ? "border-primary-500 bg-primary-50"
          : "border-gray-200 bg-white hover:border-gray-300 hover:bg-gray-50"
      }`}
    >
      <span
        className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
          selected ? "border-primary-500 bg-primary-500" : "border-gray-300"
        }`}
      >
        {selected && <span className="h-1.5 w-1.5 rounded-full bg-white" />}
      </span>
      <span className="min-w-0 flex-1 space-y-1">
        <span className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium text-gray-900">{title}</span>
          {badge}
        </span>
        <span className="block text-sm text-gray-600">{description}</span>
        {consequence && (
          <span className="block text-sm text-gray-500">{consequence}</span>
        )}
      </span>
    </button>
  );
}
