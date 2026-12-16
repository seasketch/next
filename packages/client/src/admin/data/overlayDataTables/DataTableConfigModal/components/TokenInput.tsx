import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Cross2Icon } from "@radix-ui/react-icons";

/**
 * Edits a list of exact values (codes, category names) as removable chips.
 * Press Enter or type a comma to add the value being typed.
 */
export default function TokenInput({
  values,
  onChange,
  placeholder,
  ariaLabel,
  id,
}: {
  values: string[];
  onChange: (values: string[]) => void;
  placeholder?: string;
  ariaLabel?: string;
  id?: string;
}) {
  const { t } = useTranslation("admin:data");
  const [pending, setPending] = useState("");

  const commit = (raw: string) => {
    const additions = raw
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part.length > 0 && !values.includes(part));
    if (additions.length > 0) {
      onChange([...values, ...Array.from(new Set(additions))]);
    }
    setPending("");
  };

  return (
    <div className="flex min-h-[38px] w-full flex-wrap items-center gap-1.5 rounded-md border border-gray-300 bg-white px-2 py-1.5 text-sm shadow-sm focus-within:border-primary-500 focus-within:ring-1 focus-within:ring-primary-500">
      {values.map((value) => (
        <span
          key={value}
          className="inline-flex items-center gap-1 rounded border border-gray-200 bg-gray-100 py-0.5 pl-2 pr-1 font-mono text-xs text-gray-800"
        >
          <span className="break-all">{value}</span>
          <button
            type="button"
            onClick={() => onChange(values.filter((v) => v !== value))}
            aria-label={t("Remove {{value}}", { value })}
            className="rounded p-0.5 text-gray-500 hover:bg-gray-200 hover:text-red-600 focus:outline-none focus:ring-1 focus:ring-primary-500"
          >
            <Cross2Icon className="h-3 w-3" />
          </button>
        </span>
      ))}
      <input
        id={id}
        type="text"
        value={pending}
        aria-label={ariaLabel}
        placeholder={values.length === 0 ? placeholder : undefined}
        onChange={(e) => {
          const next = e.target.value;
          if (next.includes(",")) {
            commit(next);
          } else {
            setPending(next);
          }
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commit(pending);
          } else if (
            e.key === "Backspace" &&
            pending === "" &&
            values.length > 0
          ) {
            onChange(values.slice(0, -1));
          }
        }}
        onBlur={() => commit(pending)}
        className="min-w-[8rem] flex-1 border-0 bg-transparent p-0.5 text-sm placeholder-gray-400 focus:outline-none focus:ring-0"
      />
    </div>
  );
}
