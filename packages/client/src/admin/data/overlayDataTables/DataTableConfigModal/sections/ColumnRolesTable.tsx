import {
  Fragment,
  KeyboardEvent,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import * as Popover from "@radix-ui/react-popover";
import * as Select from "@radix-ui/react-select";
import * as Tooltip from "@radix-ui/react-tooltip";
import {
  CalendarIcon,
  CaretDownIcon,
  CheckIcon,
  ClipboardIcon,
  LockClosedIcon,
  RulerHorizontalIcon,
} from "@radix-ui/react-icons";
import { KeyIcon, TagIcon } from "@heroicons/react/outline";
import {
  resolveValueColumnCalculation,
  ValueColumnCalculation,
  ValueColumnCalculations,
  WithinReplicateOp,
} from "@seasketch/data-tables";
import {
  DataTablesColumnStats,
  GeostatsAttribute,
} from "@seasketch/geostats-types";
import {
  buildCategoricalTooltipData,
  buildNumericTooltipData,
  NumericHistogramBody,
  NumericTooltipData,
} from "../components/ColumnHintTooltip";
import {
  ColumnNullBadge,
  ColumnTypeChip,
} from "../components/ColumnMetadataBadges";
import {
  emptyStateClassName,
  tableCellClassName,
  tableClassName,
  tableHeadClassName,
  tableHeaderCellClassName,
  tableWrapperClassName,
} from "../components/fieldStyles";
import {
  ConfigTab,
  formatColumnRange,
  formatCount,
} from "../previewInsights";
import {
  ColumnRoleKind,
  computeColumnNullStats,
  orderColumnsForRoleTable,
  sampleCategoricalValues,
} from "./columnRoleMetadata";

export type EditableColumnRole =
  | "value_quantity"
  | "value_measurement"
  | "replicate_key"
  | "observation_detail"
  | "survey_attribute";

interface WeightedMeanPickerProps {
  columnName: string;
  value: string | null;
  options: Array<{ attribute: string }>;
  onChange: (weightColumn: string | null) => void;
}

/**
 * Lightweight, high-responsiveness popover picker for selecting an optional
 * weight column on Measurement columns. Uses plain buttons with pure-CSS hover
 * and native overflow scrolling instead of Radix Select's pointer-move focus
 * tracking and timer-based scroll buttons.
 */
const WeightedMeanPicker = memo(function WeightedMeanPicker({
  columnName,
  value,
  options,
  onChange,
}: WeightedMeanPickerProps) {
  const { t } = useTranslation("admin:data");
  const [open, setOpen] = useState(false);
  const listRef = useRef<HTMLDivElement | null>(null);
  // eslint-disable-next-line i18next/no-literal-string
  const listboxId = `weighted-mean-listbox-${columnName}`;

  useEffect(() => {
    if (!open) return;
    const raf = window.requestAnimationFrame(() => {
      const el = listRef.current;
      if (!el) return;
      const selected = el.querySelector<HTMLElement>('[aria-selected="true"]');
      if (selected && value) {
        selected.scrollIntoView({ block: "center" });
      } else {
        el.scrollTop = 0;
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open, value]);

  const handleSelect = useCallback(
    (next: string | null) => {
      onChange(next);
      setOpen(false);
    },
    [onChange]
  );

  const handleListKeyDown = useCallback((e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const el = listRef.current;
    if (!el) return;
    const items = Array.from(
      el.querySelectorAll<HTMLButtonElement>('button[role="option"]')
    );
    if (items.length === 0) return;
    e.preventDefault();
    const activeIdx = items.indexOf(
      document.activeElement as HTMLButtonElement
    );
    const nextIdx =
      e.key === "ArrowDown"
        ? activeIdx < 0
          ? 0
          : Math.min(items.length - 1, activeIdx + 1)
        : activeIdx <= 0
          ? 0
          : activeIdx - 1;
    items[nextIdx]?.focus();
  }, []);

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          role="combobox"
          aria-expanded={open}
          aria-controls={listboxId}
          aria-haspopup="listbox"
          aria-label={t("Weighted mean for {{column}}", {
            column: columnName,
          })}
          className="inline-flex min-w-[10.5rem] items-center justify-between gap-2 rounded-md border border-gray-300 bg-white px-2.5 py-1 text-left text-xs text-gray-800 shadow-sm hover:bg-gray-50 focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500 data-[state=open]:border-primary-500 data-[state=open]:ring-1 data-[state=open]:ring-primary-500"
        >
          <span className="truncate">
            {value ? (
              <span className="font-mono font-medium text-gray-900">
                {value}
              </span>
            ) : (
              <span className="text-gray-500">{t("Disabled")}</span>
            )}
          </span>
          <CaretDownIcon className="h-3.5 w-3.5 shrink-0 text-gray-400" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={4}
          collisionPadding={12}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
          }}
          className="z-[110] flex w-80 max-w-[90vw] flex-col overflow-hidden rounded-md border border-black/10 bg-white shadow-lg focus:outline-none"
        >
          <div className="shrink-0 border-b border-gray-100 bg-gray-50/90 px-3 py-2.5">
            <div className="text-xs font-semibold text-gray-900">
              {t("Weight mean by column")}
            </div>
            <p className="mt-0.5 text-xs leading-snug text-gray-600">
              {t(
                "Multiply each row’s measurement by a count or abundance column so larger groups contribute proportionally to the average. When disabled, every row counts equally."
              )}
            </p>
          </div>

          <div
            id={listboxId}
            ref={listRef}
            role="listbox"
            aria-label={t("Weight mean by column")}
            onKeyDown={handleListKeyDown}
            className="max-h-[222px] overflow-y-auto overscroll-contain p-1.5"
          >
            <button
              type="button"
              role="option"
              aria-selected={value === null}
              onClick={() => handleSelect(null)}
              className={`relative flex w-full cursor-pointer select-none items-center rounded px-3 py-1.5 pr-8 text-left text-xs font-medium leading-4 text-gray-700 outline-none focus-visible:bg-gray-100 ${
                value === null
                  ? "bg-primary-50/70 hover:bg-primary-50"
                  : "hover:bg-gray-100"
              }`}
            >
              <span>{t("Disabled")}</span>
              {value === null && (
                <CheckIcon className="absolute right-2.5 h-4 w-4 text-primary-600" />
              )}
            </button>

            <div className="my-1 h-px bg-gray-100" role="separator" />

            <div className="px-3 py-1 text-[11px] font-medium uppercase leading-4 tracking-wide text-gray-400">
              {t("Weight by column")}
            </div>

            {options.map((opt) => {
              const isSelected = value === opt.attribute;
              return (
                <button
                  key={opt.attribute}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onClick={() => handleSelect(opt.attribute)}
                  className={`relative flex w-full cursor-pointer select-none items-center rounded px-3 py-1.5 pr-8 text-left leading-4 outline-none focus-visible:bg-gray-100 ${
                    isSelected
                      ? "bg-primary-50/70 hover:bg-primary-50"
                      : "hover:bg-gray-100"
                  }`}
                >
                  <span className="truncate font-mono text-xs font-medium text-gray-900">
                    {opt.attribute}
                  </span>
                  {isSelected && (
                    <CheckIcon className="absolute right-2.5 h-4 w-4 text-primary-600" />
                  )}
                </button>
              );
            })}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
});

export function FiveTallyIcon({
  className = "h-4 w-4 shrink-0",
}: {
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      className={className}
      aria-hidden="true"
    >
      <line x1="2.75" y1="2.75" x2="2.75" y2="13.25" />
      <line x1="6.25" y1="2.75" x2="6.25" y2="13.25" />
      <line x1="9.75" y1="2.75" x2="9.75" y2="13.25" />
      <line x1="13.25" y1="2.75" x2="13.25" y2="13.25" />
      <line x1="1.5" y1="11.75" x2="14.5" y2="4.25" />
    </svg>
  );
}

/** A large solid fish and a small outlined one: individuals differing in size, sex, etc. */
function FishTraitsIcon({
  className = "h-4 w-4 shrink-0",
}: {
  className?: string;
}) {
  return (
    <svg viewBox="0 0 16 16" className={className} aria-hidden="true">
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="M.5 5.3C2 2.5 4.2 1 6.6 1c2 0 3.6 1.1 4.7 2.6L14 1.4v7.8L11.3 7C10.2 8.5 8.6 9.6 6.6 9.6 4.2 9.6 2 8.1.5 5.3ZM4.3 5.3a.9.9 0 1 0 0-1.8.9.9 0 0 0 0 1.8Z"
      />
      <path
        fill="none"
        stroke="currentColor"
        strokeWidth={1.1}
        strokeLinejoin="round"
        d="M7 12.9c.8-1.3 1.9-1.9 3.1-1.9 1.1 0 2 .6 2.7 1.4l2.3-1.5v4l-2.3-1.5c-.7.8-1.6 1.4-2.7 1.4-1.2 0-2.3-.6-3.1-1.9Z"
      />
    </svg>
  );
}

function MiniSparklineHistogram({
  data,
  rangeLabel,
}: {
  data: NumericTooltipData;
  rangeLabel: string;
}) {
  const { t } = useTranslation("admin:data");
  const svgWidth = 84;
  const svgHeight = 22;
  const topPad = 2;
  const bottomPad = 2;
  const plotHeight = svgHeight - topPad - bottomPad;
  const barGap = data.bins.length > 20 ? 0.75 : 1.25;
  const barWidth = Math.max(
    1.5,
    (svgWidth - barGap * (data.bins.length - 1)) / data.bins.length
  );

  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <button
          type="button"
          className="inline-flex shrink-0 cursor-help items-center rounded border border-gray-200 bg-gray-50/80 px-1.5 py-0.5 hover:border-gray-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
          aria-label={t("Distribution histogram ({{range}})", {
            range: rangeLabel,
          })}
        >
          <svg
            viewBox={`0 0 ${svgWidth} ${svgHeight}`}
            className="block h-[22px] w-[84px] overflow-visible"
            aria-hidden="true"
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
                    className="fill-gray-200"
                  />
                );
              }
              const rawHeight = (bin.count / data.maxBinCount) * plotHeight;
              const h = Math.max(2, rawHeight);
              const y = svgHeight - bottomPad - h;
              return (
                <rect
                  key={idx}
                  x={x}
                  y={y}
                  width={barWidth}
                  height={h}
                  rx={0.75}
                  className="fill-blue-500/80"
                />
              );
            })}
            <line
              x1={0}
              y1={svgHeight - bottomPad + 0.5}
              x2={svgWidth}
              y2={svgHeight - bottomPad + 0.5}
              className="stroke-gray-300"
              strokeWidth={1}
            />
          </svg>
        </button>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content
          side="top"
          align="start"
          sideOffset={6}
          className="z-[60] rounded-md bg-gray-900 px-3 py-2 text-xs leading-snug text-white shadow-lg"
        >
          <NumericHistogramBody data={data} />
          <Tooltip.Arrow className="fill-gray-900" />
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

function ColumnMetadataCell({
  attribute,
  columnStats,
}: {
  attribute: GeostatsAttribute;
  columnStats?: DataTablesColumnStats;
}) {
  const { t } = useTranslation("admin:data");
  const nullStats = computeColumnNullStats(attribute, columnStats);

  if (attribute.type === "null" || attribute.count === 0) {
    return (
      <span className="inline-flex items-center rounded bg-gray-100 px-2 py-0.5 text-xs text-gray-500">
        {t("All null")}
      </span>
    );
  }

  if (attribute.type === "number") {
    const numericData = buildNumericTooltipData(attribute);
    const hasRange =
      typeof attribute.min === "number" &&
      Number.isFinite(attribute.min) &&
      typeof attribute.max === "number" &&
      Number.isFinite(attribute.max);
    const range = hasRange
      ? formatColumnRange(attribute.min!, attribute.max!)
      : null;
    const rangeLabel = range
      ? t("{{min}} to {{max}}", range)
      : t("Numeric");

    return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        {numericData && (
          <MiniSparklineHistogram data={numericData} rangeLabel={rangeLabel} />
        )}
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm">
          {range && (
            <span className="font-mono tabular-nums text-gray-800">
              {range.min}
              {/* eslint-disable-next-line i18next/no-literal-string */}
              {" – "}
              {range.max}
            </span>
          )}
          {typeof attribute.countDistinct === "number" &&
            attribute.countDistinct > 0 && (
              <span className="tabular-nums text-gray-500">
                {attribute.countDistinct === 1
                  ? t("1 distinct")
                  : t("{{n}} distinct", {
                      n: formatCount(attribute.countDistinct),
                    })}
              </span>
            )}
          <ColumnNullBadge nullStats={nullStats} />
        </div>
      </div>
    );
  }

  const samples = sampleCategoricalValues(attribute);
  const fullTooltip = buildCategoricalTooltipData(attribute);

  if (!samples) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-sm text-gray-500">
        {typeof attribute.countDistinct === "number" && (
          <span>
            {attribute.countDistinct === 1
              ? t("1 value")
              : t("{{n}} values", {
                  n: formatCount(attribute.countDistinct),
                })}
          </span>
        )}
        <ColumnNullBadge nullStats={nullStats} />
      </div>
    );
  }

  const valuePreview = samples.isLowCardinality ? (
    <div className="flex flex-wrap items-center gap-1.5">
      {samples.samples.map((val) => (
        <span
          key={val}
          title={val}
          className="inline-block max-w-[140px] truncate rounded bg-gray-100 px-2 py-0.5 font-mono text-xs text-gray-700"
        >
          {val === "" ? t("(empty)") : val}
        </span>
      ))}
      {samples.remainingCount > 0 && (
        <span className="inline-block rounded bg-gray-50 px-2 py-0.5 text-xs text-gray-500 ring-1 ring-inset ring-gray-200">
          {t("+{{n}} more", { n: formatCount(samples.remainingCount) })}
        </span>
      )}
    </div>
  ) : (
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm">
      <span className="shrink-0 tabular-nums text-gray-600">
        {t("{{n}} values", { n: formatCount(samples.totalDistinct) })}
      </span>
      <span className="max-w-[260px] truncate font-mono text-xs text-gray-500">
        {samples.samples
          .map((v) => (v === "" ? t("(empty)") : v))
          .join(", ")}
        {samples.remainingCount > 0 ? ", …" : ""}
      </span>
    </div>
  );

  return (
    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
      {fullTooltip ? (
        <Tooltip.Root>
          <Tooltip.Trigger asChild>
            <div tabIndex={0} className="cursor-help focus:outline-none">
              {valuePreview}
            </div>
          </Tooltip.Trigger>
          <Tooltip.Portal>
            <Tooltip.Content
              side="top"
              align="start"
              sideOffset={6}
              className="z-[60] max-w-xs rounded-md bg-gray-900 px-3 py-2 text-xs leading-snug text-white shadow-lg"
            >
              <div className="mb-1 text-xs font-medium text-gray-300">
                {t("Top values ({{total}} distinct)", {
                  total: formatCount(samples.totalDistinct),
                })}
              </div>
              <ul className="space-y-0.5 font-mono">
                {fullTooltip.values.map((val) => (
                  <li key={val} className="truncate" title={val}>
                    {val === "" ? t("(empty)") : val}
                  </li>
                ))}
              </ul>
              {fullTooltip.remainingCount > 0 && (
                <div className="mt-1.5 border-t border-gray-700 pt-1 text-gray-300">
                  {t("…and {{remaining}} more", {
                    remaining: formatCount(fullTooltip.remainingCount),
                  })}
                </div>
              )}
              <Tooltip.Arrow className="fill-gray-900" />
            </Tooltip.Content>
          </Tooltip.Portal>
        </Tooltip.Root>
      ) : (
        valuePreview
      )}
      <ColumnNullBadge nullStats={nullStats} />
    </div>
  );
}

function RoleIcon({
  role,
  locked = false,
  className = "h-4 w-4 shrink-0",
}: {
  role: ColumnRoleKind;
  locked?: boolean;
  className?: string;
}) {
  switch (role) {
    case "join_key":
    case "replicate_key":
      return (
        <KeyIcon
          className={`${className} ${locked ? "text-gray-400" : "text-amber-600"}`}
          aria-hidden="true"
        />
      );
    case "observation_detail":
      return (
        <FishTraitsIcon
          className={`${className} ${locked ? "text-gray-400" : "text-indigo-600"}`}
        />
      );
    case "date_time":
      return (
        <CalendarIcon
          className={`${className} text-gray-400`}
          aria-hidden="true"
        />
      );
    case "subject_id":
    case "secondary_subject_id":
      return (
        <TagIcon
          className={`${className} text-gray-400`}
          aria-hidden="true"
        />
      );
    case "value_quantity":
      return (
        <FiveTallyIcon
          className={`${className} ${locked ? "text-gray-400" : "text-primary-600"}`}
        />
      );
    case "value_measurement":
      return (
        <RulerHorizontalIcon
          className={`${className} ${locked ? "text-gray-400" : "text-primary-600"}`}
          aria-hidden="true"
        />
      );
    default:
      return (
        <ClipboardIcon
          className={`${className} text-gray-400`}
          aria-hidden="true"
        />
      );
  }
}

export default function ColumnRolesTable({
  columns,
  columnStats,
  joinColumn,
  dateColumns,
  subjectColumn,
  secondarySubjectColumns,
  valueColumns,
  columnCalculations,
  fallbackWithinReplicateOp = "sum",
  additionalReplicateIdentifiers,
  observationDetailColumns,
  unit,
  unitCap,
  onSetRole,
  onUpdateColumnCalculation,
  onGoToTab,
}: {
  columns: GeostatsAttribute[];
  columnStats?: DataTablesColumnStats;
  joinColumn: string;
  dateColumns: string[];
  subjectColumn: string | null;
  secondarySubjectColumns: string[];
  valueColumns: string[];
  columnCalculations: ValueColumnCalculations;
  fallbackWithinReplicateOp?: WithinReplicateOp;
  additionalReplicateIdentifiers: string[];
  observationDetailColumns: string[];
  unit: string;
  unitCap: string;
  onSetRole: (column: string, role: EditableColumnRole) => void;
  onUpdateColumnCalculation: (
    column: string,
    calculation: ValueColumnCalculation
  ) => void;
  onGoToTab?: (tab: ConfigTab) => void;
}) {
  const { t } = useTranslation("admin:data");

  const hasSpecies = Boolean(subjectColumn);

  const buildEditableOptions = (allowValueRole: boolean) => {
    const options: Array<{
      value: EditableColumnRole;
      label: string;
      description: string;
    }> = [];
    if (allowValueRole) {
      options.push(
        {
          value: "value_quantity",
          label: t("Visualized Column: Quantity", { nsSeparator: false }),
          description: t(
            "Count, biomass, or percent cover shown on maps and charts. Rows in a {{unit}} are summed.",
            { unit }
          ),
        },
        {
          value: "value_measurement",
          label: t("Visualized Column: Measurement", { nsSeparator: false }),
          description: t(
            "Length, size, or temperature shown on maps and charts. Rows in a {{unit}} are averaged.",
            { unit }
          ),
        }
      );
    }
    options.push(
      {
        value: "survey_attribute",
        label: t("{{unitCap}} Details", { unitCap }),
        description: t(
          "Default. Unmatched filters count as null (no data), not 0."
        ),
      },
      {
        value: "replicate_key",
        label: t("Replicate Primary Key"),
        description: t(
          "Uniquely identifies a single {{unit}} so rows aggregate properly.",
          { unit }
        ),
      }
    );
    if (hasSpecies) {
      options.push({
        value: "observation_detail",
        label: t("Subject Observation Details"),
        description: t(
          "Subject qualities (size, sex, condition). Unmatched filters count as 0, not null, when other observations excluded by the filter exist."
        ),
      });
    }
    return options;
  };

  const numericOptions = useMemo(
    () => buildEditableOptions(true),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hasSpecies, t, unit, unitCap]
  );
  const nonNumericOptions = useMemo(
    () => buildEditableOptions(false),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hasSpecies, t, unit, unitCap]
  );

  // Numeric columns eligible to weight a Measurement value column (including
  // other Value Columns such as `count` weighting `fish_tl`).
  const baseExcludedWeightSet = useMemo(
    () =>
      new Set<string>([
        joinColumn,
        ...(subjectColumn ? [subjectColumn] : []),
        ...dateColumns,
        ...additionalReplicateIdentifiers,
      ]),
    [joinColumn, subjectColumn, dateColumns, additionalReplicateIdentifiers]
  );

  const numericWeightPool = useMemo(
    () =>
      columns.filter(
        (c) => c.type === "number" && !baseExcludedWeightSet.has(c.attribute)
      ),
    [columns, baseExcludedWeightSet]
  );

  // Map each weight column to the value columns that reference it, so we can
  // show a quiet "Weights fish_tl" note under the referenced column.
  const weightedTargetsByColumn = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const valCol of valueColumns) {
      const resolved = resolveValueColumnCalculation(
        {
          columnCalculations,
          withinReplicateOp: fallbackWithinReplicateOp,
        },
        valCol
      );
      if (
        resolved.withinReplicateOp === "mean" &&
        resolved.weightColumn &&
        resolved.weightColumn !== valCol
      ) {
        const list = map.get(resolved.weightColumn) ?? [];
        list.push(valCol);
        map.set(resolved.weightColumn, list);
      }
    }
    return map;
  }, [valueColumns, columnCalculations, fallbackWithinReplicateOp]);

  const orderedRows = useMemo(
    () =>
      orderColumnsForRoleTable(columns, {
        joinColumn,
        dateColumns,
        subjectColumn,
        secondarySubjectColumns,
        valueColumns,
        columnCalculations,
        fallbackWithinReplicateOp,
        additionalReplicateIdentifiers,
        observationDetailColumns,
      }),
    [
      columns,
      joinColumn,
      dateColumns,
      subjectColumn,
      secondarySubjectColumns,
      valueColumns,
      columnCalculations,
      fallbackWithinReplicateOp,
      additionalReplicateIdentifiers,
      observationDetailColumns,
    ]
  );

  const tabLinkLabel = (tab: ConfigTab): string => {
    switch (tab) {
      case "dates":
        return t("Temporal");
      case "species":
        return t("Subjects and Taxa");
      case "basics":
        return t("Basics");
      default:
        return tab;
    }
  };

  const lockedRoleLabel = (role: ColumnRoleKind): string => {
    switch (role) {
      case "join_key":
        return t("Replicate Primary Key");
      case "date_time":
        return t("Observation Date");
      case "subject_id":
        return t("Subject ID");
      case "secondary_subject_id":
        return t("Secondary Subject ID");
      case "value_quantity":
        return t("Visualized Column: Quantity", { nsSeparator: false });
      case "value_measurement":
        return t("Visualized Column: Measurement", { nsSeparator: false });
      default:
        return t("{{unitCap}} Details", { unitCap });
    }
  };

  if (orderedRows.length === 0) {
    return (
      <div className={emptyStateClassName}>
        {t("No columns found in this table.")}
      </div>
    );
  }

  return (
    <Tooltip.Provider delayDuration={150} skipDelayDuration={300}>
      <div className={tableWrapperClassName}>
        <table className={tableClassName}>
          <thead className={tableHeadClassName}>
            <tr>
              <th className={tableHeaderCellClassName}>{t("Column")}</th>
              <th className={tableHeaderCellClassName}>
                {t("Values & distribution")}
              </th>
              <th className={`${tableHeaderCellClassName} w-72`}>
                {t("Role")}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100 bg-white">
            {orderedRows.map(({ attribute: attr, assignment }, idx) => {
              const colName = attr.attribute;
              const isFirstEditable =
                !assignment.locked &&
                idx > 0 &&
                orderedRows[idx - 1].assignment.locked;
              const isValueColumn =
                !assignment.locked &&
                (assignment.role === "value_quantity" ||
                  assignment.role === "value_measurement");
              const isMeasurementColumn =
                !assignment.locked && assignment.role === "value_measurement";
              const rowOptions =
                attr.type === "number" || isValueColumn
                  ? numericOptions
                  : nonNumericOptions;
              const weightedTargets = weightedTargetsByColumn.get(colName);

              const resolvedCalc = isMeasurementColumn
                ? resolveValueColumnCalculation(
                    {
                      columnCalculations,
                      withinReplicateOp: fallbackWithinReplicateOp,
                    },
                    colName
                  )
                : null;
              const weightCandidates = isMeasurementColumn
                ? numericWeightPool.filter((c) => c.attribute !== colName)
                : [];
              const weightSelectOptions =
                isMeasurementColumn &&
                resolvedCalc?.weightColumn &&
                !weightCandidates.some(
                  (c) => c.attribute === resolvedCalc.weightColumn
                )
                  ? [
                      {
                        attribute: resolvedCalc.weightColumn,
                        type: "number" as const,
                      },
                      ...weightCandidates,
                    ]
                  : weightCandidates;

              const updateMeasurementWeight = (weightColumn: string | null) => {
                onUpdateColumnCalculation(colName, {
                  withinReplicateOp: "mean",
                  ...(weightColumn
                    ? {
                        weightColumn,
                        acrossReplicateWeighting: "weighted",
                      }
                    : {}),
                  ...(resolvedCalc?.allowAsFilter
                    ? { allowAsFilter: true }
                    : {}),
                });
              };

              return (
                <Fragment key={colName}>
                  <tr
                    className={
                      assignment.locked
                        ? "bg-gray-50/70"
                        : isValueColumn
                          ? isFirstEditable
                            ? "border-t border-gray-200 bg-primary-50/35"
                            : "bg-primary-50/35"
                          : isFirstEditable
                            ? "border-t border-gray-200"
                            : ""
                    }
                  >
                    <td
                      className={`${tableCellClassName} whitespace-nowrap py-2.5 ${
                        isValueColumn
                          ? "border-l-2 border-l-primary-500"
                          : ""
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        <span
                          className={`font-mono text-sm font-medium ${
                            assignment.locked
                              ? "text-gray-600"
                              : "text-gray-900"
                          }`}
                        >
                          {colName}
                        </span>
                        <ColumnTypeChip type={attr.type} />
                      </div>
                      {weightedTargets && weightedTargets.length > 0 && (
                        <div className="mt-0.5 text-xs text-gray-500">
                          {t("Weights {{columns}}", {
                            columns: weightedTargets.join(", "),
                          })}
                        </div>
                      )}
                    </td>

                    <td className={`${tableCellClassName} py-2.5`}>
                      <ColumnMetadataCell
                        attribute={attr}
                        columnStats={columnStats}
                      />
                    </td>

                    <td className={`${tableCellClassName} w-72 py-2.5`}>
                      {assignment.locked ? (
                        <div className="space-y-1">
                          <Select.Root disabled value={assignment.role}>
                            <Select.Trigger
                              aria-label={t("Role for {{column}}", {
                                column: colName,
                              })}
                              className="inline-flex w-full cursor-not-allowed items-center justify-between gap-2 rounded-md border border-gray-200 bg-gray-100 px-3 py-2 text-left text-sm text-gray-500 shadow-sm"
                            >
                              <Select.Value asChild>
                                <span className="flex min-w-0 items-center gap-2">
                                  <RoleIcon role={assignment.role} locked />
                                  <span className="truncate">
                                    {lockedRoleLabel(assignment.role)}
                                  </span>
                                </span>
                              </Select.Value>
                              <Select.Icon className="shrink-0 text-gray-400">
                                <CaretDownIcon className="h-4 w-4" />
                              </Select.Icon>
                            </Select.Trigger>
                          </Select.Root>
                          <div className="flex items-center gap-1.5 text-xs text-gray-500">
                            <LockClosedIcon className="h-3 w-3 shrink-0 text-gray-400" />
                            {assignment.role === "join_key" ? (
                              <span>
                                {t("Site join column · always included")}
                              </span>
                            ) : assignment.managedInTab && onGoToTab ? (
                              <span>
                                {t("Set in")}{" "}
                                <button
                                  type="button"
                                  onClick={() =>
                                    onGoToTab(assignment.managedInTab!)
                                  }
                                  className="font-medium text-primary-600 hover:text-primary-700 hover:underline focus:outline-none focus:underline"
                                >
                                  {tabLinkLabel(assignment.managedInTab)}
                                </button>
                              </span>
                            ) : assignment.managedInTab ? (
                              <span>
                                {t("Set in {{tab}}", {
                                  tab: tabLinkLabel(assignment.managedInTab),
                                })}
                              </span>
                            ) : null}
                          </div>
                        </div>
                      ) : (
                        <Select.Root
                          value={assignment.role}
                          onValueChange={(next) =>
                            onSetRole(colName, next as EditableColumnRole)
                          }
                        >
                          <Select.Trigger
                            aria-label={t("Role for {{column}}", {
                              column: colName,
                            })}
                            className="inline-flex w-full items-center justify-between gap-2 rounded-md border border-gray-300 bg-white px-3 py-2 text-left text-sm text-gray-800 shadow-sm hover:bg-gray-50 focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500 data-[state=open]:border-primary-500 data-[state=open]:ring-1 data-[state=open]:ring-primary-500"
                          >
                            <Select.Value asChild>
                              <span className="flex min-w-0 items-center gap-2">
                                <RoleIcon role={assignment.role} />
                                <span className="truncate font-medium">
                                  {rowOptions.find(
                                    (opt) => opt.value === assignment.role
                                  )?.label ?? assignment.role}
                                </span>
                              </span>
                            </Select.Value>
                            <Select.Icon className="shrink-0 text-gray-400">
                              <CaretDownIcon className="h-4 w-4" />
                            </Select.Icon>
                          </Select.Trigger>
                          <Select.Portal>
                            <Select.Content
                              position="popper"
                              align="end"
                              sideOffset={4}
                              className="z-[110] w-96 max-w-[90vw] overflow-hidden rounded-md border border-black/10 bg-white shadow-lg"
                            >
                              <Select.Viewport className="p-1.5">
                                {rowOptions.map((option) => (
                                  <Select.Item
                                    key={option.value}
                                    value={option.value}
                                    className="relative flex cursor-pointer select-none items-start gap-2.5 rounded px-3 py-2.5 pr-8 text-sm text-gray-800 outline-none data-[highlighted]:bg-gray-50 data-[state=checked]:bg-primary-50/50"
                                  >
                                    <RoleIcon
                                      role={option.value}
                                      className="mt-0.5 h-4 w-4 shrink-0"
                                    />
                                    <div className="min-w-0 flex-1">
                                      <Select.ItemText>
                                        <span className="block font-medium text-gray-900">
                                          {option.label}
                                        </span>
                                      </Select.ItemText>
                                      <span className="mt-0.5 block text-sm leading-snug text-gray-500">
                                        {option.description}
                                      </span>
                                    </div>
                                    <Select.ItemIndicator className="absolute right-2.5 top-3 text-primary-600">
                                      <CheckIcon className="h-4 w-4" />
                                    </Select.ItemIndicator>
                                  </Select.Item>
                                ))}
                              </Select.Viewport>
                            </Select.Content>
                          </Select.Portal>
                        </Select.Root>
                      )}
                    </td>
                  </tr>

                  {isMeasurementColumn &&
                    resolvedCalc &&
                    weightSelectOptions.length > 0 && (
                      <tr className="!border-t-0 bg-primary-50/35">
                        <td
                          colSpan={3}
                          className="border-l-2 border-l-primary-500 pb-3 pl-5 pr-4 pt-0.5"
                        >
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                            <span
                              aria-hidden="true"
                              className="-mt-1.5 h-3 w-3 shrink-0 rounded-bl border-b border-l border-primary-300/90"
                            />
                            <div className="flex items-center gap-2">
                              <span className="text-xs font-medium text-gray-600">
                                {t("Weighted mean")}
                              </span>
                              <WeightedMeanPicker
                                columnName={colName}
                                value={resolvedCalc.weightColumn ?? null}
                                options={weightSelectOptions}
                                onChange={updateMeasurementWeight}
                              />
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </Tooltip.Provider>
  );
}
