import { ReactNode } from "react";

/** One headline number on the Preview tab. */
export default function PreviewStat({
  label,
  value,
  detail,
  tone,
}: {
  label: ReactNode;
  value: ReactNode;
  detail?: ReactNode;
  tone?: "warning";
}) {
  return (
    <div className="rounded-md border border-gray-200 bg-white px-4 py-3">
      <div className="text-sm font-medium text-gray-500">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums text-gray-900">
        {value}
      </div>
      {detail && (
        <div
          className={`mt-1 text-sm ${
            tone === "warning" ? "text-amber-700" : "text-gray-500"
          }`}
        >
          {detail}
        </div>
      )}
    </div>
  );
}
