import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AuthoringCoverageSummary } from "@seasketch/data-tables";
import { isOrganismInfo } from "@seasketch/geostats-types";
import {
  useClearOverlayDataTableTaxonSourceMutation,
  useSubmitOverlayDataTableUploadMutation,
  useUploadOverlayDataTableTaxonSourceMutation,
} from "../../../../../generated/graphql";
import Badge from "../../../../../components/Badge";
import { useTrackOverlayDataTableJob } from "../../useDataTableReprocessJob";
import { DataTableV2Draft } from "../draftState";
import Callout from "../components/Callout";
import {
  dangerButtonClassName,
  secondaryButtonClassName,
} from "../components/fieldStyles";
import { formatCount } from "../previewInsights";

/**
 * Upload, replace, or remove the lookup table that gives species codes their
 * scientific names, common names, and groups.
 */
export default function TaxonomyLookup({
  tableId,
  tableOfContentsItemId,
  taxonSourceRemote,
  draft,
  onChange,
  onTaxonUpdated,
  preview,
}: {
  tableId: number;
  tableOfContentsItemId: number;
  taxonSourceRemote?: string | null;
  draft: DataTableV2Draft;
  onChange: (patch: Partial<DataTableV2Draft>) => void;
  onTaxonUpdated?: () => void;
  preview: AuthoringCoverageSummary | null;
}) {
  const { t } = useTranslation("admin:data");
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const trackJob = useTrackOverlayDataTableJob();
  const [uploadTaxon] = useUploadOverlayDataTableTaxonSourceMutation();
  const [submitUpload] = useSubmitOverlayDataTableUploadMutation();
  const [clearTaxon] = useClearOverlayDataTableTaxonSourceMutation();

  const orgInfo = isOrganismInfo(draft.organism) ? draft.organism : null;
  const hasLookup = Boolean(taxonSourceRemote || orgInfo);
  const unknown = preview?.funnel.unknownSubjects;

  const handleFileChange = async (file: File | null) => {
    if (!file || !draft.subjectColumn) return;
    setErrorMsg(null);
    setStatusMsg(null);
    setBusy(true);
    try {
      const organismConfig = orgInfo
        ? { ...orgInfo, column: draft.subjectColumn }
        : {
            version: 1,
            column: draft.subjectColumn,
            valueKind: "code",
            roles: {},
          };
      const res = await uploadTaxon({
        variables: {
          input: {
            tableId,
            filename: file.name,
            contentType: file.type || "text/csv",
            organismConfig,
          },
        },
      });
      const upload =
        res.data?.uploadOverlayDataTableTaxonSource?.overlayDataTableUpload;
      const job =
        res.data?.uploadOverlayDataTableTaxonSource?.projectBackgroundJob;
      if (!upload?.presignedUploadUrl || !job?.id) {
        throw new Error(t("The lookup table upload could not be started."));
      }
      const putRes = await fetch(upload.presignedUploadUrl, {
        method: "PUT",
        headers: { "Content-Type": file.type || "text/csv" },
        body: file,
      });
      if (!putRes.ok) {
        throw new Error(
          t("Upload failed with HTTP {{status}}", { status: putRes.status })
        );
      }
      await submitUpload({ variables: { jobId: job.id } });
      trackJob(tableOfContentsItemId, job);
      setStatusMsg(
        t(
          "Uploaded {{filename}}. It is being processed in the background and will be used the next time you save this table.",
          { filename: file.name }
        )
      );
      onTaxonUpdated?.();
    } catch (err) {
      setErrorMsg((err as Error).message || String(err));
    } finally {
      setBusy(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  };

  const handleClear = async () => {
    setErrorMsg(null);
    setStatusMsg(null);
    setBusy(true);
    try {
      await clearTaxon({ variables: { tableId } });
      onChange({ organism: null });
      setStatusMsg(
        t(
          "The lookup table was removed. Save this table to stop showing species names and groups to map users."
        )
      );
      onTaxonUpdated?.();
    } catch (err) {
      setErrorMsg((err as Error).message || String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-md border border-gray-200 bg-gray-50 px-4 py-3">
        <div className="min-w-0 space-y-1 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-gray-900">
              {t("Lookup table")}
            </span>
            <Badge variant={hasLookup ? "green" : "secondary"}>
              {hasLookup ? t("Attached") : t("None")}
            </Badge>
          </div>
          {orgInfo &&
            typeof orgInfo.classifiedCount === "number" &&
            typeof orgInfo.valueCount === "number" && (
              <div className="text-gray-500">
                {t(
                  "When last saved, {{matched}} of {{total}} codes were found in the lookup table.",
                  {
                    matched: formatCount(orgInfo.classifiedCount),
                    total: formatCount(orgInfo.valueCount),
                  }
                )}
              </div>
            )}
          {!hasLookup && (
            <div className="text-gray-500">
              {t("Map users see the codes exactly as they appear in the file.")}
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,text/csv"
            className="hidden"
            onChange={(e) => handleFileChange(e.target.files?.[0] ?? null)}
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => fileInputRef.current?.click()}
            className={secondaryButtonClassName}
          >
            {taxonSourceRemote
              ? t("Replace lookup table…")
              : t("Upload lookup table…")}
          </button>
          {hasLookup && (
            <button
              type="button"
              disabled={busy}
              onClick={handleClear}
              className={dangerButtonClassName}
            >
              {t("Remove")}
            </button>
          )}
        </div>
      </div>

      {statusMsg && <Callout level="info">{statusMsg}</Callout>}
      {errorMsg && <Callout level="error">{errorMsg}</Callout>}

      {unknown && unknown.taxonSourcePresent && unknown.distinctCount > 0 && (
        <Callout
          level="warning"
          title={
            unknown.distinctCount === 1
              ? t("1 code in this file is not in the lookup table")
              : t("{{n}} codes in this file are not in the lookup table", {
                  n: formatCount(unknown.distinctCount),
                })
          }
        >
          <p>
            {t(
              "They account for {{rows}} rows. Map users will not be able to find these by name or group.",
              { rows: formatCount(unknown.rowCount) }
            )}
          </p>
          {unknown.samples.length > 0 && (
            <p className="mt-1">
              {t("The most common are")}{" "}
              <span className="font-mono">
                {unknown.samples
                  .slice(0, 10)
                  .map((sample) => sample.key)
                  .join(", ")}
              </span>
            </p>
          )}
        </Callout>
      )}
    </div>
  );
}
