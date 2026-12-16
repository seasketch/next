import Papa from "papaparse";
import { useTranslation } from "react-i18next";
import { ChevronDownIcon } from "@heroicons/react/outline";
import { CheckIcon } from "@radix-ui/react-icons";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { GeostatsLayer } from "@seasketch/geostats-types";
import {
  finishJoinColumnScan,
  JoinColumnCandidate,
  JoinColumnScan,
  MAX_UNMATCHED_JOIN_RECORD_FRACTION,
  pickJoinColumn,
  pushJoinColumnScanRow,
  startJoinColumnScan,
  unmatchedJoinFractionBlocksUpload,
} from "./detectJoinColumn";

export type DataTableCsvPreview = {
  headers: string[];
  rows: string[][];
};

export interface ReplaceTableFileRequest {
  file: File;
  delimiter: string;
  joinColumn: string;
  overlayJoinColumn: string;
}

export type DataTableCsvAnalysisResult =
  | {
      ok: true;
      preview: DataTableCsvPreview;
      delimiter: string;
      candidates: JoinColumnCandidate[];
      joinColumn: string;
      overlayJoinColumn: string;
    }
  | {
      ok: false;
      reason: "parse" | "no_join_column";
      preview?: DataTableCsvPreview;
      delimiter?: string;
      candidates?: JoinColumnCandidate[];
    };

export function formatCsvFileSize(
  bytes: number,
  t: (key: string, vars?: Record<string, string | number>) => string
) {
  if (bytes < 1024) {
    return t("{{size}} B", { size: bytes });
  }
  if (bytes < 1024 * 1024) {
    return t("{{size}} KB", { size: (bytes / 1024).toFixed(1) });
  }
  return t("{{size}} MB", {
    size: (bytes / (1024 * 1024)).toFixed(1),
  });
}

export async function analyzeDataTableCsvFile({
  file,
  geostatsLayer,
  canonicalOverlayJoinColumn,
  preferredJoinColumn,
}: {
  file: File;
  geostatsLayer: GeostatsLayer | undefined;
  canonicalOverlayJoinColumn: string;
  preferredJoinColumn?: string;
}): Promise<DataTableCsvAnalysisResult> {
  try {
    const overlayAttr = geostatsLayer?.attributes?.find(
      (attr) => attr.attribute === canonicalOverlayJoinColumn
    );
    const parsed = await new Promise<{
      headers: string[];
      previewRows: string[][];
      delimiter: string;
      scan: JoinColumnScan | null;
    }>((resolve, reject) => {
      let headers: string[] | null = null;
      const previewRows: string[][] = [];
      let scan: JoinColumnScan | null = null;
      let delimiter = ",";
      let failed = false;
      Papa.parse<string[]>(file, {
        header: false,
        skipEmptyLines: true,
        worker: false,
        step: (results) => {
          if (failed) {
            return;
          }
          delimiter = results.meta?.delimiter || delimiter;
          const row = results.data;
          if (!Array.isArray(row) || row.length === 0) {
            return;
          }
          const cells = row.map((cell) => String(cell ?? ""));
          if (!headers) {
            headers = cells.map((cell) => cell.trim());
            if (overlayAttr) {
              scan = startJoinColumnScan(headers.length, overlayAttr);
            }
            return;
          }
          if (previewRows.length < 5) {
            previewRows.push(cells);
          }
          if (scan) {
            pushJoinColumnScanRow(scan, cells);
          }
        },
        complete: () => {
          if (failed) {
            return;
          }
          resolve({
            headers: headers ?? [],
            previewRows,
            delimiter,
            scan,
          });
        },
        error: (err: { message?: string }) => {
          failed = true;
          reject(new Error(err?.message || "Could not parse CSV file"));
        },
      });
    });

    if (parsed.headers.length === 0 || parsed.previewRows.length === 0) {
      return { ok: false, reason: "parse" };
    }

    const preview: DataTableCsvPreview = {
      headers: parsed.headers,
      rows: parsed.previewRows,
    };
    const candidates = parsed.scan
      ? finishJoinColumnScan(
          parsed.scan,
          parsed.headers,
          canonicalOverlayJoinColumn
        )
      : [];
    const preferred = preferredJoinColumn
      ? candidates.find(
          (candidate) =>
            candidate.csvColumn === preferredJoinColumn &&
            !unmatchedJoinFractionBlocksUpload(candidate)
        )
      : undefined;
    const picked = preferred
      ? { joinColumn: preferred.csvColumn }
      : pickJoinColumn(candidates);

    if (!picked) {
      return {
        ok: false,
        reason: "no_join_column",
        preview,
        delimiter: parsed.delimiter,
        candidates,
      };
    }

    return {
      ok: true,
      preview,
      delimiter: parsed.delimiter,
      candidates,
      joinColumn: picked.joinColumn,
      overlayJoinColumn: canonicalOverlayJoinColumn,
    };
  } catch {
    return { ok: false, reason: "parse" };
  }
}

export function DataTableCsvJoinColumnPicker({
  joinColumn,
  candidates,
  overlayJoinColumn,
  onSelect,
  disabled,
}: {
  joinColumn: string;
  candidates: JoinColumnCandidate[];
  overlayJoinColumn: string;
  onSelect: (csvColumn: string) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation("admin:data");
  const hasAlternatives = candidates.length > 1;

  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          disabled={disabled || !joinColumn}
          className="flex w-full items-center gap-2 rounded-md border border-gray-300 bg-white px-3 py-2 text-sm shadow-sm hover:bg-gray-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 disabled:cursor-not-allowed disabled:opacity-60"
        >
          <span className="shrink-0 font-normal text-gray-500">
            {t("Join column")}
          </span>
          <span className="min-w-0 flex-1 truncate text-left font-medium text-gray-900">
            {joinColumn}
          </span>
          <ChevronDownIcon className="h-4 w-4 shrink-0 text-gray-400" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="start"
          sideOffset={4}
          onCloseAutoFocus={(e) => e.preventDefault()}
          className="z-[60] min-w-[14rem] max-w-xs rounded-md border border-black/5 bg-white p-1 text-sm shadow-lg"
        >
          {candidates.map((candidate) => (
            <DropdownMenu.Item
              key={candidate.csvColumn}
              className={`flex cursor-pointer select-none items-center justify-between gap-3 rounded px-2 py-1.5 outline-none data-[highlighted]:bg-gray-100 ${
                candidate.csvColumn === joinColumn
                  ? "font-medium text-primary-700"
                  : "text-gray-700"
              }`}
              onSelect={() => onSelect(candidate.csvColumn)}
            >
              <span className="min-w-0 truncate">{candidate.csvColumn}</span>
              {candidate.csvColumn === joinColumn ? (
                <CheckIcon className="h-4 w-4 shrink-0 text-primary-600" />
              ) : null}
            </DropdownMenu.Item>
          ))}
          {!hasAlternatives ? (
            <>
              <DropdownMenu.Separator className="my-1 h-px bg-gray-200" />
              <p className="px-2 py-1.5 text-xs leading-snug text-gray-500">
                {t(
                  "No other columns in this file match the join column chosen for this spatial layer.",
                  { overlayJoinColumn }
                )}
              </p>
            </>
          ) : null}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export function JoinMismatchNotice({
  candidate,
}: {
  candidate: JoinColumnCandidate;
}) {
  const { t } = useTranslation("admin:data");
  const blocks = unmatchedJoinFractionBlocksUpload(candidate);
  const percent = (
    (candidate.unmatchedRowCount / candidate.totalRowCount) *
    100
  ).toFixed(1);
  const threshold = Math.round(MAX_UNMATCHED_JOIN_RECORD_FRACTION * 100);
  const message = blocks
    ? t(
        "{{unmatchedRowCount}} of {{totalRowCount}} rows ({{percent}}%) use join values that are not on this layer. Unmatched rows must stay under {{threshold}}%.",
        {
          unmatchedRowCount: candidate.unmatchedRowCount.toLocaleString(),
          totalRowCount: candidate.totalRowCount.toLocaleString(),
          percent,
          threshold,
        }
      )
    : t(
        "{{unmatchedRowCount}} of {{totalRowCount}} rows ({{percent}}%) use join values that are not on this layer. Those rows will be omitted. This is allowed when unmatched rows stay under {{threshold}}%.",
        {
          unmatchedRowCount: candidate.unmatchedRowCount.toLocaleString(),
          totalRowCount: candidate.totalRowCount.toLocaleString(),
          percent,
          threshold,
        }
      );

  return (
    <div
      className={`border-l-4 p-4 text-sm leading-5 ${
        blocks
          ? "border-red-400 bg-red-50 text-red-700"
          : "border-yellow-400 bg-yellow-50 text-yellow-800"
      }`}
    >
      <p>{message}</p>
      {candidate.blankRowCount > 0 ? (
        <p className="mt-2">
          {t("{{blankRowCount}} of those rows have a blank join value.", {
            blankRowCount: candidate.blankRowCount.toLocaleString(),
          })}
        </p>
      ) : null}
      <p className="mt-3 font-medium">
        {t("Join values in this file that are not on the layer")}
      </p>
      <ul className="mt-1 max-h-32 list-disc overflow-y-auto pl-5">
        {candidate.unmatchedValues.map((value) => (
          <li key={value}>{value}</li>
        ))}
        {candidate.unmatchedValuesTruncated ? (
          <li>{t("and others")}</li>
        ) : null}
      </ul>
    </div>
  );
}

export function DataTableCsvPreviewTable({
  preview,
}: {
  preview: DataTableCsvPreview;
}) {
  return (
    <div className="max-h-40 overflow-x-auto rounded-md border border-gray-200">
      <table className="min-w-full text-xs">
        <thead className="sticky top-0 bg-gray-50">
          <tr>
            {preview.headers.map((header) => (
              <th
                key={header}
                className="whitespace-nowrap px-2 py-1.5 text-left font-medium text-gray-500"
              >
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100">
          {preview.rows.map((row, i) => (
            <tr key={i}>
              {row.map((cell, j) => (
                <td
                  key={j}
                  className="whitespace-nowrap px-2 py-1.5 text-gray-700"
                >
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
