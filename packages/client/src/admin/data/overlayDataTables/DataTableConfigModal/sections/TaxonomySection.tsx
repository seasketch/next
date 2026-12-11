import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { isOrganismInfo } from "@seasketch/geostats-types";
import {
  useClearOverlayDataTableTaxonSourceMutation,
  useSubmitOverlayDataTableUploadMutation,
  useUploadOverlayDataTableTaxonSourceMutation,
} from "../../../../../generated/graphql";
import { useTrackOverlayDataTableJob } from "../../useDataTableReprocessJob";
import { DataTableV2Draft } from "../draftState";

export default function TaxonomySection({
  tableId,
  tableOfContentsItemId,
  taxonSourceRemote,
  draft,
  onChange,
  onTaxonUpdated,
}: {
  tableId: number;
  tableOfContentsItemId: number;
  taxonSourceRemote?: string | null;
  draft: DataTableV2Draft;
  onChange: (patch: Partial<DataTableV2Draft>) => void;
  onTaxonUpdated?: () => void;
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

  const handleFileChange = async (file: File | null) => {
    if (!file) return;
    setErrorMsg(null);
    setStatusMsg(null);
    if (!draft.subjectColumn) {
      setErrorMsg(
        t(
          "Select a Species or subject column in the Species & Zeros section before uploading a taxonomy lookup CSV."
        )
      );
      return;
    }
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
        throw new Error(t("Could not initialize taxonomy lookup upload."));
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
          "Uploaded {{filename}}. SeaSketch is indexing the species lookup table in the background; it will be applied automatically whenever you save.",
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
          "Cleared the stored species lookup table. Click Save to recompile map artifacts without taxonomy enrichment."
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
      <div>
        <div className="text-xs font-semibold text-gray-800">
          {t("Species & taxonomy lookup table")}
        </div>
        <p className="text-xs text-gray-500">
          {t(
            "Attach a species lookup CSV (mapping codes to scientific and common names) so map users can search by common name, scientific name, or taxonomic group. Once uploaded, SeaSketch keeps it attached across future configuration edits."
          )}
        </p>
      </div>

      {/* Status card */}
      <div className="rounded-md border border-gray-200 bg-gray-50 p-3 text-xs space-y-1.5">
        <div className="flex items-center justify-between">
          <span className="font-medium text-gray-800">
            {t("Current taxonomy status")}
          </span>
          <span
            className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
              taxonSourceRemote || orgInfo
                ? "bg-emerald-100 text-emerald-900"
                : "bg-gray-200 text-gray-700"
            }`}
          >
            {taxonSourceRemote
              ? t("Lookup CSV stored")
              : orgInfo
                ? t("Taxonomy enabled")
                : t("Not configured")}
          </span>
        </div>
        {orgInfo && (
          <div className="text-gray-600">
            {t("Subject column:")}{" "}
            <span className="font-mono text-gray-900">{orgInfo.column}</span>
            {typeof orgInfo.classifiedCount === "number" &&
              typeof orgInfo.valueCount === "number" && (
                <span className="ml-2 text-gray-500">
                  {t("({{matched}} of {{total}} matched)", {
                    matched: orgInfo.classifiedCount.toLocaleString(),
                    total: orgInfo.valueCount.toLocaleString(),
                  })}
                </span>
              )}
          </div>
        )}
      </div>

      {statusMsg && (
        <div className="rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-900">
          {statusMsg}
        </div>
      )}
      {errorMsg && (
        <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-900">
          {errorMsg}
        </div>
      )}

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
          disabled={busy || !draft.subjectColumn}
          onClick={() => fileInputRef.current?.click()}
          className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
        >
          {taxonSourceRemote
            ? t("Replace taxonomy CSV…")
            : t("Upload taxonomy CSV…")}
        </button>

        {(taxonSourceRemote || orgInfo) && (
          <button
            type="button"
            disabled={busy}
            onClick={handleClear}
            className="rounded-md border border-red-200 bg-white px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
          >
            {t("Clear taxonomy")}
          </button>
        )}
      </div>

      {!draft.subjectColumn && (
        <p className="text-[11px] text-amber-800">
          {t(
            "Select a species or subject column in 'Species, Zeros & Empty-Survey Codes' before attaching a taxonomy CSV."
          )}
        </p>
      )}
    </div>
  );
}
