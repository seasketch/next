import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AuthoringCoverageSummary } from "@seasketch/data-tables";
import {
  ExclamationCircleIcon,
  ExclamationIcon,
  InformationCircleIcon,
  ChevronDownIcon,
  ChevronRightIcon,
} from "@heroicons/react/outline";
import { capitalizeUnit } from "../draftState";

export default function DataTableDropFunnel({
  summary,
  unitPlural,
}: {
  summary: AuthoringCoverageSummary;
  unitPlural: string;
}) {
  const { t } = useTranslation("admin:data");
  const [expandedPanel, setExpandedPanel] = useState<
    "exclusions" | "nodata" | "unmatched" | "unknownSubjects" | "dates" | null
  >(null);

  const { funnel, warnings } = summary;
  const toggle = (
    key: "exclusions" | "nodata" | "unmatched" | "unknownSubjects" | "dates"
  ) => setExpandedPanel((prev) => (prev === key ? null : key));

  const blockingErrors = warnings.filter((w) => w.severity === "error");
  const advisories = warnings.filter((w) => w.severity !== "error");

  return (
    <div className="space-y-3">
      {/* Funnel strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
        <FunnelCard
          label={t("Source rows")}
          value={funnel.sourceRows.toLocaleString()}
          tone="neutral"
        />
        <FunnelCard
          label={t("Excluded rows")}
          value={funnel.exclusions.totalDroppedRows.toLocaleString()}
          tone={funnel.exclusions.totalDroppedRows > 0 ? "info" : "muted"}
          expandable={funnel.exclusions.perRule.length > 0}
          expanded={expandedPanel === "exclusions"}
          onClick={
            funnel.exclusions.perRule.length > 0
              ? () => toggle("exclusions")
              : undefined
          }
        />
        <FunnelCard
          label={t("No-data cells")}
          value={funnel.nodata.totalCellsConverted.toLocaleString()}
          tone={funnel.nodata.totalCellsConverted > 0 ? "info" : "muted"}
          expandable={funnel.nodata.perColumn.length > 0}
          expanded={expandedPanel === "nodata"}
          onClick={
            funnel.nodata.perColumn.length > 0
              ? () => toggle("nodata")
              : undefined
          }
        />
        <FunnelCard
          label={t("Sites not on map")}
          value={
            funnel.unknownJoinFeatures.distinctCount > 0
              ? `${funnel.unknownJoinFeatures.distinctCount.toLocaleString()} (${funnel.unknownJoinFeatures.rowCount.toLocaleString()})`
              : "0"
          }
          tone={
            funnel.unknownJoinFeatures.distinctCount > 0 ? "warn" : "muted"
          }
          expandable={funnel.unknownJoinFeatures.samples.length > 0}
          expanded={expandedPanel === "unmatched"}
          onClick={
            funnel.unknownJoinFeatures.samples.length > 0
              ? () => toggle("unmatched")
              : undefined
          }
        />
        <FunnelCard
          label={t("Unknown species")}
          value={
            funnel.unknownSubjects.taxonSourcePresent
              ? funnel.unknownSubjects.distinctCount.toLocaleString()
              : t("N/A")
          }
          tone={
            funnel.unknownSubjects.taxonSourcePresent &&
            funnel.unknownSubjects.distinctCount > 0
              ? "warn"
              : "muted"
          }
          expandable={funnel.unknownSubjects.samples.length > 0}
          expanded={expandedPanel === "unknownSubjects"}
          onClick={
            funnel.unknownSubjects.samples.length > 0
              ? () => toggle("unknownSubjects")
              : undefined
          }
        />
        <FunnelCard
          label={t("Unreadable dates")}
          value={funnel.unparseableDates.rowCount.toLocaleString()}
          tone={funnel.unparseableDates.rowCount > 0 ? "error" : "muted"}
          expandable={funnel.unparseableDates.samples.length > 0}
          expanded={expandedPanel === "dates"}
          onClick={
            funnel.unparseableDates.samples.length > 0
              ? () => toggle("dates")
              : undefined
          }
        />
        <FunnelCard
          label={t("Retained rows")}
          value={funnel.retainedRows.toLocaleString()}
          subtitle={t("{{replicates}} {{unit}} · {{obs}} non-zero obs", {
            replicates: funnel.replicates.toLocaleString(),
            unit: unitPlural,
            obs: funnel.observations.toLocaleString(),
          })}
          tone="success"
        />
      </div>

      {/* Expandable detail drawer for whichever funnel step is clicked */}
      {expandedPanel === "exclusions" && funnel.exclusions.perRule.length > 0 && (
        <div className="rounded-md border border-blue-200 bg-blue-50/70 px-3 py-2 text-xs text-blue-950">
          <div className="font-medium mb-1">
            {t("Rows excluded per rule")}
          </div>
          <ul className="space-y-0.5">
            {funnel.exclusions.perRule.map((r) => (
              <li key={r.ruleId} className="flex justify-between">
                <span>{r.label || r.ruleId}</span>
                <span className="font-mono">
                  {r.droppedRows.toLocaleString()}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {expandedPanel === "nodata" && funnel.nodata.perColumn.length > 0 && (
        <div className="rounded-md border border-blue-200 bg-blue-50/70 px-3 py-2 text-xs text-blue-950">
          <div className="font-medium mb-1">
            {t("Missing-value codes converted to blank by column")}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-blue-200 text-blue-800">
                  <th className="py-1 pr-3">{t("Column")}</th>
                  <th className="py-1 pr-3">{t("Cells converted")}</th>
                  <th className="py-1 pr-3">{t("Min (before → after)")}</th>
                  <th className="py-1">{t("Mean (before → after)")}</th>
                </tr>
              </thead>
              <tbody>
                {funnel.nodata.perColumn.map((c) => (
                  <tr key={c.column} className="border-b border-blue-100">
                    <td className="py-1 pr-3 font-mono">
                      {c.column}
                      {c.isJoinOrReplicateColumn && (
                        <span className="ml-1.5 rounded bg-amber-200 px-1 py-0.5 text-[10px] font-sans text-amber-900">
                          {t("Site / ID column")}
                        </span>
                      )}
                    </td>
                    <td className="py-1 pr-3 font-mono">
                      {c.matchedCells.toLocaleString()}
                    </td>
                    <td className="py-1 pr-3 font-mono">
                      {/* eslint-disable-next-line i18next/no-literal-string */}
                      {formatNum(c.beforeMin)} → {formatNum(c.afterMin)}
                    </td>
                    <td className="py-1 font-mono">
                      {/* eslint-disable-next-line i18next/no-literal-string */}
                      {formatNum(c.beforeMean)} → {formatNum(c.afterMean)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {expandedPanel === "unmatched" &&
        funnel.unknownJoinFeatures.samples.length > 0 && (
          <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950">
            <div className="font-medium mb-1">
              {t(
                "Top site names in this table that do not match any feature on the map layer"
              )}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {funnel.unknownJoinFeatures.samples.slice(0, 20).map((s) => (
                <span
                  key={s.key}
                  className="inline-flex items-center rounded bg-white/90 border border-amber-200 px-1.5 py-0.5 font-mono"
                >
                  {s.key}{" "}
                  <span className="ml-1 text-amber-700">
                    ({s.rowCount.toLocaleString()})
                  </span>
                </span>
              ))}
            </div>
          </div>
        )}

      {expandedPanel === "unknownSubjects" &&
        funnel.unknownSubjects.samples.length > 0 && (
          <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950">
            <div className="font-medium mb-1">
              {t("Species or subject codes missing from the lookup table")}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {funnel.unknownSubjects.samples.slice(0, 20).map((s) => (
                <span
                  key={s.key}
                  className="inline-flex items-center rounded bg-white/90 border border-amber-200 px-1.5 py-0.5 font-mono"
                >
                  {s.key}{" "}
                  <span className="ml-1 text-amber-700">
                    ({s.rowCount.toLocaleString()})
                  </span>
                </span>
              ))}
            </div>
          </div>
        )}

      {expandedPanel === "dates" &&
        funnel.unparseableDates.samples.length > 0 && (
          <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-950">
            <div className="font-medium mb-1">
              {t("Sample date values that could not be read")}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {funnel.unparseableDates.samples.slice(0, 15).map((sample, i) => (
                <span
                  key={`${sample}-${i}`}
                  className="rounded bg-white border border-red-200 px-1.5 py-0.5 font-mono"
                >
                  {sample}
                </span>
              ))}
            </div>
          </div>
        )}

      {/* Explicit zero rows summary line */}
      {funnel.foldedZeroRows > 0 && (
        <div className="text-xs text-gray-500">
          {t(
            "{{unitCount}} {{unit}} across the study period · {{obs}} non-zero observations · {{zeros}} explicit zero rows",
            {
              unitCount: funnel.replicates.toLocaleString(),
              unit: capitalizeUnit(unitPlural).toLowerCase(),
              obs: funnel.observations.toLocaleString(),
              zeros: funnel.foldedZeroRows.toLocaleString(),
            }
          )}
        </div>
      )}

      {/* Blocking errors */}
      {blockingErrors.length > 0 && (
        <div className="space-y-1">
          {blockingErrors.map((w, idx) => (
            <div
              key={`${w.code}-${idx}`}
              className="flex items-start gap-2 rounded-md border border-red-300 bg-red-50 px-2.5 py-1.5 text-[11px] leading-snug text-red-900"
            >
              <ExclamationCircleIcon className="h-3.5 w-3.5 shrink-0 text-red-600 mt-0.5" />
              <div>
                <span className="font-semibold mr-1">
                  {t("Needs attention before saving:")}
                </span>
                <span>{w.message}</span>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Advisories */}
      {advisories.length > 0 && (
        <div className="space-y-1">
          {advisories.map((w, idx) => {
            const isWarn = w.severity === "warning";
            return (
              <div
                key={`${w.code}-${idx}`}
                className={`flex items-start gap-2 rounded-md border px-2.5 py-1.5 text-[11px] leading-snug ${
                  isWarn
                    ? "border-amber-200 bg-amber-50/90 text-amber-950"
                    : "border-blue-200 bg-blue-50/80 text-blue-950"
                }`}
              >
                {isWarn ? (
                  <ExclamationIcon className="h-3.5 w-3.5 shrink-0 text-amber-600 mt-0.5" />
                ) : (
                  <InformationCircleIcon className="h-3.5 w-3.5 shrink-0 text-blue-600 mt-0.5" />
                )}
                <span>{w.message}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function FunnelCard({
  label,
  value,
  subtitle,
  tone,
  expandable,
  expanded,
  onClick,
}: {
  label: string;
  value: string;
  subtitle?: string;
  tone: "neutral" | "info" | "warn" | "error" | "success" | "muted";
  expandable?: boolean;
  expanded?: boolean;
  onClick?: () => void;
}) {
  const toneClasses: Record<typeof tone, string> = {
    neutral: "border-gray-200 bg-white text-gray-900",
    info: "border-blue-200 bg-blue-50/60 text-blue-950",
    warn: "border-amber-300 bg-amber-50 text-amber-950",
    error: "border-red-300 bg-red-50 text-red-950",
    success: "border-emerald-200 bg-emerald-50/70 text-emerald-950",
    muted: "border-gray-200 bg-gray-50/60 text-gray-500",
  };
  const Tag = onClick ? "button" : "div";
  return (
    <Tag
      type={onClick ? "button" : undefined}
      onClick={onClick}
      className={`text-left rounded-md border px-2.5 py-2 transition-colors ${toneClasses[tone]} ${
        onClick ? "hover:ring-1 hover:ring-primary-400 cursor-pointer" : ""
      }`}
    >
      <div className="flex items-center justify-between gap-1 text-[11px] font-medium opacity-80">
        <span className="truncate">{label}</span>
        {expandable &&
          (expanded ? (
            <ChevronDownIcon className="h-3.5 w-3.5 shrink-0" />
          ) : (
            <ChevronRightIcon className="h-3.5 w-3.5 shrink-0" />
          ))}
      </div>
      <div className="mt-0.5 text-sm font-semibold tabular-nums truncate">
        {value}
      </div>
      {subtitle && (
        <div className="mt-0.5 text-[10px] opacity-75 truncate">{subtitle}</div>
      )}
    </Tag>
  );
}

function formatNum(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  if (Math.abs(v) >= 100) return v.toFixed(1);
  if (Math.abs(v) >= 1) return v.toFixed(2);
  return v.toPrecision(3);
}
