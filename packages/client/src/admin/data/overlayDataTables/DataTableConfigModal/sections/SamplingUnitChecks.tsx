import { useTranslation } from "react-i18next";
import { secondaryButtonClassName } from "../components/fieldStyles";

/**
 * Columns that take more than one value inside a single sampling unit, with
 * one-click ways to say what each column is.
 */
export default function SamplingUnitChecks({
  columns,
  unit,
  units,
  columnHint,
  onIdentifiesUnit,
  onDescribesObservation,
}: {
  columns: string[];
  unit: string;
  units: string;
  columnHint: (column: string) => string | undefined;
  onIdentifiesUnit: (column: string) => void;
  /** Omitted for tables without a species column, which have no observation details. */
  onDescribesObservation?: (column: string) => void;
}) {
  const { t } = useTranslation("admin:data");
  if (columns.length === 0) return null;
  return (
    <div className="space-y-3 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-amber-900">
      <div className="space-y-1">
        <div className="font-medium">
          {columns.length === 1
            ? t("1 column changes value within a single {{unit}}", { unit })
            : t("{{n}} columns change value within a single {{unit}}", {
                n: columns.length,
                unit,
              })}
        </div>
        <p>
          {onDescribesObservation
            ? t(
                "If a column tells separate {{units}} apart, add it to the columns above. Otherwise those {{units}} are merged and sites appear to have fewer {{units}} than were surveyed. If it describes individual animals or records, such as size or sex, mark it as an observation detail. If neither applies, leave it as it is.",
                { units }
              )
            : t(
                "If a column tells separate {{units}} apart, add it to the columns above. Otherwise those {{units}} are merged and sites appear to have fewer {{units}} than were surveyed. If it does not, leave it as it is.",
                { units }
              )}
        </p>
      </div>
      <ul className="divide-y divide-amber-200 rounded-md border border-amber-200 bg-white text-gray-900">
        {columns.map((column) => {
          const hint = columnHint(column);
          return (
            <li
              key={column}
              className="flex flex-wrap items-center justify-between gap-3 px-3 py-2"
            >
              <div className="min-w-0">
                <span className="break-all font-mono">{column}</span>
                {hint && (
                  <span className="ml-2 text-xs text-gray-500">{hint}</span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => onIdentifiesUnit(column)}
                  className={secondaryButtonClassName}
                >
                  {t("Identifies a {{unit}}", { unit })}
                </button>
                {onDescribesObservation && (
                  <button
                    type="button"
                    onClick={() => onDescribesObservation(column)}
                    className={secondaryButtonClassName}
                  >
                    {t("Describes an observation")}
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
