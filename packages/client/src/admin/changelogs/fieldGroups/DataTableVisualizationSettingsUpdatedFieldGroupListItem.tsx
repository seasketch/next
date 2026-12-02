import { MixerHorizontalIcon } from "@radix-ui/react-icons";
import { Trans, useTranslation } from "react-i18next";
import { parseFilterColumnLabels } from "../../../dataLayers/dataTableQueryApi";
import BaseFieldGroupListItem, {
  ChangeValue,
  FieldGroupListItemProps,
  Summary,
  summary,
  valueText,
} from "./FieldGroupListItemBase";
import { tableLabel, tableNameFromSummary } from "./dataTableSummary";

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .map((entry) => valueText(entry).trim())
    .filter(Boolean);
}

function listsEqual(a: string[], b: string[]) {
  if (a.length !== b.length) {
    return false;
  }
  return a.every((entry, index) => entry === b[index]);
}

function labelsEqual(a: Record<string, string>, b: Record<string, string>) {
  const keys = Array.from(new Set([...Object.keys(a), ...Object.keys(b)])).sort();
  return keys.every((key) => a[key] === b[key]);
}

function formatLabels(value: unknown, noneLabel: string) {
  const labels = parseFilterColumnLabels(value);
  const keys = Object.keys(labels).sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: "base" })
  );
  if (keys.length === 0) {
    return noneLabel;
  }
  // eslint-disable-next-line i18next/no-literal-string -- column identifiers from changelog JSON
  return keys.map((column) => `${column}: ${labels[column]}`).join(", ");
}

function formatReplicateLabel(entry: Summary, noneLabel: string) {
  const mode = valueText(entry.calculationMode) || "simple";
  const label = valueText(entry.replicateLabel).trim();
  const custom = valueText(entry.replicateLabelCustom).trim();
  if (label === "custom") {
    return custom || (mode === "replicates" ? "replicate" : noneLabel);
  }
  if (!label || (mode !== "replicates" && label === "replicate")) {
    return mode === "replicates" ? "replicate" : noneLabel;
  }
  return label;
}

function SettingsDetails({
  from,
  to,
  columnsLabel,
  calculationsLabel,
  requiredFiltersLabel,
  hiddenFiltersLabel,
  labelsLabel,
  allColumnsLabel,
  allCalculationsLabel,
  noneLabel,
  modeLabel,
  unitLabel,
}: {
  from: Summary;
  to: Summary;
  columnsLabel: string;
  calculationsLabel: string;
  requiredFiltersLabel: string;
  hiddenFiltersLabel: string;
  labelsLabel: string;
  allColumnsLabel: string;
  allCalculationsLabel: string;
  noneLabel: string;
  modeLabel: string;
  unitLabel: string;
}) {
  const rows = [
    {
      label: columnsLabel,
      before: formatColumnList(stringList(from.visualizationColumns), allColumnsLabel),
      after: formatColumnList(stringList(to.visualizationColumns), allColumnsLabel),
    },
    {
      label: calculationsLabel,
      before: formatColumnList(stringList(from.visualizationOps), allCalculationsLabel),
      after: formatColumnList(stringList(to.visualizationOps), allCalculationsLabel),
    },
    {
      label: modeLabel,
      before: valueText(from.calculationMode) || "simple",
      after: valueText(to.calculationMode) || "simple",
    },
    {
      label: unitLabel,
      before: formatReplicateLabel(from, noneLabel),
      after: formatReplicateLabel(to, noneLabel),
    },
    {
      label: requiredFiltersLabel,
      before: formatColumnList(stringList(from.requiredFilterColumns), noneLabel),
      after: formatColumnList(stringList(to.requiredFilterColumns), noneLabel),
    },
    {
      label: hiddenFiltersLabel,
      before: formatColumnList(stringList(from.hiddenFilterColumns), noneLabel),
      after: formatColumnList(stringList(to.hiddenFilterColumns), noneLabel),
    },
    {
      label: labelsLabel,
      before: formatLabels(from.filterColumnLabels, noneLabel),
      after: formatLabels(to.filterColumnLabels, noneLabel),
    },
  ];

  return (
    <div className="w-80 max-w-full text-left text-sm">
      <div className="border-b border-gray-100 px-3 py-2">
        <h3 className="font-semibold text-gray-900">
          <Trans ns="admin:data">Map display settings</Trans>
        </h3>
      </div>
      <dl className="space-y-3 p-3">
        {rows.map((row) => (
          <div key={row.label}>
            <dt className="text-xs font-semibold uppercase tracking-wide text-gray-500">
              {row.label}
            </dt>
            <dd className="mt-1 flex flex-wrap items-center gap-1.5 text-gray-800">
              <span className="rounded bg-gray-50 px-1.5 py-0.5 font-mono text-xs text-gray-500 line-through">
                {row.before}
              </span>
              {/* eslint-disable-next-line i18next/no-literal-string */}
              <span className="text-gray-400" aria-hidden>
                {"->"}
              </span>
              <span className="rounded bg-gray-100 px-1.5 py-0.5 font-mono text-xs">
                {row.after}
              </span>
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function formatColumnList(values: string[], emptyLabel: string) {
  return values.length ? values.join(", ") : emptyLabel;
}

export default function DataTableVisualizationSettingsUpdatedFieldGroupListItem(
  props: FieldGroupListItemProps
) {
  const from = summary(props.changeLog.fromSummary);
  const to = summary(props.changeLog.toSummary);
  const { t } = useTranslation("admin:data");

  const fromColumns = stringList(from.visualizationColumns);
  const toColumns = stringList(to.visualizationColumns);
  const fromOps = stringList(from.visualizationOps);
  const toOps = stringList(to.visualizationOps);
  const fromRequired = stringList(from.requiredFilterColumns);
  const toRequired = stringList(to.requiredFilterColumns);
  const fromHidden = stringList(from.hiddenFilterColumns);
  const toHidden = stringList(to.hiddenFilterColumns);
  const fromLabels = parseFilterColumnLabels(from.filterColumnLabels);
  const toLabels = parseFilterColumnLabels(to.filterColumnLabels);

  const columnsChanged = !listsEqual(fromColumns, toColumns);
  const opsChanged = !listsEqual(fromOps, toOps);
  const requiredChanged = !listsEqual(fromRequired, toRequired);
  const hiddenChanged = !listsEqual(fromHidden, toHidden);
  const labelsChanged = !labelsEqual(fromLabels, toLabels);
  const changedCount =
    Number(columnsChanged) +
    Number(opsChanged) +
    Number(requiredChanged) +
    Number(hiddenChanged) +
    Number(labelsChanged);

  const namedSummary = tableNameFromSummary(to)
    ? to
    : tableNameFromSummary(from)
      ? from
      : null;
  const tableLabelText = namedSummary
    ? tableLabel(namedSummary, t("Untitled table"))
    : "";

  const allColumnsLabel = t("all columns");
  const allCalculationsLabel = t("all calculations");
  const noneLabel = t("none");
  const details = (
    <SettingsDetails
      from={from}
      to={to}
      columnsLabel={t("Data columns")}
      calculationsLabel={t("Calculations")}
      requiredFiltersLabel={t("Required filters")}
      hiddenFiltersLabel={t("Hidden filters")}
      labelsLabel={t("Filter labels")}
      allColumnsLabel={allColumnsLabel}
      allCalculationsLabel={allCalculationsLabel}
      noneLabel={noneLabel}
      modeLabel={t("Calculation mode")}
      unitLabel={t("Unit label")}
    />
  );

  // When the publish UI already shows overlay · table as itemTitle, skip
  // repeating the table name in the summary line.
  const showTableInSummary = Boolean(tableLabelText) && !props.itemTitle;

  return (
    <BaseFieldGroupListItem
      {...props}
      icon={<MixerHorizontalIcon className="h-5 w-5" />}
      iconClassName="bg-blue-50 text-blue-500"
    >
      {changedCount === 1 && columnsChanged ? (
        <Trans ns="admin:data">
          updated map data columns from{" "}
          <ChangeValue deleted>
            {formatColumnList(fromColumns, allColumnsLabel)}
          </ChangeValue>{" "}
          {" -> "}
          <ChangeValue>
            {formatColumnList(toColumns, allColumnsLabel)}
          </ChangeValue>
        </Trans>
      ) : changedCount === 1 && opsChanged ? (
        <Trans ns="admin:data">
          updated map calculations from{" "}
          <ChangeValue deleted>
            {formatColumnList(fromOps, allCalculationsLabel)}
          </ChangeValue>{" "}
          {" -> "}
          <ChangeValue>
            {formatColumnList(toOps, allCalculationsLabel)}
          </ChangeValue>
        </Trans>
      ) : changedCount === 1 && requiredChanged ? (
        <Trans ns="admin:data">
          updated required filters from{" "}
          <ChangeValue deleted>
            {formatColumnList(fromRequired, noneLabel)}
          </ChangeValue>{" "}
          {" -> "}
          <ChangeValue>
            {formatColumnList(toRequired, noneLabel)}
          </ChangeValue>
        </Trans>
      ) : changedCount === 1 && hiddenChanged ? (
        <Trans ns="admin:data">
          updated hidden filters from{" "}
          <ChangeValue deleted>
            {formatColumnList(fromHidden, noneLabel)}
          </ChangeValue>{" "}
          {" -> "}
          <ChangeValue>
            {formatColumnList(toHidden, noneLabel)}
          </ChangeValue>
        </Trans>
      ) : changedCount === 1 && labelsChanged ? (
        <Trans ns="admin:data">
          updated filter labels from{" "}
          <ChangeValue deleted>
            {formatLabels(from.filterColumnLabels, noneLabel)}
          </ChangeValue>{" "}
          {" -> "}
          <ChangeValue>
            {formatLabels(to.filterColumnLabels, noneLabel)}
          </ChangeValue>
        </Trans>
      ) : showTableInSummary ? (
        <Trans ns="admin:data">
          updated{" "}
          <ChangeValue details={details}>map display settings</ChangeValue> for{" "}
          <ChangeValue>{tableLabelText}</ChangeValue>
        </Trans>
      ) : (
        <Trans ns="admin:data">
          updated{" "}
          <ChangeValue details={details}>map display settings</ChangeValue>
        </Trans>
      )}
    </BaseFieldGroupListItem>
  );
}
