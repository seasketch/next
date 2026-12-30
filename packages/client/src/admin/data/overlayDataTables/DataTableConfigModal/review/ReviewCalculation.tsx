import { useTranslation } from "react-i18next";
import {
  AuthoringCoverageSummary,
  resolveValueColumnCalculation,
  SourceRowPointer,
} from "@seasketch/data-tables";
import {
  isInternalWhenColumn,
  temporalSourceFilterColumns,
} from "../../../../../dataLayers/dataTableQueryApi";
import { DataTableV2Draft } from "../draftState";
import { formatCount, formatMeasurement } from "../previewInsights";

export default function ReviewCalculation({
  summary,
  draft,
  joinColumn,
  unit,
  units,
  unitNote,
  onInspectRows,
}: {
  summary: AuthoringCoverageSummary;
  draft: DataTableV2Draft;
  joinColumn: string;
  unit: string;
  units: string;
  unitNote: string;
  onInspectRows?: (opts: {
    title: string;
    pointers: SourceRowPointer[];
  }) => void;
}) {
  const { t } = useTranslation("admin:data");
  const { coverage, replicates } = summary;
  const {
    subjectColumn,
    visualizationColumns,
    additionalReplicateIdentifiers,
    filterColumnLabels,
  } = draft;
  const rowPerUnit = !subjectColumn && !additionalReplicateIdentifiers.length;
  const calcSource = {
    columnCalculations: coverage.columnCalculations ?? draft.columnCalculations,
    withinReplicateOp: coverage.withinReplicateOp ?? draft.withinReplicateOp,
  };
  const resolvedColumns = visualizationColumns.map((col) => ({
    column: col,
    calc: resolveValueColumnCalculation(calcSource, col),
  }));
  const primaryCalc = resolvedColumns[0]?.calc ?? {
    withinReplicateOp: coverage.withinReplicateOp,
    weightColumn: null,
    acrossReplicateWeighting: "equal" as const,
  };
  const hasSumCol = resolvedColumns.some(
    (entry) => entry.calc.withinReplicateOp === "sum"
  );
  const hasMeanCol = resolvedColumns.some(
    (entry) => entry.calc.withinReplicateOp === "mean"
  );
  const allMean =
    resolvedColumns.length > 0
      ? !hasSumCol && hasMeanCol
      : coverage.withinReplicateOp === "mean";
  const mixedOps = hasSumCol && hasMeanCol;
  const dynamic = coverage.zeroPopulationMode === "any_missing_subjects";
  const dateFields = temporalSourceFilterColumns(draft.temporal).filter(
    (col) => !isInternalWhenColumn(col)
  );
  const identifiers = Array.from(
    new Set([
      joinColumn,
      ...(dateFields.length || !draft.temporal ? dateFields : [t("date")]),
      ...additionalReplicateIdentifiers,
    ])
  );
  const required = draft.requiredFilterColumns.filter(
    (col) => !draft.hiddenFilterColumns.includes(col)
  );
  const example = replicates.spotChecks.find(
    (check) =>
      check.observationCount > 1 &&
      (!subjectColumn ||
        (replicates.spotChecksGroupedBySubject && check.subject != null)) &&
      (primaryCalc.withinReplicateOp === "mean"
        ? check.withinMean
        : check.withinSum) != null
  );
  const pointer = example?.samplePointer;
  const fieldList = (columns: string[]) => (
    <span className="break-words font-mono text-xs text-gray-800">
      {columns.join(", ")}
    </span>
  );
  const describeColumnRule = (
    calc: ReturnType<typeof resolveValueColumnCalculation>
  ) => {
    if (calc.withinReplicateOp === "mean") {
      if (calc.weightColumn) {
        return calc.acrossReplicateWeighting === "weighted"
          ? t(
              "Weight each value by {{weightColumn}} within each {{unit}}, then pool across {{units}} at the site so every counted individual has equal weight.",
              { weightColumn: calc.weightColumn, unit, units }
            )
          : t(
              "Compute the {{weightColumn}}-weighted average in each {{unit}}, then average those results equally across {{units}} at the site.",
              { weightColumn: calc.weightColumn, unit, units }
            );
      }
      return t(
        "Average the values in each {{unit}}, then average those results across {{units}} at the site.",
        { unit, units }
      );
    }
    return t(
      "Sum the values in each {{unit}}, then average those totals across {{units}} at the site.",
      { unit, units }
    );
  };
  const shortColumnRule = (
    calc: ReturnType<typeof resolveValueColumnCalculation>
  ) => {
    if (calc.withinReplicateOp === "mean") {
      if (calc.weightColumn) {
        return t("Measurement · weighted by {{weight}}", {
          weight: calc.weightColumn,
        });
      }
      return t("Measurement · averaged");
    }
    return t("Quantity · summed");
  };
  return (
    <section className="space-y-2 text-sm">
      <h4 className="font-semibold text-gray-900">
        {t("How site averages are calculated")}
      </h4>
      <dl className="divide-y divide-gray-100 rounded-lg border border-gray-200 text-gray-700">
        <div className="grid gap-1 px-4 py-3 sm:grid-cols-[9rem_minmax(0,1fr)]">
          <dt className="font-medium">{t("Value columns")}</dt>
          <dd className="min-w-0 break-words">
            {resolvedColumns.length <= 4 ? (
              <ul className="space-y-1">
                {resolvedColumns.map(({ column, calc }) => (
                  <li
                    key={column}
                    className="flex flex-wrap items-baseline gap-x-2"
                  >
                    {filterColumnLabels[column] &&
                      filterColumnLabels[column] !== column && (
                        <span>{filterColumnLabels[column]}</span>
                      )}
                    {fieldList([column])}
                    <span className="text-xs text-gray-500">
                      {shortColumnRule(calc)}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <details>
                <summary className="cursor-pointer text-blue-700">
                  {t("{{n}} value columns", { n: resolvedColumns.length })}
                </summary>
                <ul className="mt-2 max-h-48 space-y-1 overflow-auto">
                  {resolvedColumns.map(({ column, calc }) => (
                    <li
                      key={column}
                      className="flex flex-wrap items-baseline gap-x-2"
                    >
                      {fieldList([column])}
                      {filterColumnLabels[column] && (
                        <span className="text-gray-500">
                          {filterColumnLabels[column]}
                        </span>
                      )}
                      <span className="text-xs text-gray-500">
                        {shortColumnRule(calc)}
                      </span>
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {required.length > 0 && (
              <div className="mt-1 text-gray-600">
                {t("Required filters · {{names}}", {
                  names: required
                    .map((name) => filterColumnLabels[name] || name)
                    .join(", "),
                })}
              </div>
            )}
          </dd>
        </div>
        <div className="grid gap-1 px-4 py-3 sm:grid-cols-[9rem_minmax(0,1fr)]">
          <dt className="break-words font-medium">
            {t("One {{unit}}", { unit })}
            {unitNote.startsWith("(") && (
              <div className="mt-1 text-xs font-normal text-gray-500">
                {unitNote}
              </div>
            )}
          </dt>
          <dd className="min-w-0 space-y-1 break-words">
            {rowPerUnit ? (
              t(
                "Each retained row counts separately, even at the same site and time."
              )
            ) : (
              <>
                {identifiers.length > 5 ? (
                  <details>
                    <summary className="cursor-pointer text-blue-700">
                      {t("Grouped by {{n}} fields", { n: identifiers.length })}
                    </summary>
                    {fieldList(identifiers)}
                  </details>
                ) : (
                  <div>
                    {t("Grouped by")} {fieldList(identifiers)}
                  </div>
                )}
                {resolvedColumns.length <= 1 ? (
                  <p>{describeColumnRule(primaryCalc)}</p>
                ) : (
                  <ul className="space-y-1">
                    {resolvedColumns.map(({ column, calc }) => (
                      <li key={column}>
                        {fieldList([column])}
                        {/* eslint-disable-next-line i18next/no-literal-string */}
                        {": "}
                        {describeColumnRule(calc)}
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
            {unitNote && !unitNote.startsWith("(") && (
              <p className="font-medium">{unitNote}</p>
            )}
            {example && !rowPerUnit && (
              <details>
                <summary className="cursor-pointer text-blue-700">
                  {t("See an example from this file")}
                </summary>
                <div className="mt-2 space-y-1 rounded-md bg-gray-50 p-3">
                  <div className="font-mono text-xs">
                    {pointer?.label ||
                      [example.joinKey, example.periodKey, example.subject]
                        .filter(Boolean)
                        .join(" · ")}
                  </div>
                  {example.perColumn &&
                  resolvedColumns.length > 1 &&
                  resolvedColumns.some(({ column }) =>
                    Boolean(example.perColumn?.[column])
                  ) ? (
                    <ul className="space-y-0.5">
                      {resolvedColumns.map(({ column, calc }) => {
                        const colRes = example.perColumn?.[column];
                        if (!colRes) return null;
                        return (
                          <li key={column}>
                            {calc.withinReplicateOp === "mean"
                              ? colRes.weightColumn &&
                                colRes.withinWeightedMean != null
                                ? t(
                                    "{{n}} rows of {{column}} (total {{weightColumn}} = {{weightTotal}}) have a weighted average of {{result}}.",
                                    {
                                      n: formatCount(example.observationCount),
                                      column,
                                      weightColumn: colRes.weightColumn,
                                      weightTotal: formatCount(
                                        colRes.withinWeightSum ?? 0
                                      ),
                                      result: formatMeasurement(
                                        colRes.withinWeightedMean
                                      ),
                                    }
                                  )
                                : t(
                                    "{{n}} values of {{column}} average {{result}}.",
                                    {
                                      n: formatCount(example.observationCount),
                                      column,
                                      result: formatMeasurement(
                                        colRes.withinMean
                                      ),
                                    }
                                  )
                              : t(
                                  "{{n}} values of {{column}} sum to {{result}}.",
                                  {
                                    n: formatCount(example.observationCount),
                                    column,
                                    result: formatMeasurement(colRes.withinSum),
                                  }
                                )}
                          </li>
                        );
                      })}
                    </ul>
                  ) : (
                    <p>
                      {primaryCalc.withinReplicateOp === "mean"
                        ? example.weightColumn &&
                          example.withinWeightedMean != null
                          ? t(
                              "{{n}} rows of {{column}} (total {{weightColumn}} = {{weightTotal}}) have a weighted average of {{result}}.",
                              {
                                n: formatCount(example.observationCount),
                                column: example.valueColumn,
                                weightColumn: example.weightColumn,
                                weightTotal: formatCount(
                                  example.withinWeightSum ?? 0
                                ),
                                result: formatMeasurement(
                                  example.withinWeightedMean
                                ),
                              }
                            )
                          : t("{{n}} values of {{column}} average {{result}}.", {
                              n: formatCount(example.observationCount),
                              column: example.valueColumn,
                              result: formatMeasurement(example.withinMean),
                            })
                        : t("{{n}} values of {{column}} sum to {{result}}.", {
                            n: formatCount(example.observationCount),
                            column: example.valueColumn,
                            result: formatMeasurement(example.withinSum),
                          })}
                    </p>
                  )}
                  {onInspectRows &&
                    pointer &&
                    pointer.parquetRows.length > 0 && (
                      <button
                        type="button"
                        className="text-blue-700 hover:underline"
                        onClick={() =>
                          onInspectRows({
                            title: t("Rows in this {{unit}}", { unit }),
                            pointers: [pointer],
                          })
                        }
                      >
                        {t("Show source rows")}
                      </button>
                    )}
                </div>
              </details>
            )}
          </dd>
        </div>
        {subjectColumn && (
          <div className="grid gap-1 px-4 py-3 sm:grid-cols-[9rem_minmax(0,1fr)]">
            <dt className="font-medium">{t("Missing records")}</dt>
            <dd className="space-y-1">
              <p>
                {allMean
                  ? t(
                      "Only {{units}} with a measurement contribute to the mean. Recorded zeros count, but a missing row is not a measurement.",
                      { units }
                    )
                  : dynamic
                    ? mixedOps
                      ? t(
                          "For Quantity columns, if the selected subject has no row, its value defaults to zero (including {{units}} where it was not observed). Measurement columns always exclude missing rows.",
                          { units }
                        )
                      : t(
                          "If the selected subject has no row, its value defaults to zero. This can lower the average by including {{units}} where it was never measured.",
                          { units }
                        )
                    : t(
                        "Only {{units}} with a recorded value for the selected subject contribute. Recorded zeros count; missing rows and blanks do not.",
                        { units }
                      )}
              </p>
              {dynamic && !allMean && (
                <p className="text-gray-500">
                  {t(
                    "If the subject has only blank values for an event, that event is excluded instead."
                  )}
                </p>
              )}
            </dd>
          </div>
        )}
      </dl>
    </section>
  );
}
