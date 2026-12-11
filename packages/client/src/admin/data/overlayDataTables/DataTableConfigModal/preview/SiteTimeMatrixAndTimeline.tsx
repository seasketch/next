import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AuthoringCoverageSummary,
  TIMELINE_RESOLUTIONS,
  TimelineResolution,
} from "@seasketch/data-tables";
import { capitalizeUnit } from "../draftState";

type HistogramMetric = "replicates" | "observations" | "sites";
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

export default function SiteTimeMatrixAndTimeline({
  summary,
  unitPlural,
  hasSubjectColumn,
  preferredResolution,
  onChangeResolution,
  dimensionColumn,
  dimensionColumnOptions,
  onChangeDimensionColumn,
}: {
  summary: AuthoringCoverageSummary;
  unitPlural: string;
  hasSubjectColumn: boolean;
  preferredResolution: TimelineResolution | undefined;
  onChangeResolution: (res: TimelineResolution) => void;
  dimensionColumn: string | null;
  dimensionColumnOptions: string[];
  onChangeDimensionColumn: (col: string | null) => void;
}) {
  const { t } = useTranslation("admin:data");
  const [histMetric, setHistMetric] = useState<HistogramMetric>("replicates");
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

  const leftAxisWidth = 148;
  const histHeight = 84;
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

  // Measure available width so histogram + matrix align 1:1 on the exact same x-axis
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      const w = el.clientWidth - leftAxisWidth - 8;
      if (w > 180) setPlotWidth(w);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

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

  const histMax = useMemo(() => {
    let m = 1;
    for (const p of periods) {
      const v =
        histMetric === "replicates"
          ? p.replicateCount
          : histMetric === "observations"
            ? p.observationCount
            : p.siteCount;
      if (v > m) m = v;
    }
    return m;
  }, [periods, histMetric]);

  const unitCap = capitalizeUnit(unitPlural);
  const orientationLabel =
    summary.siteMatrix.orientation === "north-south"
      ? t("Ordered North → South")
      : t("Ordered West → East");

  const labelStep = Math.max(1, Math.ceil(periods.length / 10));
  const siteTicks = useMemo(() => {
    if (sites.length === 0) return [];
    const maxLabels = Math.min(sites.length, Math.max(6, Math.floor(matrixHeight / 20)));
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

  if (periods.length === 0) {
    return (
      <div className="rounded-lg border border-gray-200 bg-gray-50 px-4 py-6 text-center text-sm text-gray-500">
        {t(
          "Configure a date or time column in the Time section to view the timeline and Site × Time coverage diagram."
        )}
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className="rounded-lg border border-gray-200 bg-white p-3 space-y-3"
    >
      {/* Controls bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-gray-800">
            {t("Site × Time Coverage")}
          </span>
          <span className="rounded-full bg-gray-100 px-2 py-0.5 text-[11px] text-gray-600">
            {t("{{sites}} sites · {{periods}} periods", {
              sites: sites.length.toLocaleString(),
              periods: periods.length.toLocaleString(),
            })}
          </span>
          <span className="rounded-full bg-blue-50 px-2 py-0.5 text-[11px] text-blue-700">
            {orientationLabel}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Matrix cell metric */}
          <div className="inline-flex rounded-md border border-gray-200 bg-gray-50 p-0.5">
            {(
              [
                { id: "replicates" as const, label: unitCap },
                { id: "observations" as const, label: t("Observations") },
                ...(hasSubjectColumn
                  ? [
                      {
                        id: "checklist" as const,
                        label: t("Checklist size"),
                      },
                    ]
                  : []),
              ]
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setMatrixMetric(opt.id)}
                className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors ${
                  effectiveMatrixMetric === opt.id
                    ? "bg-white text-gray-900 shadow-sm"
                    : "text-gray-600 hover:text-gray-900"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* Group/Color by dimension */}
          {dimensionColumnOptions.length > 0 && (
            <label className="inline-flex items-center gap-1 text-gray-600">
              <span>{t("Color by:")}</span>
              <select
                value={dimensionColumn || ""}
                onChange={(e) =>
                  onChangeDimensionColumn(e.target.value || null)
                }
                className="rounded border-gray-300 py-0.5 pl-1.5 pr-6 text-xs"
              >
                <option value="">{t("Intensity")}</option>
                {dimensionColumnOptions.map((col) => (
                  <option key={col} value={col}>
                    {col}
                  </option>
                ))}
              </select>
            </label>
          )}

          {/* Resolution selector */}
          <label className="inline-flex items-center gap-1 text-gray-600">
            <span>{t("Time bin:")}</span>
            <select
              value={preferredResolution || summary.timeline.resolution}
              onChange={(e) =>
                onChangeResolution(e.target.value as TimelineResolution)
              }
              className="rounded border-gray-300 py-0.5 pl-1.5 pr-6 text-xs"
            >
              {TIMELINE_RESOLUTIONS.map((res) => (
                <option key={res} value={res}>
                  {res.charAt(0).toUpperCase() + res.slice(1)}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      {/* Synchronized Timeline Histogram */}
      <div className="flex items-end">
        <div
          style={{ width: leftAxisWidth }}
          className="shrink-0 pr-2 flex flex-col justify-between self-stretch text-[11px] text-gray-500"
        >
          <div className="font-medium text-gray-700">{t("All sites")}</div>
          <div className="flex flex-col gap-0.5">
            {(
              [
                { id: "replicates" as const, label: unitCap },
                { id: "observations" as const, label: t("Observations") },
                { id: "sites" as const, label: t("Active sites") },
              ]
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setHistMetric(opt.id)}
                className={`text-left px-1.5 py-0.5 rounded text-[10px] ${
                  histMetric === opt.id
                    ? "bg-blue-50 text-blue-800 font-medium"
                    : "text-gray-500 hover:bg-gray-100"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
        <svg
          width={plotWidth}
          height={histHeight}
          className="block overflow-visible"
        >
          {periods.map((p, idx) => {
            const val =
              histMetric === "replicates"
                ? p.replicateCount
                : histMetric === "observations"
                  ? p.observationCount
                  : p.siteCount;
            const colW = plotWidth / periods.length;
            const barH = val > 0 ? Math.max(2, (val / histMax) * (histHeight - 8)) : 0;
            return (
              <g key={p.key}>
                <title>
                  {`${p.key}: ${val.toLocaleString()} ${
                    histMetric === "replicates"
                      ? unitPlural
                      : histMetric === "observations"
                        ? t("observations")
                        : t("active sites")
                  }`}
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

      {/* Synchronized Site x Time Heatmap */}
      <div className="relative flex">
        {/* Left site axis */}
        <div
          style={{ width: leftAxisWidth, height: matrixHeight }}
          className="relative shrink-0 pr-2 text-[10px] text-gray-500 select-none overflow-hidden"
        >
          {siteTicks.map((tick) => {
            const topPx = Math.min(
              Math.max(0, (tick.idx / Math.max(1, sites.length)) * matrixHeight),
              Math.max(0, matrixHeight - 12)
            );
            return (
              <div
                key={`${tick.idx}-${tick.label}`}
                style={{ top: `${topPx}px` }}
                className={`absolute right-2 left-0 truncate text-right leading-none ${
                  tick.unmatched ? "text-amber-700 font-medium" : ""
                }`}
                title={tick.label}
              >
                {tick.label}
              </div>
            );
          })}
        </div>

        {/* Heatmap canvas */}
        <div className="relative">
          <canvas
            ref={canvasRef}
            style={{ width: plotWidth, height: matrixHeight }}
            className="block rounded border border-gray-200 cursor-crosshair"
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
                left: Math.min(plotWidth - 220, Math.max(8, hoveredCell.x + 12)),
                top: Math.max(8, hoveredCell.y - 72),
              }}
              className="pointer-events-none absolute z-20 w-56 rounded-md border border-gray-700 bg-gray-900/95 px-2.5 py-2 text-[11px] text-white shadow-lg"
            >
              <div className="font-semibold truncate">
                {hoveredInfo.site.label || hoveredInfo.site.joinKey}
              </div>
              <div className="text-gray-300 text-[10px] mb-1">
                {hoveredInfo.period.key}
                {!hoveredInfo.site.matchedInOverlay && (
                  <span className="ml-1.5 text-amber-300">
                    ({t("not on map")})
                  </span>
                )}
              </div>
              {hoveredInfo.agg ? (
                <div className="space-y-0.5 tabular-nums">
                  <div className="flex justify-between">
                    <span className="text-gray-300">{unitCap}:</span>
                    <span>{hoveredInfo.agg.replicates.toLocaleString()}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-gray-300">{t("Observations:")}</span>
                    <span>{hoveredInfo.agg.observations.toLocaleString()}</span>
                  </div>
                  {hasSubjectColumn && (
                    <div className="flex justify-between">
                      <span className="text-gray-300">
                        {t("Checklist size:")}
                      </span>
                      <span>
                        {t("{{count}} species", {
                          count: hoveredInfo.agg.checklist,
                        })}
                      </span>
                    </div>
                  )}
                </div>
              ) : (
                <div className="text-gray-400">
                  {t("No sampling in this period")}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Shared bottom X-axis period labels */}
      <div className="flex text-[10px] text-gray-500 select-none">
        <div style={{ width: leftAxisWidth }} className="shrink-0" />
        <div
          style={{ width: plotWidth }}
          className="relative h-4 overflow-hidden"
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
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-gray-100 text-[11px] text-gray-500">
        {hasDimension ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-gray-600">
              {summary.siteMatrix.dimensionColumn}:
            </span>
            {dimensionValues.slice(0, 12).map((val, i) => (
              <span key={val} className="inline-flex items-center gap-1">
                <span
                  className="inline-block h-2.5 w-2.5 rounded-sm"
                  style={{
                    backgroundColor:
                      DIMENSION_PALETTE[i % DIMENSION_PALETTE.length],
                  }}
                />
                <span>{val}</span>
              </span>
            ))}
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <span>
              {effectiveMatrixMetric === "checklist"
                ? t("Species surveyed per cell:")
                : effectiveMatrixMetric === "observations"
                  ? t("Non-zero observations per cell:")
                  : t("{{unit}} per cell:", { unit: unitCap })}
            </span>
            <span>1</span>
            <div
              className="h-2.5 w-24 rounded-sm border border-gray-200"
              style={{
                background:
                  effectiveMatrixMetric === "checklist"
                    ? "linear-gradient(to right, rgb(230,244,248), rgb(35,99,153))"
                    : "linear-gradient(to right, rgb(226,239,252), rgb(30,74,192))",
              }}
            />
            <span>{cellLookup.maxVal.toLocaleString()}</span>
          </div>
        )}

        {unmatchedStartIdx >= 0 && (
          <span className="text-amber-700">
            {t("Dashed line separates sites not found on map")}
          </span>
        )}
      </div>
    </div>
  );
}
