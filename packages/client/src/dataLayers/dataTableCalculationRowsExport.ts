import Papa from "papaparse";
import { DataTableAuditReplicateStatus } from "./dataTableQueryApi";

export type CalculationRowsCsvColumn = {
  id: string;
  label: string;
};

export function formatCoverageInterval(
  t: (key: string, options?: { [key: string]: unknown }) => string,
  interval: { start: string; end: string | null } | null | undefined
): string {
  if (!interval) return "";
  return interval.end
    ? t("{{start}} to {{end}}", { start: interval.start, end: interval.end })
    : t("from {{start}}", { start: interval.start });
}

/** Why a replicate is, or is not, part of the number. */
export function replicateStatusSentence(
  t: (key: string, options?: { [key: string]: unknown }) => string,
  group: {
    status: DataTableAuditReplicateStatus;
    reason: string | null;
    rowCount: number;
    contributingRows: number;
    coverageInterval?: { start: string; end: string | null } | null;
  },
  options: {
    replicateWord: string;
    subjectText: string;
    withinLabel: string;
    columnLabel: string;
  }
): string {
  switch (group.status) {
    case "zero":
      return options.subjectText
        ? t(
            "Counts as 0. This {{unit}} was surveyed ({{rows}} rows passed the survey filters), and none of them matched {{subject}}.",
            {
              unit: options.replicateWord,
              rows: group.rowCount,
              subject: options.subjectText,
            }
          )
        : t(
            "Counts as 0. This {{unit}} was surveyed ({{rows}} rows), and none of them carried a {{column}} value.",
            {
              unit: options.replicateWord,
              rows: group.rowCount,
              column: options.columnLabel,
            }
          );
    case "noValue":
      return group.reason === "nullValue"
        ? t(
            "Left out. Matching rows had empty (null) {{column}}, so no observation value was recorded. This {{unit}} is not in the denominator.",
            { column: options.columnLabel, unit: options.replicateWord }
          )
        : t(
            "Left out. No rows matched, and there is no {{within}} of nothing. This {{unit}} is not in the denominator.",
            {
              within: options.withinLabel.toLowerCase(),
              unit: options.replicateWord,
            }
          );
    case "notSurveyed":
      return group.coverageInterval
        ? t(
            "Left out. The coverage file says {{subject}} was surveyed here {{interval}}; this {{unit}} falls outside that.",
            {
              subject: options.subjectText,
              interval: formatCoverageInterval(t, group.coverageInterval),
              unit: options.replicateWord,
            }
          )
        : t(
            "Left out. The coverage file lists no period during which {{subject}} was surveyed here, so this {{unit}} is not surveyed.",
            { subject: options.subjectText || "—", unit: options.replicateWord }
          );
    default:
      return t(
        "Counted. {{rows}} rows contributed, but none of them are on this page.",
        { rows: group.contributingRows }
      );
  }
}

/**
 * CSV of the rows currently shown in the QA/QC table. Null and undefined
 * cells are blank so a numeric zero stays distinguishable in a spreadsheet.
 * Duplicate display labels are disambiguated with the column id.
 */
export function calculationRowsToCsv(
  columns: CalculationRowsCsvColumn[],
  rows: { [column: string]: unknown }[]
): string {
  const headers = csvHeaders(columns);
  const data = rows.map((row) => {
    const record: { [header: string]: string | number | boolean } = {};
    columns.forEach((column, index) => {
      record[headers[index]] = csvCell(row[column.id]);
    });
    return record;
  });
  return Papa.unparse(
    { fields: headers, data },
    { header: true, newline: "\n" }
  );
}

export function calculationRowsExportFilename(parts: string[]): string {
  const base = parts
    .map((part) =>
      part
        .trim()
        .replace(/[/\\?%*:|"<>]/g, "-")
        .replace(/\s+/g, "-")
        .replace(/-+/g, "-")
        .replace(/^-|-$/g, "")
    )
    .filter(Boolean)
    .join("-");
  // eslint-disable-next-line i18next/no-literal-string
  return `${base || "rows"}.csv`;
}

export function downloadCalculationRowsCsv(filename: string, csv: string) {
  const blob = new Blob(["\uFEFF" + csv], {
    type: "text/csv;charset=utf-8;",
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function csvHeaders(columns: CalculationRowsCsvColumn[]): string[] {
  const seen = new Map<string, number>();
  return columns.map((column) => {
    const label = column.label || column.id;
    const count = seen.get(label) || 0;
    seen.set(label, count + 1);
    if (count === 0) {
      return label;
    }
    return `${label} (${column.id})`;
  });
}

function csvCell(value: unknown): string | number | boolean {
  if (value === null || value === undefined) {
    return "";
  }
  if (
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "string"
  ) {
    return value;
  }
  return String(value);
}
