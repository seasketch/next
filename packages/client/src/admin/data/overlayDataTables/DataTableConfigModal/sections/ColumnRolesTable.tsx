import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import * as Select from "@radix-ui/react-select";
import * as Tooltip from "@radix-ui/react-tooltip";
import {
  BarChartIcon,
  CalendarIcon,
  CaretDownIcon,
  CheckIcon,
  ClipboardIcon,
  LockClosedIcon,
  RulerHorizontalIcon,
} from "@radix-ui/react-icons";
import { KeyIcon, TagIcon } from "@heroicons/react/outline";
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
  formatShare,
} from "../previewInsights";
import {
  ColumnNullStats,
  ColumnRoleKind,
  computeColumnNullStats,
  orderColumnsForRoleTable,
  sampleCategoricalValues,
} from "./columnRoleMetadata";

export type EditableColumnRole =
  | "replicate_key"
  | "observation_detail"
  | "survey_attribute";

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

const HIGH_NULL_SHARE_WARNING_THRESHOLD = 0.2;

function NullBadge({
  nullStats,
}: {
  nullStats: ColumnNullStats | null;
}) {
  const { t } = useTranslation("admin:data");
  if (!nullStats || !nullStats.hasNulls) return null;

  const pct = formatShare(nullStats.nullShare);
  const isWarning = nullStats.nullShare > HIGH_NULL_SHARE_WARNING_THRESHOLD;
  return (
    <span
      title={t("{{nulls}} of {{total}} rows are blank/null", {
        nulls: formatCount(nullStats.nullCount),
        total: formatCount(nullStats.totalCount),
      })}
      className={
        isWarning
          ? "inline-flex shrink-0 items-center rounded bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800 ring-1 ring-inset ring-amber-200"
          : "inline-flex shrink-0 items-center rounded bg-gray-100 px-2 py-0.5 text-xs text-gray-600"
      }
    >
      {t("{{pct}} nulls", { pct })}
    </span>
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
          <NullBadge nullStats={nullStats} />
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
        <NullBadge nullStats={nullStats} />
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
      <NullBadge nullStats={nullStats} />
    </div>
  );
}

function TypeChip({ type }: { type: GeostatsAttribute["type"] }) {
  const { t } = useTranslation("admin:data");
  let label: string;
  switch (type) {
    case "number":
      label = t("num");
      break;
    case "boolean":
      label = t("bool");
      break;
    case "null":
      label = t("null");
      break;
    default:
      label = t("text");
      break;
  }
  return (
    <span className="inline-flex shrink-0 items-center rounded bg-gray-100 px-1.5 py-0.5 font-mono text-xs text-gray-500">
      {label}
    </span>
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
        <RulerHorizontalIcon
          className={`${className} ${locked ? "text-gray-400" : "text-indigo-600"}`}
          aria-hidden="true"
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
    case "value":
      return (
        <BarChartIcon
          className={`${className} text-gray-400`}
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
  additionalReplicateIdentifiers,
  observationDetailColumns,
  unit,
  unitCap,
  onSetRole,
  onGoToTab,
}: {
  columns: GeostatsAttribute[];
  columnStats?: DataTablesColumnStats;
  joinColumn: string;
  dateColumns: string[];
  subjectColumn: string | null;
  secondarySubjectColumns: string[];
  valueColumns: string[];
  additionalReplicateIdentifiers: string[];
  observationDetailColumns: string[];
  unit: string;
  unitCap: string;
  onSetRole: (column: string, role: EditableColumnRole) => void;
  onGoToTab?: (tab: ConfigTab) => void;
}) {
  const { t } = useTranslation("admin:data");

  const hasSpecies = Boolean(subjectColumn);

  const editableOptions = useMemo(() => {
    const options: Array<{
      value: EditableColumnRole;
      label: string;
      description: string;
    }> = [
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
      },
    ];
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
  }, [hasSpecies, t, unit, unitCap]);

  const orderedRows = useMemo(
    () =>
      orderColumnsForRoleTable(columns, {
        joinColumn,
        dateColumns,
        subjectColumn,
        secondarySubjectColumns,
        valueColumns,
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
      additionalReplicateIdentifiers,
      observationDetailColumns,
    ]
  );

  const tabLinkLabel = (tab: ConfigTab): string => {
    switch (tab) {
      case "dates":
        return t("Date and Time");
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
      case "value":
        return t("Value Column");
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
              <th className={`${tableHeaderCellClassName} w-64`}>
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

              return (
                <tr
                  key={colName}
                  className={
                    assignment.locked
                      ? "bg-gray-50/70"
                      : isFirstEditable
                        ? "border-t border-gray-200"
                        : ""
                  }
                >
                  <td
                    className={`${tableCellClassName} whitespace-nowrap py-2.5`}
                  >
                    <div className="flex items-center gap-2">
                      <span
                        className={`font-mono text-sm font-medium ${
                          assignment.locked ? "text-gray-600" : "text-gray-900"
                        }`}
                      >
                        {colName}
                      </span>
                      <TypeChip type={attr.type} />
                    </div>
                  </td>

                  <td className={`${tableCellClassName} py-2.5`}>
                    <ColumnMetadataCell
                      attribute={attr}
                      columnStats={columnStats}
                    />
                  </td>

                  <td className={`${tableCellClassName} w-64 py-2.5`}>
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
                            <span>{t("Site join column · always included")}</span>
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
                                {editableOptions.find(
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
                              {editableOptions.map((option) => (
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
              );
            })}
          </tbody>
        </table>
      </div>
    </Tooltip.Provider>
  );
}
