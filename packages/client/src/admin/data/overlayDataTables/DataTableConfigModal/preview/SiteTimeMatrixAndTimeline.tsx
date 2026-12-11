import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AuthoringCoverageSummary,
  TIMELINE_RESOLUTIONS,
  TimelineResolution,
} from "@seasketch/data-tables";
import { capitalizeUnit } from "../draftState";
import { linkButtonClassName, selectClassName } from "../components/fieldStyles";
import { datedPeriods, formatCount } from "../previewInsights";

/** Horizontal padding and border of the card that holds the plots (`p-4` plus a 1px border). */
const CHART_CARD_INSET = 34;

/** What the bars and grid cells count. */
type MatrixMetric = "replicates" | "observations" | "checklist";

const DIMENSION_PALETTE = [
  "#2563eb",
  "#059669",
  "#d97706",
  "#7c3aed",
  "#db2777",
  "#0891b2",
  "#dc2626",
  "#4f46e5",
];

function lerpColor(t: number, mode: MatrixMetric): string {
  const clamped = Math.max(0, Math.min(1, t));
  if (mode === "checklist") {
    // Teal-indigo ramp so checklist uniformity vs regional bands pops visually
    const r = Math.round(230 - clamped * 195);
    const g = Math.round(244 - clamped * 145);
    const b = Math.round(248 - clamped * 95);
    // eslint-disable-next-line i18next/no-literal-string
    return `rgb(${r},${g},${b})`;
  }
  // Clean blue ramp for sampling effort / observations
  const r = Math.round(226 - clamped * 196);
  const g = Math.round(239 - clamped * 165);
  const b = Math.round(252 - clamped * 60);
  // eslint-disable-next-line i18next/no-literal-string
  return `rgb(${r},${g},${b})`;
}

/**
 * Where and when surveys happened: a bar chart of survey effort over time
 * above a grid of sites (ordered along the coast) by time period, sharing
 * one time axis.
 */
export default function SiteTimeMatrixAndTimeline({
  summary,
  unitPlural,
  hasSubjectColumn,
  preferredResolution,
  onChangeResolution,
  dimensionColumn,
  dimensionColumnOptions,
  onChangeDimensionColumn,
  onOpenSurveyDates,
}: {
  summary: AuthoringCoverageSummary;
  unitPlural: string;
  hasSubjectColumn: boolean;
  preferredResolution: TimelineResolution | undefined;
  onChangeResolution: (res: TimelineResolution) => void;
  dimensionColumn: string | null;
  dimensionColumnOptions: string[];
  onChangeDimensionColumn: (col: string | null) => void;
  onOpenSurveyDates: () => void;
}) {
  const { t } = useTranslation("admin:data");
  const [matrixMetric, setMatrixMetric] = useState<MatrixMetric>("replicates");
  const [hoveredCell, setHoveredCell] = useState<{
    siteIdx: number;
    periodIdx: number;
    x: number;
    y: number;
  } | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [plotWidth, setPlotWidth] = useState(640);

  const effectiveMatrixMetric: MatrixMetric =
    matrixMetric === "checklist" && !hasSubjectColumn
      ? "replicates"
      : matrixMetric;

  const periods = summary.timeline.periods;
  const sites = summary.siteMatrix.sites;
  const cells = summary.siteMatrix.cells;
  const dimensionValues = summary.siteMatrix.dimensionValues ?? [];
  const hasDimension =
    Boolean(summary.siteMatrix.dimensionColumn) && dimensionValues.length > 0;

  const leftAxisWidth = 176;
  const histHeight = 96;
  const rowHeight = useMemo(() => {
    if (sites.length <= 25) return 14;
    if (sites.length <= 60) return 9;
    if (sites.length <= 150) return 5;
    if (sites.length <= 320) return 3;
    return 2.5;
  }, [sites.length]);
  const matrixHeight = Math.max(
    140,
    Math.min(540, Math.ceil(sites.length * rowHeight))
  );

  // Measure the width left for the plots so the bar chart and grid share one
  // time axis. The chart is only mounted once there are time periods, so
  // re-measure when that changes.
  const hasDatedPeriods = datedPeriods(periods).length > 0;
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      const w = el.clientWidth - leftAxisWidth - CHART_CARD_INSET;
      if (w > 180) setPlotWidth(w);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasDatedPeriods]);

  // Index cells by `${siteIdx}:${periodIdx}` for O(1) hover lookup & aggregated stats
  const cellLookup = useMemo(() => {
    const map = new Map<
      string,
      {
        replicates: number;
        events: number;
        observations: number;
        checklist: number;
        dimCounts: Map<number, number>;
      }
    >();
    let maxVal = 0;
    for (const c of cells) {
      const [sIdx, pIdx, reps, evs, obs, subj, dimIdx] = c;
      const key = `${sIdx}:${pIdx}`;
      let agg = map.get(key);
      if (!agg) {
        agg = {
          replicates: 0,
          events: 0,
          observations: 0,
          checklist: 0,
          dimCounts: new Map(),
        };
        map.set(key, agg);
      }
      agg.replicates += reps;
      agg.events += evs;
      agg.observations += obs;
      agg.checklist = Math.max(agg.checklist, subj);
      if (dimIdx !== undefined) {
        agg.dimCounts.set(dimIdx, (agg.dimCounts.get(dimIdx) ?? 0) + reps);
      }
    }
    for (const agg of map.values()) {
      const v =
        effectiveMatrixMetric === "replicates"
          ? agg.replicates
          : effectiveMatrixMetric === "observations"
            ? agg.observations
            : agg.checklist;
      if (v > maxVal) maxVal = v;
    }
    return { map, maxVal: Math.max(1, maxVal) };
  }, [cells, effectiveMatrixMetric]);

  const unmatchedStartIdx = useMemo(
    () => sites.findIndex((s) => !s.matchedInOverlay),
    [sites]
  );

  // Render Site x Time heatmap onto crisp high-DPI canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || periods.length === 0 || sites.length === 0) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(plotWidth * dpr);
    canvas.height = Math.round(matrixHeight * dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.scale(dpr, dpr);

    ctx.fillStyle = "#f9fafb";
    ctx.fillRect(0, 0, plotWidth, matrixHeight);

    const colW = plotWidth / periods.length;
    const rowH = matrixHeight / sites.length;

    // Subtle alternating column grid for empty gaps
    for (let p = 0; p < periods.length; p++) {
      if (periods[p].replicateCount === 0) {
        ctx.fillStyle = "#f3f4f6";
        ctx.fillRect(p * colW, 0, colW, matrixHeight);
      }
    }

    // Draw populated cells
    for (const [key, agg] of cellLookup.map.entries()) {
      const [sStr, pStr] = key.split(":");
      const sIdx = Number(sStr);
      const pIdx = Number(pStr);
      const val =
        effectiveMatrixMetric === "replicates"
          ? agg.replicates
          : effectiveMatrixMetric === "observations"
            ? agg.observations
            : agg.checklist;
      if (val <= 0) continue;

      if (hasDimension && agg.dimCounts.size > 0) {
        let bestDim = 0;
        let bestCount = -1;
        for (const [dIdx, cnt] of agg.dimCounts.entries()) {
          if (cnt > bestCount) {
            bestCount = cnt;
            bestDim = dIdx;
          }
        }
        ctx.fillStyle = DIMENSION_PALETTE[bestDim % DIMENSION_PALETTE.length];
        ctx.globalAlpha =
          0.35 + 0.65 * Math.min(1, Math.log1p(val) / Math.log1p(cellLookup.maxVal));
      } else {
        const norm =
          effectiveMatrixMetric === "checklist"
            ? val / cellLookup.maxVal
            : Math.log1p(val) / Math.log1p(cellLookup.maxVal);
        ctx.fillStyle = lerpColor(norm, effectiveMatrixMetric);
        ctx.globalAlpha = 1;
      }

      const x = pIdx * colW;
      const y = sIdx * rowH;
      const w = Math.max(1, colW - (colW > 4 ? 0.75 : 0));
      const h = Math.max(1, rowH - (rowH > 4 ? 0.5 : 0));
      ctx.fillRect(x, y, w, h);
    }
    ctx.globalAlpha = 1;

    // Divider before unmatched-on-map sites
    if (unmatchedStartIdx > 0) {
      const y = unmatchedStartIdx * rowH;
      ctx.strokeStyle = "#d97706";
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(plotWidth, y);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }, [
    cellLookup,
    effectiveMatrixMetric,
    hasDimension,
    matrixHeight,
    periods,
    plotWidth,
    sites.length,
    unmatchedStartIdx,
  ]);

  // "Species looked for" has no meaningful total across sites, so the bars
  // fall back to sampling units for that view.
  const histMetric: "replicates" | "observations" =
    effectiveMatrixMetric === "observations" ? "observations" : "replicates";

  const histMax = useMemo(() => {
    let m = 1;
    for (const p of periods) {
      const v =
        histMetric === "observations" ? p.observationCount : p.replicateCount;
      if (v > m) m = v;
    }
    return m;
  }, [periods, histMetric]);

  const unitCap = capitalizeUnit(unitPlural);
  const resolutionLabels: Record<TimelineResolution, string> = {
    day: t("Day"),
    week: t("Week"),
    month: t("Month"),
    quarter: t("Quarter"),
    year: t("Year"),
  };

  const labelStep = Math.max(1, Math.ceil(periods.length / 10));
  const siteTicks = useMemo(() => {
    if (sites.length === 0) return [];
    const maxLabels = Math.min(
      sites.length,
      Math.max(6, Math.floor(matrixHeight / 24))
    );
    const step = Math.max(1, Math.floor(sites.length / maxLabels));
    const ticks: Array<{ idx: number; label: string; unmatched: boolean }> = [];
    for (let i = 0; i < sites.length; i += step) {
      ticks.push({
        idx: i,
        label: sites[i].label || sites[i].joinKey,
        unmatched: !sites[i].matchedInOverlay,
      });
    }
    return ticks;
  }, [sites, matrixHeight]);

  const hoveredInfo = useMemo(() => {
    if (!hoveredCell) return null;
    const site = sites[hoveredCell.siteIdx];
    const period = periods[hoveredCell.periodIdx];
    if (!site || !period) return null;
    const agg = cellLookup.map.get(
      `${hoveredCell.siteIdx}:${hoveredCell.periodIdx}`
    );
    return { site, period, agg };
  }, [hoveredCell, sites, periods, cellLookup]);

  if (!hasDatedPeriods) {
    return (
      <div className="space-y-3">
        <h4 className="text-sm font-semibold text-gray-900">
          {t("Where and when surveys happened")}
        </h4>
        <div className="rounded-md border border-dashed border-gray-300 px-4 py-6 text-center text-sm text-gray-500">
          <p>
            {t(
              "This chart needs survey dates. Choose the date columns to see when and where surveys happened."
            )}
          </p>
          <button
            type="button"
            onClick={onOpenSurveyDates}
            className={`${linkButtonClassName} mt-2`}
          >
            {t("Open Survey dates")}
          </button>
        </div>
      </div>
    );
  }

  const metricOptions: Array<{ id: MatrixMetric; label: string }> = [
    {
      id: "replicates",
      label: t("{{unitCap}} surveyed", { unitCap }),
    },
    { id: "observations", label: t("Rows with a non-zero value") },
    ...(hasSubjectColumn
      ? [{ id: "checklist" as const, label: t("Species looked for") }]
      : []),
  ];

  const barsCaption =
    histMetric === "observations"
      ? t("Rows with a non-zero value, all sites")
      : t("{{unitCap}}, all sites", { unitCap });

  return (
    <div ref={containerRef} className="space-y-3">
      <div className="max-w-3xl">
        <h4 className="text-sm font-semibold text-gray-900">
          {t("Where and when surveys happened")}
        </h4>
        <p className="mt-1 text-sm text-gray-500">
          {summary.siteMatrix.orientation === "north-south"
            ? t(
                "Each row is a site, ordered north to south. Each column is a time period. Gaps show where and when there are no surveys."
              )
            : t(
                "Each row is a site, ordered west to east. Each column is a time period. Gaps show where and when there are no surveys."
              )}
        </p>
      </div>

      <div className="flex flex-wrap items-end gap-4">
        <div className="space-y-1">
          <label
            htmlFor="coverage-metric"
            className="block text-sm font-medium text-gray-700"
          >
            {t("Show")}
          </label>
          <select
            id="coverage-metric"
            value={effectiveMatrixMetric}
            onChange={(e) => setMatrixMetric(e.target.value as MatrixMetric)}
            className={`${selectClassName} !w-auto`}
          >
            {metricOptions.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <label
            htmlFor="coverage-resolution"
            className="block text-sm font-medium text-gray-700"
          >
            {t("Time period")}
          </label>
          <select
            id="coverage-resolution"
            value={preferredResolution || summary.timeline.resolution}
            onChange={(e) =>
              onChangeResolution(e.target.value as TimelineResolution)
            }
            className={`${selectClassName} !w-auto`}
          >
            {TIMELINE_RESOLUTIONS.map((res) => (
              <option key={res} value={res}>
                {resolutionLabels[res]}
              </option>
            ))}
          </select>
        </div>

        {dimensionColumnOptions.length > 0 && (
          <div className="space-y-1">
            <label
              htmlFor="coverage-color"
              className="block text-sm font-medium text-gray-700"
            >
              {t("Color cells by")}
            </label>
            <select
              id="coverage-color"
              value={dimensionColumn || ""}
              onChange={(e) => onChangeDimensionColumn(e.target.value || null)}
              className={`${selectClassName} !w-auto`}
            >
              <option value="">{t("Amount")}</option>
              {dimensionColumnOptions.map((col) => (
                <option key={col} value={col}>
                  {col}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="ml-auto pb-2 text-sm text-gray-500">
          {t("{{sites}} sites, {{periods}} time periods", {
            sites: formatCount(sites.length),
            periods: formatCount(periods.length),
          })}
        </div>
      </div>

      <div className="rounded-md border border-gray-200 bg-white p-4">
        {/* Bar chart of effort over time, on the same time axis as the grid */}
        <div className="flex items-end">
          <div
            style={{ width: leftAxisWidth }}
            className="shrink-0 self-stretch pr-3 text-right text-xs text-gray-500"
          >
            <div className="font-medium text-gray-700">{barsCaption}</div>
            <div className="mt-1 tabular-nums">
              {t("Tallest bar is {{max}}", { max: formatCount(histMax) })}
            </div>
          </div>
          <svg
            width={plotWidth}
            height={histHeight}
            className="block overflow-visible"
          >
            {periods.map((p, idx) => {
              const val =
                histMetric === "observations"
                  ? p.observationCount
                  : p.replicateCount;
              const colW = plotWidth / periods.length;
              const barH =
                val > 0 ? Math.max(2, (val / histMax) * (histHeight - 8)) : 0;
              return (
                <g key={p.key}>
                  <title>
                    {histMetric === "observations"
                      ? t("{{n}} rows with a non-zero value in {{period}}", {
                          period: p.key,
                          n: formatCount(val),
                        })
                      : t("{{n}} {{units}} in {{period}}", {
                          period: p.key,
                          n: formatCount(val),
                          units: unitPlural,
                        })}
                  </title>
                  <rect
                    x={idx * colW + (colW > 4 ? 0.5 : 0)}
                    y={histHeight - barH}
                    width={Math.max(1, colW - (colW > 4 ? 1 : 0))}
                    height={barH}
                    fill={val > 0 ? "#3b82f6" : "transparent"}
                    rx={colW > 6 ? 1 : 0}
                  />
                </g>
              );
            })}
            <line
              x1={0}
              y1={histHeight}
              x2={plotWidth}
              y2={histHeight}
              stroke="#e5e7eb"
            />
          </svg>
        </div>

        {/* Site by time grid */}
        <div className="relative mt-2 flex">
          <div
            style={{ width: leftAxisWidth, height: matrixHeight }}
            className="relative shrink-0 select-none overflow-hidden pr-3 text-xs text-gray-500"
          >
            {siteTicks.map((tick) => {
              const topPx = Math.min(
                Math.max(
                  0,
                  (tick.idx / Math.max(1, sites.length)) * matrixHeight
                ),
                Math.max(0, matrixHeight - 16)
              );
              return (
                <div
                  key={`${tick.idx}-${tick.label}`}
                  style={{ top: `${topPx}px` }}
                  className={`absolute left-0 right-3 truncate text-right leading-4 ${
                    tick.unmatched ? "font-medium text-amber-700" : ""
                  }`}
                  title={tick.label}
                >
                  {tick.label}
                </div>
              );
            })}
          </div>

          <div className="relative">
            <canvas
              ref={canvasRef}
              style={{ width: plotWidth, height: matrixHeight }}
              className="block cursor-crosshair rounded border border-gray-200"
              onMouseMove={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                const x = e.clientX - rect.left;
                const y = e.clientY - rect.top;
                const periodIdx = Math.min(
                  periods.length - 1,
                  Math.max(0, Math.floor((x / rect.width) * periods.length))
                );
                const siteIdx = Math.min(
                  sites.length - 1,
                  Math.max(0, Math.floor((y / rect.height) * sites.length))
                );
                setHoveredCell({ siteIdx, periodIdx, x, y });
              }}
              onMouseLeave={() => setHoveredCell(null)}
            />

            {hoveredInfo && hoveredCell && (
              <div
                style={{
                  left: Math.min(
                    plotWidth - 272,
                    Math.max(8, hoveredCell.x + 12)
                  ),
                  top: Math.max(8, hoveredCell.y - 96),
                }}
                className="pointer-events-none absolute z-20 w-64 rounded-md bg-gray-900 px-3 py-2 text-sm text-white shadow-lg"
              >
                <div className="truncate font-medium">
                  {hoveredInfo.site.label || hoveredInfo.site.joinKey}
                </div>
                <div className="mb-1 text-gray-300">
                  {hoveredInfo.period.key}
                  {!hoveredInfo.site.matchedInOverlay && (
                    <span className="ml-2 text-amber-300">
                      {t("Not on the map layer")}
                    </span>
                  )}
                </div>
                {hoveredInfo.agg ? (
                  <div className="space-y-0.5 tabular-nums">
                    <div className="flex justify-between gap-3">
                      <span className="text-gray-300">{unitCap}</span>
                      <span>{formatCount(hoveredInfo.agg.replicates)}</span>
                    </div>
                    <div className="flex justify-between gap-3">
                      <span className="text-gray-300">
                        {t("Rows with a non-zero value")}
                      </span>
                      <span>{formatCount(hoveredInfo.agg.observations)}</span>
                    </div>
                    {hasSubjectColumn && (
                      <div className="flex justify-between gap-3">
                        <span className="text-gray-300">
                          {t("Species looked for")}
                        </span>
                        <span>{formatCount(hoveredInfo.agg.checklist)}</span>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="text-gray-300">{t("No surveys")}</div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Shared time axis */}
        <div className="mt-1 flex select-none text-xs text-gray-500">
          <div style={{ width: leftAxisWidth }} className="shrink-0" />
          <div
            style={{ width: plotWidth }}
            className="relative h-5 overflow-hidden"
          >
            {periods.map((p, idx) =>
              idx % labelStep === 0 ? (
                <span
                  key={p.key}
                  style={{ left: `${(idx / periods.length) * 100}%` }}
                  className="absolute whitespace-nowrap"
                >
                  {p.key}
                </span>
              ) : null
            )}
          </div>
        </div>

        {/* Legend */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-t border-gray-100 pt-3 text-sm text-gray-600">
          {hasDimension ? (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <span className="font-mono text-gray-700">
                {summary.siteMatrix.dimensionColumn}
              </span>
              {dimensionValues.slice(0, 12).map((val, i) => (
                <span key={val} className="inline-flex items-center gap-2">
                  <span
                    className="inline-block h-3 w-3 rounded-sm"
                    style={{
                      backgroundColor:
                        DIMENSION_PALETTE[i % DIMENSION_PALETTE.length],
                    }}
                  />
                  <span>{val}</span>
                </span>
              ))}
              <span className="text-gray-500">
                {t("Each cell takes the color of its most common value.")}
              </span>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <span>
                {effectiveMatrixMetric === "checklist"
                  ? t("Species looked for per cell")
                  : effectiveMatrixMetric === "observations"
                    ? t("Rows with a non-zero value per cell")
                    : t("{{unitCap}} per cell", { unitCap })}
              </span>
              <span className="tabular-nums">1</span>
              <div
                className="h-3 w-28 rounded-sm border border-gray-200"
                style={{
                  background:
                    effectiveMatrixMetric === "checklist"
                      ? "linear-gradient(to right, rgb(230,244,248), rgb(35,99,153))"
                      : "linear-gradient(to right, rgb(226,239,252), rgb(30,74,192))",
                }}
              />
              <span className="tabular-nums">
                {formatCount(cellLookup.maxVal)}
              </span>
            </div>
          )}

          {unmatchedStartIdx >= 0 && (
            <span className="text-amber-700">
              {unmatchedStartIdx > 0
                ? t("Sites below the dashed line are not on the map layer.")
                : t("None of these sites are on the map layer.")}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
