import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { scaleUtc, utcDay, utcMonth, utcYear } from "d3";
import {
  AuthoringTimelinePeriod,
  TimelineResolution,
} from "@seasketch/data-tables";
import {
  datedPeriods,
  formatCount,
  formatPeriodLabel,
} from "../previewInsights";

const CHART_HEIGHT = 64;
const AXIS_HEIGHT = 20;
const BAR_COLOR = "#3b82f6";
const BAR_HOVER_COLOR = "#1d4ed8";
const COLUMN_HOVER_BG = "rgba(59, 130, 246, 0.08)";

interface AxisTick {
  key: number;
  x: number;
  label: string;
}

function fillTopRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h);
  if (radius <= 0.5) {
    ctx.fillRect(x, y, w, h);
    return;
  }
  ctx.beginPath();
  ctx.moveTo(x, y + h);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h);
  ctx.closePath();
  ctx.fill();
}

/**
 * Bars of sampling effort across the parsed dates, so a shifted or collapsed
 * time span is visible without leaving this tab. All resolutions render on a
 * DPR-scaled canvas aligned with d3's UTC time scale so hover tooltips and
 * x-axis alignment are instant and consistent from daily to yearly bins.
 */
export default function DateEffortHistogram({
  periods,
  resolution,
  units,
}: {
  periods: AuthoringTimelinePeriod[];
  resolution: TimelineResolution;
  units: string;
}) {
  const { t, i18n } = useTranslation("admin:data");
  const dated = useMemo(() => datedPeriods(periods), [periods]);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [chartWidth, setChartWidth] = useState(0);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const max = useMemo(
    () => dated.reduce((m, period) => Math.max(m, period.replicateCount), 1),
    [dated]
  );

  const domain = useMemo<[number, number] | null>(() => {
    if (dated.length === 0) return null;
    const startMs = dated[0].startSec * 1000;
    const last = dated[dated.length - 1];
    const endMs =
      last.endSec > last.startSec
        ? last.endSec * 1000
        : startMs + 24 * 60 * 60 * 1000;
    return [startMs, endMs];
  }, [dated]);

  // Clear hover state whenever the underlying bins change.
  useEffect(() => {
    setHoveredIdx(null);
  }, [dated, resolution]);

  // Measure plot width for DPR-crisp canvas rendering and d3 axis ticks.
  // Use `clientWidth` (unscaled layout width) rather than `getBoundingClientRect`
  // so modal entrance scale animations don't freeze the axis at half-width.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const measure = () => {
      const next = Math.floor(el.clientWidth);
      setChartWidth((prev) => (prev === next ? prev : next));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [dated.length]);

  const xScale = useMemo(() => {
    if (!domain || chartWidth <= 0) return null;
    return scaleUtc()
      .domain([new Date(domain[0]), new Date(domain[1])])
      .range([0, chartWidth]);
  }, [domain, chartWidth]);

  const axisTicks = useMemo<AxisTick[]>(() => {
    if (!xScale || !domain || chartWidth <= 0) return [];
    const targetCount = Math.max(2, Math.min(8, Math.floor(chartWidth / 90)));
    let ticks = xScale.ticks(targetCount);

    // Never show ticks finer than the active bin resolution.
    if (
      resolution === "year" &&
      ticks.some((d) => d.getUTCMonth() !== 0 || d.getUTCDate() !== 1)
    ) {
      const yearly = utcYear.every(1);
      ticks = yearly ? xScale.ticks(yearly) : [new Date(domain[0])];
    } else if (
      (resolution === "quarter" || resolution === "month") &&
      ticks.some((d) => d.getUTCDate() !== 1)
    ) {
      const monthly = utcMonth.every(1);
      ticks = monthly ? xScale.ticks(monthly) : [new Date(domain[0])];
    } else if (
      (resolution === "week" || resolution === "day") &&
      ticks.some(
        (d) =>
          d.getUTCHours() !== 0 ||
          d.getUTCMinutes() !== 0 ||
          d.getUTCSeconds() !== 0
      )
    ) {
      const daily = utcDay.every(1);
      ticks = daily ? xScale.ticks(daily) : [new Date(domain[0])];
    }

    if (ticks.length === 0) {
      ticks = [new Date(domain[0])];
    }

    const format = xScale.tickFormat(targetCount);
    const placed: AxisTick[] = [];
    for (const d of ticks) {
      const x = xScale(d);
      if (placed.length > 0 && x - placed[placed.length - 1].x < 48) {
        continue;
      }
      placed.push({
        key: d.getTime(),
        x,
        label: format(d),
      });
    }
    return placed;
  }, [xScale, domain, chartWidth, resolution]);

  // Draw histogram onto the canvas using the UTC time scale.
  // Only redraws when bins, scale, or `hoveredIdx` actually changes.
  useEffect(() => {
    if (!xScale || chartWidth <= 0) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.floor(chartWidth * dpr));
    canvas.height = Math.floor(CHART_HEIGHT * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, chartWidth, CHART_HEIGHT);

    const n = dated.length;
    if (n === 0) return;

    if (n <= chartWidth) {
      // Paint a subtle column backdrop behind the hovered bin so short or zero
      // bins give immediate visual feedback across the full plot height.
      if (hoveredIdx !== null && hoveredIdx < n) {
        const hx0 = xScale(new Date(dated[hoveredIdx].startSec * 1000));
        const hx1 = xScale(new Date(dated[hoveredIdx].endSec * 1000));
        const hSlot = hx1 - hx0;
        const hGap = hSlot >= 8 ? 2 : hSlot >= 3 ? 1 : 0;
        ctx.fillStyle = COLUMN_HOVER_BG;
        ctx.fillRect(hx0, 0, Math.max(1, hSlot - hGap), CHART_HEIGHT);
      }

      for (let i = 0; i < n; i++) {
        const count = dated[i].replicateCount;
        if (count <= 0) continue;
        const x0 = xScale(new Date(dated[i].startSec * 1000));
        const x1 = xScale(new Date(dated[i].endSec * 1000));
        const slot = x1 - x0;
        const gap = slot >= 8 ? 2 : slot >= 3 ? 1 : 0;
        const barW = Math.max(1, slot - gap);
        const h = Math.max(2, (count / max) * CHART_HEIGHT);
        ctx.fillStyle = hoveredIdx === i ? BAR_HOVER_COLOR : BAR_COLOR;
        if (barW >= 4) {
          fillTopRoundedRect(ctx, x0, CHART_HEIGHT - h, barW, h, 2);
        } else {
          ctx.fillRect(x0, CHART_HEIGHT - h, barW, h);
        }
      }
    } else {
      // Aggregate bins onto CSS pixel columns using the maximum count so
      // individual survey spikes stay sharp across multi-decade spans.
      const colMax = new Float64Array(chartWidth);
      const colHovered = new Uint8Array(chartWidth);
      for (let i = 0; i < n; i++) {
        const count = dated[i].replicateCount;
        if (count <= 0 && hoveredIdx !== i) continue;
        const px = Math.min(
          chartWidth - 1,
          Math.max(0, Math.floor(xScale(new Date(dated[i].startSec * 1000))))
        );
        if (count > colMax[px]) colMax[px] = count;
        if (hoveredIdx === i) colHovered[px] = 1;
      }
      for (let x = 0; x < chartWidth; x++) {
        if (colHovered[x]) {
          ctx.fillStyle = COLUMN_HOVER_BG;
          ctx.fillRect(x, 0, 1, CHART_HEIGHT);
        }
        if (colMax[x] <= 0) continue;
        const h = Math.max(2, (colMax[x] / max) * CHART_HEIGHT);
        ctx.fillStyle = colHovered[x] ? BAR_HOVER_COLOR : BAR_COLOR;
        ctx.fillRect(x, CHART_HEIGHT - h, 1, h);
      }
    }
  }, [xScale, chartWidth, dated, max, hoveredIdx]);

  if (dated.length === 0) return null;

  const ariaLabel = t("Sampling effort over time");

  const handleCanvasMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!xScale || dated.length === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const relX = Math.max(
      0,
      Math.min(chartWidth - 1, ((e.clientX - rect.left) / rect.width) * chartWidth)
    );
    const t0Sec = xScale.invert(relX).getTime() / 1000;
    const t1Sec = xScale.invert(relX + 1).getTime() / 1000;

    // Binary search for the first period whose endSec > t0Sec.
    let lo = 0;
    let hi = dated.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (dated[mid].endSec <= t0Sec) lo = mid + 1;
      else hi = mid;
    }

    // Pick the busiest bin falling under the hovered pixel so spikes are easy to inspect.
    let bestIdx = lo;
    let bestCount = dated[lo].replicateCount;
    for (let i = lo + 1; i < dated.length && dated[i].startSec < t1Sec; i++) {
      if (dated[i].replicateCount > bestCount) {
        bestCount = dated[i].replicateCount;
        bestIdx = i;
      }
    }

    setHoveredIdx((prev) => (prev === bestIdx ? prev : bestIdx));
  };

  const hoveredPeriod =
    hoveredIdx !== null && hoveredIdx < dated.length ? dated[hoveredIdx] : null;
  const tooltipX =
    hoveredPeriod && xScale
      ? (xScale(new Date(hoveredPeriod.startSec * 1000)) +
          xScale(new Date(hoveredPeriod.endSec * 1000))) /
        2
      : 0;

  return (
    <figure ref={containerRef} className="w-full">
      <div className="relative h-16 w-full">
        <canvas
          ref={canvasRef}
          className="block h-16 w-full"
          role="img"
          aria-label={ariaLabel}
          onMouseMove={handleCanvasMouseMove}
          onMouseLeave={() => setHoveredIdx(null)}
        />
        {hoveredPeriod && (
          <div
            className="pointer-events-none absolute -top-7 z-10 whitespace-nowrap rounded bg-gray-900 px-2 py-0.5 text-xs text-white shadow-sm"
            style={
              tooltipX > chartWidth * 0.72
                ? { right: 0 }
                : tooltipX < chartWidth * 0.28
                  ? { left: 0 }
                  : { left: tooltipX, transform: "translateX(-50%)" }
            }
          >
            {t("{{n}} {{units}} and {{rows}} rows in {{when}}", {
              when: formatPeriodLabel(hoveredPeriod, resolution, i18n.language),
              n: formatCount(hoveredPeriod.replicateCount),
              units,
              rows: formatCount(hoveredPeriod.observationCount),
            })}
          </div>
        )}
      </div>
      {chartWidth > 0 && (
        <svg
          width={chartWidth}
          height={AXIS_HEIGHT}
          className="block overflow-visible"
          aria-hidden="true"
        >
          <line
            x1={0}
            x2={chartWidth}
            y1={0.5}
            y2={0.5}
            stroke="#e5e7eb"
            strokeWidth={1}
          />
          {axisTicks.map((tick) => {
            const anchor =
              tick.x < 24
                ? "start"
                : tick.x > chartWidth - 24
                  ? "end"
                  : "middle";
            return (
              <g key={tick.key} transform={`translate(${tick.x}, 0)`}>
                <line y1={0.5} y2={4.5} stroke="#d1d5db" strokeWidth={1} />
                <text
                  y={16}
                  textAnchor={anchor}
                  className="fill-gray-500 text-[11px]"
                >
                  {tick.label}
                </text>
              </g>
            );
          })}
        </svg>
      )}
    </figure>
  );
}
