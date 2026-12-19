import * as Tooltip from "@radix-ui/react-tooltip";
import {
  DataTablesColumnStats,
  GeostatsAttribute,
} from "@seasketch/geostats-types";
import { useTranslation } from "react-i18next";
import {
  formatColumnRange,
  formatCount,
  formatMeasurement,
  formatShare,
} from "../previewInsights";
import {
  ColumnNullStats,
  computeColumnNullStats,
} from "../sections/columnRoleMetadata";
import { HIGH_NULL_SHARE_WARNING_THRESHOLD } from "./ColumnMetadataBadges";

export const MAX_TOOLTIP_VALUES = 12;
const MAX_INTEGER_BARS = 31;
const CONTINUOUS_BIN_COUNT = 20;

export interface CategoricalTooltipData {
  kind: "categorical";
  values: string[];
  remainingCount: number;
  totalDistinct: number;
}

export interface NumericHistogramBin {
  start: number;
  end: number;
  count: number;
}

export interface NumericTooltipData {
  kind: "numeric";
  min: number;
  max: number;
  bins: NumericHistogramBin[];
  maxBinCount: number;
  distinctCount: number;
  sampleValueCount: number;
  isComplete: boolean;
  mean: number | null;
  median: number | null;
  isYearLike: boolean;
}

export type ColumnTooltipData = CategoricalTooltipData | NumericTooltipData;

function isYearLikeRange(min: number, max: number): boolean {
  return (
    Number.isInteger(min) &&
    Number.isInteger(max) &&
    min >= 1800 &&
    max <= 2200
  );
}

function readPrecomputedHistogram(
  attr: GeostatsAttribute
): [number, number][] | null {
  if (!("stats" in attr) || !attr.stats || typeof attr.stats !== "object") {
    return null;
  }
  const raw = (attr.stats as { histogram?: unknown }).histogram;
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const pairs: [number, number][] = [];
  for (const item of raw) {
    if (
      Array.isArray(item) &&
      typeof item[0] === "number" &&
      Number.isFinite(item[0]) &&
      typeof item[1] === "number" &&
      Number.isFinite(item[1]) &&
      item[1] >= 0
    ) {
      pairs.push([item[0], item[1]]);
    }
  }
  return pairs.length > 0 ? pairs : null;
}

function weightedMedian(pairs: [number, number][], totalCount: number): number {
  const sorted = pairs.slice().sort((a, b) => a[0] - b[0]);
  const target = totalCount / 2;
  let running = 0;
  for (let i = 0; i < sorted.length; i += 1) {
    running += sorted[i][1];
    if (running >= target) {
      return sorted[i][0];
    }
  }
  return sorted[sorted.length - 1][0];
}

export function buildNumericTooltipData(
  attr?: GeostatsAttribute
): NumericTooltipData | null {
  if (!attr || attr.type !== "number") return null;

  const rawValues = attr.values;
  const pairs: [number, number][] = [];
  if (rawValues && typeof rawValues === "object" && !Array.isArray(rawValues)) {
    for (const [key, rawCount] of Object.entries(rawValues)) {
      const value = Number(key);
      const count = Number(rawCount);
      if (Number.isFinite(value) && Number.isFinite(count) && count > 0) {
        pairs.push([value, count]);
      }
    }
  }

  const precomputed = pairs.length === 0 ? readPrecomputedHistogram(attr) : null;
  if (pairs.length === 0 && !precomputed) return null;

  const sourcePairs = pairs.length > 0 ? pairs : precomputed!;
  let dataMin = Infinity;
  let dataMax = -Infinity;
  let totalCount = 0;
  let weightedSum = 0;
  let allIntegers = true;

  for (const [value, count] of sourcePairs) {
    if (value < dataMin) dataMin = value;
    if (value > dataMax) dataMax = value;
    totalCount += count;
    weightedSum += value * count;
    if (!Number.isInteger(value)) allIntegers = false;
  }

  if (totalCount <= 0 || !Number.isFinite(dataMin) || !Number.isFinite(dataMax)) {
    return null;
  }

  const min =
    typeof attr.min === "number" && Number.isFinite(attr.min)
      ? attr.min
      : dataMin;
  const max =
    typeof attr.max === "number" && Number.isFinite(attr.max)
      ? attr.max
      : dataMax;

  const distinctCount =
    typeof attr.countDistinct === "number" &&
    Number.isFinite(attr.countDistinct) &&
    attr.countDistinct > 0
      ? attr.countDistinct
      : sourcePairs.length;

  const isComplete =
    pairs.length > 0 &&
    (typeof attr.countDistinct !== "number" ||
      pairs.length >= attr.countDistinct);

  let bins: NumericHistogramBin[];
  if (min >= max) {
    bins = [{ start: min, end: max, count: totalCount }];
  } else if (
    allIntegers &&
    Number.isInteger(min) &&
    Number.isInteger(max) &&
    max - min + 1 <= MAX_INTEGER_BARS
  ) {
    const span = max - min + 1;
    bins = Array.from({ length: span }, (_, idx) => ({
      start: min + idx,
      end: min + idx,
      count: 0,
    }));
    for (const [value, count] of sourcePairs) {
      const idx = Math.round(value - min);
      if (idx >= 0 && idx < span) {
        bins[idx].count += count;
      }
    }
  } else {
    const binCount = CONTINUOUS_BIN_COUNT;
    const width = (max - min) / binCount;
    bins = Array.from({ length: binCount }, (_, idx) => ({
      start: min + idx * width,
      end: idx === binCount - 1 ? max : min + (idx + 1) * width,
      count: 0,
    }));
    for (const [value, count] of sourcePairs) {
      const normalized = (value - min) / (max - min);
      const idx = Math.max(
        0,
        Math.min(binCount - 1, Math.floor(normalized * binCount))
      );
      bins[idx].count += count;
    }
  }

  const maxBinCount = bins.reduce((best, bin) => Math.max(best, bin.count), 0);
  if (maxBinCount <= 0) return null;

  return {
    kind: "numeric",
    min,
    max,
    bins,
    maxBinCount,
    distinctCount,
    sampleValueCount: sourcePairs.length,
    isComplete,
    mean: isComplete ? weightedSum / totalCount : null,
    median: isComplete ? weightedMedian(sourcePairs, totalCount) : null,
    isYearLike: isYearLikeRange(min, max),
  };
}

export function buildCategoricalTooltipData(
  attr?: GeostatsAttribute
): CategoricalTooltipData | null {
  if (!attr) return null;
  if (
    attr.type === "number" &&
    typeof attr.min === "number" &&
    typeof attr.max === "number"
  ) {
    return null;
  }
  const rawValues = attr.values;
  if (!rawValues || typeof rawValues !== "object" || Array.isArray(rawValues)) {
    return null;
  }
  const entries = Object.entries(rawValues);
  if (entries.length === 0) return null;
  const sorted = entries
    .sort((a, b) => Number(b[1]) - Number(a[1]) || a[0].localeCompare(b[0]))
    .slice(0, MAX_TOOLTIP_VALUES)
    .map(([value]) => value);
  const totalDistinct =
    typeof attr.countDistinct === "number" &&
    Number.isFinite(attr.countDistinct) &&
    attr.countDistinct > 0
      ? attr.countDistinct
      : entries.length;
  return {
    kind: "categorical",
    values: sorted,
    remainingCount: Math.max(0, totalDistinct - sorted.length),
    totalDistinct,
  };
}

export function buildColumnTooltipData(
  attr?: GeostatsAttribute
): ColumnTooltipData | null {
  if (!attr) return null;
  if (attr.type === "number") {
    return buildNumericTooltipData(attr);
  }
  return buildCategoricalTooltipData(attr);
}

function formatNumericStat(value: number, isYearLike: boolean): string {
  if (isYearLike) {
    return Number.isInteger(value) ? String(value) : value.toFixed(1);
  }
  return formatMeasurement(value);
}

export function NumericHistogramBody({ data }: { data: NumericTooltipData }) {
  const { t } = useTranslation("admin:data");
  const range = formatColumnRange(data.min, data.max);
  const svgWidth = 224;
  const svgHeight = 52;
  const topPad = 3;
  const bottomPad = 2;
  const plotHeight = svgHeight - topPad - bottomPad;
  const barGap = data.bins.length > 24 ? 1 : 2;
  const barWidth = Math.max(
    2,
    (svgWidth - barGap * (data.bins.length - 1)) / data.bins.length
  );

  return (
    <div className="w-56">
      <div className="mb-1.5 flex items-baseline justify-between gap-2 text-[11px]">
        <span className="font-medium text-gray-200">{t("Distribution")}</span>
        <span className="tabular-nums text-gray-400">
          {data.distinctCount === 1
            ? t("1 distinct")
            : t("{{n}} distinct", {
                n: data.distinctCount.toLocaleString(),
              })}
        </span>
      </div>

      <svg
        viewBox={`0 0 ${svgWidth} ${svgHeight}`}
        className="block h-[52px] w-full overflow-visible"
        role="img"
        aria-label={t("Histogram from {{min}} to {{max}}", range)}
      >
        {data.bins.map((bin, idx) => {
          const x = idx * (barWidth + barGap);
          if (bin.count <= 0) {
            return (
              <rect
                key={idx}
                x={x}
                y={svgHeight - bottomPad - 1}
                width={barWidth}
                height={1}
                rx={0.5}
                className="fill-gray-700"
              />
            );
          }
          const rawHeight = (bin.count / data.maxBinCount) * plotHeight;
          const h = Math.max(2.5, rawHeight);
          const y = svgHeight - bottomPad - h;
          return (
            <rect
              key={idx}
              x={x}
              y={y}
              width={barWidth}
              height={h}
              rx={1}
              className="fill-blue-400"
            />
          );
        })}
        <line
          x1={0}
          y1={svgHeight - bottomPad + 0.5}
          x2={svgWidth}
          y2={svgHeight - bottomPad + 0.5}
          className="stroke-gray-700"
          strokeWidth={1}
        />
      </svg>

      <div className="mt-1 flex items-center justify-between font-mono text-[10px] tabular-nums text-gray-400">
        <span>{range.min}</span>
        <span>{range.max}</span>
      </div>

      {data.isComplete && data.mean !== null && data.median !== null ? (
        <div className="mt-2 flex items-center justify-between gap-3 border-t border-gray-700/80 pt-1.5 text-[11px] tabular-nums text-gray-300">
          <span>
            <span className="text-gray-400">{t("Median")} </span>
            <span className="font-mono text-white">
              {formatNumericStat(data.median, data.isYearLike)}
            </span>
          </span>
          <span>
            <span className="text-gray-400">{t("Mean")} </span>
            <span className="font-mono text-white">
              {formatNumericStat(data.mean, data.isYearLike)}
            </span>
          </span>
        </div>
      ) : !data.isComplete ? (
        <div className="mt-2 border-t border-gray-700/80 pt-1.5 text-[10px] text-gray-400">
          {t("Based on top {{valueCount}} values", {
            valueCount: data.sampleValueCount.toLocaleString(),
          })}
        </div>
      ) : null}
    </div>
  );
}

function TooltipNullFooter({
  nullStats,
}: {
  nullStats: ColumnNullStats | null;
}) {
  const { t } = useTranslation("admin:data");
  if (!nullStats) return null;

  if (!nullStats.hasNulls) {
    return (
      <div className="mt-2 border-t border-gray-700/80 pt-1.5 text-[11px] text-gray-400">
        {t("No blank/null values")}
      </div>
    );
  }

  const isWarning = nullStats.nullShare > HIGH_NULL_SHARE_WARNING_THRESHOLD;
  return (
    <div className="mt-2 flex items-baseline justify-between gap-3 border-t border-gray-700/80 pt-1.5 text-[11px] tabular-nums">
      <span className="text-gray-400">{t("Blank/null")}</span>
      <span className={isWarning ? "font-medium text-amber-300" : "text-gray-200"}>
        {t("{{pct}} ({{nulls}} of {{total}})", {
          pct: formatShare(nullStats.nullShare),
          nulls: formatCount(nullStats.nullCount),
          total: formatCount(nullStats.totalCount),
        })}
      </span>
    </div>
  );
}

function columnTypeLabel(
  type: GeostatsAttribute["type"],
  t: (key: string) => string
): string {
  switch (type) {
    case "number":
      return t("Number");
    case "boolean":
      return t("Boolean");
    case "null":
      return t("All null");
    default:
      return t("Text");
  }
}

/**
 * Displays a column's summary hint ("5 values", "1.2 to 29", or "All null")
 * with a Radix tooltip showing type/value metadata consistent with Column Roles:
 * top distinct values (truncated past 12) or a compact distribution histogram
 * for numeric columns, plus blank/null share and row counts when `columnStats`
 * is provided.
 */
export default function ColumnHintTooltip({
  hint,
  attribute,
  columnStats,
}: {
  hint: string;
  attribute?: GeostatsAttribute;
  columnStats?: DataTablesColumnStats;
}) {
  const { t } = useTranslation("admin:data");
  const tooltipData = buildColumnTooltipData(attribute);
  const nullStats = computeColumnNullStats(attribute, columnStats);

  const isAllNull =
    Boolean(attribute) &&
    (attribute!.type === "null" || attribute!.count === 0);
  const hasNumericRange =
    attribute?.type === "number" &&
    typeof attribute.min === "number" &&
    Number.isFinite(attribute.min) &&
    typeof attribute.max === "number" &&
    Number.isFinite(attribute.max);
  const hasDistinct =
    typeof attribute?.countDistinct === "number" && attribute.countDistinct > 0;

  const hasFallbackBody =
    Boolean(attribute) &&
    (isAllNull || Boolean(nullStats) || hasNumericRange || hasDistinct);

  if (!tooltipData && !hasFallbackBody) {
    return <span className="text-xs text-gray-500">{hint}</span>;
  }

  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <span
          tabIndex={0}
          className="inline-block cursor-help border-b border-dotted border-gray-400 text-xs text-gray-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
        >
          {hint}
        </span>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content
          side="right"
          align="start"
          sideOffset={8}
          className="z-[60] max-w-xs rounded-md bg-gray-900 px-3 py-2 text-xs leading-snug text-white shadow-lg"
        >
          {tooltipData?.kind === "categorical" ? (
            <>
              <div className="mb-1.5 flex items-baseline justify-between gap-3 text-[11px]">
                <span className="font-medium text-gray-200">
                  {tooltipData.remainingCount > 0
                    ? t("Top values ({{total}} distinct)", {
                        total: formatCount(tooltipData.totalDistinct),
                      })
                    : tooltipData.totalDistinct === 1
                    ? t("1 value")
                    : t("Values ({{total}})", {
                        total: formatCount(tooltipData.totalDistinct),
                      })}
                </span>
                {attribute && (
                  <span className="text-gray-400">
                    {columnTypeLabel(attribute.type, t)}
                  </span>
                )}
              </div>
              <ul className="space-y-0.5 font-mono">
                {tooltipData.values.map((val) => (
                  <li key={val} className="truncate" title={val}>
                    {val === "" ? t("(empty)") : val}
                  </li>
                ))}
              </ul>
              {tooltipData.remainingCount > 0 && (
                <div className="mt-1.5 border-t border-gray-700 pt-1 text-gray-300">
                  {t("…and {{remaining}} more", {
                    remaining: formatCount(tooltipData.remainingCount),
                  })}
                </div>
              )}
              <TooltipNullFooter nullStats={nullStats} />
            </>
          ) : tooltipData?.kind === "numeric" ? (
            <>
              <NumericHistogramBody data={tooltipData} />
              <TooltipNullFooter nullStats={nullStats} />
            </>
          ) : attribute ? (
            <div className="min-w-[11rem]">
              <div className="flex items-baseline justify-between gap-3 text-[11px]">
                <span className="font-medium text-gray-200">
                  {isAllNull
                    ? t("All null")
                    : columnTypeLabel(attribute.type, t)}
                </span>
                {!isAllNull && hasDistinct && (
                  <span className="tabular-nums text-gray-400">
                    {attribute.countDistinct === 1
                      ? t("1 distinct")
                      : t("{{n}} distinct", {
                          n: formatCount(attribute.countDistinct!),
                        })}
                  </span>
                )}
              </div>
              {!isAllNull && hasNumericRange && (
                <div className="mt-1 font-mono tabular-nums text-gray-200">
                  {(() => {
                    const range = formatColumnRange(
                      attribute.min!,
                      attribute.max!
                    );
                    return (
                      <>
                        {range.min}
                        {/* eslint-disable-next-line i18next/no-literal-string */}
                        {" – "}
                        {range.max}
                      </>
                    );
                  })()}
                </div>
              )}
              {isAllNull && !nullStats && (
                <div className="mt-1 text-[11px] text-gray-400">
                  {t("Every row in this column is blank/null.")}
                </div>
              )}
              <TooltipNullFooter nullStats={nullStats} />
            </div>
          ) : null}
          <Tooltip.Arrow className="fill-gray-900" />
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}
