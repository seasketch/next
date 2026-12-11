import { ReactNode } from "react";
import { CheckIcon } from "@radix-ui/react-icons";

/**
 * Toggle button for picking a column (or any short option) out of a list.
 * Same control as the measurement pickers in the existing table settings.
 */
export default function ColumnToggle({
  label,
  hint,
  selected,
  onClick,
  disabled,
  monospace = true,
}: {
  label: ReactNode;
  /** Short secondary text, such as a value range or number of distinct values. */
  hint?: ReactNode;
  selected: boolean;
  onClick: () => void;
  disabled?: boolean;
  monospace?: boolean;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={selected}
      disabled={disabled}
      onClick={onClick}
      className={`flex min-h-[40px] items-center gap-2 rounded-md border px-3 py-2 text-left text-sm transition focus:outline-none focus:ring-2 focus:ring-primary-500 focus:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-50 ${
        selected
          ? "border-primary-500 bg-primary-50 text-primary-800"
          : "border-gray-200 bg-white text-gray-700 hover:border-gray-300 hover:bg-gray-50"
      }`}
    >
      <span className="flex h-4 w-4 shrink-0 items-center justify-center">
        {selected ? <CheckIcon className="h-4 w-4" /> : null}
      </span>
      <span className={monospace ? "font-mono" : ""}>{label}</span>
      {hint && (
        <span
          className={`text-xs ${
            selected ? "text-primary-700" : "text-gray-500"
          }`}
        >
          {hint}
        </span>
      )}
    </button>
  );
}
