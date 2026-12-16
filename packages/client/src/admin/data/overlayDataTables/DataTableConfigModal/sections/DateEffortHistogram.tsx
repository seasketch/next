import { useTranslation } from "react-i18next";
import {
  AuthoringTimelinePeriod,
  TimelineResolution,
} from "@seasketch/data-tables";
import { capitalizeUnit } from "../draftState";
import {
  datedPeriods,
  formatCount,
  formatPeriodLabel,
} from "../previewInsights";

/**
 * Bars of sampling effort across the parsed dates, so a shifted or collapsed
 * time span is visible without leaving this tab.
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
  const dated = datedPeriods(periods);
  if (dated.length === 0) return null;

  const chartHeight = 64;
  const max = dated.reduce(
    (m, period) => Math.max(m, period.replicateCount),
    1
  );
  const labelStep = Math.max(1, Math.ceil(dated.length / 8));
  const unitsCap = capitalizeUnit(units);
  const stepLabels: Record<TimelineResolution, string> = {
    year: t("year"),
    quarter: t("quarter"),
    month: t("month"),
    week: t("week"),
    day: t("day"),
  };
  const step = stepLabels[resolution];
  const caption = t(
    "{{unitsCap}} in each {{step}}. The tallest bar is {{max}}.",
    { unitsCap, step, max: formatCount(max) }
  );

  return (
    <figure className="space-y-1">
      <figcaption className="text-gray-500">{caption}</figcaption>
      <div
        className="flex h-16 items-end gap-px border-b border-gray-200"
        role="img"
        aria-label={caption}
      >
        {dated.map((period) => {
          const count = period.replicateCount;
          const height =
            count > 0 ? Math.max(2, (count / max) * chartHeight) : 0;
          const label = formatPeriodLabel(period, resolution, i18n.language);
          return (
            <div
              key={period.key}
              title={t("{{n}} {{units}} and {{rows}} rows in {{when}}", {
                when: label,
                n: formatCount(count),
                units,
                rows: formatCount(period.observationCount),
              })}
              className="min-w-px flex-1 rounded-t-sm bg-blue-500"
              style={{ height }}
            />
          );
        })}
      </div>
      <div className="relative h-4 text-xs text-gray-500" aria-hidden>
        {dated.map((period, idx) => {
          const isLast = idx === dated.length - 1;
          if (idx % labelStep !== 0 && !isLast) return null;
          return (
            <span
              key={period.key}
              className="absolute whitespace-nowrap"
              style={
                isLast
                  ? { right: 0 }
                  : { left: `${(idx / dated.length) * 100}%` }
              }
            >
              {formatPeriodLabel(period, resolution, i18n.language)}
            </span>
          );
        })}
      </div>
    </figure>
  );
}
