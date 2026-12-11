import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AuthoringCoverageSummary } from "@seasketch/data-tables";
import { ChevronDownIcon, ChevronRightIcon } from "@heroicons/react/outline";
import { capitalizeUnit } from "../draftState";

export default function SecondaryDiagnosticsDrawer({
  summary,
  unitSingular,
  unitPlural,
  onAddReplicateIdentifier,
  onAddObservationDetailColumn,
}: {
  summary: AuthoringCoverageSummary;
  unitSingular: string;
  unitPlural: string;
  onAddReplicateIdentifier?: (column: string) => void;
  onAddObservationDetailColumn?: (column: string) => void;
}) {
  const { t } = useTranslation("admin:data");
  const [open, setOpen] = useState(false);

  const { replicates } = summary;
  const varyingCols = replicates.withinEventVaryingSurveyColumns;
  const hasMultipleEventsPerRep =
    replicates.eventsPerReplicateQuantiles.p95 > 1;

  return (
    <div className="rounded-lg border border-gray-200 bg-white">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="w-full flex items-center justify-between px-3 py-2 text-left text-xs font-semibold text-gray-800 hover:bg-gray-50 rounded-lg"
      >
        <div className="flex items-center gap-2">
          {open ? (
            <ChevronDownIcon className="h-4 w-4 text-gray-500" />
          ) : (
            <ChevronRightIcon className="h-4 w-4 text-gray-500" />
          )}
          <span>
            {t("Sampling unit diagnostics & spot-checks · {{unit}}", {
              unit: unitPlural,
            })}
          </span>
          {(varyingCols.length > 0 || hasMultipleEventsPerRep) && (
            <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-medium text-amber-900">
              {t("{{count}} column(s) to check", {
                count: varyingCols.length,
              })}
            </span>
          )}
        </div>
        <span className="text-[11px] font-normal text-gray-400">
          {t("Computed in {{ms}} ms", { ms: Math.round(summary.durationMs) })}
        </span>
      </button>

      {open && (
        <div className="border-t border-gray-200 p-3 space-y-4 text-xs">
          {/* Quantiles */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="rounded-md border border-gray-200 bg-gray-50/70 p-2.5">
              <div className="font-medium text-gray-700 mb-1">
                {t("Sub-samples per {{unit}}", { unit: unitSingular })}
              </div>
              <div className="grid grid-cols-4 gap-2 text-center tabular-nums">
                <QuantileStat
                  label={t("Min")}
                  value={replicates.eventsPerReplicateQuantiles.min}
                />
                <QuantileStat
                  label={t("Median")}
                  value={replicates.eventsPerReplicateQuantiles.p50}
                />
                <QuantileStat
                  label={t("95th %")}
                  value={replicates.eventsPerReplicateQuantiles.p95}
                />
                <QuantileStat
                  label={t("Max")}
                  value={replicates.eventsPerReplicateQuantiles.max}
                />
              </div>
            </div>
            <div className="rounded-md border border-gray-200 bg-gray-50/70 p-2.5">
              <div className="font-medium text-gray-700 mb-1">
                {t("Non-zero observations per {{unit}}", {
                  unit: unitSingular,
                })}
              </div>
              <div className="grid grid-cols-4 gap-2 text-center tabular-nums">
                <QuantileStat
                  label={t("Min")}
                  value={replicates.observationsPerReplicateQuantiles.min}
                />
                <QuantileStat
                  label={t("Median")}
                  value={replicates.observationsPerReplicateQuantiles.p50}
                />
                <QuantileStat
                  label={t("95th %")}
                  value={replicates.observationsPerReplicateQuantiles.p95}
                />
                <QuantileStat
                  label={t("Max")}
                  value={replicates.observationsPerReplicateQuantiles.max}
                />
              </div>
            </div>
          </div>

          {/* Columns that vary within a single [unit] */}
          {varyingCols.length > 0 && (
            <div className="rounded-md border border-amber-200 bg-amber-50/70 p-2.5 space-y-2">
              <div className="font-medium text-amber-950">
                {t("Columns that vary within a single {{unit}}", {
                  unit: unitSingular,
                })}
              </div>
              <p className="text-[11px] text-amber-900">
                {t(
                  "These columns take multiple different values inside the same {{unit}}. If a column identifies a distinct sampling unit (such as depth zone or day), add it to Sampling Unit IDs. If it describes individual sightings (such as fish length or sex), mark it as an observation detail.",
                  { unit: unitSingular }
                )}
              </p>
              <div className="space-y-1">
                {varyingCols.map((col) => (
                  <div
                    key={col}
                    className="flex flex-wrap items-center justify-between gap-2 rounded bg-white/90 border border-amber-200 px-2 py-1"
                  >
                    <span className="font-mono text-gray-900">{col}</span>
                    <div className="flex items-center gap-1.5">
                      {onAddReplicateIdentifier && (
                        <button
                          type="button"
                          onClick={() => onAddReplicateIdentifier(col)}
                          className="rounded border border-blue-200 bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-800 hover:bg-blue-100"
                        >
                          {t("Add to {{unit}} IDs", { unit: unitSingular })}
                        </button>
                      )}
                      {onAddObservationDetailColumn && (
                        <button
                          type="button"
                          onClick={() => onAddObservationDetailColumn(col)}
                          className="rounded border border-gray-200 bg-white px-2 py-0.5 text-[11px] font-medium text-gray-700 hover:bg-gray-100"
                        >
                          {t("Mark as observation detail")}
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Spot-check examples comparing Add vs Average within one unit */}
          {replicates.spotChecks.length > 0 && (
            <div className="space-y-1.5">
              <div className="font-medium text-gray-800">
                {t("Sample {{unit}} — combining multiple rows within a {{singular}}", {
                  unit: capitalizeUnit(unitPlural).toLowerCase(),
                  singular: unitSingular,
                })}
              </div>
              <div className="overflow-x-auto border border-gray-200 rounded-md">
                <table className="w-full text-left text-xs">
                  <thead className="bg-gray-50 border-b border-gray-200 text-[11px] text-gray-600">
                    <tr>
                      <th className="py-1.5 px-2">{t("Site")}</th>
                      <th className="py-1.5 px-2">{t("Period")}</th>
                      <th className="py-1.5 px-2">
                        {t("{{unit}} IDs", {
                          unit: capitalizeUnit(unitSingular),
                        })}
                      </th>
                      <th className="py-1.5 px-2">{t("Rows")}</th>
                      <th className="py-1.5 px-2">{t("Add rows together")}</th>
                      <th className="py-1.5 px-2">{t("Average rows")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {replicates.spotChecks.map((sc, i) => (
                      <tr key={`${sc.joinKey}-${sc.periodKey}-${i}`}>
                        <td className="py-1.5 px-2 font-mono">{sc.joinKey}</td>
                        <td className="py-1.5 px-2 font-mono">
                          {sc.periodKey}
                        </td>
                        <td className="py-1.5 px-2 font-mono text-[11px] text-gray-600">
                          {Object.entries(sc.replicateIdentifiers)
                            .map(([k, v]) => `${k}=${v ?? "—"}`)
                            .join(", ") || "—"}
                        </td>
                        <td className="py-1.5 px-2 tabular-nums">
                          {sc.observationCount}
                        </td>
                        <td className="py-1.5 px-2 font-mono tabular-nums">
                          {sc.withinSum !== null ? sc.withinSum.toFixed(2) : "—"}
                        </td>
                        <td className="py-1.5 px-2 font-mono tabular-nums">
                          {sc.withinMean !== null
                            ? sc.withinMean.toFixed(2)
                            : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function QuantileStat({ label, value }: { label: string; value: number }) {
  return (
    <div>
      <div className="text-[10px] text-gray-500">{label}</div>
      <div className="font-semibold text-gray-900">
        {Number.isInteger(value) ? value.toLocaleString() : value.toFixed(1)}
      </div>
    </div>
  );
}
