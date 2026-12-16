import { useTranslation } from "react-i18next";
import { ReplicateSpotCheck, WithinReplicateOp } from "@seasketch/data-tables";
import { capitalizeUnit } from "../draftState";
import {
  tableCellClassName,
  tableClassName,
  tableHeadClassName,
  tableHeaderCellClassName,
  tableWrapperClassName,
} from "../components/fieldStyles";
import { formatCount, formatMeasurement } from "../previewInsights";

/**
 * Real sampling units from the file, so the admin can check that rows are
 * grouped the way they expect and see what each way of combining rows gives.
 */
export default function SamplingUnitExamples({
  examples,
  unit,
  selectedOp,
}: {
  examples: ReplicateSpotCheck[];
  unit: string;
  selectedOp: WithinReplicateOp;
}) {
  const { t } = useTranslation("admin:data");
  if (examples.length === 0) return null;

  const identifierColumns = Object.keys(examples[0].replicateIdentifiers);
  const usedClassName = "font-semibold text-gray-900";
  const unusedClassName = "text-gray-500";

  return (
    <div className={tableWrapperClassName}>
      <table className={tableClassName}>
        <thead className={tableHeadClassName}>
          <tr>
            <th className={tableHeaderCellClassName}>{t("Site")}</th>
            <th className={tableHeaderCellClassName}>{t("Observation period")}</th>
            {identifierColumns.length === 0 ? (
              <th className={tableHeaderCellClassName}>
                {capitalizeUnit(unit)}
              </th>
            ) : (
              identifierColumns.map((column) => (
                <th
                  key={column}
                  className={`${tableHeaderCellClassName} font-mono`}
                >
                  {column}
                </th>
              ))
            )}
            <th className={`${tableHeaderCellClassName} text-right`}>
              {t("Rows above zero")}
            </th>
            <th className={`${tableHeaderCellClassName} text-right`}>
              {selectedOp === "sum"
                ? t("Added together (in use)")
                : t("Added together")}
            </th>
            <th className={`${tableHeaderCellClassName} text-right`}>
              {selectedOp === "mean" ? t("Averaged (in use)") : t("Averaged")}
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100 bg-white">
          {examples.map((example, i) => (
            <tr key={`${example.joinKey}-${example.periodKey}-${i}`}>
              <td className={`${tableCellClassName} text-gray-900`}>
                {example.joinKey}
              </td>
              <td className={`${tableCellClassName} text-gray-700`}>
                {example.periodKey === "all"
                  ? t("No dates")
                  : example.periodKey}
              </td>
              {identifierColumns.length === 0 ? (
                <td className={`${tableCellClassName} text-gray-500`}>
                  {t("Only one at this site and date")}
                </td>
              ) : (
                identifierColumns.map((column) => (
                  <td
                    key={column}
                    className={`${tableCellClassName} text-gray-700`}
                  >
                    {example.replicateIdentifiers[column] ?? t("blank")}
                  </td>
                ))
              )}
              <td
                className={`${tableCellClassName} text-right tabular-nums text-gray-700`}
              >
                {formatCount(example.observationCount)}
              </td>
              <td
                className={`${tableCellClassName} text-right tabular-nums ${
                  selectedOp === "sum" ? usedClassName : unusedClassName
                }`}
              >
                {formatMeasurement(example.withinSum)}
              </td>
              <td
                className={`${tableCellClassName} text-right tabular-nums ${
                  selectedOp === "mean" ? usedClassName : unusedClassName
                }`}
              >
                {formatMeasurement(example.withinMean)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
