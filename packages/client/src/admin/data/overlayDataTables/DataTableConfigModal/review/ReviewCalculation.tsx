import { useTranslation } from "react-i18next";
import {
  AuthoringCoverageSummary,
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
  const mean = coverage.withinReplicateOp === "mean";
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
      (mean ? check.withinMean : check.withinSum) != null
  );
  const pointer = example?.samplePointer;
  const fieldList = (columns: string[]) => (
    <span className="break-words font-mono text-xs text-gray-800">
      {columns.join(", ")}
    </span>
  );
  return (
    <section className="space-y-2 text-sm">
      <h4 className="font-semibold text-gray-900">
        {t("How site averages are calculated")}
      </h4>
      <dl className="divide-y divide-gray-100 rounded-lg border border-gray-200 text-gray-700">
        <div className="grid gap-1 px-4 py-3 sm:grid-cols-[9rem_minmax(0,1fr)]">
          <dt className="font-medium">{t("Measurements")}</dt>
          <dd className="min-w-0 break-words">
            {visualizationColumns.length <= 2 ? (
              visualizationColumns.map((column) => (
                <div key={column}>
                  {filterColumnLabels[column] &&
                    filterColumnLabels[column] !== column && (
                      <span className="mr-2">{filterColumnLabels[column]}</span>
                    )}
                  {fieldList([column])}
                </div>
              ))
            ) : (
              <details>
                <summary className="cursor-pointer text-blue-700">
                  {t("{{n}} value columns", { n: visualizationColumns.length })}
                </summary>
                <ul className="mt-2 max-h-48 space-y-1 overflow-auto">
                  {visualizationColumns.map((col) => (
                    <li key={col}>
                      {fieldList([col])}{" "}
                      {filterColumnLabels[col] && (
                        <span className="text-gray-500">
                          {filterColumnLabels[col]}
                        </span>
                      )}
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
                <p>
                  {mean
                    ? t(
                        "Average the values in each {{unit}}, then average those results across {{units}} at the site.",
                        { unit, units }
                      )
                    : t(
                        "Sum the values in each {{unit}}, then average those totals across {{units}} at the site.",
                        { unit, units }
                      )}
                </p>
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
                  <p>
                    {mean
                      ? t("{{n}} values of {{column}} average {{result}}.", {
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
                {mean
                  ? t(
                      "Only {{units}} with a measurement contribute to the mean. Recorded zeros count, but a missing row is not a measurement.",
                      { units }
                    )
                  : dynamic
                  ? t(
                      "If the selected subject has no row, its value defaults to zero. This can lower the average by including {{units}} where it was never measured.",
                      { units }
                    )
                  : t(
                      "Only {{units}} with a recorded value for the selected subject contribute. Recorded zeros count; missing rows and blanks do not.",
                      { units }
                    )}
              </p>
              {dynamic && !mean && (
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
