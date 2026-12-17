import { useTranslation } from "react-i18next";
import { TableIcon } from "@radix-ui/react-icons";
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
  subjectColumn,
  onInspectExample,
  maxHeightClassName,
  borderless = false,
}: {
  examples: ReplicateSpotCheck[];
  unit: string;
  selectedOp: WithinReplicateOp;
  /** Column name shown when each example is one subject on one sampling unit. */
  subjectColumn?: string | null;
  onInspectExample?: (example: ReplicateSpotCheck, index: number) => void;
  /** Optional vertical scroll bound (e.g. when displaying 25–50 expanded rows). */
  maxHeightClassName?: string;
  /** Omit outer rounded border when rendered flush inside a parent card. */
  borderless?: boolean;
}) {
  const { t } = useTranslation("admin:data");
  if (examples.length === 0) return null;

  const identifierColumns = Object.keys(examples[0].replicateIdentifiers);
  const usedClassName = "font-semibold text-gray-900";
  const unusedClassName = "text-gray-500";
  const hasInspectableRows = Boolean(
    onInspectExample &&
      examples.some(
        (ex) => ex.samplePointer && ex.samplePointer.parquetRows.length > 0
      )
  );

  const baseWrapper = borderless ? "overflow-x-auto" : tableWrapperClassName;

  return (
    <div
      className={
        maxHeightClassName
          ? `${baseWrapper} ${maxHeightClassName} overflow-y-auto`
          : baseWrapper
      }
    >
      <table className={tableClassName}>
        <thead
          className={
            maxHeightClassName
              ? `${tableHeadClassName} sticky top-0 z-20`
              : tableHeadClassName
          }
        >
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
            {subjectColumn ? (
              <th className={`${tableHeaderCellClassName} font-mono`}>
                {subjectColumn}
              </th>
            ) : null}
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
            {hasInspectableRows && (
              <th
                className={`${tableHeaderCellClassName} sticky right-0 ${
                  maxHeightClassName ? "z-30" : "z-10"
                } bg-gray-50 text-right shadow-[-1px_0_0_0_#e5e7eb,-6px_0_10px_-6px_rgba(15,23,42,0.14)]`}
              >
                <span className="sr-only">{t("Inspect source rows")}</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100 bg-white">
          {examples.map((example, i) => {
            const canInspect = Boolean(
              onInspectExample &&
                example.samplePointer &&
                example.samplePointer.parquetRows.length > 0
            );
            return (
              <tr
                key={`${example.joinKey}-${example.periodKey}-${example.subject ?? ""}-${i}`}
                onClick={
                  canInspect ? () => onInspectExample?.(example, i) : undefined
                }
                className={
                  canInspect
                    ? "group cursor-pointer transition-colors hover:bg-gray-50"
                    : undefined
                }
              >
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
                {subjectColumn ? (
                  <td className={`${tableCellClassName} text-gray-900`}>
                    {example.subject ?? t("blank")}
                  </td>
                ) : null}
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
                {hasInspectableRows && (
                  <td
                    className={`${tableCellClassName} sticky right-0 z-10 bg-white text-right shadow-[-1px_0_0_0_#e5e7eb,-6px_0_10px_-6px_rgba(15,23,42,0.14)] group-hover:bg-gray-50`}
                  >
                    {canInspect && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onInspectExample?.(example, i);
                        }}
                        className="inline-flex items-center gap-1 whitespace-nowrap rounded border border-gray-200 bg-white px-2 py-1 text-xs font-medium text-gray-700 shadow-sm transition-colors hover:border-gray-300 hover:bg-gray-50 hover:text-gray-900"
                      >
                        <TableIcon className="h-3.5 w-3.5 text-gray-500" />
                        <span>{t("Show rows")}</span>
                      </button>
                    )}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
